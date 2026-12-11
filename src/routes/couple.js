'use strict';
const express = require('express');
const H = require('../helpers');
const { analyzeCouple } = require('../compat');
const { requireMember, sendFile } = require('./member');

module.exports = function coupleRoutes({ store, mailer, baseUrl }) {
  const r = express.Router();
  const requestLimit = H.rateLimiter({ windowMs: 60 * 60000, max: 20 });
  const notify = (req, userId, event) => mailer.notify(baseUrl(req), userId, event);

  // Only members with a confirmed email can link: a small, real signal of a serious account.
  function requireVerified(req, res, next) {
    if (!req.user.email_verified_at) return res.redirect('/partner?e=verify_email');
    next();
  }

  /** Link + consent state for the signed-in member. */
  function state(user) {
    const link = store.activeLink(user.id);
    if (!link) return { link: null };
    const mine = store.getConsent(link.id, user.id);
    const theirs = store.getConsent(link.id, link.partner.id);
    return { link, mine, theirs, unlocked: mine.genetics && theirs.genetics };
  }

  const reportMeta = rep => rep && {
    verified: !!rep.verified, lab: rep.lab_name, date: rep.test_date || rep.created_at.slice(0, 10), source: rep.source
  };

  /** Couple analysis between two members, respecting each one's consent choices. */
  function coupleView(userA, userB, consentA, consentB) {
    const repA = store.activeReport(userA.id);
    const repB = store.activeReport(userB.id);
    const person = (u, rep, consent) => ({
      alias: u.alias, sex: u.sex, age: H.ageFrom(u.dob),
      shareSti: consent.sti, shareFull: consent.full, report: rep ? rep.data : null
    });
    return {
      analysis: analyzeCouple({ a: person(userA, repA, consentA), b: person(userB, repB, consentB) }),
      a: reportMeta(repA), b: reportMeta(repB)
    };
  }

  r.get('/partner', requireMember, (req, res) => {
    res.render('partner', {
      title: 'Your partner — Entwine', ...state(req.user),
      incoming: store.incomingRequests(req.user.id), outgoing: store.outgoingRequest(req.user.id)
    });
  });

  r.post('/partner/request', requireMember, requireVerified, (req, res) => {
    if (!requestLimit(req.user.id)) return res.redirect('/partner?e=rate');
    const code = H.cleanText(req.body.code, 20).toUpperCase().replace(/\s+/g, '');
    const out = store.requestLink(req.user.id, code);
    if (out.ok) notify(req, out.targetId, 'partner_request');
    res.redirect(out.ok ? '/partner?m=requested' : `/partner?e=${out.error}`);
  });

  r.post('/partner/respond', requireMember, requireVerified, (req, res) => {
    const accept = req.body.action === 'accept';
    const out = store.respondLink(req.user.id, Number(req.body.link_id), accept);
    if (out.error) return res.redirect(`/partner?e=${out.error}`);
    if (accept) {
      const link = store.activeLink(req.user.id);
      store.log(link.partner.id, req.user.alias, 'accepted your partner request');
      notify(req, link.partner.id, 'partner_accepted');
    }
    res.redirect(`/partner?m=${accept ? 'accepted' : 'declined'}`);
  });

  r.post('/partner/cancel', requireMember, (req, res) => {
    store.cancelOutgoing(req.user.id);
    res.redirect('/partner?m=cancelled');
  });

  r.post('/partner/end', requireMember, (req, res) => {
    const link = store.activeLink(req.user.id);
    if (link) {
      store.endLink(req.user.id);
      store.log(link.partner.id, req.user.alias, 'ended the partner link — all sharing stopped');
      store.log(req.user.id, 'You', `ended your link with ${link.partner.alias}`);
      notify(req, link.partner.id, 'link_ended');
    }
    res.redirect('/partner?m=ended');
  });

  r.post('/partner/code', requireMember, (req, res) => {
    store.regeneratePairCode(req.user.id);
    res.redirect('/partner?m=code_regenerated');
  });

  r.post('/consent', requireMember, (req, res) => {
    const link = store.activeLink(req.user.id);
    if (!link) return res.redirect('/partner');
    const genetics = req.body.share_genetics === 'on';
    const before = store.getConsent(link.id, req.user.id);
    const theirs = store.getConsent(link.id, link.partner.id);
    store.setConsent(link.id, req.user.id, {
      genetics, sti: req.body.share_sti === 'on', full: req.body.share_full === 'on'
    });
    const after = store.getConsent(link.id, req.user.id);
    if (!after.genetics) store.revokeAllDoctorShares(link.id); // withdrawal ends every doctor link for good
    if (!before.genetics && genetics && theirs.genetics) {
      notify(req, link.partner.id, 'results_ready');
      notify(req, req.user.id, 'results_ready');
    } else if (!before.genetics && genetics) {
      notify(req, link.partner.id, 'consent_given');
    } else if (theirs.genetics && (before.genetics !== after.genetics || before.sti !== after.sti || before.full !== after.full)) {
      notify(req, link.partner.id, 'consent_withdrawn');
    }
    store.log(req.user.id, 'You', genetics ? 'updated your sharing consent' : 'withdrew your sharing consent');
    store.log(link.partner.id, req.user.alias, genetics ? 'updated their sharing consent' : 'withdrew their sharing consent');
    res.redirect(`/partner?m=${genetics ? 'consent_saved' : 'consent_revoked'}`);
  });

  // ---------- results ----------
  r.get('/results', requireMember, (req, res) => {
    const s = state(req.user);
    if (!s.link) return res.redirect('/partner');
    if (!s.unlocked) return res.render('results-locked', { title: 'Results — Entwine', ...s });

    const me = req.user;
    const partner = store.getUser(s.link.partner.id);
    const c = coupleView(me, partner, s.mine, s.theirs);
    store.log(partner.id, me.alias, 'viewed your couple compatibility results');

    res.render('results', {
      title: 'Your compatibility results — Entwine', ...s, analysis: c.analysis,
      me: { alias: me.alias, report: c.a }, them: { alias: partner.alias, report: c.b },
      shares: store.listDoctorShares(s.link.id), base: baseUrl(req)
    });
  });

  // ---------- doctor links ----------
  function requireUnlocked(req, res, next) {
    const s = state(req.user);
    if (!s.link || !s.unlocked) return res.redirect('/results');
    req.couple = s;
    next();
  }

  r.post('/results/doctor-links', requireMember, requireUnlocked, (req, res) => {
    const label = H.cleanText(req.body.label, 80);
    if (label.length < 2) return res.redirect('/results?e=share_label#doctor');
    const { link } = req.couple;
    const out = store.createDoctorShare(link.id, req.user.id, label);
    if (out.error) return res.redirect(`/results?e=${out.error}#doctor`);
    store.log(req.user.id, 'You', `created a doctor link "${label}" (waiting for ${link.partner.alias})`);
    store.log(link.partner.id, req.user.alias, `asked to share your couple results with "${label}"`);
    notify(req, link.partner.id, 'doctor_share_request');
    res.redirect('/results?m=share_created#doctor');
  });

  r.post('/results/doctor-links/:id/approve', requireMember, requireUnlocked, (req, res) => {
    const { link } = req.couple;
    const sh = store.approveDoctorShare(link.id, Number(req.params.id), req.user.id);
    if (sh) {
      store.log(req.user.id, 'You', `approved the doctor link "${sh.label}"`);
      store.log(link.partner.id, req.user.alias, `approved the doctor link "${sh.label}"`);
      notify(req, link.partner.id, 'doctor_share_approved');
    }
    res.redirect('/results?m=share_approved#doctor');
  });

  r.post('/results/doctor-links/:id/revoke', requireMember, (req, res) => {
    const link = store.activeLink(req.user.id);
    const sh = link && store.revokeDoctorShare(link.id, Number(req.params.id));
    if (sh) {
      store.log(req.user.id, 'You', `turned off the doctor link "${sh.label}"`);
      store.log(link.partner.id, req.user.alias, `turned off the doctor link "${sh.label}"`);
    }
    res.redirect('/results?m=share_revoked#doctor');
  });

  /** Public, read-only page a doctor opens. Works only while every condition still holds. */
  r.get('/doctor/:token', (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    const sh = store.findDoctorShare(req.params.token);
    const link = sh && store.getLink(sh.link_id);
    const gone = () => res.status(410).render('error', { title: 'Link not active', status: 410,
      message: 'This results link has expired, was turned off, or the couple changed their sharing. Ask them for a new link.' });
    if (!sh || sh.status !== 'active' || !link || link.status !== 'active') return gone();
    const a = store.getUser(link.requester_id);
    const b = store.getUser(link.recipient_id);
    const ca = store.getConsent(link.id, a.id);
    const cb = store.getConsent(link.id, b.id);
    if (!ca.genetics || !cb.genetics) return gone();

    const c = coupleView(a, b, ca, cb);
    for (const u of [a, b]) store.log(u.id, `Doctor link "${sh.label}"`, 'viewed your couple results');
    res.render('doctor', {
      title: 'Couple results — shared via Entwine', analysis: c.analysis, share: sh,
      people: [{ alias: a.alias, report: c.a }, { alias: b.alias, report: c.b }]
    });
  });

  function partnerFull(req, res, next) {
    const s = state(req.user);
    if (!s.link || !s.unlocked || !s.theirs.full) {
      return res.status(403).render('error', { title: 'Not shared', status: 403,
        message: 'Your partner hasn\'t chosen to share their full report with you. You can still see your couple results.' });
    }
    const rep = store.activeReport(s.link.partner.id);
    if (!rep) return res.status(404).render('error', { title: 'No report', message: 'Your partner has no report yet.', status: 404 });
    req.partnerReport = rep;
    req.partner = store.getUser(s.link.partner.id);
    req.partnerConsent = s.theirs;
    next();
  }

  r.get('/results/partner-report', requireMember, partnerFull, (req, res) => {
    store.log(req.partner.id, req.user.alias, 'viewed your full report');
    res.render('report-view', {
      title: `${req.partner.alias}'s report — Entwine`, rep: req.partnerReport,
      owner: req.partner, viewingPartner: true, showSti: req.partnerConsent.sti
    });
  });

  r.get('/results/partner-file', requireMember, partnerFull, (req, res) => {
    const buf = store.readReportFile(req.partnerReport);
    if (!buf) return res.status(404).render('error', { title: 'No file', message: 'No document was uploaded with this report.', status: 404 });
    store.log(req.partner.id, req.user.alias, 'opened your uploaded report document');
    sendFile(res, req.partnerReport, buf);
  });

  return r;
};
