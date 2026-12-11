'use strict';
/** Two-step sign-in: setup, the second sign-in step, and turning it off. */
const express = require('express');
const QRCode = require('qrcode');
const totp = require('../totp');
const { verifyPassword } = require('../security');

const CHALLENGE_COOKIE = 'ent_2fa';

function requireUser(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  next();
}

module.exports = function securityRoutes(ctx) {
  const { store, login, mailer, baseUrl } = ctx;
  const r = express.Router();

  const alert = (req, user, subject, text) => mailer.send({
    to: user.email, subject: `Entwine: ${subject}`,
    text: `${text}\n\nIf this wasn't you, reset your password now: ${baseUrl(req)}/forgot`
  });

  /** Accepts an authenticator code or an unused recovery code. */
  function checkSecondFactor(user, code) {
    const step = totp.verify(store.getTotpSecret(user), code, { lastStep: user.totp_last_step ?? -1 });
    if (step !== null) { store.setTotpLastStep(user.id, step); return { ok: true, via: 'app' }; }
    const left = totp.useRecoveryCode(JSON.parse(user.recovery_hashes || '[]'), code);
    if (left) { store.setRecoveryHashes(user.id, left); return { ok: true, via: 'recovery', left: left.length }; }
    return { ok: false };
  }

  // ---------- second sign-in step ----------
  r.get('/login/verify', (req, res) => {
    if (!store.getChallenge(req.cookies[CHALLENGE_COOKIE])) return res.redirect('/login');
    res.render('login-verify', { title: 'Two-step sign-in — Entwine', error: null });
  });

  r.post('/login/verify', (req, res) => {
    const token = req.cookies[CHALLENGE_COOKIE];
    const ch = store.getChallenge(token);
    if (!ch) return res.redirect('/login');
    const user = store.getUser(ch.user_id);
    const result = user ? checkSecondFactor(user, req.body.code) : { ok: false };
    if (!result.ok) {
      store.failChallenge(token);
      if (!store.getChallenge(token)) {
        store.deleteChallenge(token);
        res.clearCookie(CHALLENGE_COOKIE, { path: '/' });
        return res.status(401).render('login', { title: 'Sign in — Entwine', email: '', next: '',
          error: 'Too many wrong codes. Please sign in again.' });
      }
      return res.status(401).render('login-verify', { title: 'Two-step sign-in — Entwine', error: 'That code didn\'t work. Try the newest code in your app.' });
    }
    store.deleteChallenge(token);
    res.clearCookie(CHALLENGE_COOKIE, { path: '/' });
    if (result.via === 'recovery') {
      store.log(user.id, 'You', `signed in with a recovery code (${result.left} left)`);
      alert(req, user, 'a recovery code was used', `Someone signed in to your Entwine account with a recovery code. You have ${result.left} left.`);
    }
    login(res, user.id);
    res.redirect(user.role === 'staff' ? '/staff' : (ch.next_path || '/dashboard'));
  });

  // ---------- settings ----------
  const page = (req, res, extra = {}) => res.render('security', {
    title: 'Two-step sign-in — Entwine', error: null, enabled: !!req.user.totp_secret_enc,
    recoveryLeft: JSON.parse(req.user.recovery_hashes || '[]').length, ...extra
  });

  r.get('/security', requireUser, (req, res) => page(req, res));

  r.post('/security/2fa/start', requireUser, (req, res) => {
    if (req.user.totp_secret_enc) return res.redirect('/security');
    store.setTotpPending(req.user.id, totp.generateSecret());
    res.redirect('/security/2fa/setup');
  });

  async function renderSetup(req, res, error = null, status = 200) {
    const secret = store.getTotpPending(store.getUser(req.user.id));
    if (!secret) return res.redirect('/security');
    try {
      const qr = await QRCode.toDataURL(totp.otpauthUrl(secret, req.user.alias), { margin: 1, width: 220 });
      res.status(status).render('security-setup', { title: 'Set up two-step sign-in — Entwine', qr, secret: secret.match(/.{1,4}/g).join(' '), error });
    } catch (err) {
      console.error(err);
      res.status(500).render('error', { title: 'Something went wrong', message: 'Please try again.', status: 500 });
    }
  }

  r.get('/security/2fa/setup', requireUser, (req, res) => renderSetup(req, res));

  r.post('/security/2fa/enable', requireUser, (req, res) => {
    const secret = store.getTotpPending(store.getUser(req.user.id));
    if (!secret) return res.redirect('/security');
    const step = totp.verify(secret, req.body.code);
    if (step === null) return renderSetup(req, res, 'That code didn\'t match. Check your phone\'s time is set automatically, then try the newest code.', 400);
    const { codes, hashes } = totp.makeRecoveryCodes();
    store.enableTotp(req.user.id, secret, step, hashes);
    store.log(req.user.id, 'You', 'turned on two-step sign-in');
    alert(req, req.user, 'two-step sign-in is on', 'Two-step sign-in was turned on for your Entwine account.');
    res.set('Cache-Control', 'no-store');
    res.render('security-codes', { title: 'Save your recovery codes — Entwine', codes });
  });

  r.post('/security/2fa/disable', requireUser, (req, res) => {
    const user = store.getUser(req.user.id);
    if (!user.totp_secret_enc) return res.redirect('/security');
    const ok = verifyPassword(String(req.body.password || ''), user.pass_hash) && checkSecondFactor(user, req.body.code).ok;
    if (!ok) {
      res.status(400);
      return page(req, res, { error: 'Enter your password and a current code (or a recovery code) to turn this off.' });
    }
    store.disableTotp(user.id);
    store.log(user.id, 'You', 'turned off two-step sign-in');
    alert(req, user, 'two-step sign-in is off', 'Two-step sign-in was turned off for your Entwine account.');
    res.redirect('/security?m=twofa_off');
  });

  return r;
};

module.exports.CHALLENGE_COOKIE = CHALLENGE_COOKIE;
