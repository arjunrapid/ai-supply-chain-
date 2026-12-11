'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/app');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

/** A fresh app with its own temporary data folder, plus helpers that drive it like a browser. */
function harness(prefix = 'entwine-test-') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const { app, store, db } = createApp({ dataDir, smtpUrl: '' });
  let n = 0;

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

  /** Path of the newest link in an email to `email` whose URL matches `pattern`. */
  function lastLink(email, pattern) {
    for (const m of store.listOutbox(500)) {
      if (m.to_email !== email) continue;
      const url = (m.body.match(/https?:\/\/\S+/g) || []).find(u => pattern.test(u));
      if (url) return new URL(url).pathname;
    }
    return null;
  }

  async function signup(over = {}) {
    const agent = request.agent(app);
    const email = over.email || `user${++n}-${Date.now()}@example.test`;
    const res = await post(agent, '/signup', {
      email, password: 'correct horse battery', alias: over.alias || `Alias ${n}`,
      sex: over.sex || 'female', dob: over.dob || '1994-03-10', borough: 'Brooklyn', pledge: 'on', terms: 'on'
    });
    assert.equal(res.status, 302, res.text.slice(0, 500));
    assert.equal(res.headers.location, '/dashboard?m=welcome');
    if (over.verify !== false) {
      const link = lastLink(email, /\/verify-email\//);
      assert.ok(link, 'verification email was sent');
      await agent.get(link);
    }
    return { agent, email, user: store.getUserByEmail(email) };
  }

  async function uploadReport(agent, fields, withFile = true) {
    const _csrf = await csrfFrom(agent, '/reports/new');
    let req = agent.post('/reports').field('_csrf', _csrf);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    if (withFile) req = req.attach('file', PDF, { filename: 'my-report.pdf', contentType: 'application/pdf' });
    return req;
  }

  /** Link two signed-up members and have both consent with the given levels. */
  async function linkAndConsent(a, b, aConsent = { share_genetics: 'on' }, bConsent = { share_genetics: 'on' }) {
    await post(a.agent, '/partner/request', { code: b.user.pair_code }, '/partner');
    const link = store.incomingRequests(b.user.id).find(l => l.requester_id === a.user.id);
    await post(b.agent, '/partner/respond', { link_id: link.id, action: 'accept' }, '/partner');
    if (aConsent) await post(a.agent, '/consent', aConsent, '/partner');
    if (bConsent) await post(b.agent, '/consent', bConsent, '/partner');
    return store.activeLink(a.user.id);
  }

  const cleanup = () => fs.rmSync(dataDir, { recursive: true, force: true });
  return { app, store, db, dataDir, request, PDF, csrfFrom, post, lastLink, signup, uploadReport, linkAndConsent, cleanup };
}

module.exports = { harness };
