// preload.js - Scrolls through the page so lazy-loaded images get their real URL, then restores the position.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MAX_MS = 15000;
  const start = Date.now();
  const origX = window.scrollX;
  const origY = window.scrollY;

  const step = Math.max(300, Math.floor(window.innerHeight * 0.8));
  let y = 0;
  while (Date.now() - start < MAX_MS) {
    window.scrollTo(0, y);
    await sleep(120);
    const height = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    if (y + window.innerHeight >= height) break;
    y += step;
  }

  // Give pending image loads a moment to finish
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const pending = [...document.images].some((i) => !i.complete);
    if (!pending) break;
    await sleep(150);
  }

  window.scrollTo(origX, origY);
  return true;
})();
