'use strict';
/**
 * Vercel entry point. vercel.json sends every request that isn't a static file here.
 * Vercel keeps no files between instances, so unless a persistent data folder is set
 * this runs as a preview: demo accounts are created on start and data resets.
 */
const { createApp } = require('../src/app');
const { seedIfEmpty } = require('../src/seed');

const { app, store, demo } = createApp();
if (demo) seedIfEmpty(store);

module.exports = app;
