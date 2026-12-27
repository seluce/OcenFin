// A long grid of poster cards is put up in steps (CODE-HEALTH §165): the person page, the favourites and the
// collection/playlist view, and a playlist's edit list (§176).
// The first FIRST cards at once, the rest STEP per frame from the frame AFTER the first one — measured on a CPU slowed
// to the B4's (4×), 233 cards were ONE block of 132 ms before focus landed, and Back to a kept page built all of them
// again before the card had focus. The same cards in the same order in the end; only what is built when.
//
// `slice(groups)` cuts the view's groups ({ items } each) to what is up, in order — a group fills before the next one
// starts, so no heading stands above an empty grid. A return to a card further down asks `reach(index)` BEFORE the
// view lands: that card plus FIRST more, enough below it for the remembered offset to fit. `grow(total)` builds the
// rest (`total` a function, read each frame: a refresh may change the count). Call it from the view's script, once:
// its frame is cancelled with the view, and once the view is gone neither `grow()` nor `land()` starts anything (§250 —
// a load answered after Back started a frame chain nothing cancelled, reading the dead view's lists).
// `land()` is the landing of the three views that keep their page (§243 — it was written out in each): see there.
import { tick } from 'svelte';
import { isShown } from './utils.js';
const FIRST = 24, STEP = 48;

export function cardSteps() {
  let upTo = $state(FIRST);
  let raf = 0, gone = false;
  $effect(() => () => { gone = true; cancelAnimationFrame(raf); });
  const reach = (index) => { if (index >= 0 && index + FIRST > upTo) upTo = index + FIRST; };
  function grow(total) {
    cancelAnimationFrame(raf);
    if (gone) return;
    const next = () => {
      raf = 0;
      if (upTo >= total()) return;
      upTo += STEP;
      raf = requestAnimationFrame(next);
    };
    raf = requestAnimationFrame(() => { raf = requestAnimationFrame(next); });   // the first screenful is drawn first
  }
  return {
    reset() { cancelAnimationFrame(raf); raf = 0; upTo = FIRST; },
    reach,
    grow,
    // Where focus lands once the view's list is in: on the card `target` (the title a return names — built first if
    // it lies beyond what is up, §165), else the first card, else `fallback()` (Retry, Back, the menu). On a return
    // (`top` given) the scroller goes back to the offset left BEFORE the focus: focus() alone only drags the card barely
    // into view, a different part of the page than the one left. A fresh open has no offset — one would belong to some
    // earlier view. Only in the view's own scroller: Library and Search stay mounted while hidden, and a document-wide
    // query would match their cards, which cannot take focus. `still()` false = a newer load took over meanwhile. The
    // view put away by then (§256: it stays mounted under a title page) → nothing; Back lands anew. `nth`: which of them
    // was left, for a title the list holds twice (§260).
    async land(scroller, { target, nth = 0, list, top = null, still, fallback }) {
      if (target) reach(list().indexOf(target));
      await tick();
      if (gone || !still()) return;
      const root = scroller();
      if (!isShown(root)) return;
      const copies = target ? root.querySelectorAll(`[data-item-id="${target.Id}"]`) : [];
      const card = copies[nth] || copies[0] || root.querySelector('[data-item-id]');
      if (top != null) root.scrollTop = top;
      // Whole on screen at that offset, it moves nothing: scrolled with the pointer, a card can stand nearer to the edge
      // than the views' scroll padding lets a focus go, and the page came back shifted (§260)
      const box = root.getBoundingClientRect(), at = card?.getBoundingClientRect();
      if (card) card.focus({ preventScroll: top != null && at.top >= box.top && at.bottom <= box.bottom }); else fallback();
      grow(() => list().length);
    },
    slice(groups) {
      let left = upTo;
      const out = [];
      for (const g of groups) {
        if (left <= 0) break;
        out.push(g.items.length <= left ? g : { ...g, items: g.items.slice(0, left) });
        left -= g.items.length;
      }
      return out;
    },
  };
}
