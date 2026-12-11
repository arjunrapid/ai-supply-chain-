'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { harness } = require('./helpers');
const { createApp } = require('../src/app');

const h = harness('entwine-email-');
const { app, store, db, request, post, lastLink, signup, uploadReport, linkAndConsent } = h;
test.after(h.cleanup);

const HEALTH_WORDS = /carrier|positive|negative|cystic|sickle|chlamydia|hiv|syphilis|rh[- ]?(factor|neg|pos)|down syndrome|gene/i;
const mailTo = email => store.listOutbox(500).filter(m => m.to_email === email);

test('partner linking needs a confirmed email; the confirmation link works once', async () => {
  const a = await signup({ verify: false });
  const b = await signup();
  let res = await post(a.agent, '/partner/request', { code: b.user.pair_code }, '/partner');
  assert.equal(res.headers.location, '/partner?e=verify_email');
  assert.match((await a.agent.get('/dashboard')).text, /Confirm your email/);

  const link = lastLink(a.email, /\/verify-email\//);
  res = await a.agent.get(link);
  assert.equal(res.headers.location, '/dashboard?m=email_verified');
  assert.ok(store.getUser(a.user.id).email_verified_at);

  res = await post(a.agent, '/partner/request', { code: b.user.pair_code }, '/partner');
  assert.equal(res.headers.location, '/partner?m=requested');

  // Second use of the same link is refused (but harmless for a confirmed, signed-in user).
  assert.equal((await request(app).get(link)).status, 400);
});

test('resend sends a fresh confirmation link and the old one stops working', async () => {
  const a = await signup({ verify: false });
  const first = lastLink(a.email, /\/verify-email\//);
  await post(a.agent, '/verify-email/resend', {}, '/dashboard');
  const second = lastLink(a.email, /\/verify-email\//);
  assert.notEqual(first, second);
  assert.equal((await request(app).get(first)).status, 400);
  assert.equal((await request(app).get(second)).status, 302);
});

test('forgot password: same answer for unknown emails, reset works once and signs out everywhere', async () => {
  const m = await signup();
  const anon = request.agent(app);

  const before = store.listOutbox(500).length;
  let res = await post(anon, '/forgot', { email: 'nobody@example.test' });
  assert.equal(res.headers.location, '/forgot?m=reset_sent');
  assert.equal(store.listOutbox(500).length, before, 'no email for an unknown address');

  res = await post(anon, '/forgot', { email: m.email.toUpperCase() });
  assert.equal(res.headers.location, '/forgot?m=reset_sent');
  const link = lastLink(m.email, /\/reset\//);
  assert.ok(link);

  assert.equal((await anon.get(link)).status, 200);
  res = await post(anon, link, { password: 'brand new password 1', confirm: 'different password 1' });
  assert.equal(res.status, 400);
  assert.match(res.text, /don&#39;t match/);

  res = await post(anon, link, { password: 'brand new password 1', confirm: 'brand new password 1' });
  assert.equal(res.headers.location, '/login?m=password_reset');

  // The member's existing session was signed out; old password fails, new one works.
  assert.equal((await m.agent.get('/dashboard')).status, 302);
  const fresh = request.agent(app);
  assert.equal((await post(fresh, '/login', { email: m.email, password: 'correct horse battery' })).status, 401);
  assert.equal((await post(fresh, '/login', { email: m.email, password: 'brand new password 1' })).status, 302);

  assert.equal((await anon.get(link)).status, 400, 'reset links work once');
  assert.ok(mailTo(m.email).some(e => /password was changed/.test(e.subject)), 'security alert sent');
});

test('expired reset links are refused', async () => {
  const m = await signup();
  await post(request.agent(app), '/forgot', { email: m.email });
  const link = lastLink(m.email, /\/reset\//);
  db.prepare("UPDATE email_tokens SET expires_at = 0 WHERE purpose = 'reset' AND user_id = ?").run(m.user.id);
  assert.equal((await request(app).get(link)).status, 400);
});

test('notifications go out at each step and never contain health details', async () => {
  const a = await signup({ alias: 'Notify A' });
  const b = await signup({ alias: 'Notify B', sex: 'male' });
  await uploadReport(a.agent, { testDate: '2026-11-01', carrier_cf: 'carrier', sti_chlamydia: 'positive', rh: 'negative' });
  await uploadReport(b.agent, { testDate: '2026-11-01', carrier_cf: 'carrier', rh: 'positive' });

  await linkAndConsent(a, b, { share_genetics: 'on', share_sti: 'on', share_full: 'on' }, { share_genetics: 'on' });
  const subjectsA = mailTo(a.email).map(m => m.subject);
  const subjectsB = mailTo(b.email).map(m => m.subject);
  assert.ok(subjectsB.some(s => /new partner request/.test(s)));
  assert.ok(subjectsA.some(s => /request was accepted/.test(s)));
  assert.ok(subjectsB.some(s => /partner gave consent/.test(s)));
  assert.ok(subjectsA.some(s => /results are ready/.test(s)));
  assert.ok(subjectsB.some(s => /results are ready/.test(s)));

  await post(a.agent, '/consent', {}, '/partner');
  assert.ok(mailTo(b.email).some(m => /Sharing has changed/.test(m.subject)));
  await post(b.agent, '/partner/end', {}, '/partner');
  assert.ok(mailTo(a.email).some(m => /link has ended/.test(m.subject)));

  for (const m of [...mailTo(a.email), ...mailTo(b.email)]) {
    assert.doesNotMatch(m.subject + ' ' + m.body, HEALTH_WORDS, `email "${m.subject}" mentions health details`);
  }
});

test('members can turn off update emails (security emails still arrive)', async () => {
  const a = await signup();
  const b = await signup();
  await post(b.agent, '/account/notifications', {}, '/account');
  assert.equal(store.getUser(b.user.id).notify_email, 0);
  const count = mailTo(b.email).length;
  await post(a.agent, '/partner/request', { code: b.user.pair_code }, '/partner');
  assert.equal(mailTo(b.email).length, count, 'no update email');
  await post(request.agent(app), '/forgot', { email: b.email });
  assert.equal(mailTo(b.email).length, count + 1, 'reset email still sent');
});

test('lab confirmation and released results notify the member', async () => {
  const m = await signup();
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  await post(m.agent, '/bookings', { hospital_id: 'maimo', package_id: 'sti', preferred_date: future }, '/hospitals');
  const booking = store.listBookings(m.user.id)[0];
  store.createUser({ email: 'lab.maimo@example.test', password: 'lab password 1', alias: 'Maimo lab', role: 'staff', hospitalId: 'maimo' });
  const lab = request.agent(app);
  await post(lab, '/login', { email: 'lab.maimo@example.test', password: 'lab password 1' });
  await post(lab, `/staff/bookings/${booking.id}/status`, { action: 'confirm' }, '/staff');
  assert.ok(mailTo(m.email).some(e => /booking was confirmed/.test(e.subject)));
  const csrf = await h.csrfFrom(lab, `/staff/bookings/${booking.id}/results`);
  await lab.post(`/staff/bookings/${booking.id}/results`).field('_csrf', csrf).field('testDate', '2026-12-01').field('sti_hiv', 'negative');
  assert.ok(mailTo(m.email).some(e => /lab results have arrived/.test(e.subject)));
});

test('dev outbox is available only without an email server; production requires a base URL', async () => {
  assert.equal((await request(app).get('/dev/outbox')).status, 200);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entwine-smtp-'));
  const saved = { env: process.env.NODE_ENV, base: process.env.ENTWINE_BASE_URL };
  try {
    const withSmtp = createApp({ dataDir: dir, smtpUrl: 'smtp://127.0.0.1:2525' });
    assert.equal((await request(withSmtp.app).get('/dev/outbox')).status, 404);
    process.env.NODE_ENV = 'production';
    delete process.env.ENTWINE_BASE_URL;
    assert.throws(() => createApp({ dataDir: dir, smtpUrl: 'smtp://127.0.0.1:2525' }), /ENTWINE_BASE_URL/);
  } finally {
    if (saved.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved.env;
    if (saved.base !== undefined) process.env.ENTWINE_BASE_URL = saved.base;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
