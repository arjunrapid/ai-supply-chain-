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

test('email links use the address the platform assigns, never the request', () => {
  const { platformBaseUrl } = require('../src/app');
  assert.equal(platformBaseUrl({ ENTWINE_BASE_URL: 'https://entwine.example' }), 'https://entwine.example');
  assert.equal(platformBaseUrl({ VERCEL: '1', VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'entwine-nyc.vercel.app', VERCEL_URL: 'x-123.vercel.app' }), 'https://entwine-nyc.vercel.app');
  assert.equal(platformBaseUrl({ VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: 'x-123.vercel.app' }), 'https://x-123.vercel.app');
  assert.equal(platformBaseUrl({ RENDER_EXTERNAL_URL: 'https://entwine.onrender.com' }), 'https://entwine.onrender.com');
  assert.equal(platformBaseUrl({}), '');
});

test('on Vercel: preview notice, demo accounts, and each member sees only their own emails', async () => {
  const saved = { ...process.env };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entwine-vercel-'));
  try {
    for (const k of ['ENTWINE_BASE_URL', 'ENTWINE_SEED', 'ENTWINE_PREVIEW', 'ENTWINE_DATA_KEY']) delete process.env[k];
    Object.assign(process.env, { NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'entwine-nyc.vercel.app' });
    const { app, store, demo, preview } = createApp({ dataDir, smtpUrl: '' });
    assert.equal(preview, true);
    assert.equal(demo, true);
    assert.match((await request(app).get('/')).text, /Preview site/);
    assert.equal((await request(app).get('/dev/outbox')).status, 404, 'no shared outbox');
    assert.equal((await request(app).get('/preview/inbox')).status, 302, 'inbox needs sign-in');

    // Production cookies are Secure, which a test client won't send over plain HTTP; carry them by hand.
    function browser() {
      const jar = {};
      const keep = res => { for (const c of res.headers['set-cookie'] || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); } return res; };
      const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      return {
        get: url => request(app).get(url).set('Cookie', cookie()).then(keep),
        post: (url, form) => request(app).post(url).set('Cookie', cookie()).type('form').send(form).then(keep)
      };
    }
    async function signup(email) {
      const b = browser();
      const page = await b.get('/signup');
      const _csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
      const res = await b.post('/signup', { _csrf, email, password: 'correct horse battery', alias: email.split('@')[0],
        sex: 'female', dob: '1994-03-10', borough: 'Brooklyn', pledge: 'on', terms: 'on' });
      assert.equal(res.status, 302);
      return b;
    }
    const ana = await signup('ana@example.test');
    const ben = await signup('ben@example.test');

    const inbox = await ana.get('/preview/inbox');
    assert.equal(inbox.status, 200);
    assert.match(inbox.text, /https:\/\/entwine-nyc\.vercel\.app\/verify-email\//, 'links point at the Vercel address');
    assert.doesNotMatch(inbox.text, /ben@example\.test/, "Ben's email isn't shown to Ana");
    const link = inbox.text.match(/https:\/\/entwine-nyc\.vercel\.app(\/verify-email\/[^"<\s]+)/)[1];
    await ana.get(link);
    assert.ok(store.getUserByEmail('ana@example.test').email_verified_at, 'Ana can confirm her email from her inbox');
    const benInbox = (await ben.get('/preview/inbox')).text;
    assert.equal(benInbox.match(/<article/g).length, 1, 'Ben sees only his own email');
    assert.ok(!benInbox.includes(link), "Ana's link isn't in Ben's inbox");
  } finally {
    process.env = saved;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
