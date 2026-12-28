// background.js - Orchestrates: inject -> load images -> build ZIP -> downloads

const MAX_IMAGES = 100;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image

browser.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !/^https?:/i.test(tab.url || "")) return;

  // 0) Scroll through the page to trigger lazy-loaded images
  try {
    await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["preload.js"] });
  } catch (e) { console.warn("Preload scroll failed:", e); }

  // 1) Inject Readability + reader.js; result: article HTML + image list
  const results = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["Readability.js", "reader.js"]
  });
  const article = results[results.length - 1] && results[results.length - 1].result;
  if (!article || !article.contentHtml) return;

  // 2) Load images in background context (host_permissions allow CORS)
  const images = await collectImages(article.imageSrcs, tab.url);

  // 3) Rewrite HTML to local paths and build standalone page
  const html = buildArticleHtml(article, images, tab.url);

  // 4) Build ZIP (STORE, no compression backend needed)
  const files = [{ name: "article.html", data: strToUtf8(html) }];
  for (const img of images) {
    if (img.bytes) files.push({ name: `images/${img.filename}`, data: img.bytes });
  }
  const zipBytes = buildZip(files);

  // 5) Load upload URL and auth from settings
  const settings = await browser.storage.local.get(['uploadUrl', 'authUser', 'authPass']);
  const uploadUrl = settings.uploadUrl;
  const authUser = settings.authUser;
  const authPass = settings.authPass;

  if (uploadUrl) {
    // Try to send ZIP to server
    const safeTitle = (article.title || "article").replace(/[^\w\s\-.]/g, "_").slice(0, 60);
    const result = await uploadZip(zipBytes, uploadUrl, safeTitle, authUser, authPass);
    if (result.success) {
      // Successfully uploaded - skip local storage
      await browser.notifications.create({
        type: "basic",
        iconUrl: browser.runtime.getURL("icons/book.svg"),
        title: "Article exported",
        message: `"${safeTitle}" was uploaded to the server.`
      });
      return;
    }
    // Upload failed - warn with details, then fall back to local download
    console.warn("Upload failed:", result.details);
    await browser.notifications.create({
      type: "basic",
      iconUrl: browser.runtime.getURL("icons/book.svg"),
      title: "Upload failed - saved locally",
      message: `${result.details} The ZIP was saved to your downloads folder instead.`
    });
  }

  // 6) Local storage (fallback or when no upload URL configured)
  const safeName = (article.title || "article")
    .replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80);

  const blob = new Blob([zipBytes], { type: "application/zip" });
  const blobUrl = URL.createObjectURL(blob);
  await browser.downloads.download({
    url: blobUrl,
    filename: `ReadLater/${safeName}.zip`,
    saveAs: false,
    conflictAction: "uniquify"
  });
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
});

/* ---------- ZIP Upload ---------- */

async function uploadZip(zipBytes, uploadUrl, articleTitle, authUser, authPass) {
  let urlWithTitle;
  const headers = {};
  try {
    // URL with title as query parameter
    urlWithTitle = new URL(uploadUrl);
    urlWithTitle.searchParams.set('title', articleTitle);

    // Build Basic Auth header if credentials provided
    if (authUser && authPass) {
      headers['Authorization'] = 'Basic ' + btoa(authUser + ':' + authPass);
    }
  } catch (error) {
    return { success: false, details: `Invalid upload configuration: ${error.message}` };
  }

  const attempts = [];

  // Try multipart/form-data first
  try {
    const blob = new Blob([zipBytes], { type: "application/zip" });
    const formData = new FormData();
    formData.append('zip', blob, `${articleTitle}.zip`);

    const response = await fetch(urlWithTitle.toString(), {
      method: 'POST',
      headers,
      body: formData
    });
    if (response.ok) {
      return { success: true };
    }
    attempts.push(`multipart upload: HTTP ${response.status} ${response.statusText}`.trim());
  } catch (error) {
    attempts.push(`multipart upload: ${error.message}`);
  }

  // Try raw body
  try {
    const response = await fetch(urlWithTitle.toString(), {
      method: 'POST',
      headers: Object.assign({}, headers, {
        'Content-Type': 'application/zip'
      }),
      body: zipBytes
    });
    if (response.ok) {
      return { success: true };
    }
    attempts.push(`raw upload: HTTP ${response.status} ${response.statusText}`.trim());
  } catch (error) {
    attempts.push(`raw upload: ${error.message}`);
  }

  return { success: false, details: attempts.join('; ') };
}

/* ---------- Collect Images ---------- */

async function collectImages(srcs, pageUrl) {
  const images = [];
  const seen = new Set();
  let counter = 1;

  for (const raw of srcs || []) {
    if (images.length >= MAX_IMAGES) break;
    let abs;
    try {
      abs = new URL(raw, pageUrl).href;
    } catch { continue; }
    if (!/^https?:/i.test(abs) || seen.has(abs)) continue;
    seen.add(abs);

    let entry = { src: abs, filename: null, bytes: null };
    try {
      let res;
      if (abs.startsWith("data:")) {
        res = await fetch(abs);
        entry.bytes = new Uint8Array(await res.arrayBuffer());
      } else {
        res = await fetch(abs, { credentials: "omit" });
        if (!res.ok) throw new Error(res.status);
        const buf = await res.arrayBuffer();
        if (buf.byteLength > MAX_IMAGE_BYTES) throw new Error("too large");
        entry.bytes = new Uint8Array(buf);
      }
      const ext = extFromMime(res.headers.get("content-type"), abs);
      entry.filename = `img${String(counter++).padStart(3, "0")}.${ext}`;
    } catch { /* Image not loadable: original URL remains */ }

    images.push(entry);
  }
  return images;
}

function extFromMime(mime, url) {
  if (mime) {
    if (mime.includes("png")) return "png";
    if (mime.includes("gif")) return "gif";
    if (mime.includes("webp")) return "webp";
    if (mime.includes("svg")) return "svg";
    if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  }
  const m = /\.(\w{3,4})(?:[?#]|$)/.exec(url);
  return m ? m[1].toLowerCase() : "jpg";
}

/* ---------- Generate HTML ---------- */

function buildArticleHtml(article, images, pageUrl) {
  const exported = new Date().toLocaleString("en-US");
  const escapeAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

  // Original URL -> local filename
  const map = new Map(images.map((i) => [i.src, `images/${i.filename}`]));

  const doc = new DOMParser().parseFromString(article.contentHtml, "text/html");
  doc.querySelectorAll("img").forEach((img) => {
    const abs = (() => {
      try { return new URL(img.getAttribute("src") || "", pageUrl).href; }
      catch { return null; }
    })();
    const local = abs && map.get(abs);
    if (local) img.setAttribute("src", local);
    img.setAttribute("loading", "lazy");
  });
  doc.querySelectorAll("script, iframe, form, button, video, audio").forEach((el) => el.remove());
  doc.querySelectorAll("a").forEach((a) => a.setAttribute("style", "pointer-events:none"));

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeAttr(article.title)}</title>
<style>
  body { font-family: Georgia, "Times New Roman", serif;
         max-width: 44rem; margin: 3rem auto; padding: 0 1rem;
         line-height: 1.7; color: #1a1a1a; background: #fdfdf9; }
  h1, h2, h3 { line-height: 1.25; }
  img { max-width: 100%; height: auto; }
  table { border-collapse: collapse; }
  td, th { border: 1px solid #ccc; padding: 4px 8px; }
  pre { background: #f0f0ec; padding: 0.75rem; overflow-x: auto; }
  .meta { color: #777; font-size: 0.85rem; margin-bottom: 2rem;
          border-bottom: 1px solid #ddd; padding-bottom: 0.75rem; }
  .byline { display: block; margin-top: 0.25rem; }
</style>
</head>
<body>
  <div class="meta">
    Exported on ${escapeAttr(exported)} from ${escapeAttr(pageUrl)}
    ${article.byline ? `<span class="byline">By ${escapeAttr(article.byline)}</span>` : ""}
  </div>
  <h1>${escapeAttr(article.title)}</h1>
  ${doc.body.innerHTML}
</body>
</html>`;
}

/* ---------- Minimal ZIP Builder (STORE method) ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function strToUtf8(s) {
  return new TextEncoder().encode(s);
}

function dosDateTime(d) {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0xf) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

// files: [{ name: string, data: Uint8Array }]
function buildZip(files) {
  const enc = new TextEncoder();
  const now = dosDateTime(new Date());
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.data);
    const size = f.data.length;

    // Local file header, version 2.0, STORE, UTF-8 flag
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint16(10, now.time, true);
    lh.setUint16(12, now.date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true);
    lh.setUint32(22, size, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);

    chunks.push(new Uint8Array(lh.buffer), nameBytes, f.data);

    // Central directory entry
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, now.time, true);
    ch.setUint16(14, now.date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true);
    ch.setUint32(24, size, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameBytes);

    offset += 30 + nameBytes.length + size;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of [...chunks, ...central, new Uint8Array(eocd.buffer)]) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
