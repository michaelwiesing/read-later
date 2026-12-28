// reader.js - Read Later plugin: uses Readability (previously injected) and returns article HTML + image list.
(() => {
  if (typeof Readability === "undefined") {
    console.error("Readability not loaded");
    return null;
  }

  // Readability requires its own document - create a clone, original page remains untouched.
  const clonedDoc = document.cloneNode(true);

  // Resolve lazy-loaded images: replace placeholder src with the real URL.
  const LAZY_ATTRS = ["data-src", "data-lazy-src", "data-original", "data-lazy", "data-url", "data-hi-res-src"];
  const SRCSET_ATTRS = ["data-srcset", "data-lazy-srcset", "srcset"];

  const bestFromSrcset = (srcset) => {
    let best = null, bestW = -1;
    for (const part of srcset.split(",")) {
      const [url, desc] = part.trim().split(/\s+/);
      if (!url) continue;
      const w = desc && /\d/.test(desc) ? parseFloat(desc) * (desc.endsWith("x") ? 1000 : 1) : 0;
      if (w > bestW) { best = url; bestW = w; }
    }
    return best;
  };
  const isPlaceholder = (s) => !s || /^data:image\/(svg\+xml|gif)/i.test(s) || /^data:/i.test(s) && s.length < 300;

  clonedDoc.querySelectorAll("img").forEach((img) => {
    let real = null;
    for (const a of LAZY_ATTRS) {
      const v = img.getAttribute(a);
      if (v && v.trim()) { real = v.trim(); break; }
    }
    if (!real) {
      const set = SRCSET_ATTRS.map((a) => img.getAttribute(a)).find((v) => v && v.trim());
      if (set) real = bestFromSrcset(set);
    }
    if (!real) {
      const source = img.closest("picture")?.querySelector("source[srcset], source[data-srcset]");
      const set = source && (source.getAttribute("data-srcset") || source.getAttribute("srcset"));
      if (set) real = bestFromSrcset(set);
    }
    if (real && isPlaceholder(img.getAttribute("src")) ) img.setAttribute("src", real);
    else if (!img.getAttribute("src") && real) img.setAttribute("src", real);
  });

  const parsed = new Readability(clonedDoc, {
    charThreshold: 100,
    keepClasses: false
  }).parse();

  if (!parsed || !parsed.content) return null;

  // Collect all image sources from the article text
  const imgDoc = new DOMParser().parseFromString(parsed.content, "text/html");
  const imageSrcs = [...new Set(
    [...imgDoc.querySelectorAll("img")]
      .map((img) => img.getAttribute("src"))
      .filter(Boolean)
  )];

  return {
    title: parsed.title || document.title || "Article",
    byline: parsed.byline || "",
    contentHtml: parsed.content.replace(/<!--[\s\S]*?-->/g, "").trim(),
    imageSrcs
  };
})();
