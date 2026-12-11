'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');

const sec = require('./security');
const { openDb } = require('./db');
const { createStore } = require('./store');
const { createMailer } = require('./mailer');
const C = require('./catalog');
const H = require('./helpers');

// Project folder (views/, public/). A bundler can move this file, so hosts may pass opts.root instead.
const ROOT = typeof __dirname === 'string' ? path.join(__dirname, '..') : process.cwd();
const SESSION_COOKIE = 'ent_sid';
const CSRF_COOKIE = 'ent_csrf';

const MESSAGES = {
  welcome: 'Welcome to Entwine. Your account is anonymous: your partner only ever sees your alias.',
  loggedout: 'You have been signed out.',
  report_saved: 'Report saved and encrypted.',
  report_deleted: 'Report deleted.',
  booked: 'Booking requested. Bring your booking code and a photo ID to the appointment.',
  booking_cancelled: 'Booking cancelled.',
  requested: 'Request sent. Your partner needs to accept it from their Partner page.',
  accepted: 'You are now linked. Nothing is shared until you both give consent.',
  declined: 'Request declined.',
  cancelled: 'Request cancelled.',
  ended: 'Link ended. All sharing between you has stopped.',
  code_regenerated: 'New pair code created. The old one no longer works.',
  consent_saved: 'Your sharing choices are saved.',
  consent_revoked: 'Consent withdrawn. Your partner can no longer see anything from you.',
  alias_saved: 'Alias updated.',
  status_updated: 'Booking updated.',
  results_sent: 'Verified results delivered to the patient\'s Entwine account.',
  email_verified: 'Email confirmed. You can now link with a partner.',
  verification_sent: 'We sent a new confirmation link to your email.',
  reset_sent: 'If an account exists for that email, we\'ve sent a reset link. It expires in 1 hour.',
  password_reset: 'Password changed and all other sessions signed out. Please sign in with your new password.',
  prefs_saved: 'Email preferences saved.',
  share_created: 'Doctor link created. It starts working once your partner approves it.',
  share_approved: 'Doctor link approved. It is now active.',
  share_revoked: 'Doctor link turned off.',
  twofa_off: 'Two-step sign-in is turned off.'
};

const ERRORS = {
  code_not_found: 'No one is available with that pair code. Check it with your partner.',
  own_code: 'That is your own pair code. Ask your partner for theirs.',
  already_linked: 'One of you is already linked to a partner. End that link first.',
  already_requested: 'You already have a pending request. Cancel it to send a new one.',
  they_requested_you: 'This person has already sent you a request — accept it below.',
  not_found: 'That request is no longer available.',
  rate: 'Too many attempts. Please wait a few minutes and try again.',
  csrf: 'Your session expired. Please try again.',
  verify_email: 'Please confirm your email address first. Check your inbox for our link, or send a new one.',
  bad_token: 'That link is invalid or has expired. Please request a new one.',
  share_label: 'Add a short label for the doctor link, such as the doctor\'s name.',
  share_limit: 'You already have 5 doctor links. Turn one off first.'
};

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Public address for email links: set explicitly, or the one the hosting platform assigns (never the Host header). */
function platformBaseUrl(env) {
  if (env.ENTWINE_BASE_URL) return env.ENTWINE_BASE_URL;
  if (env.VERCEL) {
    const host = env.VERCEL_ENV === 'production' ? env.VERCEL_PROJECT_PRODUCTION_URL : env.VERCEL_URL;
    if (host) return `https://${host}`;
  }
  return env.RENDER_EXTERNAL_URL || '';
}

function createApp(opts = {}) {
  // Vercel's disk is read-only apart from /tmp, which is wiped whenever an instance stops.
  const onVercel = !!process.env.VERCEL;
  const root = opts.root || ROOT;
  const dataDir = opts.dataDir || process.env.ENTWINE_DATA_DIR || (onVercel ? '/tmp/entwine' : path.join(root, 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  sec.initKey(dataDir);
  const db = openDb(opts.dbFile || path.join(dataDir, 'entwine.db'));
  const store = createStore(db, dataDir);
  const production = process.env.NODE_ENV === 'production';
  // Preview: data may vanish at any time (e.g. Vercel without a hosted database). Shown on every page.
  const preview = process.env.ENTWINE_PREVIEW ? process.env.ENTWINE_PREVIEW === 'on' : onVercel;
  // Demo accounts have published passwords: on by default only outside production, or on a preview.
  const demo = process.env.ENTWINE_SEED ? process.env.ENTWINE_SEED === 'on' : (!production || preview);
  if (production && !preview && !process.env.ENTWINE_DATA_KEY) {
    console.warn('ENTWINE_DATA_KEY is not set: the encryption key is stored in the data folder. Set it from a secret store in production.');
  }
  const mailer = createMailer(store, { smtpUrl: opts.smtpUrl, preview });

  // Links in emails must never be built from the request's Host header in production
  // (an attacker could otherwise get password-reset links pointing at their own site).
  const configuredBase = platformBaseUrl(process.env).replace(/\/+$/, '');
  if (production && !configuredBase) throw new Error('Set ENTWINE_BASE_URL (e.g. https://entwine.example) in production.');
  const baseUrl = req => configuredBase || `${req.protocol}://${req.get('host')}`;

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.disable('x-powered-by');
  if (production) app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: production ? [] : null
      }
    },
    referrerPolicy: { policy: 'no-referrer' }
  }));
  app.use(express.static(path.join(root, 'public'), { maxAge: production ? '1d' : 0 }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: production, path: '/' };

  // ---- session ----
  app.use((req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    req.cookies = cookies;
    const s = store.getSession(cookies[SESSION_COOKIE]);
    req.user = s ? s.user : null;
    if (s) {
      req.csrfToken = s.csrf;
      res.set('Cache-Control', 'no-store');
    } else {
      req.csrfToken = cookies[CSRF_COOKIE];
      if (!req.csrfToken) {
        req.csrfToken = sec.randomToken(24);
        res.cookie(CSRF_COOKIE, req.csrfToken, { ...cookieOpts, sameSite: 'strict' });
      }
    }
    next();
  });

  // ---- view locals ----
  app.use((req, res, next) => {
    Object.assign(res.locals, {
      user: req.user, csrf: req.csrfToken, path: req.path, C, H,
      flash: MESSAGES[req.query.m] || null, flashError: ERRORS[req.query.e] || null,
      title: 'Entwine', demo, preview, inbox: mailer.inboxEnabled
    });
    next();
  });

  // ---- CSRF (multipart routes call verifyCsrf themselves after parsing) ----
  function verifyCsrf(req, res, next) {
    const sent = req.body && req.body._csrf;
    if (!sent || !sec.safeEqual(sent, req.csrfToken)) {
      return res.status(403).render('error', { title: 'Session expired', message: ERRORS.csrf, status: 403 });
    }
    next();
  }
  app.use((req, res, next) => {
    if (req.method === 'POST' && !req.is('multipart/form-data')) return verifyCsrf(req, res, next);
    next();
  });

  const ctx = {
    store, verifyCsrf, production, mailer, baseUrl,
    login(res, userId) {
      res.cookie(SESSION_COOKIE, store.createSession(userId), { ...cookieOpts, maxAge: 7 * 86400000 });
    },
    logout(req, res) {
      if (req.cookies[SESSION_COOKIE]) store.deleteSession(req.cookies[SESSION_COOKIE]);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
    }
  };

  // For load balancers and container health checks.
  app.get('/healthz', (req, res) => {
    try { db.prepare('SELECT 1').get(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });

  app.use(require('./routes/public')(ctx));
  app.use(require('./routes/auth')(ctx));
  app.use(require('./routes/security')(ctx));
  app.use(require('./routes/member')(ctx));
  app.use(require('./routes/couple')(ctx));
  app.use(require('./routes/staff')(ctx));

  if (mailer.outboxEnabled) {
    app.get('/dev/outbox', (req, res) => res.render('outbox', { title: 'Dev outbox — Entwine', emails: store.listOutbox(), own: false }));
  }
  if (mailer.inboxEnabled) {
    // Preview only: a member sees the emails sent to their own address, nobody else's.
    app.get('/preview/inbox', (req, res) => {
      if (!req.user) return res.redirect('/login?next=' + encodeURIComponent('/preview/inbox'));
      res.render('outbox', { title: 'Your emails — Entwine', emails: store.listInbox(req.user.email), own: true });
    });
  }

  app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'We couldn\'t find that page.', status: 404 }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? `That file is larger than ${H.UPLOAD_MB} MB.` : 'The upload could not be processed.';
      return res.status(400).render('error', { title: 'Upload problem', message, status: 400 });
    }
    console.error(err);
    res.status(500).render('error', { title: 'Something went wrong', message: 'Please try again in a moment.', status: 500 });
  });

  setInterval(() => store.purgeSessions(), 3600000).unref();
  return { app, store, db, demo, preview };
}

module.exports = { createApp, platformBaseUrl };
