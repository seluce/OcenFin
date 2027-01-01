// A long poster grid of which only the rows near the screen are in the page (2027-01-01, CODE-HEALTH §290), the library's.
// The grid keeps its full height and every card its own place in it (grid-area), so nothing moves as rows come and go: to the
// eye, the remote and the scroller it is the grid with every card in it. In the page are
//   · the rows on screen and AHEAD more on either side (`span`), moved on once fewer than LEAST are left — after the frame of
//     the press that scrolled, at once only if the screen would show a gap;
//   · the AROUND rows on either side of the card that had focus last (`pin`): the arrows look for the next card among its
//     siblings, focus never sits on a card that is taken away, and the way back from a menu, the sidebar or a title page finds it.
// Every row must be equally high — measured with every change of the list, and when the grid's width changes. The cards
// stand at the row's top (`items-start`), or a card's height would be the row's and a new size was never seen. The grid
// names its number of columns in `--cols`.
//
//   const win = gridWindow(() => scroller, () => grid, () => list, (by) => …);     at the component's init
//   <div style={win.gridStyle(extra)}> {#each win.drawn as i (list[i].Id)} <card style={win.place(i)} onfocusin={() => win.keep(i)}>
import { untrack } from 'svelte';
import { isShown } from './utils.js';

const AHEAD = 5, LEAST = 3, AROUND = 2;
const FIRST = 48;   // cards drawn before the rows are measured

export function gridWindow(scrollerOf, gridOf, listOf, onMoved) {
  let cols = $state.raw(0), cardH = $state.raw(0), rowH = $state.raw(0);   // 0 = not measured yet: the browser places the cards
  let span = $state.raw([0, FIRST]);   // indexes, whole rows
  let pin  = $state.raw(null);         // { id, at }
  let held = null, timer = 0, last = [];
  let stood = [];                      // the list as it is in the page: a filter's derived list is the new one before the page is

  const rowOf = (i) => Math.floor(i / cols);
  // The pinned card's index now: a page above or a filter moves it. Gone — taken out of the list —, its old place.
  function pinAt(list) {
    if (!pin) return -1;
    if (list[pin.at]?.Id === pin.id) return pin.at;
    const at = untrack(() => list.findIndex(x => x.Id === pin.id));
    return at >= 0 ? at : Math.min(pin.at, list.length - 1);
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
    const rows = Math.ceil(listOf().length / cols), [a, b] = [span[0] / cols, span[1] / cols];
    let [lo, hi] = onScreen();
    lo = Math.min(Math.max(lo, 0), Math.max(rows - 1, 0)); hi = Math.max(Math.min(hi, rows - 1), lo);
    if ((a === 0 || lo - a >= LEAST) && (b >= rows || b - 1 - hi >= LEAST) && b - a <= hi - lo + 2 * AHEAD + 4) return;
    span = [Math.max(0, lo - AHEAD) * cols, (hi + 1 + AHEAD) * cols];
  });

  $effect(() => {   // another list, or the same one longer, shorter, moved
    const list = listOf();
    void cols;   // … or in another number of columns: the cards are as high as they will be only once they stand in them
    if (!gridOf()) return;
    measure();
    stood = list;
    untrack(() => {
      if (held) {
        const { id, row, top, off } = held, at = list.findIndex(x => x.Id === id), sc = scrollerOf();
        held = null;
        if (at >= 0 && sc) { const by = (rowOf(at) - row) * rowH + gridTop() - off; sc.scrollTop = top + by; onMoved?.(by); }
      }
      arrange();
    });
  });
  $effect(() => {
    const g = gridOf();
    if (!g) return;
    let width = g.clientWidth;
    const ro = new ResizeObserver(() => { if (g.clientWidth !== width) { width = g.clientWidth; measure(); arrange(); } });   // UI size, a browser's window
    ro.observe(g);
    return () => ro.disconnect();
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
    // the first card whose bottom edge is below y (in the scroller's box)
    topAt(y) { return rowH ? Math.max(0, Math.floor((scrollerOf().scrollTop + y - gridTop() + rowH - cardH) / rowH)) * cols : 0; },
    // from a scroll event
    follow() {
      if (!rowH) return;
      const [lo, hi] = onScreen(), rows = Math.ceil(listOf().length / cols);
      if ((lo >= 0 && lo < rows && lo * cols < span[0]) || (hi < rows && hi * cols >= span[1])) arrange();
      else if (!timer) timer = setTimeout(arrange);
    },
    arrange,
    // Before a change that puts cards in or takes them out above (`above` = how many, if known): the card `id`, else the
    // topmost on screen, stays where it is on screen.
    hold(id, above = 0) {
      const sc = scrollerOf();
      if (!sc || !rowH) return;
      const at = id ? stood.findIndex(x => x.Id === id) : this.topAt(0);
      if (!stood[at]) return;
      held = { id: stood[at].Id, row: rowOf(at), top: sc.scrollTop, off: gridTop() };
      if (above) { const by = Math.round(above / cols) * cols; span = [span[0] + by, span[1] + by]; }
    },
    // a new list: from its first card
    reset() { span = [0, FIRST]; pin = null; held = null; },
  };
}
