'use strict';
/**
 * Command-line admin for things that have no web page: hospital lab logins.
 *
 *   npm run admin -- hospitals                      list testing-location ids
 *   npm run admin -- add-staff <hospital-id> <email>   create a lab login (prints a one-time password)
 *   npm run admin -- list-staff
 *   npm run admin -- remove-staff <email>
 *
 * Uses the same ENTWINE_DATA_DIR and ENTWINE_DATA_KEY as the server.
 */
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const sec = require('./security');
const { openDb } = require('./db');
const { createStore } = require('./store');
const C = require('./catalog');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function openStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  sec.initKey(dataDir);
  return createStore(openDb(path.join(dataDir, 'entwine.db')), dataDir);
}

/** Runs one command and returns { code, lines } so it can be tested without a terminal. */
function run(args, store) {
  const [cmd, a, b] = args;
  const staff = () => store.db.prepare(`SELECT id, email, hospital_id FROM users WHERE role = 'staff' ORDER BY hospital_id, email`).all();

  if (cmd === 'hospitals') {
    return { code: 0, lines: C.HOSPITALS.map(h => `${h.id.padEnd(14)} ${h.name}`) };
  }
  if (cmd === 'add-staff') {
    const hospital = C.hospitalById(a || '');
    const email = (b || '').trim().toLowerCase();
    if (!hospital) return { code: 1, lines: [`Unknown hospital id "${a || ''}". Run "hospitals" to list them.`] };
    if (!EMAIL_RE.test(email)) return { code: 1, lines: ['Give a valid email address.'] };
    if (store.getUserByEmail(email)) return { code: 1, lines: [`${email} already has an account.`] };
    const password = crypto.randomBytes(12).toString('base64url');
    store.createUser({ email, password, alias: `${hospital.name} lab`, role: 'staff', hospitalId: hospital.id, emailVerified: true });
    return {
      code: 0,
      lines: [
        `Created a lab login for ${hospital.name}.`,
        `  Email:    ${email}`,
        `  Password: ${password}`,
        'Share the password privately. Ask them to change it (Forgot password) and turn on two-step sign-in under Security.'
      ]
    };
  }
  if (cmd === 'list-staff') {
    const rows = staff();
    if (!rows.length) return { code: 0, lines: ['No lab logins yet.'] };
    return { code: 0, lines: rows.map(r => `${r.hospital_id.padEnd(14)} ${r.email}`) };
  }
  if (cmd === 'remove-staff') {
    const email = (a || '').trim().toLowerCase();
    const row = staff().find(r => r.email === email);
    if (!row) return { code: 1, lines: [`No lab login for ${email || '(none given)'}.`] };
    store.deleteUser(row.id);
    return { code: 0, lines: [`Removed ${email}.`] };
  }
  return {
    code: 1,
    lines: [
      'Usage:',
      '  npm run admin -- hospitals',
      '  npm run admin -- add-staff <hospital-id> <email>',
      '  npm run admin -- list-staff',
      '  npm run admin -- remove-staff <email>'
    ]
  };
}

module.exports = { run };

if (require.main === module) {
  const dataDir = process.env.ENTWINE_DATA_DIR || path.join(__dirname, '..', 'data');
  const { code, lines } = run(process.argv.slice(2), openStore(dataDir));
  (code ? console.error : console.log)(lines.join('\n'));
  process.exit(code);
}
