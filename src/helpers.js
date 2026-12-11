'use strict';
const crypto = require('node:crypto');
const multer = require('multer');
const C = require('./catalog');

const BOROUGHS = ['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island', 'Outside NYC'];
const SEXES = [
  { id: 'female', label: 'Female' },
  { id: 'male', label: 'Male' },
  { id: 'intersex', label: 'Intersex / prefer to discuss with a counselor' }
];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isoToday(now = new Date()) { return now.toISOString().slice(0, 10); }

function validDate(s) {
  if (!ISO_DATE.test(String(s || ''))) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function ageFrom(dob, now = new Date()) {
  if (!validDate(dob)) return null;
  const d = new Date(dob + 'T00:00:00Z');
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) age--;
  return age;
}

function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(String(s).length === 10 ? s + 'T00:00:00Z' : String(s).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function fmtPrice(range) {
  if (!range) return null;
  const [lo, hi] = range;
  if (lo === 0 && hi === 0) return 'Free';
  if (lo === hi) return `$${lo}`;
  return `$${lo.toLocaleString('en-US')}–$${hi.toLocaleString('en-US')}`;
}

const ADJ = ['Velvet', 'Quiet', 'Golden', 'Hidden', 'Gentle', 'Silver', 'Amber', 'Midnight', 'Coral', 'Willow', 'Lucky', 'Indigo', 'Sunny', 'Misty', 'Cedar', 'Brave'];
const NOUN = ['Heron', 'Fox', 'Lark', 'Otter', 'Maple', 'Comet', 'Harbor', 'Finch', 'River', 'Juniper', 'Sparrow', 'Orchid', 'Lantern', 'Meadow', 'Pebble', 'Wren'];
function randomAlias() {
  return `${ADJ[crypto.randomInt(ADJ.length)]} ${NOUN[crypto.randomInt(NOUN.length)]} ${crypto.randomInt(10, 100)}`;
}

function cleanText(s, max) {
  return String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

/**
 * Parse the shared report form (self-reported or hospital-entered).
 * Returns { data, errors, hasResults }.
 */
function parseReportForm(body, now = new Date()) {
  const errors = [];
  const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
  const today = isoToday(now);

  const data = {
    testDate: '',
    labName: cleanText(body.labName, 120),
    bloodType: pick(body.bloodType, C.BLOOD_TYPES, ''),
    rh: pick(body.rh, C.RH, ''),
    karyotype: pick(body.karyotype, C.KARYOTYPES.map(k => k.id), 'not_tested'),
    carrier: {},
    sti: {},
    stiTestDate: '',
    notes: cleanText(body.notes, 1000)
  };

  for (const field of ['testDate', 'stiTestDate']) {
    const v = cleanText(body[field], 10);
    if (!v) continue;
    if (!validDate(v)) errors.push(`${field === 'testDate' ? 'Test date' : 'STI test date'} is not a valid date.`);
    else if (v > today) errors.push(`${field === 'testDate' ? 'Test date' : 'STI test date'} can't be in the future.`);
    else data[field] = v;
  }

  const carrierIds = C.CARRIER_STATUSES.map(s => s.id);
  for (const c of C.CONDITIONS) {
    const v = pick(body[`carrier_${c.id}`], carrierIds, 'not_tested');
    if (v !== 'not_tested') data.carrier[c.id] = v;
  }
  const stiIds = C.STI_STATUSES.map(s => s.id);
  for (const s of C.STIS) {
    const v = pick(body[`sti_${s.id}`], stiIds, 'not_tested');
    if (v !== 'not_tested') data.sti[s.id] = v;
  }
  if (Object.keys(data.sti).length && !data.stiTestDate) data.stiTestDate = data.testDate;
  if (Object.keys(data.sti).length && !data.stiTestDate) errors.push('Please add the date of your STI test.');

  const hasResults = Object.keys(data.carrier).length > 0 || Object.keys(data.sti).length > 0 ||
    !!data.rh || !!data.bloodType || data.karyotype !== 'not_tested';
  return { data, errors, hasResults };
}

const MAGIC = {
  'application/pdf': b => b.subarray(0, 4).toString('latin1') === '%PDF',
  'image/png': b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
};

// Vercel refuses request bodies over 4.5 MB, so uploads are capped lower there.
const UPLOAD_MB = process.env.VERCEL ? 4 : 10;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_MB * 1024 * 1024, files: 1, fields: 80 },
  fileFilter: (req, file, cb) => cb(null, Object.prototype.hasOwnProperty.call(MAGIC, file.mimetype))
});

/** Validate an uploaded file's real content against its declared type. */
function checkedFile(file) {
  if (!file) return null;
  if (!MAGIC[file.mimetype] || !MAGIC[file.mimetype](file.buffer)) return { error: 'The file must be a PDF, PNG or JPEG.' };
  const name = cleanText(file.originalname, 120).replace(/[^\w.\- ()]/g, '_') || 'report';
  return { buffer: file.buffer, name, mime: file.mimetype };
}

/** In-memory fixed-window rate limiter. */
function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  return key => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { count: 0, reset: now + windowMs }; hits.set(key, h); }
    h.count++;
    if (hits.size > 10000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    return h.count <= max;
  };
}

const LEVEL_LABEL = { high: 'Discuss with a specialist', moderate: 'Worth attention', info: 'Good to know' };

module.exports = {
  BOROUGHS, SEXES, isoToday, validDate, ageFrom, fmtDate, fmtPrice, randomAlias, cleanText,
  parseReportForm, upload, UPLOAD_MB, checkedFile, rateLimiter, LEVEL_LABEL
};
