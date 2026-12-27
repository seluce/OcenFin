// Lazy pictures asked for a screen ahead (2026-11-30, CODE-HEALTH §185). Chromium 120 — webOS 25's engine — starts a
// loading="lazy" picture inside a scrolling box only once it is IN that box: its look-ahead margin widens the page's
// viewport, not the boxes inside it (newer engines widen those too, so the system Chromium and the PC have the next
// row ready). Every view of OcenFin scrolls in a box of its own, and every card row is one, so on the B4 each row came
// into view with its BlurHash and the posters a moment later — measured on a D-pad walk: 39 bare pictures down the home
// screen, 42 down the favourites, none on the system Chromium (.claude/perf/lazyrows.mjs).
// {@attach lookahead()} on a box: after every scroll inside it (capture: the rows' own scrolling too), every focus change
// and every change of its content, each lazy picture within a screen of the visible area — on every side — is switched
// to eager, nearest first. That is what the newer engines do by themselves; there it changes nothing. The library's grid
// is not lazy (posterQueue(), §182) and is left alone.
// No IntersectionObserver: inside an inner scroll box one failed to fire on the B4 (§39, item 3).
// A view put away (`data-away`, app.css — a list kept under a title page, §256) is left out: its boxes still answer with
// the last layout, so they would be measured (which lays them out) and end the walk early.
// The pass runs AFTER the frame it was asked in (rAF → timeout): the layout is clean then, so measuring forces none,
// and the press that scrolled pays nothing for it (run inside that frame it cost a press up to ~1 ms, viewnav at CPU
// 4×). The lazy pictures are read once per content change (the observer); the ones switched drop out. A card row
// (`data-focus-grid="row"`, CLAUDE.md) is measured only where it is near: its lazy pictures stand together in document
// order, left to right, so a binary search finds the first within reach and the walk stops at the first past it — a
// title page's row of 150 episodes cost every press ~2 ms of measuring otherwise.
// What is on screen goes first (§186): while a view says it is still building (`aria-busy="true"`, the home screen
// holding its rows) or a picture marked `fetchpriority="high"` (the banner) is still loading, nothing is switched — at
// most HOLD_MAX, should that picture never come; then the pass goes on until the page is quiet once. At the start the
// pictures a screen ahead were asked for in the middle of the home screen's requests: on webOS 25's engine the rows
// were complete ~30 ms later, the banner ~35 ms. Asked only when there is something to switch, so a press in the
// library (no lazy pictures near) pays no document-wide query for it.
const HOLD_MAX = 3000;
export function lookahead() {
  return (box) => {
    let frame = 0, later = 0, held = 0;
    let list = null;   // the box's lazy pictures in document order; null = read again (its content changed)
    const busy = () => box.querySelector('[aria-busy="true"]')
      || [...box.querySelectorAll('img[fetchpriority="high"]')].some((img) => !img.complete);
    const pump = () => {
      later = 0;
      if (!list) list = [...box.querySelectorAll('img[loading="lazy"]')].filter((img) => !img.closest('[data-away]'));
      const H = innerHeight, W = innerWidth;
      const rect = (i) => list[i].getBoundingClientRect();
      const near = [];
      const take = (i, r) => near.push([Math.max(0, r.top - H, -r.bottom) + Math.max(0, r.left - W, -r.right), list[i]]);
      for (let i = 0; i < list.length; i++) {
        const r = rect(i);
        if (!r.width) continue;               // not shown: the kept search, a hidden branch
        if (r.top > 2 * H) break;             // the views lay out top-down: everything after this is further below
        const row = list[i].closest('[data-focus-grid="row"]');
        let end = i;
        if (row) while (end + 1 < list.length && row.contains(list[end + 1])) end++;
        if (r.bottom < -H) { i = end; continue; }
        if (!row) { if (r.right >= -W && r.left <= 2 * W) take(i, r); continue; }
        let a = i, b = end + 1;
        while (a < b) { const m = (a + b) >> 1; if (rect(m).right < -W) a = m + 1; else b = m; }
        for (let k = a; k <= end; k++) { const q = rect(k); if (q.left > 2 * W) break; take(k, q); }
        i = end;
      }
      if (!near.length) return;
      if (busy()) {
        if (!held) held = performance.now();
        if (held > 0 && performance.now() - held < HOLD_MAX) {
          box.addEventListener('load', ask, true);   // the banner's picture in: go on (load does not bubble — capture)
          return;
        }
        held = -1;                                    // waited long enough: no more holding until the page is quiet
      } else held = 0;
      box.removeEventListener('load', ask, true);
      near.sort((x, y) => x[0] - y[0]);
      for (const [, img] of near) img.loading = 'eager';
      list = list.filter((img) => img.loading === 'lazy');
    };
    const ask = () => { if (!frame && !later) frame = requestAnimationFrame(() => { frame = 0; later = setTimeout(pump, 0); }); };
    const grown = new MutationObserver(() => { list = null; ask(); });
    grown.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'data-away'] });
    box.addEventListener('scroll', ask, { capture: true, passive: true });
    box.addEventListener('focusin', ask);
    ask();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(later);
      grown.disconnect();
      box.removeEventListener('scroll', ask, { capture: true });
      box.removeEventListener('focusin', ask);
      box.removeEventListener('load', ask, true);
    };
  };
}
