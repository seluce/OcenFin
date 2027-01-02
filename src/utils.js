// Shared helper functions (used by App and components)
import { tick } from 'svelte';
import { fade } from 'svelte/transition';
import { dependencies as deps } from '../package.json';   // for the version display on the status page
import { session } from './session.svelte.js';   // server URL centralized for getItemImageUrl
import { i18n } from './i18n.svelte.js';          // the words of the title labels below (mins, today, ends at)
import { APP_VERSION } from './version.js';

// Fade in/out for overlays that respects the "reduce animations" toggle (App maintains
// body.dataset.reduceMotion). With reduced motion: duration 0 → instantly visible/gone, no animation.
export function uiFade(node, params = {}) {
  const reduced = document.body.dataset.reduceMotion === '1';
  return fade(node, { ...params, duration: reduced ? 0 : (params.duration ?? 150) });
}

// A switch turned ON by a press answers with a short pop of its icon (§213): the heart, the watched tick, the
// bookmark. Transform only, on the compositor, back to where it started; nothing under "Reduce animations". Called
// from the press itself, never from the state — a title that merely ARRIVES as a favourite does not pop.
export function popIcon(button) {
  const icon = button?.querySelector?.('svg');
  if (!icon?.animate || document.body.dataset.reduceMotion === '1') return;
  icon.animate([
    { transform: 'scale(1)', easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    { transform: 'scale(1.25)', offset: 0.35, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    { transform: 'scale(1)' },
  ], { duration: 340 });
}

// Rows that arrive AFTER their page was first drawn fade in over 200 ms instead of popping in (§213). Opacity only:
// geometry, focus and a restored scroll spot stand from the first frame, and a row drawn WITH the page (the home
// screen from its cache, or under the splash that is only now going) shows at once. Call it once in the page's script;
// the attachment it returns goes on the row.
export function lateFade() {
  let drawn = false;
  requestAnimationFrame(() => { drawn = true; });
  return (node) => {
    if (!drawn || !node.animate || document.body.dataset.reduceMotion === '1' || document.getElementById('splash')) return;
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  };
}

// On outro start, remove the focus trap in the subtree. While a modal fades out (~150 ms) it stays
// in the DOM; without this the focus returning via makeFocusReturn would be pulled by onFocusIn back
// into the fading modal. After removal the trap is immediately inactive and the modal fades out.
export function dropTrapOnOutro(e) {
  const root = e?.currentTarget;
  if (!root) return;
  if (root.hasAttribute?.('data-focus-trap')) root.removeAttribute('data-focus-trap');
  root.querySelectorAll?.('[data-focus-trap]').forEach((el) => el.removeAttribute('data-focus-trap'));
}

// Its counterpart: opened again while still fading out, the SAME element's fade turns round — the trap stayed gone and no
// focusOnMount ran again, so the overlay stood over a page that kept the keys (§260). An ordinary opening still has its
// trap and is left alone. `entry`: what to focus, else the first button in it, else the panel itself.
export function trapOnReopen(e, entry) {
  const root = e?.currentTarget;
  if (!root || root.hasAttribute('data-focus-trap')) return;
  root.setAttribute('data-focus-trap', '');
  if (root.contains(document.activeElement)) return;
  (root.contains(entry) ? entry : root.querySelector('button:not([disabled]), input:not([disabled])') || root.querySelector('[tabindex]'))?.focus();
}

// ▲▼ scroll a long text in a dialog (media info, a whole plot or biography) instead of moving focus.
export function scrollByKey(e, el) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault(); e.stopPropagation();
  el?.scrollBy({ top: e.key === 'ArrowDown' ? 160 : -160, behavior: 'smooth' });
}

// Svelte attachment (factory): reports whether a line-clamped text is cut — the title page's plot, a person's
// biography (§136, §163). A ResizeObserver: its first call comes after layout, and it calls again when the box changes
// (UI size, font). `text` is read only so that ANOTHER text starts it over: a cut and an uncut one can fill the same
// lines, and the box alone would not tell.
export function clampWatch(text, onChange) {
  return (node) => {
    const ro = new ResizeObserver(() => onChange(node.scrollHeight > node.clientHeight + 1));
    ro.observe(node);
    return () => ro.disconnect();
  };
}

// Focus return after closing a modal/overlay: on open remember the trigger, on close
// jump back to it. capture()/restore() (incl. tick timing) are unified here;
// WHEN restore() runs is decided by each component via its own $effect or close handler,
// because the close condition differs (a single bool vs. several menus).
export function makeFocusReturn() {
  let saved = null;
  return {
    capture(el) { saved = el || document.activeElement; },
    restore() {
      const el = saved; saved = null;
      if (el && typeof el.focus === 'function') tick().then(() => el.focus());
    },
    // The remembered element can stop existing before it is used — a dialog closed because the
    // surface underneath it changed takes its own trigger with it. Only the caller knows what to
    // land on instead, so it drops the target and decides for itself (it gets it handed back).
    cancel() { const el = saved; saved = null; return el; },
    get pending() { return !!saved; },
  };
}

// A view that puts a kept page up first and lays the server's answer over it (§164/§165): the answer can take away the
// card that has focus — a title gone, a playlist entry removed on the title page meanwhile — and focus fell to <body>,
// where the next key opens the sidebar. Then the card now standing at its place (the last one, if it was further down),
// else `fallback`. A card that is still there but was moved in the page loses focus too (the browser drops it with the
// move) and gets it back. `apply` makes the change; nothing happens if focus was not on a card of `root` or has moved on.
// `next`: the card now at its place where only a part of the cards is in the page (the library, §290).
export async function holdCardFocus(root, fallback, apply, next) {
  const cards = () => root?.isConnected ? [...root.querySelectorAll('[data-item-id]')] : [];   // the list may be gone as a whole
  const el = document.activeElement;
  const at = el && root?.contains(el) ? cards().indexOf(el) : -1;
  apply();
  if (at < 0) return;
  await tick();
  const now = document.activeElement;
  if (now && now !== document.body) return;
  if (el.isConnected) { el.focus(); return; }
  const left = cards();
  (next?.() || left[Math.min(at, left.length - 1)] || fallback)?.focus();
}

// The sort chips of the person page and the favourites (§166/§169, `SortChips.svelte`): the library's three orders a
// list of titles carries, each with the way it starts; pressing the active one again turns it round (`nextSort`).
export const SORT_CHIPS = [
  { by: 'year',   key: 'sortReleaseYear', desc: true },
  { by: 'rating', key: 'sortRating',      desc: true },
  { by: 'name',   key: 'sortName',        desc: false },
];
export const nextSort = (sort, opt) => sort.by === opt.by ? { by: opt.by, desc: !sort.desc } : { by: opt.by, desc: opt.desc };
// A list of titles in that order: by the date (else the production year; a person page's guest tile brings its own
// `_date`), the rating or the name, `desc` turning it round. What has no value goes last either way; equal values go by
// name, else the newest first. `byName(a, b)` is the caller's — its collator, and its idea of a title's name (the
// favourites' seasons and episodes go by their series).
export function orderTitles(list, { by, desc }, byName) {
  const dateOf = (i) => i._date || i.PremiereDate || (i.ProductionYear ? String(i.ProductionYear) : '');
  const byDate = (a, b) => { const x = dateOf(a), y = dateOf(b); return x < y ? -1 : x > y ? 1 : 0; };
  const main = by === 'rating' ? (a, b) => (a.CommunityRating ?? 0) - (b.CommunityRating ?? 0) : by === 'name' ? byName : byDate;
  const has  = by === 'rating' ? (i) => i.CommunityRating != null : by === 'year' ? (i) => !!dateOf(i) : () => true;
  const tie  = by === 'year' ? byName : (a, b) => byDate(b, a);
  const d = desc ? -1 : 1;
  return [...list].sort((a, b) => (has(b) - has(a)) || d * main(a, b) || tie(a, b));
}

// The last few pages a view showed, for Back (§168) — person pages and collections, kept in their `<script module>`.
// One page was too few: person A → a film → person B → a film → Back, Back, Back put A up from nothing again. Newest
// first; a lookup moves its page to the front, so the one longest unused goes when a new one comes. Pages carry a `key`
// (server|profile|id) — another profile or server never finds them.
export function pageMemory(max) {
  let pages = [];
  return {
    get(key) {
      const page = pages.find(p => p.key === key) || null;
      if (page && pages[0] !== page) pages = [page, ...pages.filter(p => p !== page)];
      return page;
    },
    put(page) { pages = [page, ...pages.filter(p => p.key !== page.key)].slice(0, max); },
    drop(key) { pages = pages.filter(p => p.key !== key); },
  };
}

// The same question asked again behind something already on screen — a list or a title page Back came back to (§256).
// Mostly nothing or only marks have changed since, and putting the whole answer up replaced every card for it.
// answerShape(): the answer without its marks (UserData is flat JSON; anything the pattern misses only makes it read as
// changed). Where it is the shape of what is on screen, takeMarks() writes just the marks that differ into the titles
// standing there — false when they are not the same titles in the same order (a local edit), and the answer goes up whole.
export const answerShape = (text) => text.replace(/"UserData":\{[^{}]*\},?/g, '');
export function takeMarks(list, fresh) {
  if (list.length !== fresh.length || fresh.some((it, i) => it.Id !== list[i].Id)) return false;
  fresh.forEach((it, i) => takeMark(list[i], it.UserData));
  return true;
}
export function takeMark(item, now) {
  const was = item.UserData;
  // A film left in a later file (parts.js): the marks are its first file's, the place on the card is not
  if (now && item.PartsDone) now = { ...now, Played: was.Played, PlaybackPositionTicks: was.PlaybackPositionTicks };
  // A folder's share seen comes only where RecursiveItemCount was asked for, and a question about marks does not ask:
  // worked out as the server does, or a started series lost its bar with every episode marked (§260)
  if (now && now.PlayedPercentage == null && now.UnplayedItemCount != null && item.RecursiveItemCount > 0)
    now = { ...now, PlayedPercentage: Math.max(0, 100 - now.UnplayedItemCount / item.RecursiveItemCount * 100) };
  if (now && (!was || Object.keys(now).some(k => now[k] !== was[k]))) item.UserData = now;
}

// Detects the "back" action: Escape, Backspace OR the webOS remote
// (Magic Remote "Back" sends keyCode 461). Backspace in a text input field
// deletes a character and therefore does NOT count as back.
export function isBackKey(e) {
  if (e.key === 'Escape' || e.keyCode === 461) return true;
  if (e.key === 'Backspace') {
    const el = e.target;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return false;
    return true;
  }
  return false;
}

// The playback keys of a conventional remote (LG's plain IR remote, a universal one) and of a keyboard (§209). The
// Magic Remote has none of them. webOS sends its own codes (415 ► … 412 ◄◄, LG's Magic Remote guide) and may leave
// e.key "Unidentified", so the code counts first; 176–179 are a keyboard's media keys.
const MEDIA_KEYS = { 415: 'play', 19: 'pause', 179: 'playpause', 413: 'stop', 178: 'stop', 417: 'ff', 412: 'rew', 176: 'next', 177: 'prev' };
const MEDIA_KEY_NAMES = { MediaPlay: 'play', MediaPause: 'pause', Pause: 'pause', MediaPlayPause: 'playpause', MediaStop: 'stop',
  MediaFastForward: 'ff', MediaRewind: 'rew', MediaTrackNext: 'next', MediaTrackPrevious: 'prev' };
export const mediaKey = (e) => MEDIA_KEYS[e.keyCode] || MEDIA_KEY_NAMES[e.key] || null;

// The look of a dialog's inside (§220) — the frame (darkening, trap, Back) is Dialog.svelte's. A dialog stands on the
// darkening, so its panel has no frame line, and nothing closes it but Back (and a click beside it): no ✕ in a corner,
// no "Close" button. A dialog that only SHOWS something (a text, a QR code, the media info) holds focus on its panel
// (`DIALOG.still` + focusOnMount) — ▲▼ scroll it through Dialog's onkeydown. Colours and sizes are whole: a caller adds
// width, padding and text size, never a second colour of the same kind. A floating menu over the page (the title
// page's ⋮, the sidebar's profile flyout, the player's track panel over the film) keeps its edge: nothing darkens
// behind it.
export const DIALOG = {
  panel:   'bg-gray-800 rounded-2xl shadow-2xl',
  title:   'text-3xl font-bold text-white',
  heading: 'text-lg font-bold text-gray-400 uppercase tracking-wider',
  field:   'w-full bg-gray-900 text-white rounded-xl border-2 border-transparent focus:border-white focus:outline-none placeholder-gray-500',
  primary: 'rounded-xl font-bold bg-blue-600 text-white focus:outline-none focus:ring-4 focus:ring-white',
  quiet:   'rounded-xl font-bold text-gray-400 hover:text-white focus:text-white hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-4 focus:ring-white',
  still:   'focus:outline-none',
};

// A chip — the sort and filter pills of the person page and the favourites (SortChips) and the season chips (SeasonChips):
// ONE shape, the chosen one filled with the accent, focus the white ring and a small zoom (transform only, §212).
export const CHIP = {
  base: 'shrink-0 flex items-center px-5 py-2.5 rounded-full font-bold text-sm whitespace-nowrap focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105',
  on:   'bg-blue-600 text-white',
  off:  'bg-gray-800 text-gray-300 hover:bg-gray-700',
};

// Spoiler protection (Settings → Content → Details): an episode not yet started is blurred — its still and its plot.
// Started, watched and favourite episodes are not; seasons never (their posters give nothing away). The title page's
// rows and the Player's episode list ask the same.
export function isSpoiler(ep, on) {
  return !!on && ep?.Type === 'Episode' && !ep.UserData?.Played
    && !(ep.UserData?.PlaybackPositionTicks > 0) && !ep.UserData?.IsFavorite;
}

// "New" on a card of Next Up (§237): the episode came into the LIBRARY in the last seven days and is not started. By
// DateCreated, not PremiereDate — an episode added months after it aired is new to this library. Only that row asks
// the server for the field (askNextUp); without it there is no label.
const NEW_FOR = 7 * 864e5;
export function isNewEpisode(ep, now = Date.now()) {
  if (ep?.Type !== 'Episode' || !ep.DateCreated || ep.UserData?.Played || ep.UserData?.PlaybackPositionTicks > 0) return false;
  const t = Date.parse(ep.DateCreated);
  return t > 0 && now - t < NEW_FOR;
}

// How well a name matches a search term (§237): 0 the same, 1 it starts with it, 2 a word in it does, 3 it holds it
// somewhere, 4 not at all (the server found the title by another field). Without accents and case: "uber" finds "Über".
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export function matchRank(name, term) {
  const n = fold(name), t = fold(term);
  if (!t || !n) return 4;
  if (n === t) return 0;
  if (n.startsWith(t)) return 1;
  const at = n.indexOf(t);
  if (at < 0) return 4;
  for (let i = at; i >= 0; i = n.indexOf(t, i + 1)) if (!/[\p{L}\p{N}]/u.test(n[i - 1])) return 2;
  return 3;
}
// The search's rows in order of their best hit (§237), ties in the order given — `rows` = [{ key, names }], the
// default order first to last. A row without names keeps its place among the ties of rank 4 (it is not shown anyway).
export function rankRows(rows, term) {
  const best = rows.map((r, i) => ({ key: r.key, i, rank: Math.min(4, ...r.names.map(n => matchRank(n, term))) }));
  return best.sort((a, b) => a.rank - b.rank || a.i - b.i).map(r => r.key);
}

// Svelte attachment (factory): focuses the element on mount (for webOS D-pad navigation)
export function focusOnMount(enabled = true) {
  return (node) => { if (enabled) node.focus(); };
}

// Svelte attachment: On the TV a focused <input> opens the on-screen keyboard
// IMMEDIATELY — even when you only navigate to it. This attachment keeps the field readonly
// (focus opens no keyboard) and only makes it writable on OK/Enter; then
// the keyboard opens. When the field loses focus, it becomes readonly again.
export function tvKeyboard(node) {
  let activating = false;
  node.readOnly = true;
  function activate() {
    if (!node.readOnly) return;
    activating = true;
    node.readOnly = false;
    node.blur();
    node.focus();          // editable + focused → webOS opens the keyboard
    activating = false;
  }
  function onKeyDown(e) {
    if ((e.key === 'Enter' || e.keyCode === 13) && node.readOnly) {
      e.preventDefault(); e.stopPropagation();
      activate();
    }
  }
  // Touch / mouse / Magic Remote click: make the field editable directly so you can type.
  // Pure D-pad focus stays read-only (pointerdown doesn't fire there) → OK activates it.
  function onPointerDown() { if (node.readOnly) node.readOnly = false; }
  function onBlur() { if (!activating) node.readOnly = true; }
  node.addEventListener('keydown', onKeyDown);
  node.addEventListener('pointerdown', onPointerDown);
  node.addEventListener('blur', onBlur);
  return () => {
    node.removeEventListener('keydown', onKeyDown);
    node.removeEventListener('pointerdown', onPointerDown);
    node.removeEventListener('blur', onBlur);
  };
}

// Held OK auto-repeats on webOS: the keydown AND the click a button makes of it arrive again and
// again while the key is down (see longPress below). For a sign-in that is fatal — every failed
// attempt counts toward Jellyfin's lockout, which DISABLES the account (policy default 3) — and a
// held OK on a profile tile carries straight on into the password field that opens under it, as
// an empty attempt nobody made. So everything that sends a password first asks whether the Enter
// behind it is the first of its press. Tracked on window in the capture phase: before any handler,
// and before the click a button synthesises from the keydown. The 1 s cut-off is only a safety net
// should a keyup ever go missing (on-screen keyboard); a repeat arrives far faster than that.
// A held OK also acts only on what it was PRESSED on (§247): once the press has moved focus on — a page,
// a dialog, a menu — its repeats reach nothing until release. They opened the first card's menu of a library
// entered by OK and started the film "Surprise me" had opened.
// And on the same element one press is ONE click (§260): held on a button that keeps focus — a heart, a switch, Retry —
// every repeat sent its request again and left the state to chance. The keydowns still arrive (a card's long press, the
// Player's keys); only the click is held back. A stepper that should run while held says so: data-ok-repeats.
// App-lifetime, installed once from the root's onMount.
let _enterDownAt = 0, _enterRepeat = false, _enterOn = null;
export function installEnterRepeatGuard() {
  const release = () => { _enterDownAt = 0; _enterRepeat = false; _enterOn = null; };
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.keyCode !== 13) return;
    const now = performance.now();   // a clock set back made every OK a repeat until it caught up (§245)
    _enterRepeat = e.repeat || (_enterDownAt > 0 && now - _enterDownAt < 1000);
    _enterDownAt = now;
    if (!_enterRepeat) _enterOn = document.activeElement;
    else if (document.activeElement !== _enterOn) { e.preventDefault(); e.stopImmediatePropagation(); }
    else if (!_enterOn?.closest('[data-ok-repeats]')) e.preventDefault();
  }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.keyCode === 13) release(); }, true);
  window.addEventListener('blur', release);                 // another app in front: its keyup never reaches us
  document.addEventListener('visibilitychange', release);
}
export function isRepeatedEnter() { return _enterRepeat; }

// Svelte attachment (factory): detects a "long press" (holding OK, or holding mouse/touch).
// PROBLEM: Enter on a focused <button> fires a click on webOS IMMEDIATELY — and REPEATEDLY
// while held down. A timer never gets a chance against that.
// SOLUTION: suppress the automatic click via preventDefault and drive the action
// ourselves. The 'longpress' event fires via a timer already WHILE holding (the desired
// behavior). So that the still-held OK key doesn't immediately trigger the first menu entry,
// the context menu only "arms" itself after the key or pointer is released.
// When the element loses focus (menu opens), the press state is reset.
// On one element, or once on a grid for all its cards: longPress('[data-item-id]') (§253, the library's thousands). The
// event is dispatched on the pressed card and bubbles, so the grid's own `onlongpress` finds it in e.target.
const LONG_PRESS = 500;
export function longPress(cards = '') {
  return (node) => {
    const cardOf = (e) => cards ? e.target.closest(cards) : node;
    let pressed = null;    // the card held down
    let fired = false;
    let timer = null;
    let swallow = null;    // the card whose next click belongs to a long pointer press

    function press(card) {
      pressed = card; fired = false;
      clearTimeout(timer);
      timer = setTimeout(() => { fired = true; card.dispatchEvent(new CustomEvent('longpress', { bubbles: true })); }, LONG_PRESS);
    }
    function reset() { pressed = null; fired = false; clearTimeout(timer); timer = null; }

    // ── Keyboard (OK in 5-way mode) ────────────────────────────
    function onKeyDown(e) {
      if (e.key !== 'Enter' && e.keyCode !== 13) return;
      const card = cardOf(e);
      if (!card) return;
      e.preventDefault();                 // suppresses the automatic / repeated click
      if (pressed !== card) press(card);  // else auto-repeat
    }
    function onKeyUp(e) {
      if (e.key !== 'Enter' && e.keyCode !== 13) return;
      const card = pressed, wasLong = fired;
      if (!card || cardOf(e) !== card) return;
      reset();
      if (!wasLong) card.click();  // short press → normal action (long already fired 'longpress')
    }

    // ── Pointer (Magic Remote cursor / mouse) ──────────────────
    function onPointerDown(e) { swallow = null; const card = cardOf(e); if (card) press(card); }
    function onPointerUp(e) {
      if (!pressed || cardOf(e) !== pressed) return;
      if (fired) swallow = pressed;   // long pointer press → swallow the following click
      reset();
    }
    function onClickCapture(e) {
      if (swallow && cardOf(e) === swallow) { e.preventDefault(); e.stopImmediatePropagation(); swallow = null; }
    }
    // Pointer or focus gone from the card (its menu opened) → clear the state. The bubbling events, for the grid's sake.
    function onGone(e) { if (pressed?.contains(e.target) && !pressed.contains(e.relatedTarget)) reset(); }

    node.addEventListener('keydown', onKeyDown);
    node.addEventListener('keyup', onKeyUp);
    node.addEventListener('pointerdown', onPointerDown);
    node.addEventListener('pointerup', onPointerUp);
    node.addEventListener('pointerout', onGone);
    node.addEventListener('focusout', onGone);
    node.addEventListener('click', onClickCapture, true);    // capture phase: before the normal click

    return () => {
      clearTimeout(timer);
      node.removeEventListener('keydown', onKeyDown);
      node.removeEventListener('keyup', onKeyUp);
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('pointerup', onPointerUp);
      node.removeEventListener('pointerout', onGone);
      node.removeEventListener('focusout', onGone);
      node.removeEventListener('click', onClickCapture, true);
    };
  };
}

// Is this on screen, as far as its VIEW goes? Four views stay mounted while another one is up: the home screen and the
// search under display:none, the library and the list view left last (favourites, a person, a collection — §256) put
// away with `data-away` (app.css, §253), where the browser still answers
// offsetParent and every rect with the last layout. So every look-up across views asks this, never offsetParent alone.
export const isShown = (el) => !!el && !el.closest('[data-away]') && el.offsetParent !== null;

// A profile's picture, null without one. ONE spelling for every place that shows it (sidebar, profile picker, PIN pad,
// Settings): App preloads the picker's pictures while the way there is open (preloadProfiles()), and the browser finds
// a picture in its cache only under the identical URL.
export function userImageUrl(user) {
  return user?.PrimaryImageTag ? `${session.serverUrl}/UserImage?UserId=${user.Id}&tag=${user.PrimaryImageTag}&format=webp` : null;
}

// Person image URL. The search (/Persons) returns ImageTags.Primary,
// the cast (item.People) returns PrimaryImageTag — both fields are checked.
export function personImageUrl(serverUrl, person) {
  const tag = person.PrimaryImageTag || person.ImageTags?.Primary;
  return tag
    ? `${serverUrl}/Items/${person.Id}/Images/Primary?tag=${tag}&fillHeight=300&quality=80&format=webp`
    : null;
}

// Card image URL for grid items (Library, Favorites, Person, Collection). 'portrait' = 2:3 poster,
// 'landscape' = 16:9 still (episode Primary, otherwise series Thumb as fallback). Centralized because it was
// previously duplicated identically across several grids. (Search and Details use getItemImageUrlWithFallbacks below.)
// preferThumb=true selects show-level landscape artwork (own/parent/series thumb → backdrop →
// primary), used by the continue-watching row. The default prefers the item's OWN still first
// (correct for episode lists, extras, favorites), then the series thumb.
export function getItemImageUrl(item, format = 'portrait', preferThumb = false) {
  if (format === 'landscape') {
    if (preferThumb) {
      if (item.ImageTags?.Thumb)
        return `${session.serverUrl}/Items/${item.Id}/Images/Thumb?tag=${item.ImageTags.Thumb}&maxWidth=600&quality=80&format=webp`;
      if (item.ParentThumbItemId && item.ParentThumbImageTag)
        return `${session.serverUrl}/Items/${item.ParentThumbItemId}/Images/Thumb?tag=${item.ParentThumbImageTag}&maxWidth=600&quality=80&format=webp`;
      if (item.SeriesId && item.SeriesThumbImageTag)
        return `${session.serverUrl}/Items/${item.SeriesId}/Images/Thumb?tag=${item.SeriesThumbImageTag}&maxWidth=600&quality=80&format=webp`;
      if (item.BackdropImageTags?.length > 0)
        return `${session.serverUrl}/Items/${item.Id}/Images/Backdrop?tag=${item.BackdropImageTags[0]}&maxWidth=600&quality=80&format=webp`;
      if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.length > 0)
        return `${session.serverUrl}/Items/${item.ParentBackdropItemId}/Images/Backdrop?tag=${item.ParentBackdropImageTags[0]}&maxWidth=600&quality=80&format=webp`;
      if (item.ImageTags?.Primary)
        return `${session.serverUrl}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&maxWidth=600&quality=80&format=webp`;
      return null;
    }
    if (item.ImageTags?.Primary)
      return `${session.serverUrl}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&maxWidth=600&quality=80&format=webp`;
    if (item.SeriesId && item.SeriesThumbImageTag)
      return `${session.serverUrl}/Items/${item.SeriesId}/Images/Thumb?tag=${item.SeriesThumbImageTag}&maxWidth=600&quality=80&format=webp`;
    return null;
  }
  if (item.ImageTags?.Primary)
    return `${session.serverUrl}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&fillHeight=400&fillWidth=266&quality=80&format=webp`;
  return null;
}

// Card image with fallbacks — Search and Details need more than the plain getItemImageUrl
// above: episodes prefer their own Primary in landscape, anything falls back to the backdrop,
// portrait falls back to the series poster. Deliberately separate from getItemImageUrl (different
// sizing and fallback semantics); both components carried identical private copies of this.
// A poster of its own is the very URL of getItemImageUrl (§185): the title page draws it, and opened from a card of the
// home screen, the library, the favourites, it is then already in the cache. Not an episode's still (16:9, its own
// height only, as before).
export function getItemImageUrlWithFallbacks(item, format = 'portrait') {
  if (format === 'landscape') {
    if (item.Type === 'Episode' && item.ImageTags?.Primary)
      return `${session.serverUrl}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&maxWidth=600&quality=80&format=webp`;
    if (item.BackdropImageTags?.length > 0)
      return `${session.serverUrl}/Items/${item.Id}/Images/Backdrop?tag=${item.BackdropImageTags[0]}&maxWidth=600&quality=80&format=webp`;
  }
  if (item.ImageTags?.Primary && item.Type !== 'Episode') return getItemImageUrl(item);
  if (item.ImageTags?.Primary)
    return `${session.serverUrl}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&fillHeight=400&quality=80&format=webp`;
  if (item.SeriesPrimaryImageTag)
    return `${session.serverUrl}/Items/${item.SeriesId}/Images/Primary?tag=${item.SeriesPrimaryImageTag}&fillHeight=400&quality=80&format=webp`;
  return null;
}

// A title's full-size backdrop — its own, else its series' (an episode, a season) — and its logo the same way (§142:
// the banner, the title page and the focus preview each built these by hand). Size and quality stay with the caller:
// the focus preview 1280/70, the banner and the title page 1920/80 (one URL, §185). null when there is none.
export function backdropUrl(item, maxWidth, quality) {
  const own = item?.BackdropImageTags?.[0], parent = item?.ParentBackdropImageTags?.[0];
  const id = own ? item.Id : parent ? item.ParentBackdropItemId : null;
  return id ? `${session.serverUrl}/Items/${id}/Images/Backdrop?tag=${own || parent}&maxWidth=${maxWidth}&quality=${quality}&format=webp` : null;
}
export function logoUrl(item, maxHeight) {
  const own = item?.ImageTags?.Logo, parent = item?.ParentLogoImageTag;
  const id = own ? item.Id : parent ? item.ParentLogoItemId : null;
  return id ? `${session.serverUrl}/Items/${id}/Images/Logo?tag=${own || parent}&maxHeight=${maxHeight}&quality=90&format=webp` : null;
}

// The backdrop that fades in behind the home screen and the library 700 ms after a card takes focus (§142: both views
// carried this line for line). `set` gets the picture's URL, '' to clear it. Card → card: the next show() cancels the
// clearing, so the picture never flickers away in between; focus leaving the cards (menu, filters) lets it clear.
export function backdropPreview(set) {
  let showTimer, clearTimer;
  const stop = () => { clearTimeout(showTimer); clearTimeout(clearTimer); };
  return {
    show(item) {
      stop();
      showTimer = setTimeout(() => { const url = backdropUrl(item, 1280, 70); if (url) set(url); }, 700);
    },
    hide() { stop(); clearTimer = setTimeout(() => set(''), 150); },
    stop,
  };
}

// Progress 0–100: resume position (movies/episodes) or share of watched episodes
// (series, via Jellyfin's PlayedPercentage). For progress bars.
// A watched title shows the tick (CardStatus), not a full bar: Jellyfin reports a watched series or
// season as PlayedPercentage 100, which drew a full bar under the tick. A started position still
// shows — a watched film being watched again keeps its bar. A film's or an episode's share is its position's, so it goes with
// it: a progress reset here left the bar (§260). Only a folder (it counts what is unwatched) has one of its own.
export function itemProgress(item) {
  if (item.UserData?.PlaybackPositionTicks && item.RunTimeTicks) {
    const share = (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100;
    return item.PartCount > 1 ? ((item.PartsDone || 0) * 100 + share) / item.PartCount : share;   // of several files, about alike (§297)
  }
  if (item.UserData?.Played) return 0;
  if (item.UserData?.UnplayedItemCount != null) return item.UserData.PlayedPercentage || 0;
  return 0;
}

// Minutes left of a started title, rounded; null when not started or under half a minute left. ONE rule for the
// dashboard's Continue watching pill and Details' Resume button (CODE-HEALTH §137).
export function minutesLeft(item) {
  if (!item?.RunTimeTicks || !item.UserData?.PlaybackPositionTicks) return null;
  if (item.PartCount > (item.PartsDone || 0) + 1) return null;   // files to come, whose length a list does not say (§297)
  const mins = Math.round((item.RunTimeTicks - item.UserData.PlaybackPositionTicks) / 600000000);
  return mins > 0 ? mins : null;
}

// An episode's number as every screen writes it (CODE-HEALTH §141): "S1:E2", "S1:E3–4" for a double episode, "E5"
// without a season; '' without a number. The playlist view and the player's next-title line wrote "S1 · E2", and only
// the title page knew double episodes. (Details' share text keeps S01E02 — the form a web search understands.)
export function episodeCode(item) {
  const s = item?.ParentIndexNumber, e = item?.IndexNumber, end = item?.IndexNumberEnd;
  if (e == null) return '';
  return `${s != null ? `S${s}:` : ''}E${e}${end != null && end !== e ? '–' + end : ''}`;
}

// ---- Age ratings as people read them (CODE-HEALTH §150) -------------------------------------------------------------
// OfficialRating holds whatever the metadata wrote: "FSK 12", "FSK-12", "DE-12", "12", "FSK ab 12", and from a Kodi NFO
// (tinyMediaManager) every spelling at once, "DE:FSK 12 / DE:FSK-12 / DE:FSK12 / DE:12 / DE:ab 12". parseRating() reads
// one as an AGE (any country's number: an age is an age) or as a letter CODE (US film/TV, UK U), with a sort value
// (the code's usual age); anything else stays as written, at the end. Letter codes are NOT turned into ages: a PG-13
// title is not an FSK 12 one, and the data does not say what it would be.
const RATING_CODES = { G: 0, U: 0, 'TV-Y': 0, 'TV-G': 0, 'TV-Y7': 7, PG: 10, 'TV-PG': 10, 'PG-13': 13, 'TV-14': 14,
                       R: 17, 'TV-MA': 17, 'NC-17': 18, NR: 99 };
const RATING_ALIASES = { 'NOT RATED': 'NR', UNRATED: 'NR', UR: 'NR' };
const ratingSpellings = (raw) => String(raw ?? '').split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean);
export function parseRating(raw) {
  const spellings = ratingSpellings(raw);
  for (const one of spellings) {
    let s = one.toUpperCase().replace(/^RATED\s+/, '');
    for (let pass = 0; pass < 2; pass++) {
      const code = RATING_ALIASES[s] || s;
      if (code in RATING_CODES) return { code, sort: RATING_CODES[code] };
      const age = s.replace(/^(?:FSK|JMK|AB)[\s-]*/, '').replace(/^AB\s*/, '').match(/^(\d{1,2})\+?$/);
      if (age) return { age: +age[1], sort: +age[1] };
      s = s.replace(/^[A-Z]{2}\s*[:\-\/]\s*/, '');   // a country in front: "DE-12", "DE:FSK 12", "US-PG-13", "de/12"
    }
  }
  return { code: spellings[0] || '', sort: 99 };
}
// The badge on a title (TitleMeta): the first spelling of an NFO's list, without its "DE:" — "FSK 12", not the list.
export const ratingBadge = (raw) => (ratingSpellings(raw)[0] || '').replace(/^[A-Za-z]{2}\s*:\s*/, '');

// A running time, "112 min"; '' without one. ONE rule for the title page, its episode row and extras, the info
// preview, the banner and the player's next-title line (§141) — it was worked out in five places.
export function runtimeLabel(ticks) {
  const m = ticks ? Math.round(ticks / 600000000) : 0;
  return m ? `${m} ${i18n.t.mins}` : '';
}
// … of a title in a list. In several files (PartCount, §297) it says the first one's only: no length rather than a wrong
// one — the title page adds them up (parts.js).
export const itemLength = (item) => item.PartCount > 1 ? '' : runtimeLabel(item.RunTimeTicks);

// A number in the app language's digits, with a unit Intl names in that language ("GB", French "Go") or none. The
// formatter is kept per language and form: the player's info overlay is read once a second.
const numFormats = new Map();
function numberIn(n, digits, unit = '', min = 0) {
  const lang = i18n.lang || 'en', key = `${lang}|${digits}|${unit}|${min}`;
  let fmt = numFormats.get(key);
  if (!fmt) numFormats.set(key, fmt = new Intl.NumberFormat(lang, { ...(unit && { style: 'unit', unit }), minimumFractionDigits: min, maximumFractionDigits: digits }));
  return fmt.format(n);
}
// A community rating, "8,4" — always one decimal, 8 is "8,0" — and a share, "78 %", Turkish "%78" (§260: the meta line
// wrote "8.4" and "78%" in every language).
export const ratingLabel = (n) => numberIn(n, 1, '', 1);
export const percentLabel = (n) => numberIn(n, 0, 'percent');
// A video stream's frame rate, "23.976 fps" — not rounded to 24: 23.976, 29.97 and 59.94 are what tell a film, a TV
// recording and a sports broadcast apart (§148). The media info and the player's info overlay; '' without one.
export function frameRateLabel(v) {
  const r = v?.AverageFrameRate || v?.RealFrameRate;
  return r ? `${numberIn(r, 3)} fps` : '';
}
// A file's size and a bitrate in decimal units, "54,2 GB", "640 kbit/s" — a small audio bitrate in kbit/s, not
// "0.6 Mbit/s". The media info, the version list (§148: the same file read "54.20 GB" in one and "58,2 GB" in the
// other) and the player's info overlay (§243: "12.0 Mbit/s" there in every language); '' without one.
export function sizeLabel(bytes) {
  if (!bytes) return '';
  const gb = bytes >= 1e9;
  return numberIn(bytes / (gb ? 1e9 : 1e6), gb ? 1 : 0, gb ? 'gigabyte' : 'megabyte');
}
export function bitrateLabel(bps) {
  if (!bps) return '';
  const mb = bps >= 1e6;
  return `${numberIn(bps / (mb ? 1e6 : 1e3), mb ? 1 : 0)} ${mb ? 'Mbit/s' : 'kbit/s'}`;
}

// The time of day as the app writes it everywhere — the clock, the screensaver, the player, "ends at" (§142; it was
// spelled out in five places). The app language is a valid BCP-47 tag, so every locale formats its own way. The
// formatter is kept per language and format: toLocaleTimeString with options builds a new one on every call, and the
// player's "ends at" is read about four times a second. hourCycle, never hour12: on webOS 25's engine that turned
// 00:05 into "24:05" in English and Korean, and 12:05 PM into "00:05 PM" in the languages with a 24-hour clock (§260).
const timeFormats = new Map();
export function timeOfDay(date, use24h) {
  const lang = i18n.lang || 'en', key = `${lang}|${use24h ? 24 : 12}`;
  let fmt = timeFormats.get(key);
  if (!fmt) timeFormats.set(key, fmt = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: use24h ? 'h23' : 'h12' }));
  return fmt.format(date);
}

// "ends at 21:30" for a title started now — from its resume point, where the player starts it. The title page and the
// player's next-title line (§141).
export function endsAtLabel(item, use24h) {
  if (!item || !itemLength(item)) return '';
  const end = new Date(Date.now() + (item.RunTimeTicks - (item.UserData?.PlaybackPositionTicks || 0)) / 10000);
  return `${i18n.t.endsAt} ${timeOfDay(end, use24h)}`;
}

// Card/grid subtitle: episode → "S1:E2 – Title"; series → year range ("2016 – 2019" / "2024 – today"); otherwise the
// production year. Every card caption and the year in the title meta line (TitleMeta) — Search, Collection,
// Favourites' posters and the person page showed a series' first year only (§141). The end date is midnight UTC: read
// as local time, one of 1 January fell into the year before on a TV west of Greenwich (§260).
export function getItemSubtitle(item) {
  if (item.Type === 'Episode') {
    const code = episodeCode(item);
    return code ? `${code} – ${item.Name}` : (item.Name || '');
  }
  if (item.Type === 'Series') {
    const start = item.ProductionYear || '';
    const end   = item.Status === 'Continuing'
      ? i18n.t.today
      : (item.EndDate ? new Date(item.EndDate).getUTCFullYear() : '');
    if (start && end && start != end) return `${start} – ${end}`;
    return start.toString();
  }
  return item.ProductionYear?.toString() ?? '';
}

// ============================================================
// SIDEBAR NAVIGATION (dynamic + customizable per profile)
// ============================================================
// Icon palette for the navigation: type defaults (dashboard/search/settings/movies/tvshows/
// folder) + a decorative selection the user can choose per entry. Exported
// so the settings editor renders the same icons.
export const NAV_ICON_PALETTE = {
  dashboard: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6',
  search:    'M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z',
  settings:  'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z',
  movies:    'M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z',
  tvshows:   'M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z',
  folder:    'M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z',
  tv:        'M6 20.25h12m-7.5-3v3m3-3v3m-10.125-3h17.25c.621 0 1.125-.504 1.125-1.125V4.875c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125z',
  star:      'M11.48 3.5a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.884a.562.562 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.562.562 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z',
  heart:     'M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z',
  book:      'M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25',
  globe:     'M12 21a9 9 0 100-18 9 9 0 000 18zm0 0c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3M3.6 9h16.8M3.6 15h16.8',
  music:     'M9 9l10.5-3m0 6.553v3.75a2.25 2.25 0 01-1.632 2.163l-1.32.377a1.803 1.803 0 11-.99-3.467l2.31-.66a2.25 2.25 0 001.632-2.163zm0 0V2.25L9 5.25v10.303m0 0v3.75a2.25 2.25 0 01-1.632 2.163l-1.32.377a1.803 1.803 0 01-.99-3.467l2.31-.66A2.25 2.25 0 009 15.553z',
  photo:     'M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z',
  sparkles:  'M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z',
  bolt:      'M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z',
  ticket:    'M16.5 6v.75m0 3v.75m0 3v.75m0 3V18m-9-5.25h5.25M7.5 15h3M3.375 5.25c-.621 0-1.125.504-1.125 1.125v3.026a2.999 2.999 0 010 5.198v3.026c0 .621.504 1.125 1.125 1.125h17.25c.621 0 1.125-.504 1.125-1.125v-3.026a2.999 2.999 0 010-5.198V6.375c0-.621-.504-1.125-1.125-1.125H3.375z',
  syncplay:  'M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z',
  home:      'm2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25',
  play:      'M21 12a9 9 0 11-18 0 9 9 0 0118 0zM15.91 11.672a.375.375 0 010 .656l-5.603 3.113A.375.375 0 019.75 15.113V8.887c0-.286.307-.466.557-.327l5.603 3.112z',
  clock:     'M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z',
  calendar:  'M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5',
  fire:      'M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.047 8.287 8.287 0 009 9.601a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48z M12 18a3.75 3.75 0 00.495-7.468 5.99 5.99 0 00-1.925 3.547 5.975 5.975 0 01-2.133-1.001A3.75 3.75 0 0012 18z',
  bookmark:  'M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0111.186 0z',
  queue:     'M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z',
  grid:      'M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25a2.25 2.25 0 01-2.25-2.25v-2.25z',
  building:  'M12 21v-8.25M15.75 21v-8.25M8.25 21v-8.25M3 9l9-6 9 6m-1.5 12V10.332A48.36 48.36 0 0012 9.75c-2.551 0-5.056.2-7.5.582V21M3 21h18M12 6.75h.008v.008H12V6.75z',
  newspaper: 'M12 7.5h1.5m-1.5 3h1.5m-7.5 3h7.5m-7.5 3h7.5m3-9h3.375c.621 0 1.125.504 1.125 1.125V18a2.25 2.25 0 01-2.25 2.25M16.5 7.5V18a2.25 2.25 0 002.25 2.25M16.5 7.5V4.875c0-.621-.504-1.125-1.125-1.125H4.125C3.504 3.75 3 4.254 3 4.875V18a2.25 2.25 0 002.25 2.25h13.5M6 7.5h3v3H6v-3z',
  download:  'M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3',
  microphone:'M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z',
  puzzle:    'M14.25 6.087c0-.355.186-.676.401-.959.221-.29.349-.634.349-1.003 0-1.036-1.007-1.875-2.25-1.875s-2.25.84-2.25 1.875c0 .369.128.713.349 1.003.215.283.401.604.401.959v0a.64.64 0 01-.657.643 48.39 48.39 0 01-4.163-.3c.186 1.613.293 3.25.315 4.907a.656.656 0 01-.658.663v0c-.355 0-.676-.186-.959-.401-.29-.221-.634-.349-1.003-.349-1.036 0-1.875 1.007-1.875 2.25s.84 2.25 1.875 2.25c.369 0 .713-.128 1.003-.349.283-.215.604-.401.959-.401v0c.31 0 .555.26.532.57a48.039 48.039 0 01-.642 5.056c1.518.19 3.058.309 4.616.354a.64.64 0 00.657-.643v0c0-.355-.186-.676-.401-.959-.221-.29-.349-.634-.349-1.003 0-1.035 1.008-1.875 2.25-1.875 1.243 0 2.25.84 2.25 1.875 0 .369-.128.713-.349 1.003-.215.283-.4.604-.4.959v0c0 .333.277.599.61.58a48.1 48.1 0 005.427-.63 48.05 48.05 0 00.582-4.717.532.532 0 00-.533-.57v0c-.355 0-.676.186-.959.401-.29.221-.633.349-1.002.349-1.036 0-1.875-1.007-1.875-2.25s.84-2.25 1.875-2.25c.37 0 .713.128 1.003.349.283.215.604.401.959.401v0a.656.656 0 00.659-.663 47.703 47.703 0 00-.31-4.82A48.183 48.183 0 0118 6.75v0a.64.64 0 01-.658-.643z',
  flag:      'M3 3v1.5M3 21v-6m0 0l2.77-.693a9 9 0 016.208.682l.108.054a9 9 0 006.086.71l3.114-.732a48.524 48.524 0 01-.005-10.499l-3.11.732a9 9 0 01-6.085-.711l-.108-.054a9 9 0 00-6.208-.682L3 4.5M3 15V4.5',
  tag:       'M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z M6 6h.008v.008H6V6z',
  cloud:     'M2.25 15a4.5 4.5 0 004.5 4.5H18a3.75 3.75 0 001.332-7.257 3 3 0 00-3.758-3.848 5.25 5.25 0 00-10.233 2.33A4.502 4.502 0 002.25 15z',
  bell:      'M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0',
  bolt2:     'M12 18v-5.25m0 0a6.01 6.01 0 001.5-.189m-1.5.189a6.01 6.01 0 01-1.5-.189m3.75 7.478a12.06 12.06 0 01-4.5 0m3.75 2.383a14.406 14.406 0 01-3 0M14.25 18v-.192c0-.983.658-1.823 1.508-2.316a7.5 7.5 0 10-7.517 0c.85.493 1.509 1.333 1.509 2.316V18',
};
// Order in the icon picker.
export const NAV_ICON_KEYS = ['dashboard','search','settings','movies','tvshows','tv','folder','star','heart','book','globe','music','photo','sparkles','bolt','ticket','syncplay','home','play','clock','calendar','fire','bookmark','queue','grid','building','newspaper','download','microphone','puzzle','flag','tag','cloud','bell','bolt2'];

// The libraries OcenFin shows: films and series, the two views it has screens for (collections,
// playlists), and mixed libraries — those come without a CollectionType. Everything else stays out
// of the menu and "My media": music, music videos and live TV would each need a view of their own;
// books play nothing here; "Home videos and photos" and the server's folder view are trees of
// albums, photos and folders that only opened as a title page with a Play button that went nowhere
// (CODE-HEALTH §66). An allow-list, so a library type Jellyfin adds later stays out until checked.
// One test for the sidebar and the dashboard's library row.
const NAV_LIBRARY_TYPES = ['movies', 'tvshows', 'boxsets', 'playlists', ''];
export const isShownLibrary = (lib) => NAV_LIBRARY_TYPES.includes((lib?.CollectionType || '').toLowerCase());

// Bitmap subtitle codecs — ONE list for the app (it was written out seven times, once without
// dvbsub). PGS and VobSub/DVD the app renders itself (libbitsub, when the profile allows it). DVB
// bitmap subtitles are always burned in: libbitsub could render them (DvbRenderer), but Jellyfin
// (12.2) cannot hand them out as a file — MediaStream.IsExtractableSubtitleStream is text, PGS and
// VobSub only (CODE-HEALTH §50).
export const PGS_CODECS        = ['pgssub', 'pgs'];
export const VOBSUB_CODECS     = ['dvdsub', 'vobsub', 'sub'];
export const CLIENT_SUB_CODECS = [...PGS_CODECS, ...VOBSUB_CODECS];
export const GRAPHIC_SUB_CODECS = [...CLIENT_SUB_CODECS, 'dvbsub'];

// A library's icon: the profile's own pick for its sidebar entry, else its type's, else a folder.
// The dashboard's library tiles show the same one when the library has no picture.
export function libraryIcon(lib, iconOverrides = {}) {
  const type = (lib?.CollectionType || '').toLowerCase();
  return NAV_ICON_PALETTE[iconOverrides['lib:' + lib?.Id]] || NAV_ICON_PALETTE[type] || NAV_ICON_PALETTE.folder;
}

// Builds the full entry list: fixed views (translated, dashboard/settings locked)
// + one entry per real library (server name, language-independent). `iconOverrides` (per profile,
// {entryId: paletteKey}) wins over the type default. One source for sidebar and editor.
export function buildNavEntries(libraries, t, iconOverrides = {}) {
  const pick = (id, fallbackKey) =>
    NAV_ICON_PALETTE[iconOverrides[id]] || NAV_ICON_PALETTE[fallbackKey] || NAV_ICON_PALETTE.folder;
  const libItems = (libraries || [])
    .filter(isShownLibrary)
    .map(l => ({ id: 'lib:' + l.Id, kind: 'library', lib: l, label: l.Name,
                 icon: libraryIcon(l, iconOverrides), locked: false }));
  return [
    { id: 'dashboard', kind: 'view', target: 'dashboard', label: t.dashboard, icon: pick('dashboard', 'dashboard'), locked: true },
    { id: 'search',    kind: 'view', target: 'search',    label: t.search,    icon: pick('search', 'search'),       locked: false },
    { id: 'favorites', kind: 'view', target: 'favorites', label: t.favorites, icon: pick('favorites', 'heart'),      locked: false },
    { id: 'syncplay',  kind: 'view', target: 'syncplay',  label: t.syncPlay,  icon: pick('syncplay', 'syncplay'),   locked: false },
    ...libItems,
    { id: 'settings',  kind: 'view', target: 'settings',  label: t.settings,  icon: pick('settings', 'settings'),   locked: true },
  ];
}

// Applies the profile configuration: first by saved order, appending new/unknown
// entries at the end; ignoring orphaned ids. Annotates a `hidden` flag
// (locked entries can never be hidden).
export function applyNavConfig(entries, order = [], hidden = []) {
  const byId = new Map(entries.map(e => [e.id, e]));
  const ordered = [];
  for (const id of (order || [])) if (byId.has(id)) { ordered.push(byId.get(id)); byId.delete(id); }
  for (const e of entries) if (byId.has(e.id)) ordered.push(e);
  return ordered.map(e => ({ ...e, hidden: !e.locked && (hidden || []).includes(e.id) }));
}

// ============================================================
// PROFILE-PICTURE PRESETS (on TV there is no file picker → prebuilt avatars).
// Avatar = white icon on a colored background, rendered to PNG via canvas and uploaded
// as the Jellyfin profile picture (syncs across all clients). Shared paths reused.
export const AVATAR_ICONS = {
  person:     'M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z',
  users:      'M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z',
  academicCap:'M4.26 10.147a60.438 60.438 0 00-.491 6.347A48.62 48.62 0 0112 20.904a48.62 48.62 0 018.232-4.41 60.46 60.46 0 00-.491-6.347m-15.482 0a50.636 50.636 0 00-2.658-.813A59.906 59.906 0 0112 3.493a59.903 59.903 0 0110.399 5.84c-.896.248-1.783.52-2.658.814m-15.482 0A50.717 50.717 0 0112 13.489a50.702 50.702 0 017.74-3.342M6.75 15a.75.75 0 100-1.5.75.75 0 000 1.5zm0 0v-3.675A55.378 55.378 0 0112 8.443m-7.007 11.55A5.981 5.981 0 006.75 15.75v-1.5',
  trophy:     'M16.5 18.75h-9m9 0a3 3 0 013 3h-15a3 3 0 013-3m9 0v-3.375c0-.621-.503-1.125-1.125-1.125h-.871M7.5 18.75v-3.375c0-.621.504-1.125 1.125-1.125h.872m5.007 0H9.497m5.007 0a7.454 7.454 0 01-.982-3.172M9.497 14.25a7.454 7.454 0 00.981-3.172M5.25 4.236c-.982.143-1.954.317-2.916.52A6.003 6.003 0 007.73 9.728M5.25 4.236V4.5c0 2.108.966 3.99 2.48 5.228M5.25 4.236V2.721C7.456 2.41 9.71 2.25 12 2.25c2.291 0 4.545.16 6.75.47v1.516M7.73 9.728a6.726 6.726 0 002.748 1.35m8.272-6.842V4.5c0 2.108-.966 3.99-2.48 5.228m2.48-5.492a46.32 46.32 0 012.916.52 6.003 6.003 0 01-5.395 4.972m0 0a6.726 6.726 0 01-2.749 1.35m0 0a6.772 6.772 0 01-3.044 0',
  smiley:     'M15.182 15.182a4.5 4.5 0 01-6.364 0M21 12a9 9 0 11-18 0 9 9 0 0118 0zM9.75 9.75c0 .414-.168.75-.375.75S9 10.164 9 9.75 9.168 9 9.375 9s.375.336.375.75zm5.25 0c0 .414-.168.75-.375.75s-.375-.336-.375-.75.168-.75.375-.75.375.336.375.75z',
  heart:      NAV_ICON_PALETTE.heart,
  star:       NAV_ICON_PALETTE.star,
  rocket:     'M15.59 14.37a6 6 0 01-5.84 7.38v-4.8m5.84-2.58a14.98 14.98 0 006.16-12.12A14.98 14.98 0 009.63 8.41m5.96 5.96a14.93 14.93 0 01-5.84 2.58m-.12-8.54a6 6 0 00-7.38 5.84h4.8m2.58-5.84a14.93 14.93 0 00-2.58 5.84m2.7 2.7c-.1.02-.21.04-.31.06a15.1 15.1 0 01-2.45-2.45 14.9 14.9 0 01.06-.31m-2.24 2.39a4.49 4.49 0 00-1.76 4.31 4.49 4.49 0 004.31-1.76M16.5 9a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z',
  puzzle:     'M14.25 6.087c0-.355.186-.676.401-.959.221-.29.349-.634.349-1.003 0-1.036-1.007-1.875-2.25-1.875s-2.25.84-2.25 1.875c0 .369.128.713.349 1.003.215.283.401.604.401.959v0a.64.64 0 01-.657.643 48.39 48.39 0 01-4.163-.3c.186 1.613.293 3.25.315 4.907a.656.656 0 01-.658.663v0c-.355 0-.676-.186-.959-.401-.29-.221-.634-.349-1.003-.349-1.036 0-1.875 1.007-1.875 2.25s.84 2.25 1.875 2.25c.369 0 .713-.128 1.003-.349.283-.215.604-.401.959-.401v0c.31 0 .555.26.532.57a48.039 48.039 0 01-.642 5.056c1.518.19 3.058.309 4.616.354a.64.64 0 00.657-.643v0c0-.355-.186-.676-.401-.959-.221-.29-.349-.634-.349-1.003 0-1.035 1.008-1.875 2.25-1.875 1.243 0 2.25.84 2.25 1.875 0 .369-.128.713-.349 1.003-.215.283-.4.604-.4.959v0c0 .333.277.599.61.58a48.1 48.1 0 005.427-.63 48.05 48.05 0 00.582-4.717.532.532 0 00-.533-.57v0c-.355 0-.676.186-.959.401-.29.221-.633.349-1.002.349-1.036 0-1.875-1.007-1.875-2.25s.84-2.25 1.875-2.25c.37 0 .713.128 1.003.349.283.215.604.401.959.401v0a.656.656 0 00.659-.663 47.703 47.703 0 00-.31-4.82A48.183 48.183 0 0118 6.75v0a.64.64 0 01-.658-.643z',
  bolt:       NAV_ICON_PALETTE.bolt,
  sparkles:   NAV_ICON_PALETTE.sparkles,
  music:      NAV_ICON_PALETTE.music,
  globe:      NAV_ICON_PALETTE.globe,
  book:       NAV_ICON_PALETTE.book,
  photo:      NAV_ICON_PALETTE.photo,
  fire:       NAV_ICON_PALETTE.fire,
  cloud:      NAV_ICON_PALETTE.cloud,
  play:       NAV_ICON_PALETTE.play,
  ticket:     NAV_ICON_PALETTE.ticket,
  moon:       'M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z',
  sun:        'M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z',
  gift:       'M21 11.25v8.25a1.5 1.5 0 01-1.5 1.5H5.25a1.5 1.5 0 01-1.5-1.5v-8.25M12 4.875A2.625 2.625 0 109.375 7.5H12m0-2.625V7.5m0-2.625A2.625 2.625 0 1114.625 7.5H12m0 0V21m-8.625-9.75h18c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125h-18c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z',
  paintBrush: 'M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42',
  beaker:     'M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23-.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5',
};
export const AVATAR_ICON_KEYS = ['person', 'users', 'academicCap', 'trophy', 'smiley', 'heart', 'star', 'rocket', 'puzzle', 'bolt', 'sparkles', 'music', 'globe', 'book', 'photo', 'fire', 'cloud', 'play', 'ticket', 'moon', 'sun', 'gift', 'paintBrush', 'beaker'];
// OLED-friendly, vivid background colors (aligned with the accent palette).
export const AVATAR_COLORS = ['#3b82f6', '#0ea5e9', '#14b8a6', '#10b981', '#6366f1', '#8b5cf6', '#d946ef', '#f43f5e', '#f97316', '#f59e0b'];

// A stable colour per profile name for a profile without a picture — the profile picker's tiles, the parental PIN's pad
// (same hash idea as deviceIdHash in App).
export function initialColor(name) {
  let h = 5381; const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

// Renders an image (movie/series poster) center-cropped to a square into an avatar (PNG).
// The image is fetched as a Blob and drawn via an ObjectURL → no canvas CORS taint,
// so toDataURL works. No token in imageUrl: Jellyfin serves pictures without sign-in (§187).
export function renderImageAvatarPng(imageUrl, size = 256) {
  return new Promise((resolve, reject) => {
    fetch(imageUrl)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(blob => {
        const objUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = size;
          const ctx = canvas.getContext('2d');
          const s = Math.min(img.width, img.height);          // center square crop (cover)
          ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
          URL.revokeObjectURL(objUrl);
          resolve(canvas.toDataURL('image/png').split(',')[1]);
        };
        img.onerror = (e) => { URL.revokeObjectURL(objUrl); reject(e); };
        img.src = objUrl;
      })
      .catch(reject);
  });
}

// Renders an avatar (icon on a colored surface) to a PNG base64 string via canvas (without the data: prefix).
// Browser-only (uses document/canvas). Returns a Promise.
export function renderAvatarPng(iconKey, bgColor, size = 256) {
  return new Promise((resolve, reject) => {
    const path = AVATAR_ICONS[iconKey] || AVATAR_ICONS.person;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, size, size);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
    const img = new Image();
    img.onload = () => {
      const pad = size * 0.22;                          // icon centered on ~56% of the surface
      ctx.drawImage(img, pad, pad, size - 2 * pad, size - 2 * pad);
      resolve(canvas.toDataURL('image/png').split(',')[1]);
    };
    img.onerror = reject;
    img.src = 'data:image/svg+xml;base64,' + btoa(svg);
  });
}

// Standard authentication header for Jellyfin API calls (token + JSON content type).
// CONVENTION for list queries (/Items, /Genres, NextUp, Resume …; not /Persons, see CLAUDE.md):
// always append &EnableTotalRecordCount=false — otherwise the server runs a COUNT
// query over the library per request. Exceptions (that really need the counter): the library
// main query + letterStartIndex (pagination/A-Z) and the person-count check of the search
// (Limit=0). Audit one-liner:  grep -rn "Items?" --include=*.svelte | grep -v EnableTotalRecordCount
// Centralized so that not every component maintains its own copy. Without an argument: the signed-in session's
// token — what nearly every caller sends (§142: twelve files had their own `getAuthHeaders` wrapper for that).
// Sign-in flows and other profiles' tokens (shared watching, saved accounts) still pass theirs.
export function authHeaders(token = session.token) {
  return {
    "Authorization": `MediaBrowser Token="${token}"`,
    "Content-Type": "application/json",
  };
}

// Titles added to a playlist or collection, counted per list (§171) — the picker and the watchlist's bookmark report
// each one the server took. A list's kept page remembers the count it was asked at: opened afresh with a higher one,
// it loads anew, or the new title would pop in a moment after the page came up. Back takes the kept page regardless.
// A NEW playlist or collection counts for its library, by its CollectionType ('playlists', 'boxsets'): the library and the
// home screen's collections row load afresh at their next visit (§260).
const listAdds = new Map();
export const noteListAdd  = (id) => { listAdds.set(id, (listAdds.get(id) || 0) + 1); };
export const listAddCount = (id) => listAdds.get(id) || 0;
// How many entries a playlist or collection is read with — its page, "Play all" from the card menu, the watchlist's
// mirror, the picker's "already in" check (§176). It was 300 for a playlist and 100 for a collection (the mirror 500),
// and a longer list ended there without a word: the count, "Play all" and Shuffle saw only those. ONE request, as the
// person page's 1000 episodes (§164); a shorter list gets the very same answer.
export const LIST_MAX = 1000;

// --- Diagnostic logging (opt-in, device-wide) ----------------------------------------------
// A central switch gates all diagnostic output. dlog() replaces console.log at the
// diagnostic sites (video, SyncPlay, PlaybackInfo, libbitsub …). console.error stays always active.
// Module state is shared by all importers → one setDebug() takes effect everywhere immediately.
let _debug = false;
export function setDebug(on) { _debug = !!on; }

// --- In-app log buffer ----------------------------------------------------------------------
// Ring buffer so users can see/share logs without 'ares inspect'. console.error/warn
// are ALWAYS captured (even without debug mode → after an error the log is already there);
// dlog lines only when debug is active. The original console behavior stays unchanged.
// 1000 entries since the whole log can go to the server (§72): a debug session writes ~2 lines a
// second (measured), so 300 were gone after a few minutes. Entries are short (median 30, max ~100
// characters measured) — 1000 is a few hundred KB at most, only filled while debug is on; the QR
// still shows just the last ~1200 characters.
const LOG_BUFFER_MAX = 1000;
let _logBuffer = [];
function _stringify(args) {
  return args.map(a => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.message || String(a);
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(' ');
}
// The buffer is SHARED — the on-screen log view and the QR code on the status page. Stream and
// subtitle URLs embed the access token as a query parameter (Jellyfin requires that for static
// streams), and the player logs such URLs — so an unmasked buffer handed out server address plus
// a LIVE token to anyone who scanned a shared log. Redact at this one boundary and every present
// and future log line is covered; the browser console keeps full URLs for local development.
// The server's address goes as well, whoever's it is (§277): a log ends up in a public issue. Scheme, port and path stay —
// they say what a fault may hang on.
function _redactSecrets(msg) {
  let out = msg;
  if (session.token && session.token.length >= 8) out = out.split(session.token).join('[token]');
  // Belt and braces for secrets that are NOT the current session token — member-profile tokens,
  // lines logged before a re-login, the QuickConnect secret. Mask the api-key query parameter, the
  // MediaBrowser Token="..." / Emby Token="..." header form, and the QuickConnect ?Secret=.
  return out
    .replace(/([?&](?:ApiKey|api_key)=)[^&"'\s\\]+/gi, '$1[token]')
    .replace(/([?&]Secret=)[^&"'\s\\]+/gi, '$1[secret]')
    .replace(/(Token=")[^"]+(")/gi, '$1[token]$2')
    .replace(/((?:https?|wss?):\/\/)(?:[^/\s"'\\?#@]*@)?(?:\[[^\]\s]*\]|[^/\s"'\\?#:]+)/gi, '$1[server]');
}
// What an element says, for a log line. Not under data-secret: the PIN pad's keys (§260), and whatever focusable shows a
// profile's or a server's name (§277) — a log line names no profile either. Of a panel or a dialog's frame only the tag: its
// text is everything in it, a name in the heading included (§278).
export function logLabel(el) {
  if (!el || el === document.body) return el ? '<BODY>' : '(nothing)';
  if (el.closest?.('[data-secret]')) return '(not logged)';
  const says = el.getAttribute('aria-label') || (el.matches('button, [href], input, select, textarea') && el.textContent.trim());
  return says ? says.replace(/\s+/g, ' ').trim().slice(0, 30) : `<${el.tagName}>`;
}
function _pushLog(level, args) {
  try {
    _logBuffer.push({ t: Date.now(), level, msg: _redactSecrets(_stringify(args)) });
    if (_logBuffer.length > LOG_BUFFER_MAX) _logBuffer.shift();
  } catch {}
}
// The Player's controls fade out while a button keeps the focus — its hint would stay floating over
// the picture. hideHints() takes every open one down; the next focus shows it again.
const HIDE_HINTS = 'ocenfin:hidehints';
export function hideHints() { window.dispatchEvent(new Event(HIDE_HINTS)); }

// Focus/hover hint for icon-only buttons on TV: shows the node's aria-label as a small
// tooltip above it — on FOCUS (D-pad) and hover (pointer), since a TV rarely hovers.
// Reuses aria-label so dynamic labels (watched <-> unwatched) stay correct (read at show
// time). Body-appended + position:fixed so scroll/overflow containers can't clip it; a short
// delay avoids flashing while quickly moving across a button row. {@attach} factory signature.
export function hint(delay = 350) {
  return (node) => {
    let tip = null;
    let timer = null;

    function build() {
      const label = node.getAttribute('aria-label');
      if (!label) return;
      destroy();
      tip = document.createElement('div');
      tip.textContent = label;
      Object.assign(tip.style, {
        position: 'fixed', zIndex: '650', pointerEvents: 'none',   // above modals (<=600), below the screensaver (700)
        background: 'color-mix(in oklab, var(--color-gray-900) 97%, transparent)', color: '#fff',
        padding: '0.4rem 0.7rem', borderRadius: '0.5rem',
        fontSize: '0.95rem', fontWeight: '600', whiteSpace: 'nowrap',
        border: '1px solid rgba(255,255,255,0.12)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.55)',
        opacity: '0', transition: 'opacity 120ms ease',
      });
      document.body.appendChild(tip);
      position();
      requestAnimationFrame(() => { if (tip) tip.style.opacity = '1'; });
      window.addEventListener('wheel', destroy, { passive: true });   // its button scrolls away under it (§260)
    }
    // Center above the button; flip below near the top edge; clamp to the viewport.
    function position() {
      if (!tip) return;
      const r = node.getBoundingClientRect();
      const tw = tip.offsetWidth, th = tip.offsetHeight, gap = 8, pad = 8;
      let left = r.left + r.width / 2 - tw / 2;
      left = Math.max(pad, Math.min(left, window.innerWidth - tw - pad));
      let top = r.top - th - gap;
      if (top < pad) top = r.bottom + gap;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }
    function show() { clearTimeout(timer); timer = setTimeout(build, delay); }
    function destroy() {
      clearTimeout(timer);
      if (tip) { tip.remove(); tip = null; window.removeEventListener('wheel', destroy); }
    }

    // Keep the visible hint in sync when the button's aria-label changes while it is shown
    // (e.g. after clicking "mark as watched", the label flips to "mark as unwatched").
    const observer = new MutationObserver(() => {
      const label = node.getAttribute('aria-label');
      if (tip && label) { tip.textContent = label; position(); }
    });
    observer.observe(node, { attributes: true, attributeFilter: ['aria-label'] });

    // The pointer counts only when a hand moves it (§122, as spatialnav's focus): Chrome for Testing 132 (webOS 26's
    // engine) reports a resting cursor as entering, as a trusted mouseenter — the hint would open by itself there.
    let hovered = false;
    function onPointerMove(e) { if (!hovered && (e.movementX || e.movementY)) { hovered = true; show(); } }
    function onLeave() { hovered = false; destroy(); }

    node.addEventListener('focus', show);
    node.addEventListener('blur', destroy);
    node.addEventListener('pointermove', onPointerMove, { passive: true });
    node.addEventListener('mouseleave', onLeave);
    window.addEventListener(HIDE_HINTS, destroy);
    return () => {
      window.removeEventListener(HIDE_HINTS, destroy);
      observer.disconnect();
      destroy();
      node.removeEventListener('focus', show);
      node.removeEventListener('blur', destroy);
      node.removeEventListener('pointermove', onPointerMove);
      node.removeEventListener('mouseleave', onLeave);
    };
  };
}

// Connection guard (install once from App): wraps window.fetch to watch SERVER requests for
// network-level failures. A THROWN fetch means the server is unreachable (network is up but the
// server is down/rebooting) -> flip session.connectionLost so the reconnect banner appears; the
// existing auto-reconnect poll clears it when the server returns, and a successful call clears it
// instantly. An HTTP error status (4xx/5xx) is NOT a connection loss -- the server answered -- so
// it is deliberately left alone. Scoped to session.serverUrl; external fetches and <img> loads
// are untouched. Distinguishing "server unreachable" from "server said no" is the whole point.
// A request the app cancels itself (its own `signal`: a bounded probe, libbitsub's range check) is no lost connection
// either — it raised the banner over a healthy server.
//
// And no request waits for ever (§157): Chromium waits for an answer until the connection dies, so a server that took
// the request and went silent left a spinner for good — and on plain HTTP/1.1 six such requests take every connection
// to the server, the rest of the app queued behind them, pictures included. FETCH_TIMEOUT bounds the wait for the
// answer's HEADERS (the body is not bounded). Not for a caller with its own `signal` — it bounds itself — and not for
// a Request object. `timeout` in the init (ms, 0 = none) is read by this wrapper only, fetch ignores it: the online subtitle
// search takes 2 minutes (the server asks the providers). A caller with a `signal` of its own has no bound here: subtitle
// files (the server may extract them from a large file for minutes; the film plays meanwhile). A request that runs out raises the banner only if the server does
// not answer a quick check either — one slow request on a healthy server is no lost connection.
// `quiet: true`, read here only too, never raises it: a question nobody would miss (App's pageAfresh(), §260).
const FETCH_TIMEOUT = 30000;
let _serverCheck = null;
function checkServer(orig) {
  if (_serverCheck || session.connectionLost) return;   // one check, however many requests ran out together
  const base = session.serverUrl;
  _serverCheck = orig(`${base}/System/Info/Public`, { cache: 'no-store', signal: AbortSignal.timeout(4500) })
    .catch(() => { if (session.serverUrl === base) session.connectionLost = true; })
    .finally(() => { _serverCheck = null; });
}
let _connectionGuardInstalled = false;
// Did this request carry the CURRENT session token? Only then does a 401 mean "our session
// died". The app deliberately makes requests with OTHER profiles' tokens — "watch together"
// queries each member's watched list, the quick switch validates stored tokens — and those
// legitimately return 401 when a member's token has gone stale. Logging the user out for that
// would be the classic overreach of a global auth guard.
function usesSessionToken(init) {
  const token = session.token;
  if (!token) return false;
  const h = init && init.headers;
  if (!h) return false;
  const auth = typeof h.get === 'function' ? h.get('Authorization') : (h.Authorization || h.authorization);
  return typeof auth === 'string' && auth.includes(token);
}

export function installConnectionGuard() {
  if (_connectionGuardInstalled) return;
  _connectionGuardInstalled = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const isServer = session.serverUrl && url.startsWith(session.serverUrl);
    const ms = typeof input === 'string' && !init?.signal ? (init?.timeout ?? FETCH_TIMEOUT) : 0;
    let timer = 0;
    if (ms > 0) {
      const ctrl = new AbortController();
      // A plain Error, not a DOMException: that one carries a numeric `code` (23), and the Player reads `code` as the
      // server's reason for a refusal.
      timer = setTimeout(() => ctrl.abort(Object.assign(new Error(`no answer within ${ms / 1000} s`), { name: 'TimeoutError' })), ms);
      init = { ...init, signal: ctrl.signal };
    }
    try {
      const res = await orig(input, init);
      if (isServer && res.ok && session.connectionLost) session.connectionLost = false;
      // 401 is a SUCCESSFUL response, so it never reaches the catch below — without this the app
      // kept running against a dead token: empty rows, placeholder posters, playback failing, and
      // no way back to the sign-in screen short of restarting.
      // ONLY 401 (token invalid). NOT 403: Jellyfin returns 403 for policy-gated actions with a
      // perfectly valid token — SyncPlay with SyncPlayHasAccess:None is the common one, and
      // treating that as a dead session logged the user out every time they touched the feature.
      // NOT 404 either: missing items, absent plugin endpoints and missing images are all normal.
      if (isServer && res.status === 401 && usesSessionToken(init)) {
        session.authLost = true;
      }
      return res;
    } catch (err) {
      if (init?.signal?.aborted) {   // given up — by the bound here (ms > 0: the signal is ours) or by the caller
        if (ms > 0) {
          console.warn(`[fetch] no answer within ${ms / 1000} s: ${url.replace(/^[a-z]+:\/\/[^/]+/i, '').split('?')[0]}`);
          if (isServer && !init.quiet) checkServer(orig);
          // Our TimeoutError, not what fetch threw: Chromium 120 (webOS 25) rejects with its own AbortError
          // (a DOMException, code 20) and ignores the abort reason; newer engines throw the reason itself (§162).
          throw init.signal.reason ?? err;
        }
      } else if (isServer && !init?.quiet && session.serverUrl && url.startsWith(session.serverUrl)) session.connectionLost = true;   // still the server in use (§260)
      throw err;
    } finally { clearTimeout(timer); }
  };
}

export function dlog(...args) { if (_debug) { _pushLog('log', args); console.log(...args); } }
export function clearLogBuffer() { _logBuffer = []; }
export function formatLog(maxChars = 0) {
  const pad = (n) => String(n).padStart(2, '0');
  let lines = _logBuffer.map(e => {
    const d = new Date(e.t);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${e.level.toUpperCase().padEnd(5)} ${e.msg}`;
  });
  let text = lines.join('\n');
  // For the QR code: return only the end (most recent lines) up to maxChars.
  if (maxChars > 0 && text.length > maxChars) text = '…\n' + text.slice(text.length - maxChars);
  return text;
}
// The WHOLE log to the Jellyfin server — the QR holds only the last ~1200 characters (§72).
// POST /ClientLog/Document (12.2 spec): any signed-in user may send, the server keeps it as a file an
// administrator finds in the dashboard under Logs; 403 while the server's AllowClientLogUpload is off
// (default on), 413 above 1 MB. Only on request, never automatically: it holds what was watched.
export async function uploadLog(serverUrl, token) {
  let text = `OcenFin ${APP_VERSION} · ${typeof navigator !== 'undefined' ? navigator.userAgent : ''}\n` + formatLog();
  if (text.length > 400_000) text = '…\n' + text.slice(-400_000);   // well under the 1 MB cap, even in UTF-8
  const res = await fetch(`${serverUrl}/ClientLog/Document`, {
    method: 'POST', headers: { ...authHeaders(token), 'Content-Type': 'text/plain' }, body: text,
  });
  if (res.status === 403) return { ok: false, reason: 'disabled' };
  if (!res.ok) return { ok: false, reason: 'http', status: res.status };
  const j = await res.json().catch(() => ({}));
  return { ok: true, fileName: j.FileName || j.fileName || '' };
}
// Also mirror console.error/warn into the buffer (once; the original stays active).
if (typeof console !== 'undefined' && !console.__ocenfinLogHook) {
  const _origErr = console.error.bind(console);
  const _origWarn = console.warn.bind(console);
  console.error = (...a) => { _pushLog('error', a); _origErr(...a); };
  console.warn  = (...a) => { _pushLog('warn', a); _origWarn(...a); };
  console.__ocenfinLogHook = true;
}
// An error for the log: name, message and the first three frames, file names without the address (§155).
export function describeError(e) {
  if (!(e instanceof Error)) { try { return typeof e === 'string' ? e : JSON.stringify(e); } catch { return String(e); } }
  const frames = (e.stack || '').split('\n').filter(l => /^\s+at /.test(l)).slice(0, 3)
    .map(l => l.trim().replace(/(?:https?|file):\/\/\S*\//g, ''));
  return `${e.name}: ${e.message}${frames.length ? ' | ' + frames.join(' | ') : ''}`;
}
// What nobody caught — thrown in an event handler, a timer or after an await, a promise rejected with no one waiting
// — went to the browser console only, which the TV does not show (§155). Into the buffer with it, like console.error;
// the console prints it anyway. Without capture, `error` never sees a failed image or script load (they do not bubble).
if (typeof window !== 'undefined' && !window.__ocenfinErrorHook) {
  window.__ocenfinErrorHook = true;
  window.addEventListener('error', (e) => _pushLog('error', ['[uncaught] ' + (e.error ? describeError(e.error)
    : `${e.message}${e.filename ? ` @ ${e.filename.split('/').pop()}:${e.lineno}:${e.colno}` : ''}`)]));
  window.addEventListener('unhandledrejection', (e) => _pushLog('error', ['[unhandled rejection] ' + describeError(e.reason)]));
}

// --- Writing persisted state ------------------------------------------------------------------
// A write can fail: the quota is per app, and Chromium throws QuotaExceededError at the first character over it. An
// uncaught throw took the rest of its function along — a switch in Settings flipped on screen and its handler ended
// there, a start stopped half-way through applying the profile, a search reported itself failed (§245). So every write
// goes through here: a failed one keeps the value for this run, says so once per key, and the caller goes on.
// null/undefined removes the key; anything but a string is stored as JSON.
const _storeFailed = new Set();
export function storeLocal(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    _storeFailed.delete(key);
    return true;
  } catch (e) {
    if (!_storeFailed.has(key)) { _storeFailed.add(key); console.error('[storage] not saved:', key, e?.name || e); }
    return false;
  }
}

// --- Durations on a television's clock -------------------------------------------------------
// Date.now() jumps when the TV sets its time — from the network or the broadcast after switching on, or by hand;
// performance.now() never jumps, but may stand still while the TV sleeps with the app kept. A mark holds both, and an
// age is the LARGER of the two (§245): a clock set back cannot make a pause shorter or a cache younger, a night in
// standby cannot either. A clock set forward makes things old early — the safe side for the PIN after a pause, the
// refresh after an hour away and the caches. A short window inside one run (a held key, an echo) takes performance.now()
// alone; a time that is SHOWN (a clock, "ends at") stays Date.now().
export const clockMark = () => ({ wall: Date.now(), mono: performance.now() });
export const ageOf = (m) => Math.max(Date.now() - m.wall, performance.now() - m.mono);

// --- Shape guards for persisted state ---------------------------------------------------------
// Every JSON.parse of localStorage is already wrapped in try/catch, so MALFORMED data is handled.
// What was not: VALID json of the wrong shape. `|| '[]'` only rescues a missing key — a stored
// `{}` parses fine, is truthy, and then reaches code that calls .filter() on it. Verified crashes:
// savedServers as an object kills the startup, and navOrder/navHidden as objects or numbers take
// down the sidebar (for..of on a non-iterable, .includes on a non-array).
//
// Guarding at the LOAD boundary rather than at each consumer: one place decides the shape, and
// everything downstream can keep assuming it. Storage can hold anything — a half-written value
// after a power cut, a hand-edited entry, a format from a much older version — and on a TV a
// startup crash from bad storage is unrecoverable without a reinstall, since there is no console
// to clear it from.
export const asArray  = (v, fb = []) => (Array.isArray(v) ? v : fb);
export const asObject = (v, fb = {}) =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v : fb);
// Numbers arrive as strings from older versions and as anything at all from a corrupted store;
// clamp so a nonsense value cannot become NaN in a setTimeout (which fires immediately, forever).
export function asNumber(v, fb, min = -Infinity, max = Infinity) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
}
// Interface size, in percent of the 20px TV baseline (CODE-HEALTH §94).
export const UI_SIZES = [80, 90, 100, 110, 120];
export function asUiSize(v) {
  const n = Number(v);
  return UI_SIZES.includes(n) ? n : 100;
}
// Home-screen rows in their default order (CODE-HEALTH §103). `displaySettings.homeOrder` holds a profile's
// own order; orderHomeRows() turns whatever is stored into the complete list: unknown or repeated keys are
// dropped, and a row the stored order does not name (one added in a later version) goes right after its
// default predecessor — so it appears where it would by default, not at the very end.
export const HOME_ROWS = ['libraries', 'resume', 'nextUp', 'watchlist', 'history', 'sharedSuggestions', 'recommendations', 'latest', 'collections'];
export function orderHomeRows(order) {
  const rows = Array.isArray(order) ? order.filter((k, i) => HOME_ROWS.includes(k) && order.indexOf(k) === i) : [];
  for (const k of HOME_ROWS) {
    if (rows.includes(k)) continue;
    const prev = HOME_ROWS.slice(0, HOME_ROWS.indexOf(k)).reverse().find(p => rows.includes(p));
    rows.splice(prev ? rows.indexOf(prev) + 1 : 0, 0, k);
  }
  return rows;
}
// Seek steps in seconds (CODE-HEALTH §97): ◄ and the rewind button jump back, ► and the forward button ahead.
export const SEEK_BACK_STEPS = [5, 10, 15, 30];
export const SEEK_FORWARD_STEPS = [10, 15, 30, 60];
// Subtitle size, in steps from normal: -2 … 2 (CODE-HEALTH §95; the Player maps a step to sizes).
export function asSubSize(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= -2 && n <= 2 ? n : 0;
}
// Height of text subtitles: the bottom of the box in percent of the screen height (CODE-HEALTH §100) — lowest
// (two lines fit into the black bar of a 2.39:1 film), normal (where they always sat), a bit higher, higher.
export const SUB_POSITIONS = [2, 7, 13, 20];
export function asSubPosition(v) {
  const n = Number(v);
  return SUB_POSITIONS.includes(n) ? n : 7;
}
// Brightness of ALL subtitles while an HDR picture plays (§189), in percent. In HDR the TV draws the app's layer — our
// subtitles with it — far brighter than the film around them, and white glares on a dark scene. The step scales the
// colour's sRGB values, as CSS brightness() does for the canvases of PGS/VobSub and ASS (measured: Chromium 120 and
// the system's alike) — so all three kinds dim alike. In steps of 5 down to 20, as the theme music's volume: the right
// one depends on the TV (an LG C6 matched the picture at 40, a brighter set wants less). Light: 85 → 0.70, 70 → 0.46,
// 55 → 0.27, 40 → 0.13, 30 → 0.07, 20 → 0.03 of white.
export const SUB_HDR_MIN = 20, SUB_HDR_STEP = 5;
export function asHdrDim(v) {
  const n = Number(v);
  return Number.isInteger(n) && n % SUB_HDR_STEP === 0 && n >= SUB_HDR_MIN && n <= 100 ? n : 100;
}
// The look of TEXT subtitles (WebVTT/SRT) — ONE rule for the Player's overlay and the live preview in Settings
// (CODE-HEALTH §109–§111), so the preview cannot show something the Player does not. PGS/VobSub are bitmaps (only
// scalable, SUB_STEPS[…][1]), ASS brings its own styling. Every length is in vh, i.e. relative to the SCREEN — the
// preview scales a whole screen down (§111), so size and position stay in proportion to the picture.
// Size in steps from normal (asSubSize, CODE-HEALTH §95): [text height in vh, libbitsub scale for PGS/VobSub].
// The outer steps are the old small/large; the inner ones sit at the geometric middle.
export const SUB_STEPS = { '-2': [2.6, 0.85], '-1': [3.0, 0.92], '0': [3.4, 1.0], '1': [4.0, 1.12], '2': [4.8, 1.25] };
const SUB_COLORS = { white: '#ffffff', yellow: '#ffe14d', green: '#6dff6d', cyan: '#66e0ff' };
// Font — deliberately ALWAYS set explicitly (even for 'system' → browser default stack), so the UI font choice
// (html level) doesn't inherit through into the subtitles.
const SUB_FONTS = { arimo: "'Arimo',sans-serif", noto: "'Noto Sans',sans-serif", tinos: "'Tinos',serif" };
// The browser reads a bundled font only once a letter of it is on screen: a film's first line stood in the fallback font
// for some 100 ms and jumped (§268). The Player waits for this before it hands the lines over; `text` picks the files (Cyrillic
// is one of its own), 600 is .subtitle-box's weight.
export function loadSubtitleFont(p, text) {
  const font = SUB_FONTS[p.subtitleFont];
  return font ? document.fonts.load(`600 1em ${font}`, text).catch(() => {}) : undefined;   // not readable → the fallback font
}
// `dim`: the HDR step as a factor (1 = as chosen) — the Player passes it while an HDR picture plays, the preview for
// the HDR row only. Black edge, shadow and background stay black, so this is CSS brightness() on the whole line.
export function subtitleTextStyle(p, dim = 1) {
  const hex = SUB_COLORS[p.subtitleColor] || '#ffffff';
  const color = dim < 1 ? `rgb(${[1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * dim)).join(',')})` : hex;
  // Outline: a black copy of the line BEHIND it (.subtitle-box::before in app.css, CODE-HEALTH §120) — NOT a stroke on
  // the line itself: `paint-order: stroke fill` works on HTML text only from Chromium 123, webOS 25 (120) drew the
  // stroke OVER the letters and left a thin core of colour inside a black word.
  const edge = p.subtitleEdge === 'outline' ? '--sub-outline:block;isolation:isolate;text-shadow:none;'
             : p.subtitleEdge === 'none' ? 'text-shadow:none;'
             : 'text-shadow:0 1px 2px #000,0 2px 8px rgba(0,0,0,.95),0 0 4px rgba(0,0,0,.9);';
  const bg = p.subtitleBackground === 'solid' ? 'background:#000;padding:0.05em 0.5em;border-radius:0.5vh;'
           : p.subtitleBackground === 'semi' ? 'background:rgba(0,0,0,.6);padding:0.05em 0.5em;border-radius:0.5vh;'
           : 'background:transparent;';
  const font = `font-family:${SUB_FONTS[p.subtitleFont] ?? 'ui-sans-serif,system-ui,sans-serif'};`;
  // -webkit-text-fill-color in addition to color: added when the outline made webOS subtitles look black. The cause
  // was most likely the stroke drawn over the letters (above); kept, a no-op everywhere (§39 A9).
  return `font-size:${SUB_STEPS[asSubSize(p.subtitleSize)][0]}vh;color:${color};-webkit-text-fill-color:${color};${font}${edge}${bg}`;
}

// --- Performance instrumentation (opt-in, shares the debug switch) ---------------------------
// Inert while debug is off: every entry point tests _debug FIRST, so a normal session pays one
// boolean per call and nothing else — no timers read, no DOM walked, no strings built.
//
// Output is AGGREGATED on purpose. The log buffer holds 300 lines and gets shared through a QR
// code, so one line per arrow press would push everything else out within seconds. Each metric
// therefore accumulates and reports one compact summary per window.
export function perfEnabled() { return _debug; }

const _perfStats = new Map();   // name → { n, sum, max, meta }
const PERF_WINDOW = 25;         // report a summary every N samples, then start over

// Record one timing in ms. `meta` carries context values — for the D-pad that is how many elements
// the decision had to measure, the number that explains a slow press.
//
// Numeric context is summarised by its PEAK over the window, not by the last sample. The first
// device run reported "avg=20.7ms max=113.7ms cand=9", where the 9 was simply whatever the final
// press happened to cost — it said nothing about the presses that took 113 ms.
export function perfSample(name, ms, meta) {
  if (!_debug) return;
  let s = _perfStats.get(name);
  if (!s) { s = { n: 0, sum: 0, max: 0, worst: null }; _perfStats.set(name, s); }
  s.n++; s.sum += ms;
  if (ms > s.max) { s.max = ms; s.worst = meta || null; }   // context OF the worst sample
  if (s.n < PERF_WINDOW) return;
  const ctx = s.worst ? ' @max{' + Object.entries(s.worst).map(([k, v]) => `${k}:${v}`).join(' ') + '}' : '';
  dlog(`[perf] ${name} n=${s.n} avg=${(s.sum / s.n).toFixed(1)}ms max=${s.max.toFixed(1)}ms${ctx}`);
  _perfStats.set(name, { n: 0, sum: 0, max: 0, worst: null });
}

// Marks a content insertion (new cards appended/prepended). Lets a slow key press report how long
// ago the DOM last changed — the difference between "this press paid for the insertion" and "the
// cost is there regardless", which two rounds of guessing failed to separate.
let _lastContentChange = 0;
export function markContentChange() { if (_debug) _lastContentChange = performance.now(); }
export function sinceContentChange() {
  return _lastContentChange ? Math.round(performance.now() - _lastContentChange) : -1;
}

// One-off milestone, reported in ms since the page started loading.
export function perfMark(label, extra) {
  if (!_debug) return;
  dlog(`[perf] ${label} at=${Math.round(performance.now())}ms${extra ? ' ' + extra : ''}`);
}

// Heap and DOM size once a minute. Reports only when the heap actually moved, plus a heartbeat
// every tenth sample — aimed at the multi-day sessions this app is built for, where a slow leak
// is invisible in a five-minute test but obvious across a night. usedJSHeapSize is a Chromium
// extension (so: real numbers on the TV, zeros in Firefox).
export function startPerfSampler() {
  let lastHeap = 0, ticks = 0;
  return setInterval(() => {
    if (!_debug) return;
    ticks++;
    const mem  = performance.memory;
    const heap = mem ? Math.round(mem.usedJSHeapSize / 1048576) : 0;
    if (Math.abs(heap - lastHeap) < 5 && ticks % 10 !== 0) return;
    const d = heap - lastHeap;
    dlog(`[perf] heap=${heap}MB (${d >= 0 ? '+' : ''}${d}) nodes=${document.getElementsByTagName('*').length}`
       + ` up=${Math.round(performance.now() / 60000)}min`);
    lastHeap = heap;
  }, 60000);
}

// --- Versions for the status/diagnostics page --------------------------------------------------
// Chromium/WebView from the user agent; dependency versions directly from package.json (updates
// automatically on a bump, immediately available, no runtime detection needed).
export function runtimeVersions() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const m = ua.match(/Chrom(?:e|ium)\/(\d+(?:\.\d+)*)/);
  const dep = (name) => (deps?.[name] || '').replace(/^[\^~]/, '');
  return { chromium: m ? m[1] : '', hls: dep('hls.js'), libbitsub: dep('libbitsub'), jassub: dep('jassub') };
}

// --- TV capabilities ---------------------------------------------------------------------------
// Panel ground truth via webOSTV.js (webOS.deviceInfo). Provides hard flags (HDR10/Dolby Vision/
// Atmos/UHD/OLED) directly from the TV. Capability flags may be missing depending on firmware → we
// pass them through raw (true/false/undefined) so the UI can distinguish "✓ / ✗ / unknown".
// In browser dev (no window.webOS) → { available:false }.
export function getTvDeviceInfo() {
  return new Promise((resolve) => {
    try {
      const w = typeof window !== 'undefined' ? window : null;
      if (!w || !w.webOS || typeof w.webOS.deviceInfo !== 'function') {
        dlog('[DeviceInfo] webOS.deviceInfo unavailable (browser / no webOS)');
        resolve({ available: false }); return;
      }
      let done = false;
      const finish = (info) => { if (!done) { done = true; resolve(info); } };
      w.webOS.deviceInfo((d) => {
        dlog('[DeviceInfo] detected:', { modelName: d?.modelName, webos: d?.versionMajor, uhd: d?.uhd, oled: d?.oled, hdr10: d?.hdr10, dolbyVision: d?.dolbyVision, dolbyAtmos: d?.dolbyAtmos });
        finish({
          available: true,
          modelName:   d?.modelName || null,
          webosMajor:  (typeof d?.versionMajor === 'number') ? d.versionMajor : null,
          screenWidth: d?.screenWidth || null,
          screenHeight:d?.screenHeight || null,
          uhd:         d?.uhd,
          uhd8K:       d?.uhd8K,
          oled:        d?.oled,
          hdr10:       d?.hdr10,
          dolbyVision: d?.dolbyVision,
          dolbyAtmos:  d?.dolbyAtmos,
        });
      });
      // Some firmware never calls the callback → give up after 2 s.
      setTimeout(() => {
        if (!done) console.warn('[DeviceInfo] no response from webOS.deviceInfo after 2 s — panel detection degraded');
        finish({ available: false });
      }, 2000);
    } catch (e) { console.warn('[DeviceInfo] error:', e); resolve({ available: false }); }
  });
}

// Sound codecs, asked of the device itself (2026-12-14, issue #46: an LG G5 from 2025 does not decode DTS while the B4
// from 2024 does — claimed for every webOS set, the G5 played picture without sound).
// Several spellings per codec, because a device answers only some of them. AC3 and E-AC3 are the
// control: every LG TV plays them, so a No on those two means the probe itself is worthless on this
// firmware and the DTS answers say nothing either. The two `video/mp4` DTS spellings are the ones Jellyfin's own web
// app asks on a TV (`canPlayDts()` in its browserDeviceProfile.js). Measured (§232): the G5 says no to every DTS
// spelling, the B4 yes to `dtsc` and `dtse` (no to Jellyfin's two). TrueHD is not asked: the B4 answered no to both its
// spellings and plays it without sound (§233) — buildDeviceProfile() claims it only by its switch (soundForced(), §241).
const AUDIO_MIMES = {
  ac3:    ['audio/mp4; codecs="ac-3"', 'audio/ac3'],
  eac3:   ['audio/mp4; codecs="ec-3"', 'audio/eac3'],
  dts:    ['audio/mp4; codecs="dtsc"', 'audio/mp4; codecs="dtse"', 'audio/mp4; codecs="dtsh"', 'audio/vnd.dts', 'audio/vnd.dts.hd', 'video/mp4; codecs="dts-"', 'video/mp4; codecs="dts+"'],
};
let probeVideo = null;
const canPlay = (mime) => {
  try { return (probeVideo ||= document.createElement('video')).canPlayType(mime) || ''; } catch { return ''; }
};
// Does the device's own player say it decodes this sound (a key of AUDIO_MIMES)? buildDeviceProfile() asks it at every
// start — never once for the whole run, since whether a soundbar on eARC changes the answer is not known (§232).
export function tvDecodes(key) {
  if (typeof document === 'undefined') return false;
  return (AUDIO_MIMES[key] || []).some(m => /^(probably|maybe)$/.test(canPlay(m)));
}
// Sound the profile claims whatever the TV answers (§241, issue #49): a rooted set with a decoder added to its GStreamer
// pipeline (dts_restore_plus) answers canPlayType "no" and plays DTS and TrueHD all the same — the browser engine never
// sees the patch. 'dts' = claimed without asking, 'truehd' = claimed at all (the B4 plays it silent, §233). Device-wide,
// a property of the set, not of a profile; Jellyfin's own app has the same pair ("Enable DTS", "Enable TrueHD", off by
// default). Read at every profile build, so a switch counts from the next start on.
const SOUND_FORCED = 'ocenfin_sound_forced';
const readForced = () => { try { return JSON.parse(localStorage.getItem(SOUND_FORCED) || '{}') || {}; } catch { return {}; } };
export function soundForced(key) { return !!readForced()[key]; }
export function setSoundForced(key, on) {
  const all = readForced();
  if (on) all[key] = true; else delete all[key];
  storeLocal(SOUND_FORCED, Object.keys(all).length ? JSON.stringify(all) : null);
}

// Codec probe via the browser pipeline (canPlayType / MediaSource). NOTE: reflects the
// browser decoder, NOT necessarily the TV hardware. Hence
// labeled "browser decoder" in the UI. true = playable according to the browser.
// Sound goes through canPlayType ONLY — never MediaSource: MSE answers for hls.js' pipeline, and
// what that can or cannot do says nothing about the TV (§191), which plays a file through its own
// decoder. The raw answers go into the log, so a report can show what the TV really said.
export function probeBrowserCodecs() {
  if (typeof document === 'undefined') return {};
  const ok = (mime) => {
    try {
      const c = canPlay(mime);
      const m = (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported) ? MediaSource.isTypeSupported(mime) : false;
      return c === 'probably' || c === 'maybe' || m;
    } catch { return false; }
  };
  const raw = [];
  const okAudio = (mimes) => {
    let any = false;
    for (const mime of mimes) {
      const c = canPlay(mime);
      raw.push(`${mime.match(/codecs="([^"]+)"/)?.[1] || mime.replace(/^audio\//, '')}=${c || 'no'}`);
      if (c === 'probably' || c === 'maybe') any = true;
    }
    return any;
  };
  const out = {
    h264: ok('video/mp4; codecs="avc1.640028"'),
    hevc: ok('video/mp4; codecs="hev1.1.6.L153.B0"') || ok('video/mp4; codecs="hvc1.1.6.L153.B0"'),
    vp9:  ok('video/mp4; codecs="vp09.00.10.08"')    || ok('video/webm; codecs="vp9"'),
    av1:  ok('video/mp4; codecs="av01.0.08M.08"')    || ok('video/webm; codecs="av01.0.08M.08"'),
  };
  for (const key of Object.keys(AUDIO_MIMES)) out[key] = okAudio(AUDIO_MIMES[key]);
  dlog('[Codecs] sound probe:', raw.join(' '));   // short — the QR code holds only the last ~1200 characters (§72)
  return out;
}

// --- BlurHash: modern "blur-up" placeholders for images ----------------------------------------
// Jellyfin provides a BlurHash for every image. We decode it (compact, no dependency) into
// a tiny 32×32 preview and place it as the background behind the <img> (via {@attach blurUp}). Until the
// sharp image loads, the blurry preview shows instead of a gray box.
const B83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
function b83(str) { let v = 0; for (const c of str) v = v * 83 + B83.indexOf(c); return v; }
function sRGBtoLin(v) { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }
// Linear light → sRGB level by table, not by formula (2026-11-30, CODE-HEALTH §186): every pixel channel ran a power
// (`x ** (1/2.4)`), 3072 per placeholder, the start's busiest JavaScript line. SRGB_UP[k] is the smallest value that
// still gives level k under the formula (`level` below, kept as it was — including its rounding, which makes 0 level 1),
// found from the formula's inverse and settled to the exact double; SRGB_AT[b] is the level at b/4096, at most one
// threshold away. Same bytes as the formula — checked on 26 million values, ±1000 doubles around every threshold.
let SRGB_UP = null, SRGB_AT = null;
function srgbTables() {
  const level = (x) => x <= 0.0031308 ? Math.round(x * 12.92 * 255 + 0.5) : Math.round((1.055 * x ** (1 / 2.4) - 0.055) * 255 + 0.5);
  const f = new Float64Array(1), bits = new BigInt64Array(f.buffer);
  const nudge = (x, d) => { f[0] = x; bits[0] += d; return f[0]; };   // the neighbouring double
  SRGB_UP = new Float64Array(257); SRGB_UP[0] = -Infinity; SRGB_UP[256] = Infinity;
  for (let k = 1; k < 256; k++) {
    const lin = (k - 1) / (12.92 * 255);
    let x = Math.min(1, lin <= 0.0031308 ? lin : (((k - 1) / 255 + 0.055) / 1.055) ** 2.4);
    while (x > 0 && level(nudge(x, -1n)) >= k) x = nudge(x, -1n);
    while (level(x) < k) x = nudge(x, 1n);
    SRGB_UP[k] = x;
  }
  SRGB_AT = new Uint8Array(4097);
  for (let b = 0, k = 0; b <= 4096; b++) { while (SRGB_UP[k + 1] <= b / 4096) k++; SRGB_AT[b] = k; }
}
function linToSRGB(v) { const x = v > 0 ? (v < 1 ? v : 1) : 0; let k = SRGB_AT[(x * 4096) | 0]; while (SRGB_UP[k + 1] <= x) k++; return k; }

// Cosine basis tables for decodeBlurHash. The basis depends only on the pixel position and the
// component index — never on the hash itself — so it is identical for every card and gets computed
// once per (size, components) pair. Without this a 32×32 placeholder ran width*height*numX*numY*2
// ≈ 25,000 Math.cos() calls, and that happened once per unique poster, on the main thread, while
// scrolling a library. There are only ever a couple of table variants in memory (a few KB).
const _cosTables = new Map();
function cosTable(size, n) {
  const key = `${size}x${n}`;
  let t = _cosTables.get(key);
  if (!t) {
    t = new Float64Array(size * n);
    for (let p = 0; p < size; p++)
      for (let k = 0; k < n; k++) t[p * n + k] = Math.cos(Math.PI * p * k / size);
    _cosTables.set(key, t);
  }
  return t;
}

export function decodeBlurHash(hash, width = 32, height = 32, punch = 1) {
  if (!hash || hash.length < 6) return null;
  if (!SRGB_AT) srgbTables();
  try {
    const sizeFlag = b83(hash[0]);
    const numY = Math.floor(sizeFlag / 9) + 1, numX = (sizeFlag % 9) + 1;
    const maxAC = (b83(hash[1]) + 1) / 166 * punch;
    const colors = [];
    for (let i = 0; i < numX * numY; i++) {
      if (i === 0) { const v = b83(hash.substr(2, 4)); colors.push([sRGBtoLin(v >> 16), sRGBtoLin((v >> 8) & 255), sRGBtoLin(v & 255)]); }
      else { const v = b83(hash.substr(4 + (i - 1) * 2, 2)); const q = n => { const c = (n - 9) / 9; return Math.sign(c) * c * c * maxAC; };
             colors.push([q(Math.floor(v / (19 * 19))), q(Math.floor(v / 19) % 19), q(v % 19)]); }
    }
    // Write straight into the BMP pixel block — no canvas, see bmpDataUrl() for why. Rows are
    // stored bottom-up and each pixel is B,G,R, which is what the format expects.
    const rowSize = (width * 3 + 3) & ~3;          // rows padded to a multiple of 4 bytes
    const pixels  = new Uint8Array(rowSize * height);
    const cosX = cosTable(width, numX), cosY = cosTable(height, numY);
    for (let y = 0; y < height; y++) {
      let o = (height - 1 - y) * rowSize;           // bottom-up
      for (let x = 0; x < width; x++) {
        let r = 0, g = 0, b = 0;
        for (let j = 0; j < numY; j++) {
          const by = cosY[y * numY + j];
          for (let i = 0; i < numX; i++) {
            const basis = cosX[x * numX + i] * by;
            const c = colors[i + j * numX]; r += c[0] * basis; g += c[1] * basis; b += c[2] * basis;
          }
        }
        pixels[o++] = linToSRGB(b); pixels[o++] = linToSRGB(g); pixels[o++] = linToSRGB(r);
      }
    }
    return bmpDataUrl(pixels, width, height);
  } catch { return null; }
}

// Wraps raw pixel rows in a 24-bit BMP and returns it as a data URL.
//
// This replaces canvas + toDataURL(), which was the single most expensive thing the app did while
// scrolling: 15-21 ms per poster, and up to 657 ms when the GPU was busy, because toDataURL() has
// to read canvas memory back from the GPU and waits its turn. Building the bytes in JavaScript has
// no such dependency — the cost is the same on every call, whatever else the TV is doing, which
// matters more here than the raw average.
//
// 24-bit (not 32) on purpose: with BI_RGB the fourth byte is officially "reserved", and decoders
// disagree over whether to read it as alpha. Placeholders are opaque, so the ambiguity is simply
// avoided. Rows bottom-up with a positive height is the universally supported layout — top-down
// via a negative height would save the row arithmetic but is the less well-trodden path.
function bmpDataUrl(pixels, width, height) {
  const HEADER = 54;
  const size = HEADER + pixels.length;
  const buf = new Uint8Array(size);
  const dv  = new DataView(buf.buffer);
  buf[0] = 0x42; buf[1] = 0x4D;                  // "BM"
  dv.setUint32(2, size, true);                   // file size
  dv.setUint32(10, HEADER, true);                // offset to the pixel block
  dv.setUint32(14, 40, true);                    // BITMAPINFOHEADER size
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true);                 // positive → rows are stored bottom-up
  dv.setUint16(26, 1, true);                     // colour planes
  dv.setUint16(28, 24, true);                    // bits per pixel
  dv.setUint32(34, pixels.length, true);         // pixel block size
  buf.set(pixels, HEADER);
  // btoa needs a binary string; chunked so the argument list stays well inside engine limits.
  let bin = '';
  for (let i = 0; i < size; i += 8192) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
  return 'data:image/bmp;base64,' + btoa(bin);
}

// Returns the BlurHash of an item for an image type ('Primary'/'Backdrop'), or null.
export function itemBlurHash(item, type = 'Primary') {
  if (!item?.ImageBlurHashes) return null;
  const tag = type === 'Backdrop' ? item.BackdropImageTags?.[0] : item.ImageTags?.[type];
  return tag ? (item.ImageBlurHashes[type]?.[tag] || null) : null;
}

// A title's own colour, for its details page, read from its BlurHash: the hash's first component IS
// the picture's average colour, so this reads four characters and never touches the image. Only hue
// and colourfulness are kept — lightness is fixed, so a white or a black poster tints as gently as
// any other — and a grey picture (too little colour to have a hue) gives none.
// Returns { bg, glow } — the app's gray-900 with 30 % of that colour in it (its darkness, +.009 as since §47), and a
// bright, half-transparent version for the poster's shadow — or null. Plain colour values: the page
// sets them on the few elements that show them, not as a variable all of it would inherit (§47).
const GRAY_900_AB = [-0.00122, -0.00689];   // the app's gray-900, oklch(19% .007 260) (app.css, §215), as OKLab a/b
export function blurHashTint(hash) {
  if (!hash || hash.length < 6) return null;
  const v = b83(hash.substr(2, 4));
  const r = sRGBtoLin(v >> 16), g = sRGBtoLin((v >> 8) & 255), b = sRGBtoLin(v & 255);
  // linear sRGB → OKLab (Björn Ottosson); its lightness is not needed
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const chroma = Math.hypot(A, B);
  if (!(chroma >= 0.03)) return null;
  const k = Math.min(chroma, 0.12) / chroma, ta = A * k, tb = B * k;   // capped colourfulness, same hue
  const mix = (g, t) => (0.7 * g + 0.3 * t).toFixed(4);
  return { bg: `oklab(0.199 ${mix(GRAY_900_AB[0], ta)} ${mix(GRAY_900_AB[1], tb)})`,
           glow: `oklab(0.6 ${ta.toFixed(4)} ${tb.toFixed(4)} / 0.55)` };
}

// Svelte attachment (factory): set the decoded BlurHash as the background of an <img> (cached per hash).
// On a hash change the attachment re-runs automatically (it is a reactive effect).
const _blurCache = new Map();
const BLURS = 1500;   // about 4 KB each; the app runs for days, so the oldest go
const whenIdle = typeof requestIdleCallback === 'function' ? (run) => requestIdleCallback(run, { timeout: 300 }) : (run) => setTimeout(run);
const noLonger = typeof requestIdleCallback === 'function' ? cancelIdleCallback : clearTimeout;
const _due = new Map();   // hash → its decode on the way: the cards waiting for it
// One decode per hash, in idle time. Without `apply` it is only for the cache; otherwise returns "no longer wanted".
function decodeSoon(hash, apply) {
  let due = _due.get(hash);
  if (!due) {
    due = { cards: new Set(), keep: !apply };
    due.id = whenIdle(() => {
      _due.delete(hash);
      const t = perfEnabled() ? performance.now() : 0, url = decodeBlurHash(hash);
      if (_blurCache.size >= BLURS) _blurCache.delete(_blurCache.keys().next().value);
      _blurCache.set(hash, url);
      if (t) perfSample('blur', performance.now() - t, { cached: _blurCache.size });
      for (const show of due.cards) show(url);
    });
    _due.set(hash, due);
  }
  if (!apply) return;
  due.cards.add(apply);
  return () => {
    due.cards.delete(apply);
    if (due.cards.size || due.keep || _due.get(hash) !== due) return;
    noLonger(due.id); _due.delete(hash);
  };
}
// The titles of a library's page as it arrives: their cards are built only a few rows before they are on screen (§290), too late
// for a hash decoded from there — whole rows came up as plain dark tiles (§291).
export function decodeAhead(items) {
  for (const it of items) { const hash = itemBlurHash(it); if (hash && !_blurCache.has(hash)) decodeSoon(hash); }
}
// What a poster shows while it waits its turn (posterqueue.js) and once it failed: a transparent pixel, so its BlurHash (the
// <img>'s own background) shows through. Without a src Chromium draws the broken-image icon and the alt text over it, with
// alt="" a silver 1 px frame.
export const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
export function blurUp(hash) {
  return (node) => {
    // Graceful fallback: if the real image fails to load (dead tag, server hiccup), only the
    // blurhash placeholder remains instead of the browser's broken-image icon.
    node.onerror = () => { node.src = PIXEL; };
    if (!hash) { node.style.backgroundImage = ''; return; }

    const apply = (url) => {
      if (!url) return;
      node.style.backgroundImage = `url(${url})`;
      node.style.backgroundSize = 'cover';
      node.style.backgroundPosition = 'center';
    };

    // Already decoded once → free, and the common case after the first screenful.
    const cached = _blurCache.get(hash);
    if (cached !== undefined) { apply(cached); return; }

    // First time for this hash: decode OFF the mount path. Measured on the B4, one decode cost
    // 15-21 ms (worst seen 224 ms) while it still went through a canvas and toDataURL() — since
    // replaced by bmpDataUrl() — and a page of cards mounts them all in one go. That was half
    // a second of blocked main thread per page, which is precisely what an arrow press landed in
    // while scrolling. Deferring costs nothing visually: the placeholder appears a frame or two
    // later, and the real poster is still on its way regardless.
    // The timeout (whenIdle) keeps it bounded: while scrolling hard there may be no idle time at all, and a
    // placeholder that never arrives would be worse than one that costs a slice of a busy frame.
    return decodeSoon(hash, apply);
  };
}
