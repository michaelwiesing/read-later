const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

test('speichert gültige Links und lehnt andere ab', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-'));
  const server = createApp(path.join(dir, 'items.json')).listen(0);
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (url) => fetch(`${base}/items`, { method: 'POST', body: new URLSearchParams({ url, title: '<b>x</b>' }), redirect: 'manual' });
  assert.strictEqual((await post('javascript:alert(1)')).status, 400);
  assert.strictEqual((await post('https://example.com')).status, 303);
  const html = await (await fetch(base)).text();
  assert.ok(html.includes('example.com') && !html.includes('<b>x</b>'));
});
