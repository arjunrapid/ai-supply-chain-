// Netlify Server entry point: runs the Express app as it is (settings in netlify.toml).
// Netlify keeps no files between instances (/tmp is wiped when the server stops after
// 5 idle minutes), so unless a persistent data folder is set this runs as a clearly
// labelled preview with demo accounts.
import appModule from '../../src/app.js';
import seedModule from '../../src/seed.js';

process.env.NODE_ENV = 'production';
process.env.ENTWINE_DATA_DIR ||= '/tmp/entwine';
process.env.ENTWINE_PREVIEW ||= 'on';
// Email links: the project's own address (set ENTWINE_BASE_URL in Netlify, or Netlify's URL).
process.env.ENTWINE_BASE_URL ||= process.env.URL || '';

const { app, store, demo } = appModule.createApp();
if (demo) seedModule.seedIfEmpty(store);

export default app;
export const config = { includedFiles: ['../../views/**', '../../public/**'] };
