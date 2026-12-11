'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers');
const totp = require('../src/totp');

const h = harness('entwine-2fa-');
const { app, store, request, post, lastLink, signup } = h;
test.after(h.cleanup);

const PASSWORD = 'correct horse battery';

/** Turn on two-step sign-in through the pages; returns the secret and recovery codes. */
async function enable(agent) {
  let res = await post(agent, '/security/2fa/start', {}, '/security');
  assert.equal(res.headers.location, '/security/2fa/setup');
  res = await agent.get('/security/2fa/setup');
  assert.match(res.text, /data:image\/png;base64,/, 'QR code shown');
  const secret = res.text.match(/class="code secret-key">([A-Z2-7 ]+)</)[1].replace(/ /g, '');

  res = await post(agent, '/security/2fa/enable', { code: '000000' }, '/security/2fa/setup');
  assert.equal(res.status, 400);
  res = await post(agent, '/security/2fa/enable', { code: totp.codeAt(secret, Date.now()) }, '/security/2fa/setup');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const codes = [...res.text.matchAll(/<li class="code">([A-Z0-9-]+)<\/li>/g)].map(m => m[1]);
  assert.equal(codes.length, 8);
  return { secret, codes };
}

async function passwordStep(email, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await post(agent, '/login', { email, password });
  return { agent, res };
}

test('turning it on stores the secret encrypted and makes sign-in ask for a code', async () => {
  const m = await signup();
  assert.match((await m.agent.get('/security')).text, /badge-muted">Off/);
  const { secret } = await enable(m.agent);

  const row = store.getUser(m.user.id);
  assert.ok(row.totp_secret_enc.startsWith('v1:'));
  assert.ok(!row.totp_secret_enc.includes(secret));
  assert.ok(store.listOutbox(500).some(e => e.to_email === m.email && /two-step sign-in is on/.test(e.subject)));

  const { agent, res } = await passwordStep(m.email);
  assert.equal(res.headers.location, '/login/verify');
  assert.equal((await agent.get('/dashboard')).status, 302, 'no session before the second step');

  let v = await post(agent, '/login/verify', { code: '123456' });
  assert.equal(v.status, 401);
  const next = totp.codeAt(secret, Date.now() + 30000);
  v = await post(agent, '/login/verify', { code: next });
  assert.equal(v.headers.location, '/dashboard');
  assert.equal((await agent.get('/dashboard')).status, 200);

  // The same code can't be used twice.
  const again = await passwordStep(m.email);
  assert.equal((await post(again.agent, '/login/verify', { code: next })).status, 401);
});

test('recovery codes work once and send a security alert', async () => {
  const m = await signup();
  const { codes } = await enable(m.agent);
  let s = await passwordStep(m.email);
  let v = await post(s.agent, '/login/verify', { code: codes[0].toLowerCase() });
  assert.equal(v.headers.location, '/dashboard');
  assert.ok(store.listOutbox(500).some(e => e.to_email === m.email && /recovery code was used/.test(e.subject)));
  assert.match((await s.agent.get('/security')).text, /Recovery codes left: <strong>7<\/strong>/);

  s = await passwordStep(m.email);
  v = await post(s.agent, '/login/verify', { code: codes[0] });
  assert.equal(v.status, 401);
});

test('five wrong codes end the attempt', async () => {
  const m = await signup();
  await enable(m.agent);
  const s = await passwordStep(m.email);
  for (let i = 0; i < 4; i++) assert.equal((await post(s.agent, '/login/verify', { code: '000000' })).status, 401);
  const last = await post(s.agent, '/login/verify', { code: '000000' });
  assert.match(last.text, /Too many wrong codes/);
  assert.equal((await s.agent.get('/login/verify')).headers.location, '/login');
});

test('a password reset does not bypass two-step sign-in', async () => {
  const m = await signup();
  await enable(m.agent);
  await post(request.agent(app), '/forgot', { email: m.email });
  const link = lastLink(m.email, /\/reset\//);
  const anon = request.agent(app);
  await post(anon, link, { password: 'another good password', confirm: 'another good password' });
  const s = await passwordStep(m.email, 'another good password');
  assert.equal(s.res.headers.location, '/login/verify');
});

test('turning it off needs the password and a code', async () => {
  const m = await signup();
  const { codes } = await enable(m.agent);
  let res = await post(m.agent, '/security/2fa/disable', { password: 'wrong password', code: codes[1] }, '/security');
  assert.equal(res.status, 400);
  res = await post(m.agent, '/security/2fa/disable', { password: PASSWORD, code: '000000' }, '/security');
  assert.equal(res.status, 400);
  res = await post(m.agent, '/security/2fa/disable', { password: PASSWORD, code: codes[2] }, '/security');
  assert.equal(res.headers.location, '/security?m=twofa_off');
  assert.equal(store.getUser(m.user.id).totp_secret_enc, null);
  const s = await passwordStep(m.email);
  assert.equal(s.res.headers.location, '/dashboard');
});

test('lab staff can protect their accounts too', async () => {
  store.createUser({ email: 'lab.monte@example.test', password: 'lab password 1', alias: 'Monte lab', role: 'staff', hospitalId: 'monte' });
  const { agent } = await passwordStep('lab.monte@example.test', 'lab password 1');
  assert.equal((await agent.get('/security')).status, 200);
  const { secret } = await enable(agent);
  const s = await passwordStep('lab.monte@example.test', 'lab password 1');
  const v = await post(s.agent, '/login/verify', { code: totp.codeAt(secret, Date.now() + 30000) });
  assert.equal(v.headers.location, '/staff');
});
