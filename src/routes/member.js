'use strict';
const express = require('express');
const C = require('../catalog');
const H = require('../helpers');
const { verifyPassword } = require('../security');

function requireMember(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.role !== 'member') return res.redirect('/staff');
  next();
}

function sendFile(res, report, buffer) {
  res.set({
    'Content-Type': report.file_mime,
    'Content-Disposition': `inline; filename="${report.file_name.replace(/"/g, '')}"`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'no-store'
  });
  res.send(buffer);
}

module.exports = function memberRoutes({ store, verifyCsrf, logout }) {
  const r = express.Router();

  const ownReport = (req, res, next) => {
    const rep = store.getReport(Number(req.params.id));
    if (!rep || rep.user_id !== req.user.id) {
      return res.status(404).render('error', { title: 'Not found', message: 'We couldn\'t find that report.', status: 404 });
    }
    req.report = rep;
    next();
  };

  // ---------- dashboard ----------
  r.get('/dashboard', requireMember, (req, res) => {
    const u = req.user;
    const report = store.activeReport(u.id);
    const link = store.activeLink(u.id);
    const consent = link ? { mine: store.getConsent(link.id, u.id), theirs: store.getConsent(link.id, link.partner.id) } : null;
    const bookings = store.listBookings(u.id).filter(b => ['requested', 'confirmed', 'collected'].includes(b.status));
    res.render('dashboard', {
      title: 'Your dashboard — Entwine', report, link, consent, bookings,
      incoming: store.incomingRequests(u.id), outgoing: store.outgoingRequest(u.id)
    });
  });

  // ---------- reports ----------
  r.get('/reports', requireMember, (req, res) => {
    const active = store.activeReport(req.user.id);
    res.render('reports', { title: 'Your reports — Entwine', reports: store.listReports(req.user.id), activeId: active ? active.id : null });
  });

  r.get('/reports/new', requireMember, (req, res) => {
    res.render('report-new', { title: 'Add a report — Entwine', errors: [], d: null });
  });

  r.post('/reports', requireMember, H.upload.single('file'), verifyCsrf, (req, res) => {
    const { data, errors, hasResults } = H.parseReportForm(req.body);
    const file = H.checkedFile(req.file);
    if (file && file.error) errors.push(file.error);
    if (!hasResults && !file) errors.push('Enter at least one result or upload your report file.');
    if (errors.length) return res.status(400).render('report-new', { title: 'Add a report — Entwine', errors, d: data });

    const id = store.createReport({
      userId: req.user.id, source: 'self', verified: false,
      labName: data.labName || 'Self-reported', data, file: file || null
    });
    store.log(req.user.id, 'You', 'added a self-reported report');
    res.redirect(`/reports/${id}?m=report_saved`);
  });

  r.get('/reports/:id', requireMember, ownReport, (req, res) => {
    res.render('report-view', { title: 'Your report — Entwine', rep: req.report, owner: req.user, viewingPartner: false });
  });

  r.get('/reports/:id/file', requireMember, ownReport, (req, res) => {
    const buf = store.readReportFile(req.report);
    if (!buf) return res.status(404).render('error', { title: 'No file', message: 'This report has no uploaded file.', status: 404 });
    sendFile(res, req.report, buf);
  });

  r.post('/reports/:id/delete', requireMember, ownReport, (req, res) => {
    store.deleteReport(req.report.id);
    store.log(req.user.id, 'You', 'deleted a report');
    res.redirect('/reports?m=report_deleted');
  });

  // ---------- bookings ----------
  r.get('/bookings', requireMember, (req, res) => {
    res.render('bookings', { title: 'Your bookings — Entwine', bookings: store.listBookings(req.user.id), errors: [] });
  });

  r.post('/bookings', requireMember, (req, res) => {
    const h = C.hospitalById(req.body.hospital_id);
    const pkg = C.packageById(req.body.package_id);
    const date = H.cleanText(req.body.preferred_date, 10);
    const errors = [];
    if (!h) errors.push('Choose a testing location.');
    else if (!pkg || h.prices[pkg.id] === undefined || h.prices[pkg.id] === null) errors.push('That location doesn\'t offer this test.');
    const today = H.isoToday();
    const max = H.isoToday(new Date(Date.now() + 365 * 86400000));
    if (!H.validDate(date) || date < today || date > max) errors.push('Pick a preferred date between today and one year from now.');
    if (errors.length) {
      return res.status(400).render('bookings', { title: 'Your bookings — Entwine', bookings: store.listBookings(req.user.id), errors });
    }
    store.createBooking({ userId: req.user.id, hospitalId: h.id, packageId: pkg.id, preferredDate: date });
    res.redirect('/bookings?m=booked');
  });

  r.post('/bookings/:id/cancel', requireMember, (req, res) => {
    const b = store.getBooking(Number(req.params.id));
    if (b && b.user_id === req.user.id && ['requested', 'confirmed'].includes(b.status)) store.setBookingStatus(b.id, 'cancelled');
    res.redirect('/bookings?m=booking_cancelled');
  });

  // ---------- account ----------
  r.get('/account', requireMember, (req, res) => {
    res.render('account', { title: 'Account & privacy — Entwine', log: store.listLog(req.user.id), error: null });
  });

  r.post('/account/alias', requireMember, (req, res) => {
    const alias = H.cleanText(req.body.alias, 40);
    if (alias.length >= 2) store.updateAlias(req.user.id, alias);
    res.redirect('/account?m=alias_saved');
  });

  r.post('/account/notifications', requireMember, (req, res) => {
    store.setNotifyEmail(req.user.id, req.body.notify_email === 'on');
    res.redirect('/account?m=prefs_saved');
  });

  r.post('/account/delete', requireMember, (req, res) => {
    const ok = req.body.confirm === 'DELETE' && verifyPassword(String(req.body.password || ''), req.user.pass_hash);
    if (!ok) {
      return res.status(400).render('account', {
        title: 'Account & privacy — Entwine', log: store.listLog(req.user.id),
        error: 'To delete your account, type DELETE and enter your password.'
      });
    }
    logout(req, res);
    store.deleteUser(req.user.id);
    res.redirect('/?m=loggedout');
  });

  return r;
};

module.exports.requireMember = requireMember;
module.exports.sendFile = sendFile;
