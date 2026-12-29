'use strict';

/*
 * E-Reader Router for Express
 * ============================
 * Integrates e-Reader functionality into the main server.
 * Serves paginated articles from the server's content directory.
 *
 * Endpoints:
 *   GET /ereader/           - List all articles
 *   GET /ereader/read/:slug/:page - Read article page
 *   POST /ereader/fav       - Toggle favorite status
 *
 * Content structure: Each article is a subdirectory in CONTENT_DIR
 *                     containing an artikel.html file (from ZIP uploads)
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { BUILD_INFO } = require('./buildInfo');

const router = express.Router();

// Database connection
let FAV_DB = null;

// Configuration - will be set when router is mounted
let CONFIG = {
  contentDir: null,  // Will be set to server's CONTENT_DIR
  pageHeight: 510,   // 688px - 62px Header - 54px body padding - 24px main padding - 30px pageinfo = 510px
  charsPerLine: 43,  // 520px / ~12px per char (Georgia 20px avg ~12px, 520/12=43.3)
  lineHeight: 32,     // 20px font-size * 1.6 line-height from CSS
  contentWidth: 520,   // nutzbare Textbreite in px (Bilder werden darauf skaliert)
  maxImgHeight: 400,   // Bilder werden per CSS auf diese Höhe begrenzt (siehe CSS unten)
  imgHeightFactor: 0.4, // nur noch Fallback, wenn Bild keine width/height hat // 1080*0.4+20=452px, passt mit Titel (55px) auf Seite: 452+55=507<510
};

// --- Input Validation Helpers ---

const SLUG_REGEX = /^[a-zA-Z0-9_\s\-.]{1,100}$/;

function validateSlug(slug) {
  if (typeof slug !== 'string') return null;
  if (!SLUG_REGEX.test(slug)) return null;
  if (slug.includes('..')) return null;
  return slug;
}

function validateId(id) {
  const parsed = parseInt(id, 10);
  if (isNaN(parsed) || parsed <= 0) return null;
  return parsed;
}

function validatePage(page, maxPages = 10000) {
  const parsed = parseInt(page, 10);
  if (isNaN(parsed) || parsed < 1 || parsed > maxPages) return null;
  return parsed;
}

function validateLabelName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) return null;
  // Erlaube alphanumerische Zeichen, Leerzeichen, Umlaute, Bindestriche, Unterstriche, Punkte
  if (!/^[a-zA-Z0-9_\-\. äöüÄÖÜß]+$/.test(trimmed)) return null;
  return trimmed;
}

// Set configuration from parent server
function configure(contentDir, db) {
  CONFIG.contentDir = contentDir;
  FAV_DB = db;
  initDatabase();
}

// Initialize database tables
function initDatabase() {
  if (!FAV_DB) return;
  FAV_DB.run(`
    CREATE TABLE IF NOT EXISTS favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      page INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(slug, page)
    )
  `, (err) => {
    if (err) {
      console.error('Error creating favorites table:', err);
    } else {
      console.log('Favorites table ready');
    }
  });
  FAV_DB.run(`
    CREATE TABLE IF NOT EXISTS labels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE
    )
  `, (err) => err && console.error('Error creating labels table:', err));
  FAV_DB.run(`
    CREATE TABLE IF NOT EXISTS article_labels (
      article_slug TEXT NOT NULL,
      label_id INTEGER NOT NULL,
      PRIMARY KEY (article_slug, label_id)
    )
  `, (err) => err && console.error('Error creating article_labels table:', err));
  FAV_DB.run(`
    CREATE TABLE IF NOT EXISTS reading_progress (
      slug TEXT PRIMARY KEY,
      last_page INTEGER NOT NULL DEFAULT 1,
      finished INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `, (err) => err && console.error('Error creating reading_progress table:', err));
}

/* ------------------------------------------------------------------ */
/* HTML Processing and Pagination                                      */
/* ------------------------------------------------------------------ */

const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'figure', 'figcaption',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'div', 'section', 'article', 'aside', 'dl', 'dt', 'dd',
  'nav', 'header', 'footer', 'main', 'address', 'form', 'fieldset', 'legend',
  'details', 'summary', 'menu', 'dialog',
  'a-collapse',
]);
const VOID_BLOCKS = new Set(['hr', 'img']);

function extractBody(html) {
  const m = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  return m ? m[1] : html;
}

function cleanDoc(html) {
  return html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<svg[\s\S]*?<\/svg>/gi, '')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
      .replace(/<(script|style|link|meta)\b[^>]*>/gi, '')
      // Entferne .meta div (heise.de Export-Info)
      .replace(/<div[^>]*class="meta"[^>]*>.*?<\/div>/gis, '');
}

// Reine Wrapper-Elemente: werden "durchsichtig" behandelt, damit ihre Kinder
// (p, h3, figure, ...) einzeln als Blöcke paginiert werden können. Sonst landet
// der ganze Artikel in EINEM riesigen Block (z.B. <div id="readability-page-1">).
// header/footer gehören dazu, weil das Reader-CSS diese Tags sonst als
// Navigationsleiste bzw. fixierte Fußleiste darstellen würde.
const WRAPPER_TAGS = new Set(['div', 'article', 'section', 'main', 'header', 'footer']);

function splitTopBlocks(html) {
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  const blocks = [];
  let cur = '';
  let depth = 0;
  let last = 0;
  let m;

  const flush = () => {
    if (cur.trim()) blocks.push(cur.trim());
    cur = '';
  };

  while ((m = tagRe.exec(html)) !== null) {
    cur += html.slice(last, m.index);
    last = tagRe.lastIndex;

    const tag = m[0];
    const name = m[1].toLowerCase();
    const isClose = tag[1] === '/';

    // Wrapper auf oberster Ebene: Tag verwerfen, Inhalt durchreichen
    if (WRAPPER_TAGS.has(name) && depth === 0) {
      flush();
      continue;
    }

    if (!BLOCK_TAGS.has(name)) {
      cur += tag;
      continue;
    }

    if (isClose) {
      cur += tag;
      depth = Math.max(0, depth - 1);
      if (depth === 0) flush();
    } else if (VOID_BLOCKS.has(name)) {
      if (depth === 0) { flush(); cur += tag; flush(); }
      else { cur += tag; }
    } else {
      if (depth === 0) flush();
      cur += tag;
      depth++;
    }
  }
  cur += html.slice(last);
  flush();
  return blocks;
}

// Höhe eines <img> wie im Browser: auf Textbreite skaliert, per max-height gedeckelt
function imageHeight(html) {
  const tag = html.match(/<img\b[^>]*>/i);
  const t = tag ? tag[0] : '';
  const w = parseInt((t.match(/\bwidth="(\d+)"/i) || [])[1], 10);
  const h = parseInt((t.match(/\bheight="(\d+)"/i) || [])[1], 10);
  let height;
  if (w > 0 && h > 0) {
    const shownWidth = Math.min(w, CONFIG.contentWidth);
    height = shownWidth * h / w;
  } else if (h > 0) {
    height = h * CONFIG.imgHeightFactor;
  } else {
    height = 300;
  }
  return Math.min(height, CONFIG.maxImgHeight);
}

// Schätzt die visuelle Höhe eines HTML-Blocks in Pixeln (inkl. CSS-Margins & Padding)
function estimateBlockHeight(block) {
  const tagMatch = block.match(/^<([a-zA-Z][a-zA-Z0-9-]*)\b/);
  const tagName = tagMatch ? tagMatch[1].toLowerCase() : '';
  const baseFontSize = 20; // aus CSS

  // Spezialbehandlung für .meta div (heise.de Export)
  if (tagName === 'div' && block.includes('class="meta"')) {
    const textContent = block.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (textContent.length === 0) return 20;
    const lines = Math.ceil(textContent.length / CONFIG.charsPerLine);
    // .meta CSS: font-size: 0.85rem (17px), line-height: 1.6 (27.2px), margin-bottom: 2rem (40px), padding-bottom: 0.75rem (15px), border: 1px
    const fontSize = 0.85 * baseFontSize; // 17px
    const lineHeightVal = 1.6 * fontSize; // 27.2px
    const textHeight = lines * lineHeightVal;
    const marginBottom = 2 * baseFontSize; // 40px
    const paddingBottom = 0.75 * baseFontSize; // 15px
    const border = 1;
    return Math.round(textHeight + marginBottom + paddingBottom + border);
  }

  if (tagName === 'img') {
    return imageHeight(block) + 20;
  }

  if (tagName === 'figure') {
    const hasImg = /<img\b/i.test(block);
    const imgH = hasImg ? imageHeight(block) : 0;
    const caption = block.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i);
    let capH = 0;
    if (caption) {
      const capText = caption[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (capText) capH = Math.ceil(capText.length / CONFIG.charsPerLine) * CONFIG.lineHeight;
    }
    return Math.round(imgH + capH + 24); // 24px Figure-Margins/Puffer
  }

  // Überschriften: eigene line-height und Margins aus CSS
  if (tagName.startsWith('h')) {
    const level = parseInt(tagName.substring(1), 10) || 1;
    const textLength = block.replace(/<[^>]*>/g, '').length;
    const lines = Math.ceil(textLength / CONFIG.charsPerLine);

    let fontSize, lineHeightVal, marginTop, marginBottom, extraHeight = 0;
    if (level === 1) {
      fontSize = 1.4 * baseFontSize;
      lineHeightVal = 1.25 * fontSize;
      marginTop = 0.4 * baseFontSize;
      marginBottom = 0.2 * baseFontSize;
    } else if (level === 2) {
      fontSize = 1.25 * baseFontSize;
      lineHeightVal = 1.25 * fontSize;
      marginTop = 0.4 * baseFontSize;
      marginBottom = 0.2 * baseFontSize;
      extraHeight = 5; // border 1px + padding-bottom 4px
    } else {
      fontSize = 1.25 * baseFontSize;
      lineHeightVal = 1.25 * fontSize;
      marginTop = 0.4 * baseFontSize;
      marginBottom = 0.2 * baseFontSize;
    }

    const textHeight = lines * lineHeightVal;
    return Math.round(marginTop + textHeight + marginBottom + extraHeight);
  }

  // Blockquote: margin + padding
  if (tagName === 'blockquote') {
    const textContent = block.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (textContent.length === 0) return CONFIG.lineHeight + 30;
    const lines = Math.ceil(textContent.length / CONFIG.charsPerLine);
    const textHeight = lines * CONFIG.lineHeight;
    return Math.round(textHeight + 18 + 12); // margin 0.9em=18px + padding 6+6=12px
  }

  // Listen (ul, ol)
  if (tagName === 'ul' || tagName === 'ol') {
    const textContent = block.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (textContent.length === 0) return CONFIG.lineHeight;
    const lines = Math.ceil(textContent.length / CONFIG.charsPerLine);
    const textHeight = lines * CONFIG.lineHeight;
    return Math.round(textHeight + 14); // margin-bottom 0.7em = 14px
  }

  // List items
  if (tagName === 'li') {
    const textContent = block.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (textContent.length === 0) return CONFIG.lineHeight;
    const lines = Math.ceil(textContent.length / CONFIG.charsPerLine);
    const textHeight = lines * CONFIG.lineHeight;
    return Math.round(textHeight + 12); // margin-bottom 0.6em = 12px (from p,li rule)
  }

  // Absätze und andere Textblöcke
  const textContent = block.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (textContent.length === 0) return CONFIG.lineHeight;

  const lines = Math.ceil(textContent.length / CONFIG.charsPerLine);
  const textHeight = lines * CONFIG.lineHeight;
  return Math.round(textHeight + 12); // margin-bottom 0.6em = 12px
}

const MIN_FILL_LINES = 2; // Absatz nur teilen, wenn mind. so viele Zeilen noch auf die Seite passen

function isSplittableText(block) {
  return /^<(p|blockquote|ul|ol|li|div|pre)\b/i.test(block) && !/<(img|figure|table)\b/i.test(block);
}

// Teilt einen Textblock so, dass der erste Teil in `room` Pixel passt (HTML bleibt wohlgeformt)
function splitToFit(block, room) {
  const maxLines = Math.floor((room - 12) / CONFIG.lineHeight);
  if (maxLines < MIN_FILL_LINES) return null;
  for (let target = maxLines * CONFIG.charsPerLine; target >= MIN_FILL_LINES * CONFIG.charsPerLine; target -= 4) {
    const res = findBestSplit(block, target);
    if (!res || res.splitAt <= 0 || res.splitAt >= block.length) continue;
    let head = block.substring(0, res.splitAt);
    let tail = block.substring(res.splitAt);
    if (!tail.replace(/<[^>]*>/g, '').trim()) return null;
    const open = openTags(head);
    head += open.slice().reverse().map((t) => `</${t.name}>`).join('');
    tail = open.map((t) => t.html).join('') + tail;
    // Schätzung des Kopfteils muss wirklich in den Restplatz passen
    if (estimateBlockHeight(head) <= room) return [head, tail];
  }
  return null;
}

function paginate(blocks) {
  const pages = [];
  let cur = [];
  let height = 0;
  const PAGE_HEIGHT = CONFIG.pageHeight;

  const newPage = () => {
    if (cur.length) pages.push(cur.join('\n'));
    cur = [];
    height = 0;
  };

  const queue = blocks.slice();
  while (queue.length) {
    const b = queue.shift();
    const blockHeight = estimateBlockHeight(b);

    // Passt komplett auf die aktuelle Seite
    if (height + blockHeight <= PAGE_HEIGHT) {
      // Überschrift nicht allein am Seitenende stehen lassen
      if (/^<h[1-6]\b/i.test(b) && queue.length && cur.length > 0 &&
          height + blockHeight + CONFIG.lineHeight * 2 > PAGE_HEIGHT) {
        newPage();
      }
      cur.push(b);
      height += blockHeight;
      continue;
    }

    // Passt nicht: Textblock teilen, damit die Seite möglichst voll wird
    if (isSplittableText(b)) {
      const fit = splitToFit(b, PAGE_HEIGHT - height);
      if (fit) {
        cur.push(fit[0]);
        newPage();
        queue.unshift(fit[1]);
        continue;
      }
    }

    // Aktuelle Seite abschließen, Block auf neuer Seite versuchen
    if (cur.length > 0) {
      newPage();
      queue.unshift(b);
      continue;
    }

    // Block ist auch auf leerer Seite zu hoch: aufteilen, Teile direkt einsortieren
    if (blockHeight > PAGE_HEIGHT) {
      const parts = splitTallBlock(b, PAGE_HEIGHT);
      if (parts.length > 1) {
        for (const part of parts) {
          const ph = estimateBlockHeight(part);
          if (height + ph > PAGE_HEIGHT && cur.length > 0) newPage();
          cur.push(part);
          height += ph;
        }
        continue;
      }
    }
    cur.push(b);
    height += blockHeight;
  }

  if (cur.length) pages.push(cur.join('\n'));
  if (!pages.length) pages.push('<p>(Empty article)</p>');
  return pages;
}

function splitTallBlock(block, maxHeight) {
  const parts = [];
  const textContent = block.replace(/<[^>]*>/g, '').trim();

  if (textContent.length === 0) {
    return [block];
  }

  const currentHeight = estimateBlockHeight(block);
  const charHeightRatio = currentHeight / textContent.length;
  const targetCharsPerPage = Math.floor(maxHeight / charHeightRatio);

  let remaining = block;

  while (remaining && parts.length < 50) {
    const splitResult = findBestSplit(remaining, targetCharsPerPage);
    if (!splitResult || splitResult.splitAt === 0) {
      parts.push(remaining);
      break;
    }

    let head = remaining.substring(0, splitResult.splitAt);
    let tail = remaining.substring(splitResult.splitAt);
    const open = openTags(head);
    head += open.slice().reverse().map((t) => `</${t.name}>`).join('');
    tail = open.map((t) => t.html).join('') + tail;
    parts.push(head);
    remaining = tail;
  }

  if (remaining) {
    parts.push(remaining);
  }

  return parts;
}

// Liefert die am Ende von html noch offenen (nicht geschlossenen) Tags
function openTags(html) {
  const VOID = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col', 'source']);
  const stack = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const name = m[2].toLowerCase();
    if (VOID.has(name) || m[3] === '/') continue;
    if (m[1] === '/') {
      const i = stack.map((t) => t.name).lastIndexOf(name);
      if (i > -1) stack.length = i;
    } else {
      stack.push({ name, html: m[0] });
    }
  }
  return stack;
}

function findBestSplit(html, targetChars) {
  let charCount = 0;
  let pos = 0;
  let bestSplitPos = -1;
  let inTag = false;

  while (pos < html.length) {
    const c = html[pos];

    if (c === '<') {
      inTag = true;
      pos++;
      continue;
    }

    if (c === '>') {
      inTag = false;
      pos++;
      continue;
    }

    if (!inTag) {
      if (c.match(/\s/)) {
        if (charCount >= targetChars && bestSplitPos === -1) {
          bestSplitPos = pos + 1;
        }
      } else {
        charCount++;
      }
    }

    pos++;
  }

  if (bestSplitPos === -1) {
    bestSplitPos = findSafeSplitPosition(html, targetChars);
  }

  return bestSplitPos > 0 ? { splitAt: bestSplitPos } : null;
}

function findSafeSplitPosition(html, targetChars) {
  let charCount = 0;
  let pos = 0;
  let lastSafePos = 0;

  while (pos < html.length && charCount < targetChars) {
    if (html[pos] === '<') {
      const tagEnd = html.indexOf('>', pos);
      if (tagEnd === -1) break;
      pos = tagEnd + 1;
      lastSafePos = pos;
    } else {
      charCount++;
      lastSafePos = pos + 1;
      pos++;
    }
  }

  return lastSafePos;
}

/* ------------------------------------------------------------------ */
/* Article Management                                                   */
/* ------------------------------------------------------------------ */

function safeSlugPath(slug) {
  const validated = validateSlug(slug);
  if (!validated) return null;
  slug = validated;
  // Look for article in subdirectory with artikel.html
  const dirPath = path.join(CONFIG.contentDir, slug);
  if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    const htmlFile = path.join(dirPath, 'artikel.html');
    if (fs.existsSync(htmlFile)) {
      return htmlFile;
    }
    // Fallback: look for any .html file in the directory
    const files = fs.readdirSync(dirPath);
    for (const f of files) {
      if (f.toLowerCase().endsWith('.html')) {
        return path.join(dirPath, f);
      }
    }
  }
  // Also check for direct .html files in content dir (legacy)
  const directPath = path.join(CONFIG.contentDir, slug + '.html');
  if (fs.existsSync(directPath)) {
    return directPath;
  }
  return null;
}

function titleFromSlug(slug) {
  const t = slug.replace(/[-_]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const pageCache = new Map();

function getArticle(slug) {
  const file = safeSlugPath(slug);
  if (!file) return null;

  let st;
  try { st = fs.statSync(file); } catch { return null; }

  const cached = pageCache.get(slug);
  if (cached && cached.mtimeMs === st.mtimeMs) {
    return { slug, title: titleFromSlug(slug), pages: cached.pages };
  }

  let html;
  try { html = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const pages = paginate(splitTopBlocks(cleanDoc(extractBody(html))));
  pageCache.set(slug, { mtimeMs: st.mtimeMs, pages });
  return { slug, title: titleFromSlug(slug), pages };
}

function listContentDirs() {
  try {
    return fs.readdirSync(CONFIG.contentDir)
        .filter((f) => !f.startsWith('.readlater-'))
        .filter((f) => {
          const fullPath = path.join(CONFIG.contentDir, f);
          return fs.statSync(fullPath).isDirectory();
        })
        .sort((a, b) => a.localeCompare(b, 'de'));
  } catch { return []; }
}

function listArticles() {
  return listContentDirs()
      .map((dir) => ({
        slug: dir,
        file: safeSlugPath(dir)
      }))
      .filter((item) => item.file !== null)
      .map((item) => {
        const a = getArticle(item.slug);
        if (!a) return null;
        let date = 0;
        try { date = fs.statSync(item.file).mtimeMs; } catch { /* ignore */ }
        return { slug: a.slug, title: a.title, pageCount: a.pages.length, date };
      })
      .filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Favorites (SQLite-based)                                          */
/* ------------------------------------------------------------------ */

// Promise-based database helpers
function dbGet(sql, params) {
  return new Promise((resolve, reject) => {
    if (!FAV_DB) return resolve(null);
    FAV_DB.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
  });
}

function dbAll(sql, params) {
  return new Promise((resolve, reject) => {
    if (!FAV_DB) return resolve([]);
    FAV_DB.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows));
  });
}

function dbRun(sql, params) {
  return new Promise((resolve, reject) => {
    if (!FAV_DB) return resolve();
    FAV_DB.run(sql, params, (err) => err ? reject(err) : resolve());
  });
}

// Get all favorited page numbers for an article
async function getFavoritesForArticle(slug) {
  const rows = await dbAll('SELECT page FROM favorites WHERE slug = ?', [slug]);
  return rows.map(r => r.page);
}

// Get count of favorited pages for an article
async function getFavoritesCountForArticle(slug) {
  const row = await dbGet('SELECT COUNT(*) as count FROM favorites WHERE slug = ?', [slug]);
  return row ? row.count : 0;
}

// Check if a specific page is favorited
async function isPageFavorited(slug, page) {
  const row = await dbGet('SELECT 1 FROM favorites WHERE slug = ? AND page = ?', [slug, page]);
  return !!row;
}

// Toggle favorite status for a specific page
async function toggleFavorite(slug, page) {
  const exists = await isPageFavorited(slug, page);
  if (exists) {
    await dbRun('DELETE FROM favorites WHERE slug = ? AND page = ?', [slug, page]);
  } else {
    await dbRun('INSERT INTO favorites (slug, page) VALUES (?, ?)', [slug, page]);
  }
}

/* ------------------------------------------------------------------ */
/* Reading progress                                                    */
/* ------------------------------------------------------------------ */

async function getProgress(slug) {
  const row = await dbGet('SELECT last_page, finished FROM reading_progress WHERE slug = ?', [slug]);
  return row ? { lastPage: row.last_page, finished: !!row.finished } : null;
}

async function getAllProgress() {
  const rows = await dbAll('SELECT slug, last_page, finished, updated_at FROM reading_progress', []);
  return new Map(rows.map((r) => [r.slug, {
    lastPage: r.last_page,
    finished: !!r.finished,
    readAt: Date.parse(String(r.updated_at).replace(' ', 'T') + 'Z') || 0,
  }]));
}

// An article counts as read once its last page was opened
async function saveProgress(slug, nr, count) {
  await dbRun(`
    INSERT INTO reading_progress (slug, last_page, finished) VALUES (?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      last_page = excluded.last_page,
      finished = MAX(finished, excluded.finished),
      updated_at = CURRENT_TIMESTAMP`,
      [slug, nr, nr >= count ? 1 : 0]);
}

/* ------------------------------------------------------------------ */
/* Labels                                                          */
/* ------------------------------------------------------------------ */

function listLabels() {
  return dbAll(`
    SELECT c.id, c.name, COUNT(ac.article_slug) AS count
    FROM labels c LEFT JOIN article_labels ac ON ac.label_id = c.id
    GROUP BY c.id ORDER BY c.name COLLATE NOCASE`, []);
}

async function getLabelsBySlug() {
  const rows = await dbAll(`
    SELECT ac.article_slug AS slug, c.id, c.name
    FROM article_labels ac JOIN labels c ON c.id = ac.label_id
    ORDER BY c.name COLLATE NOCASE`, []);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.slug)) map.set(r.slug, []);
    map.get(r.slug).push({ id: r.id, name: r.name });
  }
  return map;
}

// Returns the id of the label with this name, creating it if needed
async function findOrCreateLabel(name) {
  name = validateLabelName(name);
  if (!name) return null;
  await dbRun('INSERT OR IGNORE INTO labels (name) VALUES (?)', [name]);
  const row = await dbGet('SELECT id FROM labels WHERE name = ?', [name]);
  return row ? row.id : null;
}

function safeBackUrl(back, fallback) {
  back = String(back || '');
  return back.startsWith('/') && !back.startsWith('//') ? back : fallback;
}

/* ------------------------------------------------------------------ */
/* Views                                                               */
/* ------------------------------------------------------------------ */

const esc = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    background: #fff; color: #111;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 20px; line-height: 1.6;
    padding-bottom: 84px;
  }
  header {
    display: flex; align-items: center; justify-content: space-between;
    gap: 10px; padding: 12px 14px; border-bottom: 2px solid #111;
  }
  header a {
    color: #111; text-decoration: none; font-size: 18px;
    padding: 8px 10px; white-space: nowrap;
  }
  header .title {
    flex: 1; font-size: 17px; text-align: center;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  header .progress { flex: 0 0 auto; line-height: 0; padding: 2px; }
  main { max-width: 42em; margin: 0 auto; padding: 20px 16px 10px; }
  main h1, main h2, main h3 { line-height: 1.25; margin: 0.4em 0 0.2em; }
  main h1 { font-size: 1.5em; }
  main h2 { font-size: 1.3em; border-bottom: 1px solid #bbb; padding-bottom: 4px; }
  main p, main li { margin: 0 0 0.7em; }
  main ul, main ol { margin: 0 0 0.9em 1.4em; }
  main img { max-width: 100%; max-height: 400px; width: auto; height: auto; display: block; margin: 0 auto; }
  main figure { margin: 0 0 0.7em; }
  main blockquote {
    margin: 0 0 0.9em; padding: 6px 14px;
    border-left: 4px solid #999; color: #333;
  }
  main pre { overflow-x: auto; font-size: 0.8em; }
  .pageinfo { text-align: center; color: #555; font-size: 15px; margin: 6px 0 0; }
  footer {
    position: fixed; bottom: 0; left: 0; right: 0;
    display: flex; border-top: 2px solid #111; background: #fff;
    align-items: center;
  }
  footer > *:not(.progress) {
    flex: 1;
    text-align: center;
  }
  footer .progress {
    flex: 0 0 auto;
    margin-left: auto;
    padding: 0 8px;
  }
  footer form { display: flex; justify-content: center; }
  footer a, footer button {
    display: block;
    min-height: 64px; padding: 10px 8px;
    font-family: Georgia, serif; font-size: 19px; color: #111;
    text-decoration: none;
    background: none; border: none; cursor: pointer;
  }
  footer .off { color: #bbb; }
  footer .fav-active { font-weight: bold; }
  .list { list-style: none; max-width: 42em; margin: 0 auto; }
  .list li { border-bottom: 1px solid #ccc; }
  .list a {
    display: flex; justify-content: space-between; align-items: baseline;
    gap: 12px; padding: 18px 6px; color: #111; text-decoration: none;
  }
  .list .name { font-size: 21px; }
  .list .meta { color: #555; font-size: 15px; white-space: nowrap; }
  .hint {
    max-width: 42em; margin: 24px auto; padding: 14px 16px;
    border: 2px dashed #999; font-size: 17px;
  }
  .fav-star { margin-right: 8px; }
  svg.tag { vertical-align: middle; margin-right: 2px; }
  .badge {
    display: inline-block; background: #ddd; color: #333; border-radius: 4px;
    font-size: 13px; line-height: 1.3; padding: 1px 7px; margin-left: 6px;
    vertical-align: middle;
  }
  header button, .labelpage input, .labelpage button, .labelpanel input, .labelpanel button {
    font-family: Georgia, serif; font-size: 16px; padding: 6px 8px;
    border: 1px solid #111; background: #fff; color: #111;
  }
  header form { display: flex; gap: 4px; }
  footer details { position: relative; flex: 1; }
  footer summary {
    list-style: none; cursor: pointer; text-align: center;
    min-height: 64px; padding: 10px 8px; font-size: 19px; line-height: 44px;
  }
  footer summary::-webkit-details-marker { display: none; }
  .labelpanel {
    position: fixed; bottom: 68px; left: 0; right: 0; margin: 0 auto; width: 22em; max-width: 94vw; max-height: 70vh;
    overflow-y: auto; background: #fff; border: 2px solid #111; padding: 10px 14px;
    text-align: left; font-size: 17px;
  }
  .labelpanel form { display: block; }
  .labelpanel label { display: block; padding: 6px 0; }
  .labelpanel input[type=checkbox] { width: 20px; height: 20px; margin-right: 8px; vertical-align: middle; }
  .labelpanel input[type=text] { width: 100%; margin: 6px 0; }
  .labelpanel button { display: inline-block; min-height: 0; padding: 6px 12px; font-size: 16px; }
  header .filterbox { flex: 1; display: flex; justify-content: flex-end; }
  header details.filter { position: relative; }
  header details.filter summary { list-style: none; cursor: pointer; font-size: 16px; border: 1px solid #111; padding: 6px 10px; }
  header details.filter summary::-webkit-details-marker { display: none; }
  header details.filter .labelpanel { position: absolute; right: 0; left: auto; top: 100%; bottom: auto; margin: 0; width: auto; min-width: 14em; z-index: 5; }
  .labelpanel a { display: block; padding: 8px 0; font-size: 17px; }
  .labelpanel a.on { font-weight: bold; }
  .labelpanel form button { display: block; width: 100%; text-align: left; border: none; min-height: 0; padding: 8px 0; font-size: 17px; }
  .labelpanel .newlabel { display: flex; gap: 6px; margin-top: 6px; }
  .labelpanel .newlabel input { flex: 1 1 auto; width: auto; margin: 0; min-width: 8em; }
  .labelpage ul { margin: 0; }
  .labelpage li { flex-wrap: wrap; }
  .labelpage ul { list-style: none; }
  .labelpage li { display: flex; gap: 8px; align-items: center; padding: 10px 0; border-bottom: 1px solid #ccc; }
  .labelpage li form { display: flex; gap: 6px; align-items: center; margin: 0; }
  .labelpage li .count { color: #555; font-size: 15px; white-space: nowrap; }
  .labelpage li .rename { flex: 1; }
  .labelpage li .rename input { flex: 1; min-width: 0; }
  .labelpage .create { display: flex; gap: 6px; margin-bottom: 18px; }
  .labelpage .create input { flex: 1; }
`;

const TAG_ICON = `<svg class="tag" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z" fill="none" stroke="#111" stroke-width="2" stroke-linejoin="round"/><circle cx="8" cy="8" r="1.6" fill="#111"/></svg>`;

function page(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${BUILD_INFO}">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

function progressSvg(nr, count) {
  const frac = count > 0 ? nr / count : 0;
  const r = 9;
  const c = 2 * Math.PI * r;
  return `<svg width="36" height="36" viewBox="0 0 24 24" role="img" aria-label="Page ${nr} of ${count}">
<circle cx="12" cy="12" r="${r}" fill="none" stroke="#ccc" stroke-width="3"/>
<circle cx="12" cy="12" r="${r}" fill="none" stroke="#111" stroke-width="3"
  stroke-dasharray="${(c * frac).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 12 12)"/>
<text x="12" y="15.2" text-anchor="middle" font-size="7" font-family="sans-serif" fill="#111">${nr}</text>
</svg>`;
}

function listUrl(activeLabel, hideRead) {
  const q = [];
  if (activeLabel) q.push(`label=${activeLabel}`);
  if (hideRead) q.push('hide=read');
  return '/ereader/' + (q.length ? '?' + q.join('&') : '');
}

function listView(articles, labels, activeLabel, hideRead) {
  // Most recently read first, then newest created, then by title
  const sorted = [...articles].sort(
      (a, b) => (b.readAt - a.readAt) || (b.date - a.date) || a.title.localeCompare(b.title, 'de')
  );
  const items = sorted.map((a) => `
<li><a href="/ereader/read/${encodeURIComponent(a.slug)}">
  <span class="name">${a.favCount > 0 ? `<span class="fav-star">&#9733; (${a.favCount})</span>` : ''}${esc(a.title)}${a.labels.map((c) => `<span class="badge">${esc(c.name)}</span>`).join('')}</span>
  <span class="meta">${a.finished ? '&#10003; ' : a.lastPage > 1 ? `${a.lastPage}/` : ''}${a.pageCount} S.</span>
</a></li>`).join('\n');

  const activeName = (labels.find((c) => c.id === activeLabel) || {}).name;
  const filterForm = `<details class="filter">
  <summary>${activeName ? esc(activeName) : 'All labels'} &#9662;</summary>
  <div class="labelpanel">
    <a href="${listUrl(0, hideRead)}"${activeLabel ? '' : ' class="on"'}>All labels</a>
    ${labels.map((c) => `<a href="${listUrl(c.id, hideRead)}"${c.id === activeLabel ? ' class="on"' : ''}>${esc(c.name)}</a>`).join('')}
  </div>
</details>`;

  const hint = articles.length
      ? ''
      : activeLabel
          ? '<div class="hint">No articles with this label.</div>'
          : '<div class="hint">No articles yet.<br>Upload ZIP files via /upload. New articles appear immediately.</div>';

  return page('Articles', `
<header><a href="/ereader/">&#9776; List</a><a href="/ereader/labels">${TAG_ICON} Labels</a><a href="${listUrl(activeLabel, !hideRead)}">${hideRead ? '&#9745;' : '&#9744;'} Hide read</a><span class="filterbox">${filterForm}</span></header>
<main><ul class="list">${items}</ul>${hint}</main>`);
}

function readView(article, nr, isFav, labels, assigned, openLabels) {
  const { slug, title, pages } = article;
  const count = pages.length;
  const back = `/ereader/read/${encodeURIComponent(slug)}/${nr}`;

  const prev = nr > 1
      ? `<a href="/ereader/read/${encodeURIComponent(slug)}/${nr - 1}">&#8249; Back</a>`
      : '<span class="off">&#8249; Back</span>';

  const next = nr < count
      ? `<a href="/ereader/read/${encodeURIComponent(slug)}/${nr + 1}">Next &#8250;</a>`
      : '<span class="off">Next &#8250;</span>';

  const favBtn = `
<form method="post" action="/ereader/fav">
  <input type="hidden" name="slug" value="${esc(slug)}">
  <input type="hidden" name="page" value="${nr}">
  <input type="hidden" name="back" value="${esc(back)}">
  <button type="submit" class="${isFav ? 'fav-active' : ''}">${isFav ? '&#9733;' : '&#9734;'}</button>
</form>`;

  const labelPanel = `
<details${openLabels ? ' open' : ''}>
  <summary aria-label="Labels">${TAG_ICON}${assigned.size ? ` ${assigned.size}` : ''}</summary>
  <div class="labelpanel">
    ${labels.map((c) => `<form method="post" action="/ereader/article-labels">
      <input type="hidden" name="slug" value="${esc(slug)}">
      <input type="hidden" name="back" value="${esc(back)}">
      <input type="hidden" name="toggle" value="${c.id}">
      <button type="submit">${assigned.has(c.id) ? '&#9745;' : '&#9744;'} ${esc(c.name)}</button>
    </form>`).join('')}
    <form method="post" action="/ereader/article-labels" class="newlabel">
      <input type="hidden" name="slug" value="${esc(slug)}">
      <input type="hidden" name="back" value="${esc(back)}">
      <input type="text" name="new_name" maxlength="60" placeholder="+ New label" required>
      <button type="submit">+</button>
    </form>
  </div>
</details>`;

  // Rewrite image paths to be absolute
  const pageWithFixedImages = pages.map(p => rewriteImagePaths(p, slug));

  return page(title, `
<main>
${pageWithFixedImages[nr - 1]}
<p class="pageinfo">Page ${nr} of ${count}</p>
</main>
<footer>
  <a href="/ereader/">&#9776; List</a>
  ${prev}
  ${labelPanel}
  ${favBtn}
  ${next}
  <span class="progress">${progressSvg(nr, count)}</span>
</footer>`);
}

/* ------------------------------------------------------------------ */
/* Express Route Handlers                                              */
/* ------------------------------------------------------------------ */

// Middleware to parse form data
router.use(express.urlencoded({ extended: true }));

// GET /ereader/ - List articles
router.get('/', async (req, res) => {
  try {
    const activeLabel = validateId(req.query.label) || 0;
    const hideRead = req.query.hide === 'read';
    const [labels, labelsBySlug, progress] = await Promise.all([listLabels(), getLabelsBySlug(), getAllProgress()]);
    let articles = listArticles().map((a) => {
      const p = progress.get(a.slug);
      return {
        ...a,
        labels: labelsBySlug.get(a.slug) || [],
        lastPage: p ? Math.min(p.lastPage, a.pageCount) : 1,
        finished: p ? p.finished : false,
        readAt: p ? p.readAt : 0,
      };
    });
    if (activeLabel) {
      articles = articles.filter((a) => a.labels.some((c) => c.id === activeLabel));
    }
    if (hideRead) {
      articles = articles.filter((a) => !a.finished);
    }
    // Fetch favorite counts for each article
    const articlesWithFavs = await Promise.all(
      articles.map(async (a) => ({
        ...a,
        favCount: await getFavoritesCountForArticle(a.slug)
      }))
    );
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.send(listView(articlesWithFavs, labels, activeLabel, hideRead));
  } catch (err) {
    res.status(500).set({
      'Content-Type': 'text/html; charset=utf-8',
    }).send(page('Error', `<main><pre>${esc(String((err && err.stack) || err))}</pre></main>`));
  }
});

// GET /ereader/read/:slug - Redirect to the last read page
router.get('/read/:slug', async (req, res) => {
  try {
    const slug = validateSlug(req.params.slug);
    if (!slug) {
      return res.status(400).set({'Content-Type': 'text/html; charset=utf-8'})
        .send(page('Invalid', '<main><p>Invalid slug.</p></main>'));
    }
    const article = getArticle(slug);
    const progress = article ? await getProgress(article.slug) : null;
    const nr = progress ? Math.min(Math.max(progress.lastPage, 1), article.pages.length) : 1;
    res.set('Cache-Control', 'no-store');
    res.redirect(`/ereader/read/${encodeURIComponent(req.params.slug)}/${nr}`);
  } catch (err) {
    sendError(res, err);
  }
});

// GET /ereader/read/:slug/:page - Read article
router.get('/read/:slug/:page', async (req, res) => {
  try {
    const slug = validateSlug(req.params.slug);
    if (!slug) {
      return res.status(400).set({'Content-Type': 'text/html; charset=utf-8'})
        .send(page('Invalid', '<main><p>Invalid slug.</p></main>'));
    }
    const article = getArticle(slug);
    if (!article) {
      return res.status(404).set({
        'Content-Type': 'text/html; charset=utf-8',
      }).send(page('Not found', `
<header><a href="/ereader/">&#9776; List</a><span class="title">Not found</span><span></span></header>
<main><p>This page does not exist.</p><p><a href="/ereader/">Back to list</a></p></main>`));
    }

    let nr = validatePage(req.params.page, article.pages.length);
    if (nr === null) {
      nr = 1;
    }
    if (nr < 1 || nr > article.pages.length) {
      nr = Math.min(Math.max(nr, 1), article.pages.length);
      return res.redirect(`/ereader/read/${encodeURIComponent(article.slug)}/${nr}`);
    }

    await saveProgress(article.slug, nr, article.pages.length);

    // Check if this specific page is favorited
    const isFav = await isPageFavorited(article.slug, nr);
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    const [labels, labelsBySlug] = await Promise.all([listLabels(), getLabelsBySlug()]);
    const assigned = new Set((labelsBySlug.get(article.slug) || []).map((c) => c.id));
    res.send(readView(article, nr, isFav, labels, assigned, req.query.labels === '1'));
  } catch (err) {
    res.status(500).set({
      'Content-Type': 'text/html; charset=utf-8',
    }).send(page('Error', `<main><pre>${esc(String((err && err.stack) || err))}</pre></main>`));
  }
});

// POST /ereader/fav - Toggle favorite for a specific page
router.post('/fav', async (req, res) => {
  try {
    const slug = validateSlug(req.body.slug);
    const page = validatePage(req.body.page);
    const back = req.body.back || '/ereader/';
    const safeBack = back.startsWith('/') && !back.startsWith('//') ? back : '/ereader/';

    if (!slug || !page) {
      return res.status(400).redirect('/ereader/');
    }

    if (!getArticle(slug)) {
      return res.redirect(safeBack);
    }

    await toggleFavorite(slug, page);
    res.redirect(safeBack);
  } catch (err) {
    res.status(500).redirect('/ereader/');
  }
});

function sendError(res, err) {
  res.status(500).set({
    'Content-Type': 'text/html; charset=utf-8',
  }).send(page('Error', `<main><pre>${esc(String((err && err.stack) || err))}</pre></main>`));
}

// GET /ereader/labels - Label management page
router.get('/labels', async (req, res) => {
  try {
    const labels = await listLabels();
    const items = labels.map((c) => `
<li>
  <form class="rename" method="post" action="/ereader/labels/${c.id}/rename">
    <input type="text" name="name" value="${esc(c.name)}" maxlength="60" required>
    <button type="submit">Rename</button>
  </form>
  <span class="count">${c.count} ${c.count === 1 ? 'article' : 'articles'}</span>
  <form method="post" action="/ereader/labels/${c.id}/delete"
        onsubmit="return confirm('Really delete this label?')">
    <button type="submit">Delete</button>
  </form>
</li>`).join('\n');
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.send(page('Labels', `
<header><a href="/ereader/">&#9776; List</a><span class="title">Labels</span><span></span></header>
<main class="labelpage">
  <form class="create" method="post" action="/ereader/labels">
    <input type="text" name="name" maxlength="60" placeholder="New label" required>
    <button type="submit">Create</button>
  </form>
  <ul>${items}</ul>
  ${labels.length ? '' : '<div class="hint">No labels yet.</div>'}
</main>`));
  } catch (err) { sendError(res, err); }
});

// POST /ereader/labels - Create label
router.post('/labels', async (req, res) => {
  try {
    const name = validateLabelName(req.body.name);
    if (name) {
      await findOrCreateLabel(name);
    }
    res.redirect('/ereader/labels');
  } catch (err) { sendError(res, err); }
});

// POST /ereader/labels/:id/rename
router.post('/labels/:id/rename', async (req, res) => {
  try {
    const name = validateLabelName(req.body.name);
    const id = validateId(req.params.id);
    if (name && id) {
      await dbRun('UPDATE OR IGNORE labels SET name = ? WHERE id = ?', [name, id]);
    }
    res.redirect('/ereader/labels');
  } catch (err) { sendError(res, err); }
});

// POST /ereader/labels/:id/delete
router.post('/labels/:id/delete', async (req, res) => {
  try {
    const id = validateId(req.params.id);
    if (!id) {
      return res.status(400).redirect('/ereader/labels');
    }
    await dbRun('DELETE FROM article_labels WHERE label_id = ?', [id]);
    await dbRun('DELETE FROM labels WHERE id = ?', [id]);
    res.redirect('/ereader/labels');
  } catch (err) { sendError(res, err); }
});

// POST /ereader/article-labels - Toggle one label of an article, or create+assign a new one
router.post('/article-labels', async (req, res) => {
  try {
    const slug = validateSlug(req.body.slug);
    const base = safeBackUrl(req.body.back, '/ereader/');
    const back = base + (base.includes('?') ? '&' : '?') + 'labels=1';
    if (!slug) return res.redirect(base);
    if (!getArticle(slug)) return res.redirect(base);
    const toggleId = validateId(req.body.toggle);
    if (toggleId > 0) {
      const has = await dbGet('SELECT 1 FROM article_labels WHERE article_slug = ? AND label_id = ?', [slug, toggleId]);
      if (has) {
        await dbRun('DELETE FROM article_labels WHERE article_slug = ? AND label_id = ?', [slug, toggleId]);
      } else {
        await dbRun(`INSERT OR IGNORE INTO article_labels (article_slug, label_id)
                     SELECT ?, id FROM labels WHERE id = ?`, [slug, toggleId]);
      }
    }
    const newId = await findOrCreateLabel(req.body.new_name);
    if (newId) {
      await dbRun('INSERT OR IGNORE INTO article_labels (article_slug, label_id) VALUES (?, ?)', [slug, newId]);
    }
    res.redirect(back);
  } catch (err) { sendError(res, err); }
});

// Helper to rewrite relative image paths in HTML
function rewriteImagePaths(html, slug) {
  // Match img tags with src attributes
  return html.replace(/<img([^>]*)src="([^"]*)"([^>]*)>/gi, (match, before, src, after) => {
    // Skip if already absolute URL
    if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('data:')) {
      return match;
    }
    // Rewrite relative path to /ereader/content/<slug>/<path>
    const safeSlug = encodeURIComponent(slug);
    const newSrc = `/ereader/content/${safeSlug}/${src}`;
    return `<img${before}src="${newSrc}"${after}>`;
  });
}

// Serve static files from content directory (images, etc.)
// Authentication is handled globally in server.js
router.get('/content/*splat', (req, res) => {
  const relativePath = req.params.splat.join('/');
  const filepath = path.join(CONFIG.contentDir, relativePath);

  // Security: prevent directory traversal and ensure file is within contentDir
  const resolvedContentDir = path.resolve(CONFIG.contentDir);
  const resolvedFilepath = path.resolve(filepath);
    // Resolve real path to handle symlinks and ensure the target is within contentDir
    let resolvedRealPath;
    try {
      resolvedRealPath = fs.realpathSync(filepath);
    } catch (e) {
      return res.status(403).send('Forbidden');
    }
    const separator = path.sep;
    if (!resolvedRealPath.startsWith(resolvedContentDir + separator) && resolvedRealPath !== resolvedContentDir) {
      return res.status(403).send('Forbidden');
    }

  // Security: File type validation (Whitelist)
  const ext = path.extname(filepath).toLowerCase();
  const allowedExtensions = ['.png', '.jpg', '.jpeg', '.gif', '.css', '.js', '.html', '.json', '.pdf'];
  if (!allowedExtensions.includes(ext)) {
    console.warn(`Unauthorized file type access attempt for ${relativePath}`);
    return res.status(415).send('Unsupported Media Type');
  }

  if (fs.existsSync(filepath)) {
    const stats = fs.statSync(filepath);
    if (stats.isFile()) {
      const content = fs.readFileSync(filepath);

      let contentType = 'application/octet-stream';
      if (filepath.endsWith('.html')) contentType = 'text/html; charset=utf-8';
      else if (filepath.endsWith('.css')) contentType = 'text/css';
      else if (filepath.endsWith('.js')) contentType = 'application/javascript';
      else if (filepath.endsWith('.png')) contentType = 'image/png';
      else if (filepath.endsWith('.jpg') || filepath.endsWith('.jpeg')) contentType = 'image/jpeg';
      else if (filepath.endsWith('.webp')) contentType = 'image/webp';
      else if (filepath.endsWith('.svg')) contentType = 'image/svg+xml';

      res.set({
        'Content-Type': contentType,
        'Cache-Control': contentType.startsWith('image/') ? 'public, max-age=86400' : 'no-store',
        'Content-Length': content.length
      });
      res.send(content);
      return;
    }
  }
  res.status(404).send('Not found');
});

// Export configure function, router, and core reader functions for testing
module.exports = {
  router,
  configure,
  // HTML processing and pagination
  extractBody,
  cleanDoc,
  splitTopBlocks,
  imageHeight,
  estimateBlockHeight,
  isSplittableText,
  splitToFit,
  paginate,
  splitTallBlock,
  openTags,
  findBestSplit,
  findSafeSplitPosition,
  // Validation helpers
  validateSlug,
  validateId,
  validatePage,
  validateLabelName,
  // Article management
  titleFromSlug,
  safeSlugPath,
  getArticle,
  listArticles,
  // Views
  rewriteImagePaths,
  safeBackUrl,
};
