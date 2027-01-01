// A long poster grid of which only the rows near the screen are in the page (2027-01-01, CODE-HEALTH §290), the library's.
// The grid keeps its full height and every card its own place in it (grid-area), so nothing moves as rows come and go: to the
// eye, the remote and the scroller it is the grid with every card in it. In the page are
//   · the rows on screen and AHEAD more on either side (`span`), moved on once fewer than LEAST are left — after the frame of
//     the press that scrolled, at once only if the screen would show a gap. The wheel scrolls without waiting for the app, so while
//     it turns more rows stand ready (WHEEL_*), as many as the browser paints ahead;
//   · the AROUND rows on either side of the card that had focus last (`pin`): the arrows look for the next card among its
//     siblings, focus never sits on a card that is taken away, and the way back from a menu, the sidebar or a title page finds it.
//     Before any card had it, and while it is above them (`letGo`), the first row: that is where ▼ leads from there.
// Every row must be equally high — measured with every change of the list, and when the grid's width changes. The cards
// stand at the row's top (`items-start`), or a card's height would be the row's and a new size was never seen. The grid
// names its number of columns in `--cols`.
//
//   const win = gridWindow(() => scroller, () => grid, () => list, (by) => …);     at the component's init
//   <div style={win.gridStyle(extra)}> {#each win.drawn as i (list[i].Id)} <card style={win.place(i)} onfocusin={() => win.keep(i)}>
import { untrack } from 'svelte';
import { isShown } from './utils.js';

const AHEAD = 5, LEAST = 3, AROUND = 2;
const WHEEL_AHEAD = 9, WHEEL_LEAST = 7;
const FIRST = 48;   // cards drawn before the rows are measured

export function gridWindow(scrollerOf, gridOf, listOf, onMoved) {
  let cols = $state.raw(0), cardH = $state.raw(0), rowH = $state.raw(0);   // 0 = not measured yet: the browser places the cards
  let span = $state.raw([0, FIRST]);   // indexes, whole rows
  let pin  = $state.raw(null);         // { id, at, now }: `now` is the title at its place, another one once it is gone itself
  let held = null, kept = null, timer = 0, last = [], width = 0, wheelAt = -Infinity;
  let stood = [];                      // the list as it is in the page: a filter's derived list is the new one before the page is

  const rowOf = (i) => Math.floor(i / cols);
  // A title's index. Gone from the list: that of the next one that stayed — others before it can have gone with it ("new to both").
  function placeOf(id, list) {
    const at = untrack(() => list.findIndex(x => x.Id === id)), old = at < 0 ? stood.findIndex(x => x.Id === id) : -1;
    if (old < 0) return at;
    const there = new Map(list.map((x, i) => [x.Id, i]));
    return there.get(stood.slice(old).find(x => there.has(x.Id))?.Id) ?? -1;
  }
  // The pinned card's index now: a page above or a filter moves it. -1: an empty list.
  function pinAt(list) {
    if (!pin || !list.length) return list.length ? 0 : -1;
    if (list[pin.at]?.Id === pin.id) return pin.at;
    const at = untrack(() => list.findIndex(x => x.Id === pin.id));
    if (at >= 0) return at;   // also back again: a mark taken back in the same menu
    const now = placeOf(pin.now ?? pin.id, list);
    return now >= 0 ? now : Math.max(0, Math.min(pin.at, list.length - 1));
  }
  const drawn = $derived.by(() => {
    const list = listOf(), n = list.length, out = [];
    const add = (from, to) => { for (let i = Math.max(from, out.length ? out.at(-1) + 1 : 0); i < Math.min(to, n); i++) out.push(i); };
    const p = rowH ? pinAt(list) : -1, near = p < 0 ? null : [(rowOf(p) - AROUND) * cols, (rowOf(p) + AROUND + 1) * cols];
    if (near && near[0] < span[0]) add(...near);
    add(...span);
    if (near) add(...near);
    return last = out.length === last.length && out.every((x, k) => x === last[k]) ? last : out;   // the same cards: nothing to compare
  });

  function measure() {
    const g = gridOf();
    if (!g?.firstElementChild) return;
    const s = getComputedStyle(g), h = Math.max(...[...g.querySelectorAll(':scope > [data-item-id]')].map(c => c.offsetHeight && c.getBoundingClientRect().height));
    if (!(h > 0)) return;
    width = g.clientWidth;
    cols = +s.getPropertyValue('--cols'); cardH = Math.round(h * 64) / 64; rowH = cardH + (parseFloat(s.rowGap) || 0);   // 1/64 px is what the browser lays out in
  }
  const gridTop = () => gridOf()?.offsetTop ?? 0;   // the scroller is its offset parent
  // rows on screen: [first, last]
  function onScreen() {
    const sc = scrollerOf(), top = sc.scrollTop - gridTop();
    return [Math.floor(top / rowH), Math.floor((top + sc.clientHeight) / rowH)];
  }
  const arrange = () => untrack(() => {   // called from effects, which must not follow the list for it
    clearTimeout(timer); timer = 0;
    if (!rowH || !gridOf() || !isShown(scrollerOf())) return;
    const [ahead, least] = performance.now() - wheelAt < 1000 ? [WHEEL_AHEAD, WHEEL_LEAST] : [AHEAD, LEAST];
    const rows = Math.ceil(listOf().length / cols), [a, b] = [span[0] / cols, span[1] / cols];
    let [lo, hi] = onScreen();
    lo = Math.min(Math.max(lo, 0), Math.max(rows - 1, 0)); hi = Math.max(Math.min(hi, rows - 1), lo);
    if ((a === 0 || lo - a >= least) && (b >= rows || b - 1 - hi >= least) && b - a <= hi - lo + 2 * ahead + 4) return;
    span = [Math.max(0, lo - ahead) * cols, (hi + 1 + ahead) * cols];
  });

  $effect(() => {   // another list, or the same one longer, shorter, moved
    const list = listOf();
    void cols;   // … or in another number of columns: the cards are as high as they will be only once they stand in them
    if (!gridOf()) return;
    const was = rowH; measure();
    if (was && rowH !== was) return;   // … and the offset is right only once the page has the new height: once more then (§291)
    untrack(() => {
      if (pin) { pin.at = pinAt(list); pin.now = list[pin.at]?.Id; }   // pages above move the one in its place on as well (§291)
      const sc = scrollerOf(), at = held?.id ? (pin?.id === held.id ? pin.at : placeOf(held.id, list)) : -1;
      stood = list;
      if (held && sc) {
        const { y, top, off, end } = held;
        held = null;
        if (end !== undefined) { sc.scrollTop = sc.scrollHeight - end; onMoved?.(sc.scrollTop - top); }
        else if (at >= 0) {
          const by = rowOf(at) * rowH - y + gridTop() - off;
          if (by) { sc.scrollTop = top + by; onMoved?.(by); }   // only then: written with every page it would stop a wheel's glide
          kept = { id: list[at].Id, top: sc.scrollTop };
        }
      }
      arrange();
    });
  });
  // Another width: the UI size, a browser's window. The SCROLLER is watched — the grid's own height follows from the measuring,
  // and the browser logged that as an error, "ResizeObserver loop" (§291). true: the rows are others now.
  function fit() {
    const w = isShown(scrollerOf()) && gridOf()?.clientWidth;   // put away it is not laid out: then as it is shown again
    if (!w || w === width) return false;
    measure(); arrange();
    return true;
  }
  $effect(() => {
    const sc = scrollerOf();
    if (!sc) return;
    const ro = new ResizeObserver(fit); ro.observe(sc);
    const onWheel = () => { wheelAt = performance.now(); if (!timer) timer = setTimeout(arrange); };
    sc.addEventListener('wheel', onWheel, { passive: true });
    return () => { ro.disconnect(); sc.removeEventListener('wheel', onWheel); };
  });
  $effect(() => () => clearTimeout(timer));

  return {
    get drawn() { return drawn; },
    get cols() { return cols || 1; },
    place: (i) => rowH ? `grid-area:${rowOf(i) + 1}/${i % cols + 1}` : undefined,
    // `extra`: cells after the last card (the skeletons of a page on its way)
    gridStyle: (extra = 0) => rowH ? `grid-auto-rows:${cardH}px;height:${Math.ceil((listOf().length + extra) / cols) * rowH - (rowH - cardH)}px` : undefined,
    // focus stands on this card
    keep(i) { const id = listOf()[i]?.Id; if (id && (id !== pin?.id || i !== pin?.at)) pin = { id, at: i }; },
    get keptAt() { return pinAt(listOf()); },
    // focus went to what stands above the cards
    letGo() { pin = null; },
    // the first card whose bottom edge is below y (in the scroller's box)
    topAt(y) { return rowH ? Math.max(0, Math.floor((scrollerOf().scrollTop + y - gridTop() + rowH - cardH) / rowH)) * cols : 0; },
    // from a scroll event
    follow() {
      if (!rowH) return;
      const n = listOf().length, end = Math.max(Math.ceil(n / cols) - 1, 0), [lo, hi] = onScreen().map(r => Math.min(Math.max(r, 0), end));
      if (n && (lo * cols < span[0] || Math.min((hi + 1) * cols, n) > span[1])) arrange();
      else if (!timer) timer = setTimeout(arrange);
    },
    arrange, fit,
    // Before a change that puts cards in or takes them out above, or can make the rows higher: the card `id`, else the topmost on
    // screen, stays where it is on screen. Nobody has scrolled since the last time: the same card again — a page that brings no
    // whole rows moves the others on, and a letter's first title crept off the screen page by page (§291). `above`: how many
    // cards come in above (0: not known); with none there yet — a letter past the last title — the end of the list is what stays.
    hold(id, above) {
      const sc = scrollerOf();
      if (!sc || !gridOf()) return;
      if (!stood.length) { if (above !== undefined) held = { end: sc.scrollHeight - sc.scrollTop, top: sc.scrollTop }; return; }
      if (!rowH) return;
      const again = !id && kept?.top === sc.scrollTop ? stood.findIndex(x => x.Id === kept.id) : -1;
      const at = id ? stood.findIndex(x => x.Id === id) : again >= 0 ? again : this.topAt(0);
      if (!stood[at]) return;
      held = { id: stood[at].Id, y: rowOf(at) * rowH, top: sc.scrollTop, off: gridTop() };
      if (above) { const by = Math.round(above / cols) * cols; span = [span[0] + by, span[1] + by]; }
    },
    // a new list: from its first card
    reset() { span = [0, FIRST]; pin = null; held = kept = null; },
  };
}
