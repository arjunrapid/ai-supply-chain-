'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers');

const h = harness('entwine-doctor-');
const { app, store, db, request, post, signup, uploadReport, linkAndConsent } = h;
test.after(h.cleanup);

const doctorPath = (linkId, id) => `/doctor/${store.listDoctorShares(linkId).find(s => s.id === id).token}`;

async function couple(aConsent, bConsent) {
  const a = await signup({ alias: 'Doc A', sex: 'female' });
  const b = await signup({ alias: 'Doc B', sex: 'male' });
  await uploadReport(a.agent, { testDate: '2026-11-01', carrier_cf: 'carrier', rh: 'negative', sti_hiv: 'negative' });
  await uploadReport(b.agent, { testDate: '2026-11-01', carrier_cf: 'carrier', rh: 'positive', sti_chlamydia: 'positive' }, false);
  const link = await linkAndConsent(a, b, aConsent, bConsent);
  return { a, b, link };
}

test('a doctor link works only after the other partner approves it', async () => {
  const { a, b, link } = await couple({ share_genetics: 'on', share_sti: 'on', share_full: 'on' }, { share_genetics: 'on' });

  let res = await post(a.agent, '/results/doctor-links', { label: 'Dr. Lee, genetics' }, '/results');
  assert.equal(res.headers.location, '/results?m=share_created#doctor');
  const share = store.listDoctorShares(link.id)[0];
  assert.equal(share.status, 'pending');
  const url = doctorPath(link.id, share.id);

  assert.equal((await request(app).get(url)).status, 410, 'pending links do not work');
  await post(a.agent, `/results/doctor-links/${share.id}/approve`, {}, '/results');
  assert.equal(store.getDoctorShare(link.id, share.id).status, 'pending', 'the creator cannot approve their own link');

  assert.match((await b.agent.get('/results')).text, /Needs your approval/);
  await post(b.agent, `/results/doctor-links/${share.id}/approve`, {}, '/results');
  assert.equal(store.getDoctorShare(link.id, share.id).status, 'active');

  res = await request(app).get(url);
  assert.equal(res.status, 200);
  assert.match(res.text, /Cystic fibrosis \(CFTR\)/);
  assert.match(res.text, /Shared with Dr\. Lee, genetics/);
  assert.doesNotMatch(res.text, /Chlamydia — Doc B|positive for Chlamydia/, 'B did not share STI results, so the doctor does not see them');
  assert.doesNotMatch(res.text, /partner-report|partner-file|\/reports\//, 'no access to full reports or files');
  assert.match(res.headers['x-robots-tag'], /noindex/);
  assert.match(res.headers['cache-control'], /no-store/);

  for (const who of [a, b]) {
    assert.match((await who.agent.get('/account')).text, /Doctor link &#34;Dr\. Lee, genetics&#34;<\/strong> viewed your couple results/);
  }
});

test('either partner can turn a doctor link off', async () => {
  const { a, b, link } = await couple();
  await post(b.agent, '/results/doctor-links', { label: 'Clinic' }, '/results');
  const share = store.listDoctorShares(link.id)[0];
  await post(a.agent, `/results/doctor-links/${share.id}/approve`, {}, '/results');
  const url = doctorPath(link.id, share.id);
  assert.equal((await request(app).get(url)).status, 200);
  await post(a.agent, `/results/doctor-links/${share.id}/revoke`, {}, '/results');
  assert.equal((await request(app).get(url)).status, 410);
});

test('withdrawing consent or ending the link turns doctor links off for good', async () => {
  const { a, b, link } = await couple();
  await post(a.agent, '/results/doctor-links', { label: 'OB' }, '/results');
  const share = store.listDoctorShares(link.id)[0];
  await post(b.agent, `/results/doctor-links/${share.id}/approve`, {}, '/results');
  const url = doctorPath(link.id, share.id);

  await post(b.agent, '/consent', {}, '/partner');
  assert.equal((await request(app).get(url)).status, 410);
  await post(b.agent, '/consent', { share_genetics: 'on' }, '/partner');
  assert.equal((await request(app).get(url)).status, 410, 'giving consent again does not revive old links');

  await post(a.agent, '/results/doctor-links', { label: 'OB 2' }, '/results');
  const second = store.listDoctorShares(link.id).find(s => s.label === 'OB 2');
  await post(b.agent, `/results/doctor-links/${second.id}/approve`, {}, '/results');
  const url2 = doctorPath(link.id, second.id);
  assert.equal((await request(app).get(url2)).status, 200);
  await post(a.agent, '/partner/end', {}, '/partner');
  assert.equal((await request(app).get(url2)).status, 410);
});

test('expired, guessed and malformed doctor links are refused; labels and limits are enforced', async () => {
  const { a, b, link } = await couple();
  assert.equal((await request(app).get('/doctor/not-a-real-token')).status, 410);
  assert.equal((await request(app).get('/doctor/' + 'x'.repeat(300))).status, 410);

  assert.equal((await post(a.agent, '/results/doctor-links', { label: ' ' }, '/results')).headers.location, '/results?e=share_label#doctor');

  await post(a.agent, '/results/doctor-links', { label: 'Expiring' }, '/results');
  const share = store.listDoctorShares(link.id)[0];
  await post(b.agent, `/results/doctor-links/${share.id}/approve`, {}, '/results');
  db.prepare('UPDATE doctor_shares SET expires_at = 0 WHERE id = ?').run(share.id);
  assert.equal((await request(app).get(doctorPath(link.id, share.id))).status, 410);

  for (let i = 0; i < 5; i++) await post(a.agent, '/results/doctor-links', { label: `Doc ${i}` }, '/results');
  assert.equal((await post(a.agent, '/results/doctor-links', { label: 'One too many' }, '/results')).headers.location, '/results?e=share_limit#doctor');
});

test('doctor links need unlocked results, and outsiders cannot approve or revoke', async () => {
  const { a, b, link } = await couple({ share_genetics: 'on' }, null);
  const res = await post(a.agent, '/results/doctor-links', { label: 'Too early' }, '/results');
  assert.equal(res.headers.location, '/results');
  assert.equal(store.listDoctorShares(link.id).length, 0);

  await post(b.agent, '/consent', { share_genetics: 'on' }, '/partner');
  await post(a.agent, '/results/doctor-links', { label: 'Real' }, '/results');
  const share = store.listDoctorShares(link.id)[0];
  const outsider = await signup();
  await post(outsider.agent, `/results/doctor-links/${share.id}/approve`, {}, '/dashboard');
  await post(outsider.agent, `/results/doctor-links/${share.id}/revoke`, {}, '/dashboard');
  assert.equal(store.getDoctorShare(link.id, share.id).status, 'pending');
});
