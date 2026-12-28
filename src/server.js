// SPDX-License-Identifier: GPL-3.0-only
const path = require('node:path');
const { createApp } = require('./app');

const port = process.env.PORT || 3003;
const file = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'items.json');
const server = createApp(file).listen(port, () => console.log(`read-later: http://localhost:${port}`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.close(() => process.exit(0)));
