// Netlify Server entry point: runs the Express app as it is (settings in netlify.toml).
// Netlify keeps no files between instances (/tmp is wiped when the server stops after
// 5 idle minutes), so unless a persistent data folder is set this runs as a clearly
// labelled preview with demo accounts.
import path from 'node:path';
import appModule from '../../src/app.js';
import seedModule from '../../src/seed.js';

process.env.NODE_ENV = 'production';
process.env.ENTWINE_DATA_DIR ||= '/tmp/entwine';
process.env.ENTWINE_PREVIEW ||= 'on';
// Email links: the project's own address (set ENTWINE_BASE_URL in Netlify, or Netlify's URL).
process.env.ENTWINE_BASE_URL ||= process.env.URL || '';

// Netlify bundles the app's code into this file, so find views/ and public/ from here.
const { app, store, demo } = appModule.createApp({ root: path.join(import.meta.dirname, '../..') });
if (demo) seedModule.seedIfEmpty(store);

export default app;
// Netlify bundles our own code but not installed packages, so ship those too.
export const config = { includedFiles: ['../../views/**', '../../public/**', '../../node_modules/**'] };
