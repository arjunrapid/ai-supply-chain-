'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/app');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entwine-test-'));
const { app, store, db } = createApp({ dataDir });
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

async function csrfFrom(agent, url) {
  const res = await agent.get(url);
  const m = res.text.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(m, `no CSRF token on ${url} (status ${res.status})`);
  return m[1];
}

async function post(agent, url, form, from = url) {
  const _csrf = await csrfFrom(agent, from);
  return agent.post(url).type('form').send({ _csrf, ...form });
}

let n = 0;
async function signup(over = {}) {
  const agent = request.agent(app);
  const email = `user${++n}@example.test`;
  const res = await post(agent, '/signup', {
    email, password: 'correct horse battery', alias: over.alias || `Alias ${n}`,
    sex: over.sex || 'female', dob: over.dob || '1994-03-10', borough: 'Brooklyn', pledge: 'on', terms: 'on'
  });
  assert.equal(res.status, 302, res.text.slice(0, 500));
  assert.equal(res.headers.location, '/dashboard?m=welcome');
  return { agent, email, user: store.getUserByEmail(email) };
}

async function uploadReport(agent, fields, withFile = true) {
  const _csrf = await csrfFrom(agent, '/reports/new');
  let req = agent.post('/reports').field('_csrf', _csrf);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  if (withFile) req = req.attach('file', PDF, { filename: 'my-report.pdf', contentType: 'application/pdf' });
  return req;
}

test('public pages render', async () => {
  for (const url of ['/', '/hospitals', '/hospitals?borough=Bronx', '/privacy', '/login', '/signup']) {
    const res = await request(app).get(url);
    assert.equal(res.status, 200, url);
  }
  const res = await request(app).get('/');
  assert.match(res.text, /Entwine/);
  assert.match(res.headers['content-security-policy'], /default-src 'self'/);
});

test('signup validates age and required consents', async () => {
  const agent = request.agent(app);
  const res = await post(agent, '/signup', {
    email: 'kid@example.test', password: 'correct horse battery', alias: 'Kid', sex: 'male',
    dob: '2015-01-01', borough: 'Queens'
  });
  assert.equal(res.status, 400);
  assert.match(res.text, /18 and over/);
  assert.match(res.text, /serious relationship/);
  assert.equal(store.getUserByEmail('kid@example.test'), undefined);
});

test('POST without a CSRF token is rejected', async () => {
  const { agent } = await signup();
  const res = await agent.post('/partner/code').type('form').send({});
  assert.equal(res.status, 403);
});

test('login works and wrong password fails', async () => {
  const { email } = await signup();
  const agent = request.agent(app);
  const bad = await post(agent, '/login', { email, password: 'nope nope nope' });
  assert.equal(bad.status, 401);
  const good = await post(agent, '/login', { email, password: 'correct horse battery' });
  assert.equal(good.status, 302);
  assert.equal((await agent.get('/dashboard')).status, 200);
});

test('member pages require sign-in', async () => {
  const res = await request(app).get('/results');
  assert.equal(res.status, 302);
  assert.match(res.headers.location, /^\/login\?next=/);
});

test('full couple flow: upload, link, double consent, results, sharing levels, revoke', async () => {
  const ava = await signup({ alias: 'Ava Test', sex: 'female', dob: '1990-01-15' });
  const ben = await signup({ alias: 'Ben Test', sex: 'male' });

  // Both upload reports; Ava attaches a PDF.
  let res = await uploadReport(ava.agent, { testDate: '2026-11-01', carrier_cf: 'carrier', rh: 'negative', sti_hiv: 'negative', sti_chlamydia: 'negative' });
  assert.equal(res.status, 302, res.text.slice(0, 400));
  res = await uploadReport(ben.agent, { testDate: '2026-11-03', carrier_cf: 'carrier', rh: 'positive', sti_chlamydia: 'positive' }, false);
  assert.equal(res.status, 302);

  // Encrypted at rest: no plaintext results in the DB or on disk.
  const row = db.prepare('SELECT data_enc, file_path FROM reports WHERE user_id = ?').get(ava.user.id);
  assert.ok(row.data_enc.startsWith('v1:'));
  assert.doesNotMatch(row.data_enc, /carrier/);
  const onDisk = fs.readFileSync(path.join(dataDir, 'uploads', row.file_path));
  assert.ok(!onDisk.includes(Buffer.from('%PDF')));

  // Ava requests Ben with his pair code; Ben accepts.
  res = await post(ava.agent, '/partner/request', { code: ben.user.pair_code.toLowerCase() }, '/partner');
  assert.equal(res.headers.location, '/partner?m=requested');
  const linkId = store.incomingRequests(ben.user.id)[0].id;
  res = await post(ben.agent, '/partner/respond', { link_id: linkId, action: 'accept' }, '/partner');
  assert.equal(res.headers.location, '/partner?m=accepted');

  // Linked but nobody consented: results are sealed, and nothing of Ben's leaks.
  res = await ava.agent.get('/results');
  assert.equal(res.status, 200);
  assert.match(res.text, /Waiting for two yeses/);
  assert.doesNotMatch(res.text, /Cystic fibrosis/);

  // Only Ava consents: still sealed.
  await post(ava.agent, '/consent', { share_genetics: 'on', share_sti: 'on', share_full: 'on' }, '/partner');
  assert.match((await ava.agent.get('/results')).text, /Waiting for two yeses/);

  // Ben consents to genetics only (no STI, no full report).
  await post(ben.agent, '/consent', { share_genetics: 'on' }, '/partner');
  res = await ava.agent.get('/results');
  assert.match(res.text, /Cystic fibrosis \(CFTR\)/);
  assert.match(res.text, /25% chance the child is affected/);
  assert.match(res.text, /Rh factor difference/);
  assert.doesNotMatch(res.text, /Chlamydia — Ben Test/, 'Ben did not share STI results');
  assert.match(res.text, /Ben Test chose not to share STI results/);

  // Ava cannot open Ben's full report; Ben can open Ava's (she shared it), including the file.
  assert.equal((await ava.agent.get('/results/partner-report')).status, 403);
  res = await ben.agent.get('/results/partner-report');
  assert.equal(res.status, 200);
  assert.match(res.text, /Shared with you by Ava Test/);
  res = await ben.agent.get('/results/partner-file');
  assert.equal(res.status, 200);
  assert.ok(res.body.includes(Buffer.from('%PDF')));
  assert.match(res.headers['content-security-policy'], /sandbox/);

  // Ava's access log shows Ben's views.
  res = await ava.agent.get('/account');
  assert.match(res.text, /Ben Test<\/strong> viewed your full report/);

  // Ben now shares STI: the chlamydia finding appears for both.
  await post(ben.agent, '/consent', { share_genetics: 'on', share_sti: 'on' }, '/partner');
  assert.match((await ava.agent.get('/results')).text, /Chlamydia — Ben Test/);

  // Ava withdraws consent: everything seals again for both.
  await post(ava.agent, '/consent', {}, '/partner');
  assert.match((await ben.agent.get('/results')).text, /Waiting for two yeses/);
  assert.equal((await ben.agent.get('/results/partner-report')).status, 403);

  // Ending the link removes it entirely.
  await post(ben.agent, '/partner/end', {}, '/partner');
  assert.equal(store.activeLink(ava.user.id), null);
  assert.equal((await ava.agent.get('/results')).headers.location, '/partner');
});

test('a member cannot read someone else\'s report', async () => {
  const a = await signup();
  const b = await signup();
  await uploadReport(a.agent, { testDate: '2026-10-10', carrier_sma: 'carrier' }, true);
  const rep = store.listReports(a.user.id)[0];
  assert.equal((await b.agent.get(`/reports/${rep.id}`)).status, 404);
  assert.equal((await b.agent.get(`/reports/${rep.id}/file`)).status, 404);
  assert.equal((await a.agent.get(`/reports/${rep.id}`)).status, 200);
});

test('pair codes: own code rejected, unknown code rejected, one partner at a time', async () => {
  const a = await signup();
  const b = await signup();
  const c = await signup();
  assert.match((await post(a.agent, '/partner/request', { code: a.user.pair_code }, '/partner')).headers.location, /e=own_code/);
  assert.match((await post(a.agent, '/partner/request', { code: 'ZZZZ-ZZZZ' }, '/partner')).headers.location, /e=code_not_found/);

  await post(a.agent, '/partner/request', { code: b.user.pair_code }, '/partner');
  await post(c.agent, '/partner/request', { code: b.user.pair_code }, '/partner');
  const fromA = store.incomingRequests(b.user.id).find(l => l.requester_id === a.user.id);
  await post(b.agent, '/partner/respond', { link_id: fromA.id, action: 'accept' }, '/partner');
  // C's pending request was closed, and C can't see that B is linked.
  assert.equal(store.outgoingRequest(c.user.id), null);
  assert.match((await post(c.agent, '/partner/request', { code: b.user.pair_code }, '/partner')).headers.location, /e=code_not_found/);
});

test('hospital flow: book, lab confirms and releases verified results', async () => {
  const m = await signup({ alias: 'Booker' });
  const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  let res = await post(m.agent, '/bookings', { hospital_id: 'nyu', package_id: 'bundle', preferred_date: future }, '/hospitals');
  assert.equal(res.headers.location, '/bookings?m=booked');
  const booking = store.listBookings(m.user.id)[0];

  // Can't book a service a location doesn't offer.
  res = await post(m.agent, '/bookings', { hospital_id: 'doh-chelsea', package_id: 'carrier', preferred_date: future }, '/hospitals');
  assert.equal(res.status, 400);

  store.createUser({ email: 'lab.nyu@example.test', password: 'lab password 1', alias: 'NYU lab', role: 'staff', hospitalId: 'nyu' });
  store.createUser({ email: 'lab.sinai@example.test', password: 'lab password 1', alias: 'Sinai lab', role: 'staff', hospitalId: 'sinai' });
  const nyu = request.agent(app);
  res = await post(nyu, '/login', { email: 'lab.nyu@example.test', password: 'lab password 1' });
  assert.equal(res.headers.location, '/staff');
  res = await nyu.get('/staff');
  assert.match(res.text, new RegExp(booking.code));
  assert.doesNotMatch(res.text, new RegExp(m.email), 'labs never see the member email');

  // Another hospital's staff can't touch this booking; members can't reach the portal.
  const sinai = request.agent(app);
  await post(sinai, '/login', { email: 'lab.sinai@example.test', password: 'lab password 1' });
  assert.equal((await sinai.get(`/staff/bookings/${booking.id}/results`)).status, 404);
  assert.equal((await m.agent.get('/staff')).headers.location, '/dashboard');

  await post(nyu, `/staff/bookings/${booking.id}/status`, { action: 'collect' }, '/staff');
  assert.equal(store.getBooking(booking.id).status, 'collected');

  const _csrf = await csrfFrom(nyu, `/staff/bookings/${booking.id}/results`);
  res = await nyu.post(`/staff/bookings/${booking.id}/results`)
    .field('_csrf', _csrf).field('testDate', '2026-12-01').field('carrier_tay', 'carrier').field('rh', 'positive').field('sti_hiv', 'negative');
  assert.equal(res.headers.location, '/staff?m=results_sent');

  const active = store.activeReport(m.user.id);
  assert.equal(active.verified, 1);
  assert.equal(active.data.carrier.tay, 'carrier');
  assert.equal(store.getBooking(booking.id).status, 'resulted');
  res = await m.agent.get('/reports');
  assert.match(res.text, /Lab-verified/);
  assert.match((await m.agent.get('/account')).text, /delivered verified results/);
});

test('upload rejects files whose content is not really a PDF/image', async () => {
  const m = await signup();
  const _csrf = await csrfFrom(m.agent, '/reports/new');
  const res = await m.agent.post('/reports').field('_csrf', _csrf).field('carrier_cf', 'negative')
    .attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'x.pdf', contentType: 'application/pdf' });
  assert.equal(res.status, 400);
  assert.match(res.text, /must be a PDF, PNG or JPEG/);
});

test('deleting an account removes the user, reports and files', async () => {
  const m = await signup();
  await uploadReport(m.agent, { testDate: '2026-10-10', carrier_cf: 'negative' }, true);
  const file = db.prepare('SELECT file_path FROM reports WHERE user_id = ?').get(m.user.id).file_path;
  const bad = await post(m.agent, '/account/delete', { confirm: 'DELETE', password: 'wrong' }, '/account');
  assert.equal(bad.status, 400);
  const ok = await post(m.agent, '/account/delete', { confirm: 'DELETE', password: 'correct horse battery' }, '/account');
  assert.equal(ok.status, 302);
  assert.equal(store.getUser(m.user.id), undefined);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reports WHERE user_id = ?').get(m.user.id).n, 0);
  assert.equal(fs.existsSync(path.join(dataDir, 'uploads', file)), false);
  assert.equal((await m.agent.get('/dashboard')).status, 302);
});

test('demo seed builds a linked, consented couple with a high-priority finding', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entwine-seed-'));
  try {
    const { app: app2, store: s2 } = createApp({ dataDir: dir });
    assert.equal(require('../src/seed').seedIfEmpty(s2), true);
    const agent = request.agent(app2);
    await post(agent, '/login', { email: 'maya@entwine.test', password: 'entwine-demo' });
    const res = await agent.get('/results');
    assert.match(res.text, /Talk to a specialist together/);
    assert.match(res.text, /Cystic fibrosis \(CFTR\)/);
    assert.match(res.text, /hasn&#39;t been screened for GJB2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
