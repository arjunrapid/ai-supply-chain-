'use strict';
const express = require('express');
const H = require('../helpers');
const { analyzeCouple } = require('../compat');
const { requireMember, sendFile } = require('./member');

module.exports = function coupleRoutes({ store }) {
  const r = express.Router();
  const requestLimit = H.rateLimiter({ windowMs: 60 * 60000, max: 20 });

  /** Link + consent state for the signed-in member. */
  function state(user) {
    const link = store.activeLink(user.id);
    if (!link) return { link: null };
    const mine = store.getConsent(link.id, user.id);
    const theirs = store.getConsent(link.id, link.partner.id);
    return { link, mine, theirs, unlocked: mine.genetics && theirs.genetics };
  }

  r.get('/partner', requireMember, (req, res) => {
    res.render('partner', {
      title: 'Your partner — Entwine', ...state(req.user),
      incoming: store.incomingRequests(req.user.id), outgoing: store.outgoingRequest(req.user.id)
    });
  });

  r.post('/partner/request', requireMember, (req, res) => {
    if (!requestLimit(req.user.id)) return res.redirect('/partner?e=rate');
    const code = H.cleanText(req.body.code, 20).toUpperCase().replace(/\s+/g, '');
    const out = store.requestLink(req.user.id, code);
    res.redirect(out.ok ? '/partner?m=requested' : `/partner?e=${out.error}`);
  });

  r.post('/partner/respond', requireMember, (req, res) => {
    const accept = req.body.action === 'accept';
    const out = store.respondLink(req.user.id, Number(req.body.link_id), accept);
    if (out.error) return res.redirect(`/partner?e=${out.error}`);
    if (accept) {
      const link = store.activeLink(req.user.id);
      store.log(link.partner.id, req.user.alias, 'accepted your partner request');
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
    store.setConsent(link.id, req.user.id, {
      genetics, sti: req.body.share_sti === 'on', full: req.body.share_full === 'on'
    });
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
    const myReport = store.activeReport(me.id);
    const theirReport = store.activeReport(partner.id);
    const person = (u, rep, consent) => ({
      alias: u.alias, sex: u.sex, age: H.ageFrom(u.dob),
      shareSti: consent.sti, shareFull: consent.full, report: rep ? rep.data : null
    });
    const analysis = analyzeCouple({ a: person(me, myReport, s.mine), b: person(partner, theirReport, s.theirs) });
    store.log(partner.id, me.alias, 'viewed your couple compatibility results');

    const meta = rep => rep && { verified: !!rep.verified, lab: rep.lab_name, date: rep.test_date || rep.created_at.slice(0, 10), source: rep.source };
    res.render('results', {
      title: 'Your compatibility results — Entwine', ...s, analysis,
      me: { alias: me.alias, report: meta(myReport) },
      them: { alias: partner.alias, report: meta(theirReport) }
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
