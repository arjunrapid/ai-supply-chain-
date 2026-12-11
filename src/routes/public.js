'use strict';
const express = require('express');
const C = require('../catalog');

module.exports = function publicRoutes() {
  const r = express.Router();

  r.get('/', (req, res) => {
    res.render('index', { title: 'Entwine — know your future, together' });
  });

  r.get('/hospitals', (req, res) => {
    const borough = C.HOSPITALS.some(h => h.borough === req.query.borough) ? req.query.borough : '';
    const pkg = C.PACKAGES.some(p => p.id === req.query.service) ? req.query.service : '';
    const hospitals = C.HOSPITALS.filter(h =>
      (!borough || h.borough === borough) && (!pkg || (h.prices[pkg] !== undefined && h.prices[pkg] !== null)));
    res.render('hospitals', { title: 'NYC testing locations — Entwine', hospitals, borough, pkg });
  });

  r.get('/privacy', (req, res) => res.render('privacy', { title: 'Privacy & consent — Entwine' }));

  return r;
};
