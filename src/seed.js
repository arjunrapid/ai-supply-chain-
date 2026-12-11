'use strict';
/**
 * Demo data. Everything here is simulated and labelled as such.
 *   node src/seed.js --reset   wipes the local database and re-seeds it.
 */
const C = require('./catalog');

const DEMO_PASSWORD = 'entwine-demo';
const STAFF_PASSWORD = 'entwine-staff';
const DEMO_NOTE = 'DEMO DATA — simulated result for demonstration only.';

function allNegative(except = {}, skip = []) {
  const carrier = {};
  for (const c of C.CONDITIONS) if (!skip.includes(c.id)) carrier[c.id] = 'negative';
  return { ...carrier, ...except };
}
function stiNegative(except = {}) {
  const sti = {};
  for (const s of C.STIS) sti[s.id] = 'negative';
  return { ...sti, ...except };
}

/** A tiny, valid one-page PDF so the demo has a real "uploaded document". */
function demoPdf(lines) {
  const esc = s => s.replace(/[\\()]/g, m => '\\' + m);
  const text = ['BT', '/F1 13 Tf', '56 760 Td', '18 TL',
    ...lines.map((l, i) => (i ? 'T* ' : '') + `(${esc(l)}) Tj`), 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` +
    offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function seedIfEmpty(store) {
  const count = store.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return false;

  // Lab staff, one login per testing location.
  for (const h of C.HOSPITALS) {
    store.createUser({ email: `lab.${h.id}@entwine.test`, password: STAFF_PASSWORD, alias: `${h.name} lab`, role: 'staff', hospitalId: h.id });
  }

  // Demo couple: linked, both consented.
  const maya = store.createUser({ email: 'maya@entwine.test', password: DEMO_PASSWORD, alias: 'Coral Finch 27', sex: 'female', dob: '1993-04-12', borough: 'Brooklyn' });
  const daniel = store.createUser({ email: 'daniel@entwine.test', password: DEMO_PASSWORD, alias: 'Cedar Otter 41', sex: 'male', dob: '1990-08-03', borough: 'Manhattan' });

  const bk = store.createBooking({ userId: maya, hospitalId: 'sinai', packageId: 'bundle', preferredDate: '2026-11-18' });
  const mayaReport = store.createReport({
    userId: maya, source: 'hospital', hospitalId: 'sinai', bookingId: bk, verified: true, labName: C.hospitalById('sinai').name,
    data: {
      testDate: '2026-11-18', labName: C.hospitalById('sinai').name, bloodType: 'O', rh: 'negative', karyotype: 'normal',
      carrier: allNegative({ cf: 'carrier' }, ['gjb2']), sti: stiNegative(), stiTestDate: '2026-11-18', notes: DEMO_NOTE
    }
  });
  store.setBookingStatus(bk, 'resulted', mayaReport);
  store.log(maya, `${C.hospitalById('sinai').name} (lab staff)`, 'delivered verified results for booking (demo)');

  store.createReport({
    userId: daniel, source: 'self', verified: false, labName: 'Uploaded by member',
    data: {
      testDate: '2026-10-30', labName: 'Uploaded by member', bloodType: 'A', rh: 'positive', karyotype: 'not_tested',
      carrier: allNegative({ cf: 'carrier', gjb2: 'carrier' }), sti: stiNegative(), stiTestDate: '2026-10-30', notes: DEMO_NOTE
    },
    file: {
      name: 'carrier-screening-demo.pdf', mime: 'application/pdf',
      buffer: demoPdf(['Entwine DEMO document - simulated, not a real lab report', '',
        'Expanded carrier screening (demo)', 'CFTR (cystic fibrosis): CARRIER', 'GJB2 (hearing loss): CARRIER',
        'All other genes tested: negative', '', 'STI panel: all negative', 'Blood type: A, Rh positive'])
    }
  });

  store.requestLink(daniel, store.getUser(maya).pair_code);
  const link = store.incomingRequests(maya)[0];
  store.respondLink(maya, link.id, true);
  store.setConsent(link.id, maya, { genetics: true, sti: true, full: true });
  store.setConsent(link.id, daniel, { genetics: true, sti: true, full: false });

  // A fresh member with a pending hospital booking (try the lab portal with lab.nyu@entwine.test).
  const jordan = store.createUser({ email: 'jordan@entwine.test', password: DEMO_PASSWORD, alias: 'Lucky Lark 19', sex: 'female', dob: '1996-02-21', borough: 'Queens' });
  store.createBooking({ userId: jordan, hospitalId: 'nyu', packageId: 'bundle', preferredDate: '2026-12-18' });

  // Someone for Jordan to link with, using a fixed demo pair code.
  const sam = store.createUser({ email: 'sam@entwine.test', password: DEMO_PASSWORD, alias: 'Indigo Heron 52', sex: 'male', dob: '1994-06-09', borough: 'Brooklyn' });
  store.db.prepare('UPDATE users SET pair_code = ? WHERE id = ?').run('DEMO-2026', sam);
  store.createReport({
    userId: sam, source: 'self', verified: false, labName: 'Uploaded by member',
    data: {
      testDate: '2026-11-02', labName: 'Uploaded by member', bloodType: 'B', rh: 'positive', karyotype: 'not_tested',
      carrier: allNegative({ scd: 'carrier' }), sti: stiNegative(), stiTestDate: '2026-11-02', notes: DEMO_NOTE
    }
  });
  // Demo accounts are pre-confirmed so linking works straight away.
  store.db.prepare("UPDATE users SET email_verified_at = datetime('now')").run();
  return true;
}

module.exports = { seedIfEmpty, DEMO_PASSWORD, STAFF_PASSWORD };

if (require.main === module) {
  const fs = require('node:fs');
  const path = require('node:path');
  const dataDir = process.env.ENTWINE_DATA_DIR || path.join(__dirname, '..', 'data');
  if (process.argv.includes('--reset')) {
    for (const f of ['entwine.db', 'entwine.db-wal', 'entwine.db-shm']) fs.rmSync(path.join(dataDir, f), { force: true });
    fs.rmSync(path.join(dataDir, 'uploads'), { recursive: true, force: true });
  }
  const { createApp } = require('./app');
  const { store } = createApp({ dataDir });
  console.log(seedIfEmpty(store) ? 'Seeded demo data.' : 'Database already has users; nothing to do (use --reset).');
  process.exit(0);
}
