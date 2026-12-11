'use strict';
const express = require('express');
const C = require('../catalog');
const H = require('../helpers');

function requireStaff(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.role !== 'staff') return res.redirect('/dashboard');
  next();
}

module.exports = function staffRoutes({ store, verifyCsrf, mailer, baseUrl }) {
  const r = express.Router();

  const hospitalBooking = (req, res, next) => {
    const b = store.getBooking(Number(req.params.id));
    if (!b || b.hospital_id !== req.user.hospital_id) {
      return res.status(404).render('error', { title: 'Not found', message: 'No such booking at your hospital.', status: 404 });
    }
    req.booking = b;
    req.patient = store.getUser(b.user_id);
    next();
  };

  r.get('/staff', requireStaff, (req, res) => {
    res.render('staff/index', {
      title: 'Lab portal — Entwine', hospital: C.hospitalById(req.user.hospital_id),
      bookings: store.listHospitalBookings(req.user.hospital_id)
    });
  });

  r.post('/staff/bookings/:id/status', requireStaff, hospitalBooking, (req, res) => {
    const next = { confirm: 'confirmed', collect: 'collected', cancel: 'cancelled' }[req.body.action];
    const allowed = { confirmed: ['requested'], collected: ['requested', 'confirmed'], cancelled: ['requested', 'confirmed', 'collected'] };
    if (next && allowed[next].includes(req.booking.status)) {
      store.setBookingStatus(req.booking.id, next);
      if (next === 'confirmed') mailer.notify(baseUrl(req), req.booking.user_id, 'booking_confirmed');
    }
    res.redirect('/staff?m=status_updated');
  });

  const renderForm = (req, res, errors = [], d = null, status = 200) => res.status(status).render('staff/results', {
    title: 'Enter results — Entwine', booking: req.booking, patient: req.patient,
    hospital: C.hospitalById(req.user.hospital_id), errors, d
  });

  r.get('/staff/bookings/:id/results', requireStaff, hospitalBooking, (req, res) => {
    if (!['confirmed', 'collected'].includes(req.booking.status)) return res.redirect('/staff');
    renderForm(req, res);
  });

  r.post('/staff/bookings/:id/results', requireStaff, H.upload.single('file'), verifyCsrf, hospitalBooking, (req, res) => {
    if (!['confirmed', 'collected'].includes(req.booking.status)) return res.redirect('/staff');
    const hospital = C.hospitalById(req.user.hospital_id);
    const { data, errors, hasResults } = H.parseReportForm(req.body);
    const file = H.checkedFile(req.file);
    if (file && file.error) errors.push(file.error);
    if (!hasResults) errors.push('Enter the results for at least one test.');
    if (!data.testDate) errors.push('Enter the sample collection date.');
    if (errors.length) return renderForm(req, res, errors, data, 400);

    data.labName = hospital.name;
    const reportId = store.createReport({
      userId: req.booking.user_id, source: 'hospital', hospitalId: hospital.id, bookingId: req.booking.id,
      verified: true, labName: hospital.name, data, file: file || null
    });
    store.setBookingStatus(req.booking.id, 'resulted', reportId);
    store.log(req.booking.user_id, `${hospital.name} (lab staff)`, `delivered verified results for booking ${req.booking.code}`);
    mailer.notify(baseUrl(req), req.booking.user_id, 'lab_results');
    res.redirect('/staff?m=results_sent');
  });

  return r;
};
