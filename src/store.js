'use strict';
const fs = require('node:fs');
const path = require('node:path');
const sec = require('./security');
const { tx } = require('./db');

const SESSION_DAYS = 7;

function createStore(db, dataDir) {
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const run = (sql, ...p) => db.prepare(sql).run(...p);

  // ---------- users ----------
  function uniquePairCode() {
    for (;;) {
      const code = sec.randomCode(2, 4);
      if (!one('SELECT 1 FROM users WHERE pair_code = ?', code)) return code;
    }
  }

  function createUser({ email, password, alias, sex = null, dob = null, borough = null, role = 'member', hospitalId = null }) {
    const r = run(
      `INSERT INTO users (email, pass_hash, alias, role, hospital_id, sex, dob, borough, pair_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      email.trim().toLowerCase(), sec.hashPassword(password), alias, role, hospitalId, sex, dob, borough,
      role === 'member' ? uniquePairCode() : null
    );
    return Number(r.lastInsertRowid);
  }

  const getUser = id => one('SELECT * FROM users WHERE id = ?', id);
  const getUserByEmail = email => one('SELECT * FROM users WHERE email = ?', String(email).trim().toLowerCase());
  const getUserByPairCode = code => one("SELECT * FROM users WHERE pair_code = ? AND role = 'member'", String(code).trim().toUpperCase());

  function updateAlias(id, alias) { run('UPDATE users SET alias = ? WHERE id = ?', alias, id); }
  function regeneratePairCode(id) { const c = uniquePairCode(); run('UPDATE users SET pair_code = ? WHERE id = ?', c, id); return c; }

  function deleteUser(id) {
    const files = all('SELECT file_path FROM reports WHERE user_id = ? AND file_path IS NOT NULL', id);
    run('DELETE FROM users WHERE id = ?', id);
    for (const f of files) fs.rmSync(path.join(uploadsDir, f.file_path), { force: true });
  }

  // ---------- sessions ----------
  function createSession(userId) {
    const token = sec.randomToken();
    run('INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)',
      sec.sha256(token), userId, sec.randomToken(24), Date.now() + SESSION_DAYS * 86400000);
    return token;
  }
  function getSession(token) {
    if (!token) return null;
    const s = one(`SELECT s.csrf, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id
                   WHERE s.token_hash = ?`, sec.sha256(token));
    if (!s) return null;
    if (s.expires_at < Date.now()) { deleteSession(token); return null; }
    const { csrf, expires_at, ...user } = s;
    return { csrf, user };
  }
  function deleteSession(token) { run('DELETE FROM sessions WHERE token_hash = ?', sec.sha256(token)); }
  function purgeSessions() { run('DELETE FROM sessions WHERE expires_at < ?', Date.now()); }

  // ---------- reports ----------
  function createReport({ userId, source, hospitalId = null, bookingId = null, verified = false, labName = null, data, file = null }) {
    let filePath = null;
    if (file) {
      filePath = `${sec.randomToken(16)}.bin`;
      fs.writeFileSync(path.join(uploadsDir, filePath), sec.encryptBuffer(file.buffer), { mode: 0o600 });
    }
    const r = run(
      `INSERT INTO reports (user_id, source, hospital_id, booking_id, verified, lab_name, test_date, data_enc, file_path, file_name, file_mime)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, source, hospitalId, bookingId, verified ? 1 : 0, labName, data.testDate || null,
      sec.encryptJSON(data), filePath, file ? file.name : null, file ? file.mime : null
    );
    return Number(r.lastInsertRowid);
  }

  function hydrate(row) {
    if (!row) return null;
    const { data_enc, ...meta } = row;
    return { ...meta, data: sec.decryptJSON(data_enc) };
  }

  const listReports = userId => all(
    `SELECT id, source, hospital_id, verified, lab_name, test_date, file_name, created_at
     FROM reports WHERE user_id = ? ORDER BY datetime(created_at) DESC, id DESC`, userId);

  const getReport = id => hydrate(one('SELECT * FROM reports WHERE id = ?', id));

  /** The report used for matching: newest lab-verified one, otherwise newest self-reported one. */
  function activeReport(userId) {
    return hydrate(one(
      `SELECT * FROM reports WHERE user_id = ? ORDER BY verified DESC, datetime(created_at) DESC, id DESC LIMIT 1`, userId));
  }

  function readReportFile(report) {
    if (!report || !report.file_path) return null;
    return sec.decryptBuffer(fs.readFileSync(path.join(uploadsDir, report.file_path)));
  }

  function deleteReport(id) {
    const r = one('SELECT file_path FROM reports WHERE id = ?', id);
    run('UPDATE bookings SET report_id = NULL WHERE report_id = ?', id);
    run('DELETE FROM reports WHERE id = ?', id);
    if (r && r.file_path) fs.rmSync(path.join(uploadsDir, r.file_path), { force: true });
  }

  // ---------- bookings ----------
  function createBooking({ userId, hospitalId, packageId, preferredDate }) {
    let code;
    do { code = 'BK-' + sec.randomCode(1, 6); } while (one('SELECT 1 FROM bookings WHERE code = ?', code));
    const r = run('INSERT INTO bookings (user_id, hospital_id, package_id, code, preferred_date) VALUES (?, ?, ?, ?, ?)',
      userId, hospitalId, packageId, code, preferredDate || null);
    return Number(r.lastInsertRowid);
  }
  const listBookings = userId => all('SELECT * FROM bookings WHERE user_id = ? ORDER BY id DESC', userId);
  const listHospitalBookings = hospitalId => all(
    `SELECT b.*, u.alias, u.sex, u.dob FROM bookings b JOIN users u ON u.id = b.user_id
     WHERE b.hospital_id = ? ORDER BY CASE b.status WHEN 'requested' THEN 0 WHEN 'confirmed' THEN 1 WHEN 'collected' THEN 2 ELSE 3 END, b.id DESC`,
    hospitalId);
  const getBooking = id => one('SELECT * FROM bookings WHERE id = ?', id);
  function setBookingStatus(id, status, reportId = null) {
    run(`UPDATE bookings SET status = ?, report_id = COALESCE(?, report_id), updated_at = datetime('now') WHERE id = ?`, status, reportId, id);
  }

  // ---------- partner links ----------
  function withPartner(link, userId) {
    if (!link) return null;
    const partnerId = link.requester_id === userId ? link.recipient_id : link.requester_id;
    const p = getUser(partnerId);
    return { ...link, partner: p ? { id: p.id, alias: p.alias, sex: p.sex, dob: p.dob } : null };
  }

  const activeLink = userId => withPartner(one(
    `SELECT * FROM links WHERE status = 'active' AND (requester_id = ? OR recipient_id = ?) LIMIT 1`, userId, userId), userId);
  const incomingRequests = userId => all(
    `SELECT * FROM links WHERE status = 'pending' AND recipient_id = ? ORDER BY id DESC`, userId).map(l => withPartner(l, userId));
  const outgoingRequest = userId => withPartner(one(
    `SELECT * FROM links WHERE status = 'pending' AND requester_id = ? LIMIT 1`, userId), userId);

  function requestLink(requesterId, code) {
    const target = getUserByPairCode(code);
    if (!target) return { error: 'code_not_found' };
    if (target.id === requesterId) return { error: 'own_code' };
    if (activeLink(requesterId)) return { error: 'already_linked' };
    if (activeLink(target.id)) return { error: 'code_not_found' }; // don't reveal that they're linked
    if (outgoingRequest(requesterId)) return { error: 'already_requested' };
    const existing = one(`SELECT 1 FROM links WHERE status = 'pending' AND requester_id = ? AND recipient_id = ?`, target.id, requesterId);
    if (existing) return { error: 'they_requested_you' };
    run('INSERT INTO links (requester_id, recipient_id) VALUES (?, ?)', requesterId, target.id);
    return { ok: true };
  }

  function respondLink(userId, linkId, accept) {
    const link = one(`SELECT * FROM links WHERE id = ? AND recipient_id = ? AND status = 'pending'`, linkId, userId);
    if (!link) return { error: 'not_found' };
    if (!accept) {
      run(`UPDATE links SET status = 'declined', responded_at = datetime('now') WHERE id = ?`, linkId);
      return { ok: true };
    }
    if (activeLink(userId) || activeLink(link.requester_id)) return { error: 'already_linked' };
    tx(db, () => {
      run(`UPDATE links SET status = 'active', responded_at = datetime('now') WHERE id = ?`, linkId);
      // One partner at a time: close every other pending request involving either person.
      run(`UPDATE links SET status = 'cancelled', responded_at = datetime('now')
           WHERE status = 'pending' AND id != ? AND (requester_id IN (?, ?) OR recipient_id IN (?, ?))`,
        linkId, userId, link.requester_id, userId, link.requester_id);
      run('INSERT INTO consents (link_id, user_id) VALUES (?, ?), (?, ?)', linkId, userId, linkId, link.requester_id);
    });
    return { ok: true };
  }

  function cancelOutgoing(userId) {
    run(`UPDATE links SET status = 'cancelled', responded_at = datetime('now') WHERE requester_id = ? AND status = 'pending'`, userId);
  }

  function endLink(userId) {
    const link = activeLink(userId);
    if (!link) return;
    tx(db, () => {
      run(`UPDATE links SET status = 'ended', ended_at = datetime('now') WHERE id = ?`, link.id);
      run('DELETE FROM consents WHERE link_id = ?', link.id);
    });
  }

  // ---------- consent ----------
  function getConsent(linkId, userId) {
    const c = one('SELECT * FROM consents WHERE link_id = ? AND user_id = ?', linkId, userId);
    return {
      genetics: !!(c && c.share_genetics),
      sti: !!(c && c.share_genetics && c.share_sti),
      full: !!(c && c.share_genetics && c.share_full),
      updatedAt: c ? c.updated_at : null
    };
  }
  function setConsent(linkId, userId, { genetics, sti, full }) {
    const g = genetics ? 1 : 0;
    run(`INSERT INTO consents (link_id, user_id, share_genetics, share_sti, share_full, updated_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT (link_id, user_id) DO UPDATE SET share_genetics = excluded.share_genetics,
           share_sti = excluded.share_sti, share_full = excluded.share_full, updated_at = excluded.updated_at`,
      linkId, userId, g, g && sti ? 1 : 0, g && full ? 1 : 0);
  }

  // ---------- access log ----------
  function log(ownerId, actorLabel, action) {
    // Collapse repeats of the same event within 10 minutes (e.g. refreshing the results page).
    const recent = one(`SELECT 1 FROM access_log WHERE owner_id = ? AND actor_label = ? AND action = ?
                        AND at > datetime('now', '-10 minutes')`, ownerId, actorLabel, action);
    if (!recent) run('INSERT INTO access_log (owner_id, actor_label, action) VALUES (?, ?, ?)', ownerId, actorLabel, action);
  }
  const listLog = ownerId => all('SELECT * FROM access_log WHERE owner_id = ? ORDER BY id DESC LIMIT 100', ownerId);

  return {
    db, createUser, getUser, getUserByEmail, getUserByPairCode, updateAlias, regeneratePairCode, deleteUser,
    createSession, getSession, deleteSession, purgeSessions,
    createReport, listReports, getReport, activeReport, readReportFile, deleteReport,
    createBooking, listBookings, listHospitalBookings, getBooking, setBookingStatus,
    activeLink, incomingRequests, outgoingRequest, requestLink, respondLink, cancelOutgoing, endLink,
    getConsent, setConsent, log, listLog
  };
}

module.exports = { createStore };
