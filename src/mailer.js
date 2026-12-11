'use strict';
/**
 * Email delivery.
 *
 * - With SMTP_URL set (e.g. smtps://user:pass@smtp.example.com), mail goes out through that server.
 * - Without it, in development, each email is kept in a local outbox you can read at /dev/outbox.
 * - Without it, in production, nothing is stored (reset links must never sit in the database) and a
 *   warning is logged.
 *
 * Privacy rule: emails never contain health information, only "something happened, sign in to see it".
 */
const nodemailer = require('nodemailer');

const FOOTER = '\n\n—\nFor your privacy, Entwine emails never contain health information.\n' +
  'You can turn off update emails in your Privacy settings.';

/** Notification events. Each points to the page where the member sees the detail. */
const EVENTS = {
  partner_request: ['You have a new partner request', 'Someone sent you a partner request on Entwine. Sign in to accept or decline it.', '/partner'],
  partner_accepted: ['Your partner request was accepted', 'Your partner request was accepted. Nothing is shared until you both give consent.', '/partner'],
  consent_given: ['Your partner gave consent', 'Your partner consented to share couple results. Results unlock when you consent too.', '/partner'],
  results_ready: ['Your couple results are ready', 'You have both consented. Sign in to see your results together.', '/results'],
  consent_withdrawn: ['Sharing has changed', 'Your partner changed their sharing choices. Sign in to see what is shared now.', '/partner'],
  link_ended: ['Your partner link has ended', 'Your partner ended the link. All sharing between you has stopped.', '/partner'],
  booking_confirmed: ['Your test booking was confirmed', 'The lab confirmed your booking. Bring your booking code and a photo ID.', '/bookings'],
  lab_results: ['Your lab results have arrived', 'A partner lab released verified results to your private account.', '/reports'],
  doctor_share_request: ['Approve a doctor link?', 'Your partner wants to share your couple results with a doctor. It only works if you approve it.', '/results'],
  doctor_share_approved: ['Doctor link approved', 'Your partner approved the doctor link. It is now active.', '/results']
};

function createMailer(store, opts = {}) {
  const smtpUrl = opts.smtpUrl !== undefined ? opts.smtpUrl : process.env.SMTP_URL;
  const from = process.env.MAIL_FROM || 'Entwine <no-reply@entwine.invalid>';
  const production = process.env.NODE_ENV === 'production';
  // A preview site (temporary data, no email server) keeps emails so members can see their own.
  const keep = !production || !!opts.preview;
  const transport = smtpUrl ? nodemailer.createTransport(smtpUrl) : null;

  /** Send without blocking the request; a mail failure never breaks the page. */
  function send({ to, subject, text }) {
    const body = text + FOOTER;
    if (transport) {
      transport.sendMail({ from, to, subject, text: body }).catch(err => console.error('Email failed:', err.message));
    } else if (keep) {
      store.recordOutbox({ to: String(to).toLowerCase(), subject, text: body });
    } else {
      console.warn(`SMTP_URL is not set; email "${subject}" was not sent.`);
    }
  }

  /** Notify a member about an event, if they keep update emails on. */
  function notify(baseUrl, userId, event) {
    const u = store.getUser(userId);
    const e = EVENTS[event];
    if (!u || !e || !u.notify_email) return;
    send({ to: u.email, subject: `Entwine: ${e[0]}`, text: `${e[1]}\n\n${baseUrl}${e[2]}` });
  }

  // outbox: the whole dev outbox; inbox: a preview site's "your emails" page for the signed-in member.
  return { send, notify, outboxEnabled: !transport && !production, inboxEnabled: !transport && production && !!opts.preview };
}

module.exports = { createMailer, EVENTS };
