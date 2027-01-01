// Posters of a long grid, asked for near the screen and nearest first (2026-11-30, CODE-HEALTH §182).
// With loading="lazy" every poster a held ▼ passed was asked for, and the browser sends them in the order asked: after a
// fast scroll the posters on screen waited behind a hundred others (measured with a slow server: 3.1 s before the first
// of them went out, painted 30 ms after it arrived — the queue, not the decoding). Here a poster is asked for only near
// the screen, a few at a time, those on screen first, then the ones ahead in the scrolling direction; one passed before
// its turn is not asked for until it comes back.
// The grid's cards must be its DIRECT children in row order (like data-focus-grid), one poster each at most.
// No IntersectionObserver: inside the library's scroll container it once failed to fire on the B4 (§39, item 3) — the
// scroll event, which the library's paging fallback already relies on there, and the focus drive this instead.
import { isShown, perfSample, PIXEL } from './utils.js';

// How many at once goes by how soon they come (§291). The next one is asked for from a poster's load event, which waits for the main
// thread: a held ▼ keeps that busy, and with six at a time a third of the cards on screen showed their BlurHash although every
// poster was in the browser's cache. One more with each that takes less than SOON ms, up to FLY_MAX; half as many with each that
// takes longer than LATE, down to what Chromium sends at once to one HTTP/1.1 server — there every further one would only wait in
// front of those on screen. And more than that only as answers come in, two for each: a burst of 24 into titles whose posters the
// server still had to make left the screen bare a second longer. The time is the browser's own (Resource Timing), without the main
// thread's wait; it stands for all libraries.
const FLY = 6, FLY_MAX = 24, SOON = 50, LATE = 100;
let fly = FLY;
const STUCK_MS = 15000;   // a poster that never answers gives its place back (the request itself goes on)
// Posters of cards taken out of the page (gridwindow.svelte.js) are held on to: nothing else does, and the browser asked the
// server for 173 of 235 again on the next way down (§290). Held, one stands there at once when its card comes back; further up it
// waits its turn with its BlurHash again, out of the browser's cache as well (300 were 50 rows, §291).
const HELD = 1000;

export function posterQueue(scrollerOf, gridOf) {
  const urls = new WeakMap();   // img → its poster
  const waiting = new Set();    // not asked for yet
  const flying = new Map();     // asked for, not answered → its stuck timer
  const asked = new Set();      // their addresses, until the browser says how long one took
  const held = new Map();       // poster → an image outside the page, the latest last
  let next = [];                // the last pump's near posters not started yet, nearest first
  let frame = 0, lastTop = 0, dir = 1, of = null;

  const clock = new PerformanceObserver((l) => { for (const e of l.getEntries()) {
    if (!asked.delete(e.name)) continue;
    fly = Math.max(FLY, Math.min(FLY_MAX, e.duration < SOON ? fly + 1 : e.duration > LATE ? fly >> 1 : fly));
    perfSample('poster', e.duration, { atOnce: fly });
  } });
  clock.observe({ type: 'resource' });
  const hold = (url) => {
    held.delete(url);
    const keep = new Image(); keep.src = url; held.set(url, keep);
    if (held.size > HELD) held.delete(held.keys().next().value);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(pump); };
  // the pixel's own late load event is not the poster's
  const onEnd = (e) => { if (e.type === 'error' || !e.currentTarget.currentSrc.startsWith('data:')) land(e.currentTarget); };
  function land(img) {
    const t = flying.get(img);
    if (t === undefined) return;
    clearTimeout(t); flying.delete(img);
    img.removeEventListener('load', onEnd); img.removeEventListener('error', onEnd);
    if (!img.isConnected && img.complete && img.naturalWidth > 1) hold(urls.get(img));   // its card was taken out meanwhile
    // the next one at once, as the browser's own queue would — waiting for a frame cost the library's first screen
    // 20–55 ms (12 posters, two rounds); a scroll since then has made a new list already
    for (let k = 0; k < 2 && flying.size < fly && next.length;) { const n = next.shift(); if (waiting.has(n)) { start(n); k++; } }
    if (!next.length) schedule();
  }
  function start(img) {
    waiting.delete(img); clearTimeout(flying.get(img));
    flying.set(img, setTimeout(() => land(img), STUCK_MS));
    img.addEventListener('load', onEnd); img.addEventListener('error', onEnd);
    img.src = urls.get(img); asked.add(img.src);   // as the browser writes it: http://NAS:8096 is http://nas:8096 in its timing
  }
  function pump() {
    frame = 0;
    if (!waiting.size) { next = []; return; }
    const sc = scrollerOf(), grid = gridOf();
    if (!grid || !isShown(sc)) return;   // hidden: nothing is near the screen
    if (grid !== of) { of = grid; for (const t of flying.values()) clearTimeout(t); flying.clear(); }   // another list: nothing waits for the last one's
    const top = sc.scrollTop;
    if (top !== lastTop) { dir = top > lastTop ? 1 : -1; lastTop = top; }
    const R = sc.getBoundingClientRect(), H = R.height;
    // a screen ahead in the scrolling direction, a quarter behind
    const lo = R.top - H * (dir < 0 ? 1 : 0.25), hi = R.bottom + H * (dir > 0 ? 1 : 0.25);
    const kids = grid.children;
    // on screen, the focused row first and outward from it (the half-cut row at the top is not what is looked at);
    // without focus on screen (the pointer's wheel: it stays behind on its card) the middle of the screen
    const f = grid.contains(document.activeElement) ? document.activeElement.getBoundingClientRect() : null;
    const mid = f && f.bottom > R.top && f.top < R.bottom ? (f.top + f.bottom) / 2 : (R.top + R.bottom) / 2;
    // the first card reaching below lo: in rows, the cards' bottom edges never decrease
    let a = 0, b = kids.length;
    while (a < b) { const m = (a + b) >> 1; if (kids[m].getBoundingClientRect().bottom <= lo) a = m + 1; else b = m; }
    const near = [];
    for (let i = a; i < kids.length; i++) {
      const r = kids[i].getBoundingClientRect();
      if (r.top >= hi) break;
      const img = kids[i].querySelector('img');
      if (img && waiting.has(img)) near.push([r.bottom <= R.top ? R.top - r.bottom : r.top >= R.bottom ? r.top - R.bottom : 0, Math.abs((r.top + r.bottom) / 2 - mid), i, img]);
    }
    near.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    next = near.map(x => x[3]);
    while (flying.size < FLY && next.length) start(next.shift());
  }

  return {
    // {@attach posters.poster(url)} on the card's <img> (no src, no loading="lazy")
    poster: (url) => (img) => {
      if (held.has(url)) img.src = url;
      else {
        if (!img.getAttribute('src')) img.src = PIXEL;     // a new URL for a shown poster keeps the old one meanwhile
        urls.set(img, url); waiting.add(img); schedule();
      }
      return () => {
        if (!waiting.has(img) && !flying.has(img) && img.complete && img.naturalWidth > 1) hold(url);   // 1 = PIXEL: this poster could not be loaded
        // One on its way keeps its place until it lands: its request goes on without the card, and with the place given away
        // up to 72 were out at once, those of the cards long gone before those on screen (§291)
        waiting.delete(img);
      };
    },
    schedule,   // after a scroll, a focus change, or when the grid is shown again
    destroy() {
      cancelAnimationFrame(frame); frame = 0; clock.disconnect();
      for (const t of flying.values()) clearTimeout(t);
      flying.clear(); waiting.clear(); held.clear(); asked.clear(); next = [];
    },
  };
}
