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

  function createUser({ email, password, alias, sex = null, dob = null, borough = null, role = 'member', hospitalId = null, emailVerified = false }) {
    const r = run(
      `INSERT INTO users (email, pass_hash, alias, role, hospital_id, sex, dob, borough, pair_code, email_verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      email.trim().toLowerCase(), sec.hashPassword(password), alias, role, hospitalId, sex, dob, borough,
      role === 'member' ? uniquePairCode() : null, emailVerified ? new Date().toISOString() : null
    );
    return Number(r.lastInsertRowid);
  }

  function markEmailVerified(id) { run('UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL', new Date().toISOString(), id); }
  function setNotifyEmail(id, on) { run('UPDATE users SET notify_email = ? WHERE id = ?', on ? 1 : 0, id); }

  /** Change a password and sign the user out everywhere. */
  function setPassword(id, password) {
    tx(db, () => {
      run('UPDATE users SET pass_hash = ? WHERE id = ?', sec.hashPassword(password), id);
      run('DELETE FROM sessions WHERE user_id = ?', id);
      run(`UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = 'reset' AND used_at IS NULL`, Date.now(), id);
    });
  }

  // ---------- email tokens (verification, password reset) ----------
  function createEmailToken(userId, purpose, ttlMs) {
    const token = sec.randomToken();
    run(`UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL`, Date.now(), userId, purpose);
    run('INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)',
      sec.sha256(token), userId, purpose, Date.now() + ttlMs);
    return token;
  }
  /** The token's row if it is unused and unexpired, else null. */
  function findEmailToken(token, purpose) {
    if (!token || token.length > 100) return null;
    const row = one('SELECT * FROM email_tokens WHERE token_hash = ? AND purpose = ?', sec.sha256(token), purpose);
    return row && !row.used_at && row.expires_at > Date.now() ? row : null;
  }
  function useEmailToken(token) { run('UPDATE email_tokens SET used_at = ? WHERE token_hash = ?', Date.now(), sec.sha256(token)); }

  // ---------- two-step sign-in ----------
  const secretOf = enc => (enc ? sec.decryptJSON(enc).secret : null);
  function setTotpPending(id, secret) { run('UPDATE users SET totp_pending_enc = ? WHERE id = ?', sec.encryptJSON({ secret }), id); }
  const getTotpPending = u => secretOf(u.totp_pending_enc);
  const getTotpSecret = u => secretOf(u.totp_secret_enc);
  function enableTotp(id, secret, step, recoveryHashes) {
    run(`UPDATE users SET totp_secret_enc = ?, totp_pending_enc = NULL, totp_last_step = ?, recovery_hashes = ? WHERE id = ?`,
      sec.encryptJSON({ secret }), step, JSON.stringify(recoveryHashes), id);
  }
  function disableTotp(id) {
    run(`UPDATE users SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL, recovery_hashes = NULL WHERE id = ?`, id);
  }
  function setTotpLastStep(id, step) { run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, id); }
  function setRecoveryHashes(id, hashes) { run('UPDATE users SET recovery_hashes = ? WHERE id = ?', JSON.stringify(hashes), id); }

  // Password accepted, second step pending: valid 10 minutes, 5 tries.
  function createChallenge(userId, nextPath) {
    const token = sec.randomToken();
    run('DELETE FROM login_challenges WHERE expires_at < ?', Date.now());
    run('INSERT INTO login_challenges (token_hash, user_id, next_path, expires_at) VALUES (?, ?, ?, ?)',
      sec.sha256(token), userId, nextPath, Date.now() + 10 * 60000);
    return token;
  }
  function getChallenge(token) {
    if (!token) return null;
    const c = one('SELECT * FROM login_challenges WHERE token_hash = ?', sec.sha256(token));
    return c && c.expires_at > Date.now() && c.attempts < 5 ? c : null;
  }
  function failChallenge(token) { run('UPDATE login_challenges SET attempts = attempts + 1 WHERE token_hash = ?', sec.sha256(token)); }
  function deleteChallenge(token) { run('DELETE FROM login_challenges WHERE token_hash = ?', sec.sha256(token)); }

  // ---------- dev outbox (used when no SMTP server is configured) ----------
  function recordOutbox({ to, subject, text }) { run('INSERT INTO outbox (to_email, subject, body) VALUES (?, ?, ?)', to, subject, text); }
  const listOutbox = (limit = 50) => all('SELECT * FROM outbox ORDER BY id DESC LIMIT ?', limit);
  const listInbox = (email, limit = 20) => all('SELECT * FROM outbox WHERE to_email = ? ORDER BY id DESC LIMIT ?', String(email).toLowerCase(), limit);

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
    return { ok: true, targetId: target.id };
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
      run(`UPDATE doctor_shares SET revoked_at = datetime('now') WHERE link_id = ? AND revoked_at IS NULL`, link.id);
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

  // ---------- doctor share links ----------
  // A couple can give a doctor a read-only link to their results. One partner creates it, the other
  // must approve it before it works. Approved links last 14 days; unapproved ones lapse after 7.
  const SHARE_PENDING_MS = 7 * 86400000;
  const SHARE_ACTIVE_MS = 14 * 86400000;
  const MAX_SHARES = 5;

  function shareStatus(s) {
    if (s.revoked_at) return 'revoked';
    if (s.expires_at < Date.now()) return 'expired';
    return s.approved_by ? 'active' : 'pending';
  }

  function listDoctorShares(linkId) {
    return all('SELECT * FROM doctor_shares WHERE link_id = ? ORDER BY id DESC', linkId).map(s => ({
      ...s, status: shareStatus(s), token: sec.decryptJSON(s.token_enc).token
    }));
  }

  function createDoctorShare(linkId, userId, label) {
    const live = listDoctorShares(linkId).filter(s => s.status === 'active' || s.status === 'pending');
    if (live.length >= MAX_SHARES) return { error: 'share_limit' };
    const token = sec.randomToken(24);
    const r = run(`INSERT INTO doctor_shares (link_id, created_by, label, token_hash, token_enc, expires_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
      linkId, userId, label, sec.sha256(token), sec.encryptJSON({ token }), Date.now() + SHARE_PENDING_MS);
    return { ok: true, id: Number(r.lastInsertRowid) };
  }

  const getDoctorShare = (linkId, id) => {
    const s = one('SELECT * FROM doctor_shares WHERE id = ? AND link_id = ?', id, linkId);
    return s ? { ...s, status: shareStatus(s) } : null;
  };

  /** Only the partner who did not create the link can approve it. */
  function approveDoctorShare(linkId, id, userId) {
    const s = getDoctorShare(linkId, id);
    if (!s || s.status !== 'pending' || s.created_by === userId) return null;
    run('UPDATE doctor_shares SET approved_by = ?, expires_at = ? WHERE id = ?', userId, Date.now() + SHARE_ACTIVE_MS, id);
    return s;
  }

  function revokeDoctorShare(linkId, id) {
    const s = getDoctorShare(linkId, id);
    if (!s || s.revoked_at) return null;
    run(`UPDATE doctor_shares SET revoked_at = datetime('now') WHERE id = ?`, id);
    return s;
  }

  function revokeAllDoctorShares(linkId) {
    run(`UPDATE doctor_shares SET revoked_at = datetime('now') WHERE link_id = ? AND revoked_at IS NULL`, linkId);
  }

  function findDoctorShare(token) {
    if (!token || token.length > 100) return null;
    const s = one('SELECT * FROM doctor_shares WHERE token_hash = ?', sec.sha256(token));
    return s ? { ...s, status: shareStatus(s) } : null;
  }

  const getLink = id => one('SELECT * FROM links WHERE id = ?', id);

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
    markEmailVerified, setNotifyEmail, setPassword, createEmailToken, findEmailToken, useEmailToken, recordOutbox, listOutbox, listInbox,
    setTotpPending, getTotpPending, getTotpSecret, enableTotp, disableTotp, setTotpLastStep, setRecoveryHashes,
    createChallenge, getChallenge, failChallenge, deleteChallenge,
    createSession, getSession, deleteSession, purgeSessions,
    createReport, listReports, getReport, activeReport, readReportFile, deleteReport,
    createBooking, listBookings, listHospitalBookings, getBooking, setBookingStatus,
    activeLink, incomingRequests, outgoingRequest, requestLink, respondLink, cancelOutgoing, endLink,
    getConsent, setConsent, log, listLog,
    listDoctorShares, createDoctorShare, getDoctorShare, approveDoctorShare, revokeDoctorShare, revokeAllDoctorShares, findDoctorShare, getLink
  };
}

module.exports = { createStore };
