'use strict';
const { createApp } = require('./src/app');
const { seedIfEmpty } = require('./src/seed');

const { app, store } = createApp();
if (process.env.ENTWINE_SEED !== 'off' && seedIfEmpty(store)) {
  console.log('First run: demo accounts created (see README).');
}

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Entwine is running at http://localhost:${port}`));
