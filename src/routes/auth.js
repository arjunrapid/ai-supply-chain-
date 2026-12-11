'use strict';
const express = require('express');
const H = require('../helpers');
const { verifyPassword, hashPassword } = require('../security');

// Compared against when an email is unknown, so both paths take the same time.
const DUMMY_HASH = hashPassword('entwine-timing-equaliser');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function safeNext(n) {
  return typeof n === 'string' && /^\/(?!\/)[\w\-/?=&.]*$/.test(n) ? n : null;
}

module.exports = function authRoutes({ store, login, logout }) {
  const r = express.Router();
  const loginLimit = H.rateLimiter({ windowMs: 15 * 60000, max: 10 });
  const signupLimit = H.rateLimiter({ windowMs: 60 * 60000, max: 20 });

  const home = u => (u.role === 'staff' ? '/staff' : '/dashboard');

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
    if (String(b.password || '').length < 10) errors.push('Use a password of at least 10 characters.');
    if (String(b.password || '').length > 200) errors.push('That password is too long.');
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
    login(res, id);
    res.redirect('/dashboard?m=welcome');
  });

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
    login(res, u.id);
    res.redirect(u.role === 'staff' ? '/staff' : (next || '/dashboard'));
  });

  r.post('/logout', (req, res) => {
    logout(req, res);
    res.redirect('/?m=loggedout');
  });

  return r;
};
