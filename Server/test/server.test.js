// Integrationstests: starten den echten Server in einer temporären Kopie,
// damit uploads/ und data/ im Projekt unberührt bleiben.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const AdmZip = require('adm-zip');

const ROOT = path.join(__dirname, '..');
const USER = 'tester';
const PASS = 'geheim';
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function startServer(password = PASS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readlater-test-'));
  for (const f of ['server.js', 'auth.js', 'favicon.svg', 'routes']) {
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');

  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), BASIC_AUTH_USERNAME: USER, BASIC_AUTH_PASSWORD: password },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((r) => child.once('exit', r));
      child.kill();
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };

  const base = `http://127.0.0.1:${port}`;
  let ip = 0;
  // Jede Anfrage bekommt eine eigene IP, damit das Rate-Limit nicht stört
  const request = (url, { headers, ...options } = {}) => fetch(base + url, {
    redirect: 'manual',
    ...options,
    headers: { authorization: basic(USER, password), 'x-forwarded-for': `10.0.${ip >> 8}.${ip++ & 255}`, ...headers },
  });

  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) return { request, stop, dir };
    } catch { /* Server startet noch */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  await stop();
  throw new Error('Server ist nicht gestartet');
}

function zipOf(files) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile('tmp.txt', Buffer.from(content));
    zip.getEntry('tmp.txt').entryName = name; // erlaubt auch bösartige Namen
  }
  return zip.toBuffer();
}

const upload = (server, title, files, headers = {}) => server.request(`/upload?title=${title}`, {
  method: 'POST',
  headers: { 'content-type': 'application/zip', ...headers },
  body: zipOf(files),
});

const form = (server, url, fields) => server.request(url, { method: 'POST', body: new URLSearchParams(fields) });

const ARTICLE = { 'article.html': '<html><body><h1>Titel</h1><p>Hallo Leseliste</p></body></html>' };

test('ReadLater-Server', async (t) => {
  const server = await startServer();
  t.after(server.stop);

  await t.test('/health braucht keine Anmeldung', async () => {
    const res = await server.request('/health', { headers: { authorization: '' } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await res.json()).status, 'ok');
  });

  await t.test('ohne oder mit falschem Passwort gibt es 401', async () => {
    for (const authorization of ['', basic(USER, 'falsch')]) {
      const res = await server.request('/content/x', { headers: { authorization } });
      assert.strictEqual(res.status, 401);
    }
    const res = await upload(server, 'x', ARTICLE, { authorization: '' });
    assert.strictEqual(res.status, 401);
  });

  await t.test('E-Reader ohne Anmeldung: 401 mit Basic-Challenge und Loginformular', async () => {
    const res = await server.request('/ereader/?hide=read', { headers: { authorization: '' } });
    assert.strictEqual(res.status, 401);
    assert.match(res.headers.get('www-authenticate'), /^Basic/);
    const html = await res.text();
    assert.match(html, /name="password"/);
    assert.match(html, /value="\/ereader\/\?hide=read"/);
  });

  await t.test('Login setzt ein Cookie, das nur für den E-Reader gilt', async () => {
    const login = (password, back) => server.request('/ereader/login', {
      method: 'POST',
      headers: { authorization: '' },
      body: new URLSearchParams({ username: USER, password, back }),
    });

    const wrong = await login('falsch', '/ereader/');
    assert.strictEqual(wrong.status, 401);
    assert.strictEqual(wrong.headers.get('set-cookie'), null);

    const res = await login(PASS, '//example.com');
    assert.strictEqual(res.status, 303);
    assert.strictEqual(res.headers.get('location'), '/ereader/');
    const setCookie = res.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/);

    const headers = { authorization: '', cookie: setCookie.split(';')[0] };
    assert.strictEqual((await server.request('/ereader/', { headers })).status, 200);
    assert.strictEqual((await server.request('/upload', { method: 'POST', headers })).status, 401);

    const forged = { authorization: '', cookie: `${headers.cookie}x` };
    assert.strictEqual((await server.request('/ereader/', { headers: forged })).status, 401);
  });

  await t.test('/ leitet zum E-Reader weiter', async () => {
    const res = await server.request('/');
    assert.strictEqual(res.headers.get('location'), '/ereader/');
  });

  await t.test('Upload entpackt den Artikel und zeigt ihn an', async () => {
    const res = await upload(server, 'Test_Artikel', ARTICLE);
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await res.json()).title, 'Test_Artikel');

    const redirect = await server.request('/ereader/read/Test_Artikel');
    assert.strictEqual(redirect.headers.get('location'), '/ereader/read/Test_Artikel/1');
    const page = await server.request('/ereader/read/Test_Artikel/1');
    const html = await page.text();
    assert.match(html, /Hallo Leseliste/);
    assert.match(html, /<meta name="generator" content="ReadLater dev">/);
    assert.strictEqual((await server.request('/content/Test_Artikel/article.html')).status, 200);
  });

  await t.test('Upload als multipart funktioniert', async () => {
    const body = new FormData();
    body.append('zip', new Blob([zipOf(ARTICLE)]), 'a.zip');
    const res = await server.request('/upload?title=Multipart', { method: 'POST', body });
    assert.strictEqual(res.status, 200);
  });

  await t.test('gefährliche oder leere Uploads werden abgelehnt', async () => {
    assert.strictEqual((await upload(server, 'exe', { 'a.exe': 'x' })).status, 400);
    assert.strictEqual((await upload(server, 'slip', { '../evil.txt': 'x' })).status, 400);
    assert.strictEqual((await server.request('/upload', { method: 'POST' })).status, 400);
    assert.ok(!fs.existsSync(path.join(server.dir, 'data', 'content', 'evil.txt')));
    assert.ok(!fs.existsSync(path.join(server.dir, 'data', 'content', 'slip')));
  });

  await t.test('Titel kann nicht aus data/content/ ausbrechen', async () => {
    const res = await upload(server, encodeURIComponent('../../boese'), ARTICLE);
    const { title } = await res.json();
    assert.ok(!/[\\/]|\.\./.test(title));
    assert.ok(fs.existsSync(path.join(server.dir, 'data', 'content', title)));
  });

  await t.test('ungültige und unbekannte Artikel', async () => {
    assert.strictEqual((await server.request('/ereader/read/a%3Cb/1')).status, 400);
    assert.strictEqual((await server.request('/ereader/read/gibtsnicht/1')).status, 404);
  });

  await t.test('Favoriten leiten nicht auf fremde Seiten weiter', async () => {
    const res = await form(server, '/ereader/fav', { slug: 'Test_Artikel', page: '1', back: '//example.com' });
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.headers.get('location'), '/ereader/');
  });

  await t.test('Label anlegen', async () => {
    const res = await form(server, '/ereader/labels', { name: 'Technik' });
    assert.strictEqual(res.status, 302);
    assert.match(await (await server.request('/ereader/labels')).text(), /Technik/);
  });

  await t.test('keine Dateien außerhalb von data/content/ abrufbar', async () => {
    const res = await server.request('/ereader/content/..%2F..%2Fserver.js');
    assert.strictEqual(res.status, 403);
  });

  await t.test('elfter Upload derselben IP wird gebremst', async () => {
    const send = () => server.request('/upload', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.1' } });
    for (let i = 0; i < 10; i++) assert.strictEqual((await send()).status, 400);
    assert.strictEqual((await send()).status, 429);
  });
});

test('Passwort mit Doppelpunkt', async (t) => {
  const server = await startServer('ge:heim');
  t.after(server.stop);
  assert.strictEqual((await server.request('/ereader/')).status, 200);
});
