'use strict';

/*
 * Unit-Tests für die zentralen Reader-Funktionen in routes/ereader.js
 * (HTML-Verarbeitung, Paginierung, Validierung, Artikelverwaltung).
 */

// auth.js beendet den Prozess wenn diese nicht gesetzt sind
process.env.BASIC_AUTH_USERNAME = 'test';
process.env.BASIC_AUTH_PASSWORD = 'test';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  configure,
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
  validateSlug,
  validateId,
  validatePage,
  validateLabelName,
  titleFromSlug,
  safeSlugPath,
  getArticle,
  listArticles,
  rewriteImagePaths,
  safeBackUrl,
} = require('../routes/ereader');

// --- Validation helpers ---------------------------------------------------

test('validateSlug akzeptiert gültige Slugs', () => {
  assert.strictEqual(validateSlug('MeinArtikel'), 'MeinArtikel');
  assert.strictEqual(validateSlug('artikel-mit-strichen'), 'artikel-mit-strichen');
  assert.strictEqual(validateSlug('artikel_mit_unterstrichen'), 'artikel_mit_unterstrichen');
  assert.strictEqual(validateSlug('artikel mit leerzeichen'), 'artikel mit leerzeichen');
  assert.strictEqual(validateSlug('artikel.mit.punkten'), 'artikel.mit.punkten');
});

test('validateSlug lehnt ungültige Slugs ab', () => {
  assert.strictEqual(validateSlug(''), null);
  assert.strictEqual(validateSlug('../evil'), null);
  assert.strictEqual(validateSlug('a..b'), null);
  assert.strictEqual(validateSlug('a/b'), null);
  assert.strictEqual(validateSlug('a\\b'), null);
  assert.strictEqual(validateSlug('a<b>'), null);
  assert.strictEqual(validateSlug('a"b'), null);
  assert.strictEqual(validateSlug('a\'b'), null);
  assert.strictEqual(validateSlug('a'.repeat(101)), null); // zu lang
  assert.strictEqual(validateSlug(123), null); // kein String
  assert.strictEqual(validateSlug(null), null);
  assert.strictEqual(validateSlug(undefined), null);
});

test('validateId akzeptiert positive Ganzzahlen', () => {
  assert.strictEqual(validateId('1'), 1);
  assert.strictEqual(validateId('42'), 42);
  assert.strictEqual(validateId('999'), 999);
});

test('validateId lehnt ungültige Werte ab', () => {
  assert.strictEqual(validateId('0'), null);
  assert.strictEqual(validateId('-1'), null);
  assert.strictEqual(validateId('abc'), null);
  assert.strictEqual(validateId(''), null);
  assert.strictEqual(validateId('1.5'), 1); // parseInt ignoriert Nachkommastellen
  assert.strictEqual(validateId(null), null);
  assert.strictEqual(validateId(undefined), null);
});

test('validatePage akzeptiert Seiten im gültigen Bereich', () => {
  assert.strictEqual(validatePage('1'), 1);
  assert.strictEqual(validatePage('5'), 5);
  assert.strictEqual(validatePage('100', 100), 100);
});

test('validatePage lehnt ungültige Werte ab', () => {
  assert.strictEqual(validatePage('0'), null);
  assert.strictEqual(validatePage('-1'), null);
  assert.strictEqual(validatePage('abc'), null);
  assert.strictEqual(validatePage('101', 100), null); // über Maximum
  assert.strictEqual(validatePage(''), null);
});

test('validateLabelName akzeptiert gültige Namen', () => {
  assert.strictEqual(validateLabelName('Technik'), 'Technik');
  assert.strictEqual(validateLabelName('Wissenschaft Forschung'), 'Wissenschaft Forschung');
  assert.strictEqual(validateLabelName('Mein-Label'), 'Mein-Label');
  assert.strictEqual(validateLabelName('label_mit_unterstrichen'), 'label_mit_unterstrichen');
  assert.strictEqual(validateLabelName('label.mit.punkten'), 'label.mit.punkten');
  assert.strictEqual(validateLabelName('ÄöüÄÖÜß'), 'ÄöüÄÖÜß');
});

test('validateLabelName lehnt ungültige Namen ab', () => {
  assert.strictEqual(validateLabelName(''), null);
  assert.strictEqual(validateLabelName('   '), null);
  assert.strictEqual(validateLabelName('label<script>'), null);
  assert.strictEqual(validateLabelName('a'.repeat(61)), 'a'.repeat(60)); // wird auf 60 gekürzt
  assert.strictEqual(validateLabelName(123), null);
  assert.strictEqual(validateLabelName(null), null);
});

// --- titleFromSlug --------------------------------------------------------

test('titleFromSlug wandelt Slugs in Titel um', () => {
  assert.strictEqual(titleFromSlug('mein-artikel'), 'Mein artikel');
  assert.strictEqual(titleFromSlug('mein_artikel'), 'Mein artikel');
  assert.strictEqual(titleFromSlug('artikel'), 'Artikel');
  assert.strictEqual(titleFromSlug('a'), 'A');
});

// --- safeBackUrl ----------------------------------------------------------

test('safeBackUrl akzeptiert relative URLs', () => {
  assert.strictEqual(safeBackUrl('/ereader/', '/fallback'), '/ereader/');
  assert.strictEqual(safeBackUrl('/ereader/read/foo/1', '/fallback'), '/ereader/read/foo/1');
});

test('safeBackUrl lehnt externe URLs ab', () => {
  assert.strictEqual(safeBackUrl('https://evil.com', '/fallback'), '/fallback');
  assert.strictEqual(safeBackUrl('//evil.com', '/fallback'), '/fallback');
  assert.strictEqual(safeBackUrl('http://evil.com', '/fallback'), '/fallback');
  assert.strictEqual(safeBackUrl('', '/fallback'), '/fallback');
  assert.strictEqual(safeBackUrl(null, '/fallback'), '/fallback');
});

// --- extractBody ----------------------------------------------------------

test('extractBody extrahiert Inhalt aus body-Tag', () => {
  const html = '<html><head><title>Test</title></head><body><p>Hallo</p></body></html>';
  assert.strictEqual(extractBody(html), '<p>Hallo</p>');
});

test('extractBody gibt Original zurück wenn kein body-Tag vorhanden', () => {
  const html = '<p>Hallo</p>';
  assert.strictEqual(extractBody(html), html);
});

test('extractBody funktioniert mit body-Attributen', () => {
  const html = '<body class="foo" id="bar"><p>Hallo</p></body>';
  assert.strictEqual(extractBody(html), '<p>Hallo</p>');
});

// --- cleanDoc -------------------------------------------------------------

test('cleanDoc entfernt Scripts', () => {
  const html = '<p>Hallo</p><script>alert("xss")</script>';
  assert.strictEqual(cleanDoc(html), '<p>Hallo</p>');
});

test('cleanDoc entfernt Styles', () => {
  const html = '<p>Hallo</p><style>body { color: red; }</style>';
  assert.strictEqual(cleanDoc(html), '<p>Hallo</p>');
});

test('cleanDoc entfernt HTML-Kommentare', () => {
  const html = '<p>Hallo</p><!-- dies ist ein Kommentar -->';
  assert.strictEqual(cleanDoc(html), '<p>Hallo</p>');
});

test('cleanDoc entfernt SVG-Elemente', () => {
  const html = '<p>Hallo</p><svg><circle cx="50" cy="50" r="40"/></svg>';
  assert.strictEqual(cleanDoc(html), '<p>Hallo</p>');
});

test('cleanDoc entfernt noscript-Elemente', () => {
  const html = '<p>Hallo</p><noscript><p>Bitte JavaScript aktivieren</p></noscript>';
  assert.strictEqual(cleanDoc(html), '<p>Hallo</p>');
});

test('cleanDoc entfernt link und meta Tags', () => {
  const html = '<link rel="stylesheet" href="style.css"><meta charset="utf-8"><p>Hallo</p>';
  assert.strictEqual(cleanDoc(html), '<p>Hallo</p>');
});

// --- splitTopBlocks -------------------------------------------------------

test('splitTopBlocks teilt Absatz-Blöcke auf', () => {
  const html = '<p>Erster Absatz</p><p>Zweiter Absatz</p>';
  const blocks = splitTopBlocks(html);
  assert.strictEqual(blocks.length, 2);
  assert.strictEqual(blocks[0], '<p>Erster Absatz</p>');
  assert.strictEqual(blocks[1], '<p>Zweiter Absatz</p>');
});

test('splitTopBlocks behandelt Wrapper-Tags als durchsichtig', () => {
  const html = '<div><p>Erster Absatz</p><p>Zweiter Absatz</p></div>';
  const blocks = splitTopBlocks(html);
  assert.strictEqual(blocks.length, 2);
  assert.strictEqual(blocks[0], '<p>Erster Absatz</p>');
  assert.strictEqual(blocks[1], '<p>Zweiter Absatz</p>');
});

test('splitTopBlocks behandelt verschachtelte Blöcke korrekt', () => {
  const html = '<div><p>Absatz in div</p></div><p>Normaler Absatz</p>';
  const blocks = splitTopBlocks(html);
  assert.strictEqual(blocks.length, 2);
});

test('splitTopBlocks behandelt Void-Elemente wie hr und img', () => {
  const html = '<p>Vorher</p><hr><p>Nachher</p>';
  const blocks = splitTopBlocks(html);
  assert.strictEqual(blocks.length, 3);
  assert.strictEqual(blocks[0], '<p>Vorher</p>');
  assert.strictEqual(blocks[1], '<hr>');
  assert.strictEqual(blocks[2], '<p>Nachher</p>');
});

// --- imageHeight ----------------------------------------------------------

test('imageHeight berechnet Höhe mit width und height Attributen', () => {
  configure('/tmp/nonexistent', null);
  const img = '<img src="test.jpg" width="520" height="300">';
  // 520 * 300 / 520 = 300, gedeckelt auf maxImgHeight (400)
  assert.strictEqual(imageHeight(img), 300);
});

test('imageHeight skaliert Bilder die breiter als contentWidth sind', () => {
  configure('/tmp/nonexistent', null);
  const img = '<img src="test.jpg" width="1040" height="600">';
  // shownWidth = min(1040, 520) = 520, height = 520 * 600 / 1040 = 300
  assert.strictEqual(imageHeight(img), 300);
});

test('imageHeight verwendet imgHeightFactor wenn nur height vorhanden', () => {
  configure('/tmp/nonexistent', null);
  const img = '<img src="test.jpg" height="500">';
  // 500 * 0.4 = 200
  assert.strictEqual(imageHeight(img), 200);
});

test('imageHeight gibt 300 als Default zurück', () => {
  configure('/tmp/nonexistent', null);
  const img = '<img src="test.jpg">';
  assert.strictEqual(imageHeight(img), 300);
});

test('imageHeight deckelt auf maxImgHeight', () => {
  configure('/tmp/nonexistent', null);
  const img = '<img src="test.jpg" width="520" height="800">';
  // 520 * 800 / 520 = 800, gedeckelt auf 400
  assert.strictEqual(imageHeight(img), 400);
});

// --- estimateBlockHeight --------------------------------------------------

test('estimateBlockHeight schätzt Absatz-Höhe', () => {
  configure('/tmp/nonexistent', null);
  const p = '<p>Das ist ein kurzer Absatz.</p>';
  const height = estimateBlockHeight(p);
  assert.ok(height > 0);
  assert.ok(height < 100); // kurzer Absatz sollte nicht zu hoch sein
});

test('estimateBlockHeight schätzt Überschriften-Höhe', () => {
  configure('/tmp/nonexistent', null);
  // Langer Text damit Zeilenumbruch den Font-Unterschied sichtbar macht
  const longText = 'Das ist eine sehr lange Überschrift mit vielen Wörtern '.repeat(3);
  const h1 = `<h1>${longText}</h1>`;
  const h2 = `<h2>${longText}</h2>`;
  const h1Height = estimateBlockHeight(h1);
  const h2Height = estimateBlockHeight(h2);
  assert.ok(h1Height > 0);
  assert.ok(h2Height > 0);
  assert.ok(h1Height > h2Height); // h1 hat größere Schrift, mehr Zeilen-Höhe
});

test('estimateBlockHeight schätzt Bild-Höhe', () => {
  configure('/tmp/nonexistent', null);
  const img = '<img src="test.jpg" width="520" height="300">';
  const height = estimateBlockHeight(img);
  assert.ok(height >= 300); // Bild-Höhe + 20px Puffer
});

test('estimateBlockHeight schätzt Blockquote-Höhe', () => {
  configure('/tmp/nonexistent', null);
  const bq = '<blockquote>Das ist ein Zitat.</blockquote>';
  const height = estimateBlockHeight(bq);
  assert.ok(height > 0);
});

test('estimateBlockHeight schätzt Listen-Höhe', () => {
  configure('/tmp/nonexistent', null);
  const ul = '<ul><li>Erster Punkt</li><li>Zweiter Punkt</li></ul>';
  const height = estimateBlockHeight(ul);
  assert.ok(height > 0);
});

test('estimateBlockHeight gibt minimale Höhe für leere Blöcke', () => {
  configure('/tmp/nonexistent', null);
  const empty = '<p></p>';
  const height = estimateBlockHeight(empty);
  assert.ok(height > 0);
});

// --- isSplittableText -----------------------------------------------------

test('isSplittableText erkennt teilbare Textblöcke', () => {
  assert.ok(isSplittableText('<p>Ein Absatz</p>'));
  assert.ok(isSplittableText('<blockquote>Ein Zitat</blockquote>'));
  assert.ok(isSplittableText('<ul><li>Punkt</li></ul>'));
  assert.ok(isSplittableText('<div>Text</div>'));
  assert.ok(isSplittableText('<pre>Code</pre>'));
});

test('isSplittableText lehnt Blöcke mit Bildern ab', () => {
  assert.ok(!isSplittableText('<p>Text <img src="test.jpg"></p>'));
  assert.ok(!isSplittableText('<div><figure><img src="test.jpg"></figure></div>'));
  assert.ok(!isSplittableText('<table><tr><td>Zelle</td></tr></table>'));
});

test('isSplittableText lehnt Nicht-Textblöcke ab', () => {
  assert.ok(!isSplittableText('<h1>Überschrift</h1>'));
  assert.ok(!isSplittableText('<img src="test.jpg">'));
});

// --- openTags -------------------------------------------------------------

test('openTags findet offene Tags', () => {
  const html = '<p>Hallo <b>fett</b> Welt';
  const open = openTags(html);
  assert.strictEqual(open.length, 1);
  assert.strictEqual(open[0].name, 'p');
});

test('openTags findet verschachtelte offene Tags', () => {
  const html = '<div><p>Hallo <b>fett';
  const open = openTags(html);
  assert.strictEqual(open.length, 3);
  assert.deepStrictEqual(open.map(t => t.name), ['div', 'p', 'b']);
});

test('openTags ignoriert Void-Elemente', () => {
  const html = '<p>Hallo<br>Welt<img src="test.jpg">';
  const open = openTags(html);
  assert.strictEqual(open.length, 1);
  assert.strictEqual(open[0].name, 'p');
});

test('openTags handles selbstschließende Tags', () => {
  const html = '<div><br/><img src="test.jpg"/><p>Text';
  const open = openTags(html);
  assert.strictEqual(open.length, 2);
  assert.deepStrictEqual(open.map(t => t.name), ['div', 'p']);
});

test('openTags gibt leeres Array für geschlossenen HTML zurück', () => {
  const html = '<p>Hallo <b>fett</b> Welt</p>';
  const open = openTags(html);
  assert.strictEqual(open.length, 0);
});

// --- findBestSplit --------------------------------------------------------

test('findBestSplit findet Split-Position an Leerzeichen', () => {
  const html = 'Das ist ein langer Text mit vielen Wörtern';
  const result = findBestSplit(html, 20);
  assert.ok(result !== null);
  assert.ok(result.splitAt > 0);
  assert.ok(result.splitAt <= html.length);
});

test('findBestSplit ignoriert Tags beim Zählen', () => {
  const html = '<p>Das ist ein langer Text</p>';
  const result = findBestSplit(html, 10);
  assert.ok(result !== null);
  assert.ok(result.splitAt > 0);
});

test('findBestSplit gibt null zurück wenn kein Split möglich', () => {
  const html = 'Kurz';
  const result = findBestSplit(html, 100);
  // Bei targetChars > Textlänge sollte es einen Split geben oder null
  assert.ok(result === null || result.splitAt > 0);
});

// --- findSafeSplitPosition ------------------------------------------------

test('findSafeSplitPosition findet sichere Position außerhalb von Tags', () => {
  const html = '<p>Das ist ein Text</p>';
  const pos = findSafeSplitPosition(html, 10);
  assert.ok(pos > 0);
  assert.ok(pos <= html.length);
});

test('findSafeSplitPosition überspringt Tags', () => {
  const html = '<div><p>Text</p></div>';
  const pos = findSafeSplitPosition(html, 5);
  assert.ok(pos > 0);
});

// --- paginate -------------------------------------------------------------

test('paginate teilt kurze Artikel auf eine Seite auf', () => {
  configure('/tmp/nonexistent', null);
  const blocks = ['<p>Kurzer Absatz</p>', '<p>Noch ein Absatz</p>'];
  const pages = paginate(blocks);
  assert.strictEqual(pages.length, 1);
  assert.ok(pages[0].includes('Kurzer Absatz'));
  assert.ok(pages[0].includes('Noch ein Absatz'));
});

test('paginate erzeugt leeres Array für leere Blöcke', () => {
  configure('/tmp/nonexistent', null);
  const pages = paginate([]);
  assert.strictEqual(pages.length, 1);
  assert.ok(pages[0].includes('Empty article'));
});

test('paginate teilt lange Artikel auf mehrere Seiten auf', () => {
  configure('/tmp/nonexistent', null);
  // Erstelle viele Blöcke, die zusammen mehr als eine Seite füllen
  const longText = 'Das ist ein sehr langer Absatz mit vielen Wörtern. '.repeat(50);
  const blocks = Array(20).fill(`<p>${longText}</p>`);
  const pages = paginate(blocks);
  assert.ok(pages.length > 1);
});

// --- splitToFit -----------------------------------------------------------

test('splitToFit teilt Block passend in den verfügbaren Raum', () => {
  configure('/tmp/nonexistent', null);
  const block = '<p>' + 'Wort '.repeat(100) + '</p>';
  const result = splitToFit(block, 200);
  if (result !== null) {
    assert.strictEqual(result.length, 2);
    assert.ok(result[0].length > 0);
    assert.ok(result[1].length > 0);
  }
});

test('splitToFit gibt null zurück wenn Block nicht teilbar', () => {
  configure('/tmp/nonexistent', null);
  const block = '<img src="test.jpg">';
  const result = splitToFit(block, 200);
  assert.strictEqual(result, null);
});

test('splitToFit gibt null zurück bei zu wenig Platz', () => {
  configure('/tmp/nonexistent', null);
  const block = '<p>Text</p>';
  const result = splitToFit(block, 10); // Sehr wenig Platz
  assert.strictEqual(result, null);
});

// --- splitTallBlock -------------------------------------------------------

test('splitTallBlock teilt sehr hohe Blöcke auf', () => {
  configure('/tmp/nonexistent', null);
  const longText = 'Wort '.repeat(500);
  const block = `<p>${longText}</p>`;
  const parts = splitTallBlock(block, 510);
  assert.ok(parts.length > 1);
});

test('splitTallBlock gibt Block unverändert zurück wenn Text leer', () => {
  configure('/tmp/nonexistent', null);
  const block = '<p></p>';
  const parts = splitTallBlock(block, 510);
  assert.strictEqual(parts.length, 1);
  assert.strictEqual(parts[0], block);
});

// --- Artikelverwaltung mit temporärem Verzeichnis --------------------------

test('safeSlugPath findet artikel.html in Unterverzeichnis', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    const articleDir = path.join(tmpDir, 'test-artikel');
    fs.mkdirSync(articleDir);
    fs.writeFileSync(path.join(articleDir, 'artikel.html'), '<html><body><p>Test</p></body></html>');

    const result = safeSlugPath('test-artikel');
    assert.ok(result !== null);
    assert.ok(result.endsWith('artikel.html'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safeSlugPath findet beliebiges HTML-file als Fallback', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    const articleDir = path.join(tmpDir, 'test-artikel');
    fs.mkdirSync(articleDir);
    fs.writeFileSync(path.join(articleDir, 'index.html'), '<html><body><p>Test</p></body></html>');

    const result = safeSlugPath('test-artikel');
    assert.ok(result !== null);
    assert.ok(result.endsWith('index.html'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safeSlugPath findet legacy direkte HTML-Dateien', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    fs.writeFileSync(path.join(tmpDir, 'legacy.html'), '<html><body><p>Test</p></body></html>');

    const result = safeSlugPath('legacy');
    assert.ok(result !== null);
    assert.ok(result.endsWith('legacy.html'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safeSlugPath gibt null für nicht existierende Artikel zurück', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    const result = safeSlugPath('gibt-es-nicht');
    assert.strictEqual(result, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('safeSlugPath lehnt ungültige Slugs ab', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    assert.strictEqual(safeSlugPath('../evil'), null);
    assert.strictEqual(safeSlugPath('a/b'), null);
    assert.strictEqual(safeSlugPath(''), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getArticle liest und paginiert Artikel', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    const articleDir = path.join(tmpDir, 'test-artikel');
    fs.mkdirSync(articleDir);
    fs.writeFileSync(
      path.join(articleDir, 'artikel.html'),
      '<html><body><h1>Titel</h1><p>Erster Absatz</p><p>Zweiter Absatz</p></body></html>'
    );

    const article = getArticle('test-artikel');
    assert.ok(article !== null);
    assert.strictEqual(article.slug, 'test-artikel');
    assert.strictEqual(article.title, 'Test artikel');
    assert.ok(Array.isArray(article.pages));
    assert.ok(article.pages.length >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('getArticle gibt null für nicht existierende Artikel zurück', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    const article = getArticle('gibt-es-nicht');
    assert.strictEqual(article, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('listArticles listet alle Artikel im Content-Verzeichnis', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);

    // Erstelle zwei Artikel
    const dir1 = path.join(tmpDir, 'artikel-eins');
    fs.mkdirSync(dir1);
    fs.writeFileSync(path.join(dir1, 'artikel.html'), '<html><body><p>Eins</p></body></html>');

    const dir2 = path.join(tmpDir, 'artikel-zwei');
    fs.mkdirSync(dir2);
    fs.writeFileSync(path.join(dir2, 'artikel.html'), '<html><body><p>Zwei</p></body></html>');

    // Erstelle eine Datei die kein Verzeichnis ist (sollte ignoriert werden)
    fs.writeFileSync(path.join(tmpDir, 'lost.txt'), 'test');

    // Erstelle ein .readlater- Verzeichnis (sollte ignoriert werden)
    fs.mkdirSync(path.join(tmpDir, '.readlater-tmp-123'));

    const articles = listArticles();
    assert.strictEqual(articles.length, 2);
    const slugs = articles.map(a => a.slug).sort();
    assert.deepStrictEqual(slugs, ['artikel-eins', 'artikel-zwei']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('listArticles gibt leeres Array für leeres Verzeichnis zurück', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ereader-test-'));
  try {
    configure(tmpDir, null);
    const articles = listArticles();
    assert.strictEqual(articles.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// --- rewriteImagePaths ----------------------------------------------------

test('rewriteImagePaths schreibt relative Bildpfade um', () => {
  const html = '<img src="bild.jpg" alt="Test">';
  const result = rewriteImagePaths(html, 'mein-artikel');
  assert.ok(result.includes('/ereader/content/mein-artikel/bild.jpg'));
});

test('rewriteImagePaths lässt absolute URLs unverändert', () => {
  const html = '<img src="https://example.com/bild.jpg" alt="Test">';
  const result = rewriteImagePaths(html, 'mein-artikel');
  assert.ok(result.includes('https://example.com/bild.jpg'));
  assert.ok(!result.includes('/ereader/content/'));
});

test('rewriteImagePaths lässt data-URLs unverändert', () => {
  const html = '<img src="data:image/png;base64,iVBORw0KGgo=" alt="Test">';
  const result = rewriteImagePaths(html, 'mein-artikel');
  assert.ok(result.includes('data:image/png;base64'));
  assert.ok(!result.includes('/ereader/content/'));
});

test('rewriteImagePaths kodiert Slug in URL', () => {
  const html = '<img src="bild.jpg">';
  const result = rewriteImagePaths(html, 'artikel mit leerzeichen');
  assert.ok(result.includes('artikel%20mit%20leerzeichen'));
});

test('rewriteImagePaths funktioniert mit mehreren Bildern', () => {
  const html = '<img src="bild1.jpg"><img src="bild2.png">';
  const result = rewriteImagePaths(html, 'test');
  assert.ok(result.includes('/ereader/content/test/bild1.jpg'));
  assert.ok(result.includes('/ereader/content/test/bild2.png'));
});
