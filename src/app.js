// SPDX-License-Identifier: GPL-3.0-only
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function createApp(file) {
  let items = [];
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(items, null, 2));
    fs.renameSync(file + '.tmp', file);
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false }));
  // Einfacher Schutz gegen Formulare von fremden Seiten
  app.use((req, res, next) => {
    if (req.method === 'POST' && req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403);
    next();
  });

  const row = (i) => `<li class="${i.read ? 'read' : ''}">
<a href="${esc(i.url)}" rel="noreferrer">${esc(i.title)}</a><small>${esc(new URL(i.url).hostname)}</small>
<form method="post" action="/items/${i.id}/toggle"><button>${i.read ? 'Als ungelesen markieren' : 'Als gelesen markieren'}</button></form>
<form method="post" action="/items/${i.id}/delete"><button>Löschen</button></form></li>`;

  const page = (error = '') => `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>read-later</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#eef2f0,#14211e);--fg:light-dark(#14211e,#e6eeea);--mark:light-dark(#ffe45c,#6b5c00)}
body{background:var(--bg);color:var(--fg);font:1.05rem/1.6 Georgia,serif;max-width:38rem;margin:auto;padding:2rem 1rem}
h1{font-size:3rem;display:inline-block;background:linear-gradient(transparent 60%,var(--mark) 60%)}
input,button{font:inherit;padding:.4rem .6rem}input{width:100%;box-sizing:border-box;margin-bottom:.5rem}
ul{list-style:none;padding:0}li{border-top:1px solid;padding:1rem 0}li a{color:inherit;font-size:1.25rem;overflow-wrap:anywhere}
small{display:block}li form{display:inline}li button{font-size:.85rem}.read a{text-decoration:line-through;opacity:.6}
</style></head><body><h1>read-later</h1>
<form method="post" action="/items">
<label>Adresse<input name="url" type="url" required placeholder="https://example.com/artikel"></label>
<label>Titel (optional)<input name="title" maxlength="200"></label>
<button>Speichern</button></form>
${error ? `<p role="alert">${esc(error)}</p>` : ''}
<ul>${items.map(row).join('') || '<li>Noch nichts gespeichert. Füge oben deinen ersten Link ein.</li>'}</ul>
</body></html>`;

  app.get('/', (req, res) => res.send(page()));
  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  app.post('/items', (req, res) => {
    const url = URL.parse(String(req.body?.url ?? '').trim());
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      return res.status(400).send(page('Bitte eine gültige http- oder https-Adresse eingeben.'));
    }
    const title = String(req.body.title ?? '').trim().slice(0, 200) || url.href;
    items.unshift({ id: randomUUID(), url: url.href, title, read: false });
    save();
    res.redirect(303, '/');
  });

  app.post('/items/:id/:action', (req, res) => {
    const i = items.findIndex((x) => x.id === req.params.id);
    const { action } = req.params;
    if (i < 0 || !['toggle', 'delete'].includes(action)) return res.sendStatus(404);
    if (action === 'toggle') items[i].read = !items[i].read;
    else items.splice(i, 1);
    save();
    res.redirect(303, '/');
  });

  return app;
}

module.exports = { createApp };
