'use strict';
const express = require('express');
const H = require('../helpers');
const { verifyPassword, hashPassword } = require('../security');

// Compared against when an email is unknown, so both paths take the same time.
const DUMMY_HASH = hashPassword('entwine-timing-equaliser');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERIFY_TTL = 7 * 86400000;
const RESET_TTL = 3600000;

function safeNext(n) {
  return typeof n === 'string' && /^\/(?!\/)[\w\-/?=&.]*$/.test(n) ? n : null;
}

function passwordProblem(pw, confirm) {
  if (pw.length < 10) return 'Use a password of at least 10 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (confirm !== undefined && pw !== confirm) return 'The two passwords don\'t match.';
  return null;
}

module.exports = function authRoutes(ctx) {
  const { store, login, logout, mailer, baseUrl, production } = ctx;
  const r = express.Router();
  const loginLimit = H.rateLimiter({ windowMs: 15 * 60000, max: 10 });
  const signupLimit = H.rateLimiter({ windowMs: 60 * 60000, max: 20 });
  const forgotLimit = H.rateLimiter({ windowMs: 15 * 60000, max: 5 });
  const resendLimit = H.rateLimiter({ windowMs: 60 * 60000, max: 5 });

  const home = u => (u.role === 'staff' ? '/staff' : '/dashboard');

  function sendVerification(req, user) {
    const token = store.createEmailToken(user.id, 'verify', VERIFY_TTL);
    mailer.send({
      to: user.email,
      subject: 'Entwine: confirm your email',
      text: `Welcome to Entwine.\n\nConfirm your email address to start linking with a partner:\n${baseUrl(req)}/verify-email/${token}\n\n` +
        'This link expires in 7 days. If you didn\'t create an account, you can ignore this email.'
    });
  }

  // ---------- sign up ----------
  r.get('/signup', (req, res) => {
    if (req.user) return res.redirect(home(req.user));
    res.render('signup', { title: 'Create your private account — Entwine', errors: [], v: { alias: H.randomAlias() } });
  });

  r.post('/signup', (req, res) => {
    const b = req.body;
    const v = {
      email: H.cleanText(b.email, 200).toLowerCase(),
      alias: H.cleanText(b.alias, 40),
      sex: b.sex, dob: H.cleanText(b.dob, 10), borough: b.borough,
      pledge: b.pledge === 'on', terms: b.terms === 'on'
    };
    const errors = [];
    if (!signupLimit(req.ip)) errors.push('Too many sign-ups from this network. Please try again later.');
    if (!EMAIL.test(v.email)) errors.push('Enter a valid email address.');
    else if (store.getUserByEmail(v.email)) errors.push('An account with that email already exists. Try signing in.');
    const pwProblem = passwordProblem(String(b.password || ''));
    if (pwProblem) errors.push(pwProblem);
    if (v.alias.length < 2) errors.push('Choose an alias of at least 2 characters.');
    if (!H.SEXES.some(s => s.id === v.sex)) errors.push('Select your sex assigned at birth (used only for genetic calculations).');
    const age = H.ageFrom(v.dob);
    if (age === null) errors.push('Enter your date of birth.');
    else if (age < 18) errors.push('Entwine is for adults 18 and over.');
    else if (age > 100) errors.push('Check your date of birth.');
    if (!H.BOROUGHS.includes(v.borough)) errors.push('Select your borough.');
    if (!v.pledge) errors.push('Please confirm you are here for a serious relationship.');
    if (!v.terms) errors.push('Please confirm you understand Entwine is not a medical diagnosis.');

    if (errors.length) return res.status(400).render('signup', { title: 'Create your private account — Entwine', errors, v });

    const id = store.createUser({ email: v.email, password: b.password, alias: v.alias, sex: v.sex, dob: v.dob, borough: v.borough });
    store.log(id, 'You', 'created your account');
    sendVerification(req, store.getUser(id));
    login(res, id);
    res.redirect('/dashboard?m=welcome');
  });

  // ---------- email verification ----------
  r.get('/verify-email/:token', (req, res) => {
    const row = store.findEmailToken(req.params.token, 'verify');
    if (!row) {
      if (req.user && req.user.email_verified_at) return res.redirect('/dashboard');
      return res.status(400).render('error', { title: 'Link expired', status: 400,
        message: 'That confirmation link is invalid or has expired. Sign in and send a new one from your dashboard.' });
    }
    store.useEmailToken(req.params.token);
    store.markEmailVerified(row.user_id);
    store.log(row.user_id, 'You', 'confirmed your email address');
    res.redirect(req.user ? '/dashboard?m=email_verified' : '/login?m=email_verified');
  });

  r.post('/verify-email/resend', (req, res) => {
    if (!req.user) return res.redirect('/login');
    if (req.user.email_verified_at) return res.redirect('/dashboard');
    if (!resendLimit(req.user.id)) return res.redirect('/dashboard?e=rate');
    sendVerification(req, req.user);
    res.redirect('/dashboard?m=verification_sent');
  });

  // ---------- sign in / out ----------
  r.get('/login', (req, res) => {
    if (req.user) return res.redirect(home(req.user));
    res.render('login', { title: 'Sign in — Entwine', error: null, email: '', next: safeNext(req.query.next) || '' });
  });

  r.post('/login', (req, res) => {
    const email = H.cleanText(req.body.email, 200).toLowerCase();
    const next = safeNext(req.body.next);
    const fail = msg => res.status(401).render('login', { title: 'Sign in — Entwine', error: msg, email, next: next || '' });
    if (!loginLimit(`${req.ip}|${email}`)) return fail('Too many attempts. Please wait 15 minutes and try again.');
    const u = store.getUserByEmail(email);
    const passwordOk = verifyPassword(String(req.body.password || ''), u ? u.pass_hash : DUMMY_HASH);
    if (!u || !passwordOk) {
      return fail('That email and password don\'t match.');
    }
    if (u.totp_secret_enc) {
      // Password is right; now ask for the authenticator code before creating a session.
      const token = store.createChallenge(u.id, next);
      res.cookie('ent_2fa', token, { httpOnly: true, sameSite: 'lax', secure: production, path: '/', maxAge: 10 * 60000 });
      return res.redirect('/login/verify');
    }
    login(res, u.id);
    res.redirect(u.role === 'staff' ? '/staff' : (next || '/dashboard'));
  });

  r.post('/logout', (req, res) => {
    logout(req, res);
    res.redirect('/?m=loggedout');
  });

  // ---------- forgotten password ----------
  r.get('/forgot', (req, res) => {
    res.render('forgot', { title: 'Reset your password — Entwine' });
  });

  r.post('/forgot', (req, res) => {
    if (!forgotLimit(req.ip)) return res.redirect('/forgot?e=rate');
    const u = store.getUserByEmail(H.cleanText(req.body.email, 200).toLowerCase());
    if (u) {
      const token = store.createEmailToken(u.id, 'reset', RESET_TTL);
      mailer.send({
        to: u.email,
        subject: 'Entwine: reset your password',
        text: `Someone asked to reset the password for your Entwine account.\n\nChoose a new password here:\n${baseUrl(req)}/reset/${token}\n\n` +
          'This link expires in 1 hour and works once. If it wasn\'t you, ignore this email; your password won\'t change.'
      });
    }
    // Same answer either way, so this page can't be used to find out who has an account.
    res.redirect('/forgot?m=reset_sent');
  });

  const badLink = res => res.status(400).render('error', { title: 'Link expired', status: 400,
    message: 'That reset link is invalid, already used or expired. Please request a new one.' });

  r.get('/reset/:token', (req, res) => {
    if (!store.findEmailToken(req.params.token, 'reset')) return badLink(res);
    res.render('reset', { title: 'Choose a new password — Entwine', token: req.params.token, error: null });
  });

  r.post('/reset/:token', (req, res) => {
    const row = store.findEmailToken(req.params.token, 'reset');
    if (!row) return badLink(res);
    const problem = passwordProblem(String(req.body.password || ''), String(req.body.confirm || ''));
    if (problem) return res.status(400).render('reset', { title: 'Choose a new password — Entwine', token: req.params.token, error: problem });
    store.setPassword(row.user_id, String(req.body.password));
    store.log(row.user_id, 'You', 'reset your password (all sessions signed out)');
    const u = store.getUser(row.user_id);
    mailer.send({
      to: u.email,
      subject: 'Entwine: your password was changed',
      text: `Your Entwine password was just changed and every device was signed out.\n\nIf this wasn't you, reset it again now:\n${baseUrl(req)}/forgot`
    });
    logout(req, res);
    res.redirect('/login?m=password_reset');
  });

  return r;
};
