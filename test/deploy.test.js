'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { harness } = require('./helpers');
const admin = require('../src/admin');
const { createApp } = require('../src/app');

test('health check answers for load balancers', async () => {
  const h = harness();
  const res = await request(h.app).get('/healthz');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  h.cleanup();
});

test('admin command creates a working lab login, and refuses bad input', async () => {
  const h = harness();
  const out = admin.run(['add-staff', 'nyu', 'Lab.Lead@Hospital.example'], h.store);
  assert.equal(out.code, 0, out.lines.join('\n'));
  const password = out.lines.find(l => l.includes('Password:')).split('Password:')[1].trim();
  assert.ok(password.length >= 16);

  const agent = request.agent(h.app);
  const res = await h.post(agent, '/login', { email: 'lab.lead@hospital.example', password }, '/login');
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/staff');
  const portal = await agent.get('/staff');
  assert.equal(portal.status, 200);
  assert.match(portal.text, /NYU Langone/);

  assert.equal(admin.run(['add-staff', 'nyu', 'lab.lead@hospital.example'], h.store).code, 1, 'duplicate email');
  assert.equal(admin.run(['add-staff', 'nowhere', 'x@hospital.example'], h.store).code, 1, 'unknown hospital');
  assert.equal(admin.run(['add-staff', 'nyu', 'not-an-email'], h.store).code, 1, 'bad email');
  assert.match(admin.run(['list-staff'], h.store).lines.join('\n'), /nyu\s+lab\.lead@hospital\.example/);
  assert.match(admin.run(['hospitals'], h.store).lines.join('\n'), /sinai\s+Mount Sinai/);

  // A member account can't be removed through the staff command.
  const member = await h.signup();
  assert.equal(admin.run(['remove-staff', member.email], h.store).code, 1);
  assert.equal(admin.run(['remove-staff', 'lab.lead@hospital.example'], h.store).code, 0);
  assert.equal(h.store.getUserByEmail('lab.lead@hospital.example'), undefined);
  assert.ok(h.store.getUserByEmail(member.email));
  h.cleanup();
});

test('production: demo accounts off by default, dev outbox hidden, base URL required', async () => {
  const saved = { ...process.env };
  const warn = console.warn;
  console.warn = () => {};
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entwine-prod-'));
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.ENTWINE_SEED;
    delete process.env.ENTWINE_BASE_URL;
    assert.throws(() => createApp({ dataDir, smtpUrl: '' }), /ENTWINE_BASE_URL/);

    process.env.ENTWINE_BASE_URL = 'https://entwine.example';
    const { app, demo } = createApp({ dataDir, smtpUrl: '' });
    assert.equal(demo, false);
    assert.equal((await request(app).get('/dev/outbox')).status, 404);
    assert.doesNotMatch((await request(app).get('/login')).text, /entwine-demo/);

    process.env.ENTWINE_SEED = 'on';
    assert.equal(createApp({ dataDir, smtpUrl: '' }).demo, true);
  } finally {
    process.env = saved;
    console.warn = warn;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
