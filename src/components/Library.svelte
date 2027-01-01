<script>
  // Library/grid view — extracted from App.svelte. Owns the complete grid state
  // (loading, filters incl. genre/age rating, sorting + A-Z with offset jump, bidirectional infinite
  // scroll, its own view cache, backdrop preview). App only coordinates navigation/details/sort
  // persistence and passes things in via props/callbacks (pattern like Collection/Favorites).
  import { tick, untrack } from 'svelte';
  import CardStatus from './CardStatus.svelte';
  import TitleMeta from './TitleMeta.svelte';
  import { diagCount } from '../diag.js';
  import { session } from '../session.svelte.js';
  import { i18n } from '../i18n.svelte.js';
  import { getItemSubtitle, getItemImageUrl, backdropPreview, blurUp, itemBlurHash, longPress, isShown,
           isBackKey, makeFocusReturn, holdCardFocus, listAddCount, authHeaders, dlog, markContentChange, libraryIcon, parseRating } from '../utils.js';
  import Dialog from './Dialog.svelte';
  import PageNote from './PageNote.svelte';
  import Ring from './Ring.svelte';
  import { focusFromPointer } from '../spatialnav.js';
  import { posterQueue } from '../posterqueue.js';
  import { listLabel } from '../watchlist.svelte.js';
  import { holdsTitles, marksAt } from '../marks.js';
  const GRID = 'grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 pr-4';
  const FUNNEL_ICON = 'M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 01-.659 1.591l-5.432 5.432a2.25 2.25 0 00-.659 1.591v2.927a2.25 2.25 0 01-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 00-.659-1.591L3.659 7.409A2.25 2.25 0 013 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0112 3z';

  let {
    selectedUser,
    library = null,            // { Id, Name, CollectionType } — which library to show (from App)
    reloadKey = 0,             // increment → discard the view cache + reload
    focusFirstOnLoad = false,  // opened from the menu OR a dashboard tile: focus the first card
                               // (not "Surprise me"). Both entry points mean the same thing — the
                               // dashboard one passed false until 2026-08-25, so it came up blank.
    sharedReady = false,       // App level: shared profile active? (shows the "watch together" toggle)
    partnerPlayedIds = null,   // IDs watched by AT LEAST ONE member — a union, see App.svelte.
                               // Filtering them out leaves what is new to both. (App loads, Library filters.)
    librarySorts = {},         // remembered sort per library
    libraryFilters = {},       // remembered filters per library
    displaySettings = {},      // backdropPreview, episodeCount, letterBar, infoPreview
    paused = false,            // App's screensaver is up: a page that failed is not asked for again meanwhile (§190)
    cardMenuOpen = false,      // a card's menu lies over the list: a mark made in it takes no card out before it closes
    onOpenDetails,             // (item) => void
    onContextMenu,             // (item) => void
    onSortPersist,             // (libId, sort) => void — App saves into the profile
    onFiltersPersist,          // (libId, filters | null) => void — likewise; null = none set
    onSharedWatchToggle,       // (on: boolean) => void — App loads/discards partner IDs
  } = $props();

  // The first page. Don't tune it for a stalling D-pad: the forced-layout time was the same with 25 and with 50 — the
  // stalls were BlurHash, not the number of cards put in (CODE-HEALTH).
  const libraryItemLimit = 25;
  // The pages after the first (§200): 50 per request, asked for 4000 px ahead. A held ▼ on the TV caught up with the
  // last loaded row whenever a page of 25 (four rows) took longer to come than four presses, and stood on the
  // skeletons until it did. The first page stays 25: the library opens as quickly as before.
  const MORE_LIMIT = 50, MORE_AHEAD = 4000;
  // A page ABOVE the list (after a letter jump, or where the list let go of its cards) holds whole rows of six (§260): with 25
  // every card on screen moved one column to the right as it came in. Eight rows, asked for before the last six are reached
  // (§289): a held ▲ through a long list waited at the top row for pages of four, asked for three rows ahead.
  const PREV_LIMIT = 48, PREV_AHEAD = 3000;
  // A list scrolled through in one go lets go of its far end (§289): with thousands of cards in the page every key press cost
  // more, to seconds at 6000. More than CUT_FROM cards above or below the focused one: KEEP of them stay on that side, the
  // rest is asked for again on the way back.
  const KEEP = 300, CUT_FROM = 600;
  // What a card reads (§126): SortName for the A–Z highlight, ChildCount for an empty playlist and the info box's
  // seasons, RecursiveItemCount for a series' watched share — the three of them only come when asked. A series' years
  // (EndDate, Status) come anyway: they are no ItemFields, and the server drops such a name unread (§129).
  // PrimaryImageAspectRatio is gone — nothing reads it, and the server works it out per title. Images: the poster and ONE backdrop (the
  // preview behind the grid) — without the limit every title brings the tags and BlurHashes of all its pictures
  // (logo, thumb, banner, disc, every backdrop), which a list of thousands keeps in memory for nothing.
  const LIST_FIELDS = 'SortName,ChildCount,RecursiveItemCount';
  const LIST_IMAGES = '&ImageTypeLimit=1&EnableImageTypes=Primary,Backdrop';

  // ── Grid state ──────────────────────────────────────────────
  let currentItems        = $state([]);
  let currentLibraryName  = $state('');
  let currentLibraryId    = $state(null);
  let totalLibraryItems   = $state(0);
  let isFetchingMore      = $state(false);
  let isFetchingPrev      = $state(false);
  let isLoading           = $state(false);
  let firstLoadedIndex    = $state(0);
  let listStart           = 0;   // firstLoadedIndex as the list was loaded: 0, or its letter's. Beyond it the list's beginning is gone (§289)
  // The listing did not come (§172): "could not be loaded" with Retry — it used to say the library was empty, and a
  // request that threw raised the "server unreachable" banner by itself, past the fetch wrapper's check (§157).
  let loadFailed          = $state(false);
  let retryBtn            = $state();
  let retryToken          = 0;   // the load Retry started: the message and its button stay while it runs

  // What a film or series library lists: its own kind of title, wherever it sits on disk. A plain
  // listing (ParentId alone) returns the library folder's direct children, and a film kept in a
  // shared folder ("Movies/Harry Potter/<film>/") is not one of them: Jellyfin makes that folder a
  // plain Folder item (MovieResolver — a folder holding only film folders is no film), which showed
  // as one tile and opened as a title page with nothing on it (reported on 12.4). Jellyfin's web
  // client asks recursively for the library's type and never shows such folders; so does this. The
  // server's "group movies/shows into collections" setting still decides about collection tiles
  // (Folder.CollapseBoxSetItems), as before. A mixed library (no type) stays a folder listing.
  const LIBRARY_ITEM_TYPES = { movies: 'Movie', tvshows: 'Series' };
  let currentLibraryType = '';   // the library's CollectionType, lower case; set with each new library

  // ── A-Z ─────────────────────────────────────────────────────
  let activeLetter  = $state('#');
  let currentLetter = $state('');
  const alphabet = ['#','A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z'];
  let libraryScrollContainer;
  let libraryGrid = $state.raw(null);   // the CARDS' grid: a new element for every new list, null while one loads (§253)

  let jumpLetterOverlay = $state('');
  let jumpOverlayTimer;
  function showJumpLetter(letter) {
    jumpLetterOverlay = letter;
    clearTimeout(jumpOverlayTimer);
    jumpOverlayTimer = setTimeout(() => { jumpLetterOverlay = ''; }, 800);
  }

  // ── Backdrop preview (700 ms after focusing a card; backdropPreview, utils.js) ─────────
  // Leaving the cards for the navigation, the filters or the A–Z bar lets it clear, as on the home screen.
  let previewBackdrop = $state('');
  const backdrop = backdropPreview(url => { previewBackdrop = url; });
  function previewItem(item) { if (displaySettings.backdropPreview) backdrop.show(item); }
  const cancelPreview = () => backdrop.hide();

  // ── Info preview (on by default, CODE-HEALTH §124) ──────────
  // Two seconds at rest on a card: rating, genres and plot in a box beside it, the rest of the library dimmed — the
  // card stays bright. A key before the two seconds are up starts them again, so it never shows while a key is held —
  // not even one that moves nothing, like ▼ in the last row. Once it is open, ONE calm arrow step takes it along to
  // the next title at once (reading a row); a held or hurried arrow, any other key, the pointer or a scroll close it,
  // and Back closes only the box (App asks handleBackKey). Not focusable, never catches the pointer.
  // The card the library focuses ITSELF on opening gets no box until the first key or a really moving pointer: two
  // seconds of looking at a freshly opened grid are no rest on its first title (it also cost a second Back to leave).
  const INFO_DELAY = 2000;
  const FOLLOW_GAP = 300;           // ms: arrows closer than this are scrolling, not reading
  const INFO_TYPES = new Set(['Movie', 'Series', 'BoxSet']);
  const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
  const NO_EXTRA = { Overview: '', Genres: [] };
  let info = $state(null);          // { item, extra, follow, x, w, top, minTop, maxBottom, scrollTop, hole } while shown
  let rootEl;
  let infoTimer, infoPrefetch, infoToken = 0;
  let infoFor = null;               // { item, card } from the focus until hideInfo(): waiting or shown
  let followArmed = false, lastStep = 0;
  let quietCard = null;             // focused by focusFirstCard(), not by the user: no box until they move
  const infoCache = new Map();      // id → { Overview, Genres }, bounded: browsing 500 titles must not keep 500 plots
  const infoLoading = new Map();    // id → promise of its entry, while a request for it runs
  function infoExtra(item) {
    if (infoCache.has(item.Id)) return Promise.resolve(infoCache.get(item.Id));
    if (!infoLoading.has(item.Id)) loadExtras(item);
    return infoLoading.get(item.Id);
  }
  // Overview and Genres are not in the list query (every page would carry its plots): ONE request for the title and
  // the ones around it in the grid — where a reader steps next — leaving out what is cached or already on its way.
  function loadExtras(item) {
    const i = visibleLibraryItems.findIndex(x => x.Id === item.Id);
    const ids = [...new Set([item, ...visibleLibraryItems.slice(Math.max(0, i - 24), i + 36)]
      .filter(x => INFO_TYPES.has(x.Type) && !infoCache.has(x.Id) && !infoLoading.has(x.Id)).map(x => x.Id))];
    if (!ids.length) return;
    const req = fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&Ids=${ids.join(',')}&Fields=Overview,Genres&EnableUserData=false&EnableImages=false&EnableTotalRecordCount=false`, authOpts())
      .then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => {
        const got = new Map((d?.Items || []).map(it => [it.Id, it]));
        for (const id of ids) {
          const it = got.get(id);
          if (it) {
            if (infoCache.size >= 200) infoCache.delete(infoCache.keys().next().value);
            infoCache.set(id, { Overview: it.Overview || '', Genres: (it.Genres || []).slice(0, 3) });
          }
          infoLoading.delete(id);   // a failed one is asked again next time
        }
      });
    for (const id of ids) infoLoading.set(id, req.then(() => infoCache.get(id) || NO_EXTRA));
  }
  function scheduleInfo(item, card) {
    const follow = followArmed;
    followArmed = false;
    hideInfo();
    if (!displaySettings.infoPreview || !INFO_TYPES.has(item.Type)) return;
    infoFor = { item, card };
    window.addEventListener('keydown', onInfoKey, true);
    if (card === quietCard) { window.addEventListener('pointermove', onQuietPointer, true); return; }   // onInfoKey ends it
    const token = infoToken;
    if (follow) {
      // A reading step: this runs inside spatialnav's keydown, so the microtask comes after its scrollIntoView and
      // still before the next frame — the box is redrawn beside the new card without a frame in between.
      queueMicrotask(async () => showInfo(item, card, token, await infoExtra(item), true));
      return;
    }
    infoPrefetch = setTimeout(() => infoExtra(item), INFO_DELAY / 2);
    infoTimer = setTimeout(async () => showInfo(item, card, token, await infoExtra(item), false), INFO_DELAY);
  }
  // The poster as it looks once focused: its layout size times the card's focus scale (Tailwind's --tw-scale-x is
  // registered as not animatable, so it already holds the end value while the scale transition runs), around its
  // centre. A box placed mid-transition — a reading step — frames it like one placed after two seconds.
  function posterRect(card) {
    const f = card.firstElementChild || card;
    const r = f.getBoundingClientRect();
    const v = getComputedStyle(f).getPropertyValue('--tw-scale-x').trim();
    const sc = (v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v)) || 1;
    const w = f.offsetWidth * sc, h = f.offsetHeight * sc;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    return { left: cx - w / 2, top: cy - h / 2, right: cx + w / 2, bottom: cy + h / 2, width: w, height: h };
  }
  function showInfo(item, card, token, extra, follow) {
    if (token !== infoToken || document.activeElement !== card || !card.isConnected || !rootEl) return;
    if (!extra.Overview && !item.CommunityRating && !item.ProductionYear) return;   // nothing worth a box
    const frame = posterRect(card);
    const area  = (libraryScrollContainer || rootEl).getBoundingClientRect();
    const root  = rootEl.getBoundingClientRect();
    if (frame.bottom < area.top || frame.top > area.bottom) return;   // the wheel moved it away meanwhile
    const rem   = parseFloat(getComputedStyle(document.documentElement).fontSize) || 20;
    const gap   = 2 * rem;
    const right = frame.left + frame.width / 2 < area.left + area.width / 2;   // card on the left half → box right
    const room  = right ? area.right - gap - (frame.right + gap) : (frame.left - gap) - (area.left + gap);
    const w     = Math.min(34 * rem, room);
    if (w < 16 * rem) return;
    const x = right ? frame.right + gap : frame.left - gap - w;
    const pad = 0.5 * rem;
    info = {
      item, extra, follow, w,
      x: x - root.left,
      top: frame.top - root.top,
      minTop: area.top - root.top + gap, maxBottom: area.bottom - root.top - gap,
      scrollTop: libraryScrollContainer?.scrollTop ?? 0,   // the scroll a reading step brought along is no reason to close
      hole: { x: frame.left - root.left - pad, y: frame.top - root.top - pad, w: frame.width + 2 * pad, h: frame.height + 2 * pad },
    };
    // keep the neighbourhood loaded as a reader moves on, before a step lands on a title nobody asked for yet
    const i = visibleLibraryItems.findIndex(x => x.Id === item.Id);
    if (visibleLibraryItems.slice(Math.max(0, i - 12), i + 24).some(x => INFO_TYPES.has(x.Type) && !infoCache.has(x.Id) && !infoLoading.has(x.Id))) loadExtras(item);
  }
  // Capture, before spatialnav moves focus: a key that moves on is answered by blur/focus anyway.
  function onInfoKey(e) {
    quietCard = null;                                         // the user moved: from here on the usual two seconds
    if (info && isBackKey(e)) return;                         // App asks handleBackKey(): only the box closes
    if (document.activeElement !== infoFor?.card) { hideInfo(); return; }
    if (!info) { scheduleInfo(infoFor.item, infoFor.card); return; }   // waiting: the two seconds start again
    const now = performance.now();
    const calm = ARROWS.has(e.key) && !e.repeat && now - lastStep >= FOLLOW_GAP;
    lastStep = now;
    if (!calm) { hideInfo(); return; }                        // shown: closed for this card
    followArmed = true;                                       // the focus that follows brings its box at once;
    setTimeout(() => { followArmed = false; }, 0);            // an arrow that moves nothing leaves the box as it is
  }
  // The pointer counts like spatialnav's: only when it really moves (a resting one fires pointermove too). Onto
  // another card, spatialnav's focus does the rest; anywhere else the wait starts on the card that has focus.
  function onQuietPointer(e) {
    if (!e.movementX && !e.movementY) return;
    quietCard = null;
    window.removeEventListener('pointermove', onQuietPointer, true);
    if (infoFor && !info && document.activeElement === infoFor.card) scheduleInfo(infoFor.item, infoFor.card);
  }
  function hideInfo() {
    infoToken++;
    clearTimeout(infoTimer); clearTimeout(infoPrefetch);
    infoFor = null;
    window.removeEventListener('keydown', onInfoKey, true);
    window.removeEventListener('pointermove', onQuietPointer, true);
    info = null;
  }
  export function handleBackKey() {
    if (!info) return false;
    hideInfo();
    return true;
  }
  // The box's height is known only once drawn: keep it inside the visible area, beside the card where it fits.
  function placeInfo(node) {
    const h = node.offsetHeight;
    node.style.top = `${Math.max(info.minTop, Math.min(info.top, info.maxBottom - h))}px`;
  }
  $effect(() => () => hideInfo());

  // ── Filters ─────────────────────────────────────────────────
  let showFilterMenu  = $state(false);
  let activeFilters   = $state({ isFavorite: false, isPlayed: false, isNotPlayed: false });
  let availableGenres = $state([]);
  let selectedGenres  = $state([]);
  // Age ratings: the ones the library's titles CARRY, from /Items/Filters (§144) — Filters2 has none, and the fixed
  // FSK 0…18 chips found nothing in a library rated PG-13 or TV-MA. Asked when the menu first opens (the server walks
  // every title for it), at once only when a remembered rating filter needs checking. The selection holds the
  // server's own strings: the query sends exactly what the titles carry, and "FSK 12" / "FSK-12" share one chip.
  let ratingsRaw      = $state([]);
  let legacyFor       = null;   // the library the /Items/Filters lists belong to, or are being asked for
  let legacyLoading   = $state(false);   // its kinds stand in the menu while it is out, so nothing moves when it lands
  let selectedRatings = $state([]);
  // Decades (§219): the years the titles carry come with the same /Items/Filters answer; a decade is kept as its first
  // year and sent as its ten (Years=2010,…,2019). Picture quality — films only — is ONE choice: Is4K and IsHd are two
  // flags the server ANDs, "4K or SD" cannot be asked. Series status — series only — Jellyfin's Continuing / Ended.
  let yearsRaw             = $state([]);
  let decadeList           = $derived([...new Set(yearsRaw.map(y => Math.floor(y / 10) * 10))].sort((a, b) => b - a));
  let selectedDecades      = $state([]);
  let selectedQuality      = $state(null);
  let selectedSeriesStatus = $state([]);
  const QUALITIES       = ['4k', 'hd', 'sd'];
  const QUALITY_LABEL   = { '4k': '4K', hd: 'HD', sd: 'SD' };
  const SERIES_STATUSES = ['Continuing', 'Ended'];
  const decadeLabel        = (d) => `${d}–${d + 9}`;
  const seriesStatusLabel  = (st) => st === 'Continuing' ? i18n.t.seriesContinuing : i18n.t.seriesEnded;
  // The library's type for the menu — currentLibraryType itself is read inside the load effect and must stay plain
  let libraryType = $state('');
  let ratingGroups    = $derived(groupRatings(ratingsRaw));
  let ratingRows      = $derived([ratingGroups.filter(g => g.isAge), ratingGroups.filter(g => !g.isAge)].filter(r => r.length));
  // Track languages (Jellyfin 12+, via /Items/Filters2): raw { Name, Value } lists from the server,
  // grouped for display below. The selection holds CODES, not labels, so it survives a change of the
  // interface language and "Deutsch" can stand for both "ger" and "deu".
  let audioLangsRaw         = $state([]);
  let subtitleLangsRaw      = $state([]);
  let selectedAudioLangs    = $state([]);
  let selectedSubtitleLangs = $state([]);
  let audioLangGroups    = $derived(groupLanguages(audioLangsRaw));
  let subtitleLangGroups = $derived(groupLanguages(subtitleLangsRaw));
  let hasFilters = $derived(activeFilters.isFavorite || activeFilters.isPlayed || activeFilters.isNotPlayed
                  || selectedGenres.length > 0 || selectedRatings.length > 0
                  || selectedAudioLangs.length > 0 || selectedSubtitleLangs.length > 0
                  || selectedDecades.length > 0 || !!selectedQuality || selectedSeriesStatus.length > 0);

  // ── Sorting ─────────────────────────────────────────────────
  let currentSort  = $state({ by: 'SortName', order: 'Ascending' });
  const sortOptions = [
    { by: 'SortName',        order: 'Ascending',  key: 'sortName' },
    { by: 'DateCreated',     order: 'Descending', key: 'sortDateAdded' },
    { by: 'PremiereDate',    order: 'Descending', key: 'sortReleaseYear' },
    { by: 'CommunityRating', order: 'Descending', key: 'sortRating' },
    { by: 'Random',          order: 'Ascending',  key: 'sortRandom' },
  ];
  // Only with name sorting, and only if the profile has not switched it off (Settings → Content).
  // Hiding it needs nothing else: other sorts hide it already, and a letter picked earlier only set
  // where the list started — it keeps loading upwards and downwards as usual.
  let showLetterBar = $derived(currentSort.by === 'SortName' && displaySettings.letterBar !== false);
  const filterFocus = makeFocusReturn();   // trigger button for focus return after closing
  $effect(() => { if (!showFilterMenu && filterFocus.pending) filterFocus.restore(); });

  // ── Watch together ──────────────────────────────────────────
  let sharedWatchMode = $state(false);
  // What the two watched together on THIS profile counts too (§208) — its own mark comes with every title
  let visibleLibraryItems = $derived((sharedWatchMode && partnerPlayedIds)
                           ? currentItems.filter(i => !partnerPlayedIds.has(i.Id) && !i.UserData?.Played)
                           : currentItems);
  function toggleSharedWatch() {
    sharedWatchMode = !sharedWatchMode;
    onSharedWatchToggle?.(sharedWatchMode);
  }
  // Titles left out can leave a page that does not fill the screen: nothing scrolls then, so nothing asked for the next
  // one — the list stood at what the first 75 titles had left, or said there was nothing (§207).
  $effect(() => { if (sharedWatchMode && visibleLibraryItems && isShown(libraryScrollContainer)) untrack(handleLibraryScroll); });
  // The members' watched titles arrive after the list, whose first card has focus by then: when it goes, focus goes to the
  // card now at its place (§260). With no card there is no place to hold: from the cache they come with every library opened,
  // while the last one's empty list still stands.
  let sharedBtn = $state();
  $effect.pre(() => { if (partnerPlayedIds) untrack(() => { holdCardFocus(libraryGrid, sharedBtn, () => {}); if (libraryGrid?.firstElementChild) tick().then(holdPlace()); }); });

  // ── View cache (own LRU, at most 5 libraries) ──────────────
  // The FIRST page only (§253): it is shown for an explicit open, which starts at the top, and every card kept was
  // built again before the first one stood there — a library scrolled 475 cards deep took five times as long from the
  // cache as from the server. The rest pages in as after any open.
  const MAX_CACHED_VIEWS = 5;
  let viewCache = {};
  // Playlists and collections made here (listAddCount, by the library's type) when the list on screen was asked for: a
  // list from before one is loaded afresh at the next open (§260).
  let listsMade = 0;
  let marksMade = 0;   // … and the marks (marksAt)
  function cacheLibraryView(libraryId, { items, total }) {
    delete viewCache[libraryId];
    const keys = Object.keys(viewCache);
    if (keys.length >= MAX_CACHED_VIEWS) delete viewCache[keys[0]];
    viewCache[libraryId] = { items: items.slice(0, libraryItemLimit), total, made: listsMade };
  }

  // … of the list on screen, as long as it still begins with it (§289)
  function cacheFirstPage() {
    if (!listCacheable) return;
    if (!firstLoadedIndex) cacheLibraryView(currentLibraryId, { items: currentItems, total: totalLibraryItems });
    else if (viewCache[currentLibraryId]) viewCache[currentLibraryId].total = totalLibraryItems;
  }

  function currentlyHasFilters() {
    return activeFilters.isFavorite || activeFilters.isPlayed || activeFilters.isNotPlayed
           || selectedGenres.length > 0 || selectedRatings.length > 0
           || selectedAudioLangs.length > 0 || selectedSubtitleLangs.length > 0
           || selectedDecades.length > 0 || !!selectedQuality || selectedSeriesStatus.length > 0;
  }
  function currentlyDefaultSort() {
    return currentSort.by === 'SortName' && currentSort.order === 'Ascending';
  }
  function isCacheableView() {
    return !currentLetter && !currentlyHasFilters() && currentlyDefaultSort();
  }
  // What the list on screen was asked for with, and whether that is the view the cache keeps — taken as it is loaded
  // (§260). The menu changes the selection at once and applies it on closing: a filtered page that came in after "Reset"
  // was pressed there went into the cache as the whole library.
  let listQuery = '', listCacheable = false;

  const authOpts = () => ({ headers: authHeaders() });

  // ── Loading ─────────────────────────────────────────────────
  async function loadGenres(libraryId) {
    try {
      const res = await fetch(`${session.serverUrl}/Genres?ParentId=${libraryId}&UserId=${selectedUser.Id}&EnableImages=false&EnableTotalRecordCount=false`, authOpts());
      // Same guard as loadLanguages: after a quick A → B switch, A's genres arrived last and filled
      // B's filter menu.
      if (res.ok) { const d = await res.json(); if (currentLibraryId === libraryId) { availableGenres = d.Items || []; dropUnknownFilters('genres'); } }
    } catch { }
  }

  // Which audio and subtitle languages the library's titles carry. The server only fills these for
  // Movie/Series/Episode types, and adds the episodes itself when Series is asked for, so one request
  // covers film, series and mixed libraries. Older servers answer without the fields → no sections.
  // withGenres: the answer's Genres (Name + Id, the same GetGenres over these types) fill the genre menu too.
  async function loadLanguages(libraryId, withGenres = false) {
    audioLangsRaw = []; subtitleLangsRaw = [];
    const t0 = performance.now();
    try {
      const res = await fetch(`${session.serverUrl}/Items/Filters2?UserId=${selectedUser.Id}&ParentId=${libraryId}&IncludeItemTypes=Movie,Series&Recursive=true`, authOpts());
      if (!res.ok) return;
      const d = await res.json();
      if (currentLibraryId !== libraryId) return;   // switched library meanwhile
      if (withGenres) { availableGenres = d.Genres || []; dropUnknownFilters('genres'); }
      audioLangsRaw    = d.AudioLanguages    || [];
      subtitleLangsRaw = d.SubtitleLanguages || [];
      dropUnknownFilters('languages');
      dlog('[Library] languages', audioLangsRaw.length, 'audio ·', subtitleLangsRaw.length, 'subtitle in', Math.round(performance.now() - t0), 'ms');
    } catch { }
  }

  // The age ratings the library's titles carry (§144), and its years (§219). Only the legacy /Items/Filters has them
  // (QueryFiltersLegacy; Jellyfin's web client takes its rating and year filters from there too) — it loads every
  // title of the library on the server, so it is asked once per library visit, when the menu opens. Same types as the
  // listing; a failed request is asked again at the next open.
  async function loadLegacyFilters(libraryId, collectionType) {
    if (!libraryId || legacyFor === libraryId) return;
    legacyFor = libraryId;
    legacyLoading = true;
    const t0 = performance.now();
    const types = LIBRARY_ITEM_TYPES[(collectionType || '').toLowerCase()] || 'Movie,Series';
    try {
      const res = await fetch(`${session.serverUrl}/Items/Filters?UserId=${selectedUser.Id}&ParentId=${libraryId}&IncludeItemTypes=${types}`, authOpts());
      if (!res.ok) throw new Error(res.status);
      const d = await res.json();
      if (currentLibraryId !== libraryId) return;   // switched library meanwhile
      ratingsRaw = (d.OfficialRatings || []).filter(r => typeof r === 'string' && r.trim());
      yearsRaw   = (d.Years || []).filter(y => Number.isInteger(y) && y > 1800 && y < 2200);
      dropUnknownFilters('ratings');
      dropUnknownFilters('decades');
      dlog('[Library] ratings', ratingsRaw.length, '· years', yearsRaw.length, 'in', Math.round(performance.now() - t0), 'ms');
    } catch { if (legacyFor === libraryId) legacyFor = null; }
    // Not when another library's request has started meanwhile — that one ends its own wait
    finally { if (legacyFor === libraryId || legacyFor === null) { legacyLoading = false; holdMenuFocus(); } }
  }

  // One chip per rating as people read it (parseRating, utils.js, §150): every spelling of an age is one chip with the
  // bare number — "12", "FSK 12", "FSK-12", "DE-12", an NFO's "DE:FSK 12 / DE:FSK-12 / …"; letter codes (G, PG-13, R,
  // TV-MA, NR) one each, in their own row below the ages. Sorted by age, a code by its usual one, the unknown last.
  const ratingKey = (raw) => { const r = parseRating(raw); return r.age != null ? `age:${r.age}` : `code:${r.code.toUpperCase()}`; };
  function groupRatings(list) {
    const groups = new Map();
    for (const raw of list) {
      const r = parseRating(raw), key = ratingKey(raw);
      const g = groups.get(key);
      if (g) g.raws.push(raw);
      else groups.set(key, { key, label: r.age != null ? String(r.age) : r.code, isAge: r.age != null, sort: r.sort, raws: [raw] });
    }
    return [...groups.values()].sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, undefined, { numeric: true }));
  }

  // The server names languages in English ("German (ger)") and lists every code the files carry, so
  // "ger" and "deu" arrive as two entries. Named in the interface language instead and grouped by that
  // name — one chip per language. "und" (a track without a language tag) is left out: "has an untagged
  // track" is no filter anyone reaches for. A code the browser cannot name keeps the server's label.
  function groupLanguages(list) {
    let names = null;
    try { names = new Intl.DisplayNames([i18n.lang], { type: 'language' }); } catch { }
    const groups = new Map();
    for (const l of list) {
      const code = l?.Value;
      if (!code || code === 'und') continue;
      let label = null;
      try { const n = names?.of(code); if (n && n.toLowerCase() !== code.toLowerCase()) label = n; } catch { }
      label = label ? label.charAt(0).toLocaleUpperCase(i18n.lang) + label.slice(1) : (l.Name || code);
      const g = groups.get(label);
      if (g) g.codes.push(code); else groups.set(label, { label, codes: [code] });
    }
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, i18n.lang));
  }

  function getFilterQuery() {
    let q = '';
    const f = [];
    if (activeFilters.isFavorite)  f.push('IsFavorite');
    if (activeFilters.isPlayed)    f.push('IsPlayed');
    // IsUnplayed — this used to send "IsNotPlayed", which Jellyfin does not know and drops without a
    // word: the "unwatched" chip never filtered anything.
    if (activeFilters.isNotPlayed) f.push('IsUnplayed');
    if (f.length) q += `&Filters=${f.join(',')}`;
    for (const g of selectedGenres) q += `&Genres=${encodeURIComponent(g)}`;
    if (selectedRatings.length) q += `&OfficialRatings=${encodeURIComponent(selectedRatings.join('|'))}`;
    // Any of the chosen languages; a series counts when one of its episodes has it (server side).
    if (selectedAudioLangs.length)    q += `&AudioLanguages=${selectedAudioLangs.map(encodeURIComponent).join(',')}`;
    if (selectedSubtitleLangs.length) q += `&SubtitleLanguages=${selectedSubtitleLangs.map(encodeURIComponent).join(',')}`;
    // §219: a decade as its ten years; the quality as the two flags (HD alone would take 4K in too); the series status
    if (selectedDecades.length) q += `&Years=${selectedDecades.flatMap(d => Array.from({ length: 10 }, (_, i) => d + i)).join(',')}`;
    if (selectedQuality === '4k')      q += '&Is4K=true';
    else if (selectedQuality === 'hd') q += '&IsHd=true&Is4K=false';
    else if (selectedQuality === 'sd') q += '&IsHd=false';
    if (selectedSeriesStatus.length) q += `&SeriesStatus=${selectedSeriesStatus.join(',')}`;
    // Only the server's DATABASE query knows these two filters, and it runs for recursive requests.
    // A plain listing is not recursive: the server then filters the folder's children in memory
    // (UserViewBuilder.Filter), which handles genres, ratings and played state but not languages —
    // so the parameter was silently ignored and nothing filtered (tested by Ferris on 12.1). Film and
    // series libraries are recursive anyway (LIBRARY_ITEM_TYPES); a mixed one is asked recursively
    // for films and series once a language is chosen. Here rather than at the call sites, so the A–Z
    // count agrees.
    // CollapseBoxSetItems=false: the server switches "group films into collections" off for most
    // filters, but not for these two (Folder.AllowBoxSetCollapsing, 12.1) — with that setting on,
    // a recursive query would answer with collections instead of the films that have the language.
    const type  = LIBRARY_ITEM_TYPES[currentLibraryType];
    const langs = selectedAudioLangs.length || selectedSubtitleLangs.length;
    if (type || langs) q += `&Recursive=true&IncludeItemTypes=${type || 'Movie,Series'}`;
    if (langs) q += '&CollapseBoxSetItems=false';
    return q;
  }

  function reloadCurrent() {
    return loadLibraryItems({ Id: currentLibraryId, Name: currentLibraryName }, currentLetter || null);
  }

  function toggleFilter(key) {
    activeFilters[key] = !activeFilters[key];
    if (key === 'isPlayed'    && activeFilters.isPlayed)    activeFilters.isNotPlayed = false;
    if (key === 'isNotPlayed' && activeFilters.isNotPlayed) activeFilters.isPlayed    = false;
    activeFilters = { ...activeFilters };
    if (!showFilterMenu) applyFilters();   // chip bar: immediately. In the menu: collected on close.
  }
  function toggleGenre(name) {
    selectedGenres = selectedGenres.includes(name)
      ? selectedGenres.filter(g => g !== name) : [...selectedGenres, name];
    if (!showFilterMenu) applyFilters();
  }
  const ratingSelected = (group) => group.raws.some(r => selectedRatings.includes(r));
  function toggleRating(group) {
    selectedRatings = ratingSelected(group) ? selectedRatings.filter(r => !group.raws.includes(r)) : [...selectedRatings, ...group.raws];
    if (!showFilterMenu) applyFilters();
  }
  const langSelected = (sel, group) => group.codes.some(c => sel.includes(c));
  function toggleLanguage(kind, group) {
    const sel  = kind === 'audio' ? selectedAudioLangs : selectedSubtitleLangs;
    const next = langSelected(sel, group) ? sel.filter(c => !group.codes.includes(c)) : [...sel, ...group.codes];
    if (kind === 'audio') selectedAudioLangs = next; else selectedSubtitleLangs = next;
    if (!showFilterMenu) applyFilters();
  }

  function toggleDecade(d) {
    selectedDecades = selectedDecades.includes(d) ? selectedDecades.filter(x => x !== d) : [...selectedDecades, d];
    if (!showFilterMenu) applyFilters();
  }
  function setQuality(q) {
    selectedQuality = selectedQuality === q ? null : q;
    if (!showFilterMenu) applyFilters();
  }
  function toggleSeriesStatus(st) {
    selectedSeriesStatus = selectedSeriesStatus.includes(st) ? selectedSeriesStatus.filter(x => x !== st) : [...selectedSeriesStatus, st];
    if (!showFilterMenu) applyFilters();
  }

  // Filter menu: changes are collected and applied ONCE on close — instead of
  // a full reload per chip tap (tapping 3 genres = 3 fetches, all but the
  // last discarded). Snapshot on open; reload only on an actual change.
  let filterMenuSnapshot = '';
  const filterStateKey = () => JSON.stringify([activeFilters, selectedGenres, selectedRatings, selectedAudioLangs, selectedSubtitleLangs,
                                               selectedDecades, selectedQuality, selectedSeriesStatus]);
  function openFilterMenu(e) {
    loadLegacyFilters(currentLibraryId, currentLibraryType);
    filterFocus.capture(e.currentTarget);
    filterMenuSnapshot = filterStateKey();
    // The kind shown last, if this library has it — fixed now, so a kind whose list arrives later (the ratings, asked
    // just above) does not take the right side over from the one focus is on.
    filterKind = kindFocusOnOpen = shownKind;
    showFilterMenu = true;
  }
  // Also App's, when a film from outside starts over the menu: it stood open again on the way back (§260)
  export function closeFilterMenu() {
    if (!showFilterMenu) return;
    showFilterMenu = false;
    if (filterStateKey() !== filterMenuSnapshot) applyFilters();
  }

  // Remembered per library and profile, like the sort — Jellyfin's web and Android TV apps keep them
  // too, and a reported annoyance was setting them again after every start. Saved when APPLIED (the
  // chip bar at once, the menu on close), and removed once nothing is set. The Filter button's
  // "Active" badge and the empty state's "no titles match" already say why titles are missing.
  const strings = (v) => Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  function restoreFilters(saved) {
    const f = saved && typeof saved === 'object' ? saved : {};
    activeFilters = { isFavorite: !!f.isFavorite, isPlayed: !!f.isPlayed, isNotPlayed: !!f.isNotPlayed && !f.isPlayed };
    selectedGenres        = strings(f.genres);
    selectedRatings       = [...new Set(strings(f.ratings))];
    selectedAudioLangs    = strings(f.audio);
    selectedSubtitleLangs = strings(f.subtitle);
    selectedDecades       = [...new Set((Array.isArray(f.decades) ? f.decades : []).filter(d => Number.isInteger(d) && d % 10 === 0 && d > 1800 && d < 2200))];
    selectedQuality       = QUALITIES.includes(f.quality) ? f.quality : null;
    selectedSeriesStatus  = [...new Set(strings(f.seriesStatus).filter(st => SERIES_STATUSES.includes(st)))];
  }
  function applyFilters() {
    if (currentLibraryId) onFiltersPersist?.(currentLibraryId, hasFilters ? {
      ...activeFilters, genres: [...selectedGenres], ratings: [...selectedRatings],
      audio: [...selectedAudioLangs], subtitle: [...selectedSubtitleLangs],
      decades: [...selectedDecades], quality: selectedQuality, seriesStatus: [...selectedSeriesStatus],
    } : null);
    return reloadCurrent();
  }
  // A remembered genre or language the library no longer has would go on filtering with no chip left
  // in the menu to switch it off. Dropped once the library's own list has ARRIVED — a failed request
  // tells nothing, so it drops nothing. Per list: the genres arrive before the languages or after.
  // With the menu open, its close applies the change.
  function dropUnknownFilters(kind) {
    const known = (list, key) => new Set(list.map(x => x?.[key]));
    let dropped = 0, changed = false;
    if (kind === 'genres') {
      const has = known(availableGenres, 'Name');
      const keep = selectedGenres.filter(x => has.has(x));
      dropped = selectedGenres.length - keep.length;
      if ((changed = dropped > 0)) selectedGenres = keep;
    } else if (kind === 'decades') {
      const has = new Set(decadeList);
      const keep = selectedDecades.filter(d => has.has(d));
      dropped = selectedDecades.length - keep.length;
      if ((changed = dropped > 0)) selectedDecades = keep;
    } else if (kind === 'ratings') {
      // By CHIP, not by string: a remembered "FSK 16" (the old fixed chip's) means the chip "FSK 16" even where the
      // titles say "DE-16", and a chosen chip takes every string of it along ("FSK 12" + "FSK-12") — else it would
      // look chosen while some of its titles stayed out.
      const chosen = new Set(selectedRatings.map(ratingKey));
      const keep = ratingGroups.filter(g => chosen.has(g.key)).flatMap(g => g.raws);
      dropped = selectedRatings.filter(r => !keep.includes(r)).length;
      if ((changed = dropped > 0 || keep.length !== selectedRatings.length)) selectedRatings = keep;
    } else {
      const audio = known(audioLangsRaw, 'Value'), subs = known(subtitleLangsRaw, 'Value');
      const a = selectedAudioLangs.filter(x => audio.has(x)), t = selectedSubtitleLangs.filter(x => subs.has(x));
      dropped = selectedAudioLangs.length - a.length + selectedSubtitleLangs.length - t.length;
      if ((changed = dropped > 0)) { selectedAudioLangs = a; selectedSubtitleLangs = t; }
    }
    if (!changed) return;
    if (dropped) dlog('[Library] dropped', dropped, 'remembered', kind, 'filter(s) the library no longer has');
    if (showFilterMenu) { holdMenuFocus(); return; }
    // Nobody pressed anything for this reload (§260): the card or the filter's chip that had focus goes with it, and an
    // open still waiting for its first card waits on — the load it was waiting for is replaced.
    const opening = isLoading && focusFirstOnLoad, reload = applyFilters(), token = loadToken;
    reload.then(() => tick()).then(() => {
      if (token !== loadToken) return;
      const at = document.activeElement;
      if ((!at || at === document.body || (opening && !rootEl?.contains(at) && !movedOn())) && isShown(libraryScrollContainer)) focusFirstCard();
    });
  }
  // What has focus in the menu can go with an answer from the server — a kind it has nothing for, "Reset" with the last
  // filter (§260): on to the kind shown. On nothing, Back left the library with the menu still open.
  function holdMenuFocus() {
    tick().then(() => { if (showFilterMenu && document.activeElement === document.body) document.querySelector(`[data-kind="${shownKind}"]`)?.focus(); });
  }
  // In the menu: clears what is set; like every change there, it is applied on close. The button goes
  // with the last filter, so focus moves on to "Done" instead of falling out of the dialog.
  let filterDoneBtn = $state(null);
  function resetFilters() {
    restoreFilters(null);
    filterDoneBtn?.focus();
  }

  // The menu is laid out like Settings (§219): the kinds of filter on the left, with what is chosen under each name, and
  // only the focused kind's options on the right — the one long list made genres a dozen presses away. A kind shows only
  // where the library has something to pick; the one shown last stays while the view lives (Library stays mounted).
  const KIND_ICONS = {
    status:   'M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178zM15 12a3 3 0 11-6 0 3 3 0 016 0z',
    rating:   'M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z',
    audio:    'M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z',
    subtitle: 'M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z',
    decade:   'M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5',
    quality:  'M6 20.25h12m-7.5-3v3m3-3v3m-10.125-3h17.25c.621 0 1.125-.504 1.125-1.125V4.875c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125z',
    series:   'M9.348 14.651a3.75 3.75 0 010-5.303m5.304 0a3.75 3.75 0 010 5.303m-7.425 2.122a6.75 6.75 0 010-9.546m9.546 0a6.75 6.75 0 010 9.546M5.106 18.894c-3.808-3.808-3.808-9.98 0-13.789m13.788 0c3.808 3.808 3.808 9.981 0 13.79M12 12h.008v.007H12V12zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z',
    genres:   'M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3zM6 6h.008v.008H6V6z',
  };
  // What is chosen, grouped as the options are: by the SELECTION, not the library's lists — those come with the menu
  // (the ratings) or a moment after the library (the languages), the chips beside the sort must not wait for them.
  let chosenRatings  = $derived(groupRatings(selectedRatings));
  let chosenAudio    = $derived(groupLanguages(selectedAudioLangs.map(Value => ({ Value }))));
  let chosenSubtitle = $derived(groupLanguages(selectedSubtitleLangs.map(Value => ({ Value }))));
  let chosenStatus   = $derived(activeFilters.isNotPlayed ? 'isNotPlayed' : activeFilters.isPlayed ? 'isPlayed' : null);
  const statusLabel  = (key) => key === 'isNotPlayed' ? i18n.t.filterUnplayed : i18n.t.filterPlayed;

  let filterKind = $state('status');
  // Ordered by how often a kind is reached for: watched state and genre first, the track languages last.
  let chosenDecades = $derived([...selectedDecades].sort((a, b) => b - a));
  let filterKinds = $derived([
    { id: 'status', label: i18n.t.status,
      summary: [activeFilters.isFavorite && i18n.t.filterFavorites, chosenStatus && statusLabel(chosenStatus)].filter(Boolean) },
    availableGenres.length && { id: 'genres', label: i18n.t.genres, summary: selectedGenres },
    (decadeList.length || legacyLoading) && { id: 'decade', label: i18n.t.decade, summary: chosenDecades.map(decadeLabel) },
    (ratingGroups.length || legacyLoading) && { id: 'rating', label: i18n.t.ageRating, summary: chosenRatings.map(g => g.label) },
    libraryType === 'movies' && { id: 'quality', label: i18n.t.videoQuality, summary: selectedQuality ? [QUALITY_LABEL[selectedQuality]] : [] },
    libraryType === 'tvshows' && { id: 'series', label: i18n.t.seriesStatus, summary: selectedSeriesStatus.map(seriesStatusLabel) },
    audioLangGroups.length && { id: 'audio', label: i18n.t.audio, summary: chosenAudio.map(g => g.label) },
    subtitleLangGroups.length && { id: 'subtitle', label: i18n.t.subtitles, summary: chosenSubtitle.map(g => g.label) },
  ].filter(Boolean));
  let shownKind = $derived(filterKinds.some(k => k.id === filterKind) ? filterKind : 'status');
  // Focus at the open: the shown kind, once. A plain variable read by the attachment — as a rune (or read through
  // shownKind) the attachment would run again when the kind changes, and a kind arriving later would take focus.
  // Another kind starts at its top: the options share one scroller, which kept the last kind's offset (a long genre list).
  let optionsPane = $state(null);
  $effect(() => { shownKind; if (optionsPane) optionsPane.scrollTop = 0; });
  let kindFocusOnOpen = '';
  function focusKindOnOpen(node) {
    if (kindFocusOnOpen && node.dataset.kind === kindFocusOnOpen) { kindFocusOnOpen = ''; node.focus(); }
  }

  // The filters that are set, as chips beside the sort (§219): one per choice, OK takes it out at once — before, only
  // "Active" on the Filter button said that titles were missing, and the menu had to open to see why. Favourites keeps
  // its own chip there.
  let filterChips = $derived([
    chosenStatus && { key: 'status', label: statusLabel(chosenStatus), drop: () => toggleFilter(chosenStatus) },
    ...[...new Set(selectedGenres)].map(name => ({ key: 'g:' + name, label: name, drop: () => toggleGenre(name) })),
    ...chosenDecades.map(d => ({ key: 'd:' + d, icon: 'decade', label: decadeLabel(d), drop: () => toggleDecade(d) })),
    ...chosenRatings.map(g => ({ key: 'r:' + g.key, icon: 'rating', label: g.label,
      drop: () => { selectedRatings = selectedRatings.filter(r => ratingKey(r) !== g.key); applyFilters(); } })),
    selectedQuality && { key: 'quality', icon: 'quality', label: QUALITY_LABEL[selectedQuality], drop: () => setQuality(selectedQuality) },
    ...selectedSeriesStatus.map(st => ({ key: 'st:' + st, icon: 'series', label: seriesStatusLabel(st), drop: () => toggleSeriesStatus(st) })),
    ...[['audio', chosenAudio], ['subtitle', chosenSubtitle]].flatMap(([kind, groups]) => groups.map(g => ({
      key: kind + ':' + g.label, icon: kind, label: g.label, drop: () => toggleLanguage(kind, g) }))),
  ].filter(Boolean));
  let filterCount = $derived(filterChips.length + (activeFilters.isFavorite ? 1 : 0));
  // The chip goes with its filter: focus moves on to the chip now at its place, else the one before, else Favourites.
  let chipRow;
  function dropFilterChip(chip, i) {
    chip.drop();
    tick().then(() => {
      const left = chipRow?.querySelectorAll('[data-filter-chip]') || [];
      (left[i] || left[i - 1] || chipRow?.querySelector('[data-fav-chip]'))?.focus();
    });
  }

  function setSort(option) {
    if (currentSort.by === option.by && option.by !== 'Random') {
      currentSort = { by: option.by, order: currentSort.order === 'Ascending' ? 'Descending' : 'Ascending' };
    } else {
      currentSort = { by: option.by, order: option.order };
    }
    if (currentSort.by !== 'SortName') { currentLetter = ''; activeLetter = '#'; }
    if (currentLibraryId) onSortPersist?.(currentLibraryId, { ...currentSort });
    loadLibraryItems({ Id: currentLibraryId, Name: currentLibraryName }, null);
  }

  // Index of the first title of a letter in the (filtered) full list – via a count query. null: it did not come.
  async function letterStartIndex(libraryId, letter) {
    const up = currentSort.order === 'Ascending';
    if (!letter || (letter === '#' && up)) return 0;
    let q;
    if (up) {
      q = `&NameLessThan=${encodeURIComponent(letter)}`;
    } else {
      // Z–A: the digits come last. After Z the '{' that follows a small z: the server compares in lower case, where the '['
      // after a capital Z comes before every letter — Z jumped to the list's end (§260)
      const next = letter === '#' ? 'A' : letter === 'Z' ? '{' : String.fromCharCode(letter.charCodeAt(0) + 1);
      q = `&NameStartsWithOrGreater=${encodeURIComponent(next)}`;
    }
    const url = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${libraryId}&Limit=1&StartIndex=0${q}${listQuery}`;
    try {
      const res = await fetch(url, authOpts());
      if (res.ok) return (await res.json()).TotalRecordCount || 0;
    } catch {}
    return null;
  }

  // Stale guard (pattern like subtitleFetchToken in the Player): when quickly switching
  // sort/filter/library, only responses to the MOST RECENT request may be accepted —
  // otherwise a slow old response overwrites the new list. Applies to the
  // infinite-scroll blocks too: a superseded append would corrupt the list.
  let loadToken = 0;
  let listKey = $state(0);   // changes with a list put up from the cache: its grid is built anew instead of matched card by card

  async function loadLibraryItems(lib, letter = null) {
    const myToken = ++loadToken;
    isFetchingMore = isFetchingPrev = false;   // a page of the list before may be out for long: this one pages on its own (§260)
    moreFine();
    randomRest = null;
    if (myToken !== retryToken) loadFailed = false;
    if (currentLibraryId !== lib.Id) {
      // untrack: this runs inside the load $effect, which must not re-run when App saves filters.
      restoreFilters(untrack(() => libraryFilters[lib.Id]));
      currentSort     = librarySorts[lib.Id] ? { ...librarySorts[lib.Id] } : { by: 'SortName', order: 'Ascending' };
      backdrop.stop();
      previewBackdrop = '';
      if (libraryScrollContainer) libraryScrollContainer.scrollTop = 0;   // another library starts at its heading: the last one's offset, cut to the skeletons' height, hid half of it (§253)
      // A film or series library's genres come with its languages: Filters2 works them out for the same titles
      // anyway, and /Genres had the server build the list a second time (§129). A mixed library still asks /Genres,
      // whose list also holds what only its other titles carry (home videos, music videos).
      const typed = !!LIBRARY_ITEM_TYPES[(lib.CollectionType || '').toLowerCase()];
      if (!typed) loadGenres(lib.Id);
      loadLanguages(lib.Id, typed);
      ratingsRaw = []; yearsRaw = []; availableGenres = []; legacyFor = null;
      if (untrack(() => selectedRatings.length || selectedDecades.length)) loadLegacyFilters(lib.Id, lib.CollectionType);
      currentLibraryType = (lib.CollectionType || '').toLowerCase();
      libraryType = currentLibraryType;
    }
    currentLibraryName = lib.Name;
    currentLibraryId   = lib.Id;

    if (letter !== null) {
      currentLetter = letter === '#' ? '' : letter;
      activeLetter  = letter;
      if (libraryScrollContainer) libraryScrollContainer.scrollTop = 0;
    } else {
      currentLetter = '';
      activeLetter  = '#';
    }

    listQuery     = getFilterQuery();
    listCacheable = isCacheableView();
    listsMade = listAddCount(currentLibraryType);
    marksMade = marksAt();
    if (listCacheable && viewCache[lib.Id]?.made === listsMade && letter === null) {
      listKey           = myToken;
      currentItems      = viewCache[lib.Id].items;
      totalLibraryItems = viewCache[lib.Id].total;
      firstLoadedIndex  = listStart = 0;
      isLoading         = false;   // another library's first page may still be out: its answer is dropped, and nobody else would end its skeletons (§253)
      dlog('[Library] from cache', { lib: lib.Name, items: currentItems.length, total: totalLibraryItems });
      return;
    }

    isLoading    = true;
    currentItems = [];

    const startIndex = letter !== null ? await letterStartIndex(lib.Id, letter) : 0;
    if (myToken !== loadToken) return;   // a newer request arrived during the count query
    if (startIndex === null) { loadFailed = true; isLoading = false; return; }   // the list from its beginning is not the letter's (§260)
    firstLoadedIndex = listStart = startIndex;

    let url = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${lib.Id}&Fields=${LIST_FIELDS}${LIST_IMAGES}&SortBy=${currentSort.by}&SortOrder=${currentSort.order}&Limit=${libraryItemLimit}&StartIndex=${startIndex}`;
    url += listQuery;

    const t0 = performance.now();
    try {
      const res = await fetch(url, authOpts());
      if (myToken !== loadToken) return;   // discard a superseded response
      if (res.ok) {
        const data        = await res.json();
        if (myToken !== loadToken) return;
        loadFailed        = false;
        currentItems      = withoutKnown(data.Items, []);
        markContentChange();
        totalLibraryItems = data.TotalRecordCount || 0;
        dlog('[Library] first page', { lib: lib.Name, start: startIndex, got: data.Items?.length ?? 0,
             kept: currentItems.length, total: totalLibraryItems, hasCount: 'TotalRecordCount' in data,
             type: currentLibraryType || '-', ms: Math.round(performance.now() - t0) });
        if (listCacheable) cacheLibraryView(lib.Id, { items: currentItems, total: totalLibraryItems });
      } else loadFailed = true;
      // The banner is the fetch wrapper's alone (§157): it raises it when the server is gone, and a timeout only if
      // the server does not answer a quick check either. A slow request here is no lost connection.
    } catch { if (myToken === loadToken) loadFailed = true; }
    // Only clear the spinner if we're still current — otherwise an old response kills the new one's skeleton.
    finally { if (myToken === loadToken) isLoading = false; }
  }

  // Paged responses can repeat an item: the list shifts between requests (e.g. the watchlist
  // playlist is created/updated while paging) or the server re-sends the same page. A keyed
  // {#each} hard-crashes on duplicate keys, so only ever merge items we don't have yet.
  function withoutKnown(list, known) {
    const seen = new Set(known.map(i => i.Id));
    return (list || []).filter(i => i.Id && !seen.has(i.Id));
  }

  // After a page that failed the next is asked for by itself in 5 s, then 10, 20 and every 30, by a scroll in one at the
  // earliest (§260). It went out again at once: its skeletons push the sentinel out of the observer's reach and their going
  // lets it back in — a server in trouble got up to 20 requests a second for as long as the page stood there.
  let moreFailedAt = -Infinity, moreWait = 5000, moreTimer;
  function moreFailed() { moreFailedAt = performance.now(); askMoreLater(); }
  function askMoreLater() {
    clearTimeout(moreTimer);
    moreTimer = setTimeout(() => {
      if (paused || document.hidden) { askMoreLater(); return; }   // nobody sees the list: nothing is asked (§190)
      moreWait = Math.min(moreWait * 2, 30000);
      if (isShown(libraryScrollContainer)) handleLibraryScroll();
    }, moreWait);
  }
  function moreFine() { moreFailedAt = -Infinity; moreWait = 5000; clearTimeout(moreTimer); }
  $effect(() => () => clearTimeout(moreTimer));

  // Random has no pages (§260): the server draws a new order for every request, so they repeated what was there and the
  // list ended with a tenth of its titles missing. The first page is a draw as before; the second asks once for the ids
  // of the whole list in one order, and from there on a page is its next titles by id.
  let randomRest = null;   // the ids still to come, null until asked for
  async function askRandomRest() {
    const res = await fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${currentLibraryId}&SortBy=Random&EnableImages=false&EnableUserData=false&EnableTotalRecordCount=false${listQuery}`, authOpts());
    if (!res.ok) throw new Error(res.status);
    return withoutKnown((await res.json()).Items, currentItems).map(i => i.Id);
  }

  // Where the next page starts: a card a mark took out of the status filter stands here until its menu closes, but the server
  // no longer counts it — the page began one title too far and that one was missing (§260)
  const nextIndex = () => firstLoadedIndex + currentItems.filter(t => !isStray(t)).length;
  let refusedAt = '';   // logged once per list and length: at the end every scroll asks, half of a log was this line (§283)
  async function loadMoreLibraryItems() {
    if (performance.now() - moreFailedAt < 1000) return;
    // isLoading is essential, not defensive: loadLibraryItems() empties currentItems and resets
    // firstLoadedIndex BEFORE awaiting the first page, so a scroll event landing in that window
    // computed start = 0 + 0 and re-requested page 0. Every item came back a duplicate, and the
    // "nothing fresh → the count is stale" correction below then clamped the total to 50 — after
    // which the sentinel never rendered again and the library was stuck for the rest of the
    // session. Which library it hit depended purely on timing, so it looked like a Movies-vs-TV
    // difference (observed: Movies 451 items clamped to 50, TV Shows fine, reversed after a restart).
    if (isLoading || loadFailed || isFetchingMore || firstLoadedIndex + currentItems.length >= totalLibraryItems || !currentLibraryId) {
      const have = firstLoadedIndex + currentItems.length, state = `${loadToken} ${have}/${totalLibraryItems}`;
      if (!isFetchingMore && currentLibraryId && state !== refusedAt) {
        refusedAt = state;
        dlog('[Library] more refused', { have, total: totalLibraryItems });
      }
      return;
    }
    isFetchingMore = true;
    const myToken = loadToken;   // belongs to the CURRENT list — don't append anymore after a reload
    const start = nextIndex();
    let url = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${currentLibraryId}&Fields=${LIST_FIELDS}${LIST_IMAGES}&SortBy=${currentSort.by}&SortOrder=${currentSort.order}&Limit=${MORE_LIMIT}&StartIndex=${start}&EnableTotalRecordCount=false`;
    url += listQuery;
    const t0 = performance.now();
    try {
      let ids = null;
      if (currentSort.by === 'Random') {
        const rest = randomRest || await askRandomRest();
        if (myToken !== loadToken) return;
        randomRest = rest;
        ids = rest.slice(0, MORE_LIMIT);
        if (!ids.length) { totalLibraryItems = firstLoadedIndex + currentItems.length; return; }
        url = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&Ids=${ids.join(',')}&Fields=${LIST_FIELDS}${LIST_IMAGES}&EnableTotalRecordCount=false`;
      }
      const res = await fetch(url, authOpts());
      if (!res.ok) throw new Error(res.status);
      if (myToken === loadToken) {
        const data   = await res.json();
        if (myToken !== loadToken) return;
        moreFine();
        dlog('[Library] more', { start, got: data.Items?.length ?? 0,
             have: currentItems.length, total: totalLibraryItems, ms: Math.round(performance.now() - t0) });
        // The window may have moved while this page was in flight (a parallel first-page load, or
        // loadPreviousLibraryItems extending upwards). Then this response describes a range that no
        // longer joins the list, and merging it — or worse, reading "no fresh items" as a stale
        // count — would corrupt the view. Drop it; the sentinel simply asks again.
        if (!ids && start !== nextIndex()) return;
        const fresh = withoutKnown(ids ? ids.map(id => data.Items?.find(i => i.Id === id)).filter(Boolean) : data.Items, currentItems);
        // Nothing new although the total says more should exist → the count really is stale (items
        // deleted server-side). Safe to trust now that an out-of-window response can't land here.
        if (ids) {   // one deleted meanwhile is not waited for
          randomRest = randomRest.slice(ids.length);
          totalLibraryItems = currentItems.length + fresh.length + randomRest.length;
        } else if (!fresh.length) totalLibraryItems = firstLoadedIndex + currentItems.length;
        const at = focusedAt(), cut = at > CUT_FROM ? Math.floor((at - KEEP) / 60) * 60 : 0;   // whole rows at two, four, five and six columns
        const putBack = cut ? holdPlace() : null;
        currentItems = [...currentItems.slice(cut), ...fresh];
        markContentChange();
        if (cut) {
          firstLoadedIndex += cut;
          tick().then(putBack);
          dlog('[Library] let go above', { cut, start: firstLoadedIndex, have: currentItems.length });
        }
        cacheFirstPage();
      }
    } catch { if (myToken === loadToken) moreFailed(); } finally { if (myToken === loadToken) isFetchingMore = false; }
  }

  // The focused card's place in the list, -1 where nothing may be let go of (§289): with focus anywhere else — a menu, a chip, a
  // title page, the wheel's leftover far away — somebody may come back to a card that would be gone. Random cannot ask for
  // what it showed before, and "new to both" would come back in other columns.
  function focusedAt() {
    if (sharedWatchMode || currentSort.by === 'Random' || !libraryGrid || !isShown(libraryScrollContainer)) return -1;
    return Array.prototype.indexOf.call(libraryGrid.children, document.activeElement);
  }

  // Cards come or go above: called before, what it returns called after puts the focused card (else the first one there
  // was; with none, after a letter past the last title, the end of the list) back where it stood on screen. The scroller has
  // overflow-anchor off for it (§260): Chromium corrected the offset by itself as well, and the two together threw the
  // focused card off the screen. With focus above the cards — a chip, a button of the heading — that is what stays in place:
  // it was pushed off the screen, and OK there opened a random film (§260).
  function holdPlace() {
    const sc = libraryScrollContainer, held = document.activeElement;
    if (sc?.contains(held) && !libraryGrid?.contains(held)) return () => {};
    const el = libraryGrid?.contains(held) ? held : libraryGrid?.firstElementChild;
    const at = () => el ? el.offsetTop : sc?.scrollHeight;
    const was = at(), top = sc?.scrollTop;   // before: with cards gone above, the browser cuts an offset the shorter page no longer has (§289)
    return () => {
      if (!sc || (el && !el.isConnected)) return;
      const by = at() - was;
      sc.scrollTop = top + by;
      savedScroll += by;                          // under a title page: Back goes to where the card is now (§289)
      if (info) info.scrollTop = sc.scrollTop;     // no scroll of the reader's: the box stays
    };
  }

  // A held ▲ waits on the top loaded row while the page above is on its way (§260), as a held ▼ does on the last one: it ran
  // on into the chips. Not once that page failed — the chips must stay in reach.
  function waitAbove(grid) {
    const hold = (e) => {
      if (e.key !== 'ArrowUp' || !isFetchingPrev || e.target.offsetTop > grid.firstElementChild.offsetTop) return;
      e.preventDefault(); e.stopPropagation();   // neither spatialnav nor the browser's own scroll
    };
    grid.addEventListener('keydown', hold);
    return () => grid.removeEventListener('keydown', hold);
  }
  // Load upward: fetch the block BEFORE the window and prepend it; correct the scroll by how far that moved the cards.
  async function loadPreviousLibraryItems() {
    // isLoading for the same reason as in loadMoreLibraryItems: no paging onto a list that is
    // currently being replaced. Nor onto one that did not come (§260): other letters' cards stood with its message.
    if (isLoading || loadFailed || isFetchingPrev || firstLoadedIndex <= 0 || !currentLibraryId) return;
    isFetchingPrev = true;
    const myToken = loadToken;   // belongs to the CURRENT list — don't prepend anymore after a reload
    const newStart = Math.max(0, firstLoadedIndex - PREV_LIMIT);
    const count    = firstLoadedIndex - newStart;
    const url = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${currentLibraryId}&Fields=${LIST_FIELDS}${LIST_IMAGES}&SortBy=${currentSort.by}&SortOrder=${currentSort.order}&Limit=${count}&StartIndex=${newStart}${listQuery}&EnableTotalRecordCount=false`;
    try {
      const res = await fetch(url, authOpts());
      if (res.ok && myToken === loadToken) {
        const items  = (await res.json()).Items || [];
        if (myToken !== loadToken) return;
        // Same window check as when paging downwards — this page must still join the top of the list.
        if (newStart + count !== firstLoadedIndex) return;
        const putBack = holdPlace(), at = focusedAt(), fresh = withoutKnown(items, currentItems);
        const below   = at >= 0 && currentItems.length - at > CUT_FROM ? at + KEEP : Infinity;
        if (below < Infinity) dlog('[Library] let go below', { cut: currentItems.length - below, start: newStart });
        currentItems     = [...fresh, ...currentItems.slice(0, below)];
        if (lastFocusedIdx >= 0) lastFocusedIdx += fresh.length;
        markContentChange();
        firstLoadedIndex = newStart;
        await tick();
        putBack();
      }
    } catch { } finally { if (myToken === loadToken) isFetchingPrev = false; }
  }

  // One draw at a time, and its title opens only while the library is still on screen (§244): a held OK repeats the
  // click, and an answer that came after a title page was up — the library stays mounted, hidden, beneath it — opened
  // the title FROM that page, which became its own origin: Back did nothing any more.
  let drawing = false;
  async function playRandomItem(e) {
    if (!currentLibraryId || drawing) return;
    drawing = true;
    const libId = currentLibraryId, from = document.activeElement, btn = e?.currentTarget;
    try {
      const res = await fetch(
        `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${currentLibraryId}` +
        `&SortBy=Random&Limit=1&Recursive=true&IncludeItemTypes=Movie,Series&EnableTotalRecordCount=false`,
        authOpts()
      );
      if (res.ok) {
        const data = await res.json();
        // Still this library (the draw is a request away)? Then back from the title comes back to
        // the "Surprise me" button — it used to restore whatever card had been opened LAST, or nothing.
        if (data.Items?.length && currentLibraryId === libId && isShown(btn)) { rememberSpot(null, from); onOpenDetails?.(data.Items[0]); }
      }
    } catch { } finally { drawing = false; }
  }

  // Posters near the screen and nearest first, at most what the browser sends at once (§182): with loading="lazy" a
  // held ▼ queued every poster it passed, and the ones on screen came last.
  const posters = posterQueue(() => libraryScrollContainer, () => libraryGrid);
  $effect(() => () => posters.destroy());

  // ── Infinite-scroll attachments ─────────────────────────────
  function infiniteScroll(node) {
    const obs = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) { diagCount('library observer fired (next page)'); loadMoreLibraryItems(); } },
      { root: libraryScrollContainer ?? null, rootMargin: `${MORE_AHEAD}px` }
    );
    obs.observe(node);
    return () => obs.disconnect();
  }
  function infiniteScrollUp(node) {
    const obs = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) { diagCount('library observer fired (previous page)'); loadPreviousLibraryItems(); } },
      { root: libraryScrollContainer ?? null, rootMargin: `${PREV_AHEAD}px` }
    );
    obs.observe(node);
    return () => obs.disconnect();
  }

  // Keep the A-Z display in sync while scrolling (the topmost visible card determines the active letter).
  let scrollTimer;
  function handleLibraryScroll() {
    posters.schedule();
    // Fallback for older Chromium (webOS 25 / Chromium 120): an IntersectionObserver inside an
    // inner scroll container can fail to fire there, so also trigger loading straight from the
    // scroll position. Both load functions guard against concurrent calls, so this never double-loads.
    // Only a shown box, and only a REAL scroll (the wheel): the one a focus move or a reading step caused left the
    // offset where the box was measured.
    if (info && (libraryScrollContainer?.scrollTop ?? 0) !== info.scrollTop) hideInfo();
    const sc = libraryScrollContainer;
    if (sc) {
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - MORE_AHEAD) { diagCount('library paging by scroll position (fallback)'); loadMoreLibraryItems(); }
      if (firstLoadedIndex > 0 && sc.scrollTop <= PREV_AHEAD) loadPreviousLibraryItems();
    }
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      if (!libraryGrid || !currentItems.length) return;
      // Which card is the topmost visible one? Binary search, not a scan from the first child:
      // grid children follow document order, so their bottom edges only ever increase. Deep in a
      // large library the old loop measured every card ABOVE the viewport before reaching the
      // first visible one — hundreds of rect reads on every scroll settle — and then spread the
      // whole HTMLCollection into an array just to look the index back up. Now it is ~log2(n)
      // reads and the index falls out of the search.
      const kids = libraryGrid.children;
      let lo = 0, hi = kids.length - 1, idx = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (kids[mid].getBoundingClientRect().bottom > 150) { idx = mid; hi = mid - 1; }
        else lo = mid + 1;
      }
      const item = idx >= 0 ? visibleLibraryItems[idx] : null;
      if (item) {
        // ?? '' rather than a bare [0]: this runs on every scroll settle, and a title without a
        // usable name would throw inside the timeout on each one.
        // SortName (requested in Fields — the server leaves it out otherwise): the letter queries go
        // by it, so "The Matrix" lives under M, and the bar has to agree.
        const char = ((item.SortName || item.Name || '')[0] ?? '').toUpperCase();
        activeLetter = /[A-Z]/.test(char) ? char : '#';
      }
    }, 150);
  }

  // ── Open details: remember scroll/focus, then to App ───────
  let savedScroll  = 0;
  let lastFocusedId = null;
  let lastFocusedIdx = -1;
  let lastFocusedEl = null;   // a control rather than a card ("Surprise me") — restoreView's last resort
  function openDetails(item) {
    rememberSpot(item);
    onOpenDetails?.(item);
  }
  function openCardMenu(e) {
    const id = e.target.getAttribute('data-item-id');
    const item = visibleLibraryItems.find(x => x.Id === id);
    if (item) onContextMenu?.(item);
  }
  // Where Back from Details returns to. Every way into Details from this view has to set it — the
  // grid card here, "Surprise me", and App's context menu "Details" (exported) — or restoreView() lands
  // on the card of an EARLIER visit, possibly at that position in another library, or on nothing.
  export function rememberSpot(item, el = null) {
    savedScroll   = libraryScrollContainer?.scrollTop || 0;
    lastFocusedId = item?.Id ?? null;
    lastFocusedEl = el;
    // The POSITION in the rendered grid as well, because the card may not be there on the way back:
    // App removes an item that no longer matches an active status filter (favourite taken off in
    // Details), and it does so while restoreView() is already suspended on its tick — so the card
    // is reliably gone by the time the id is looked up. Position is what survives that.
    lastFocusedIdx = item ? [...(libraryGrid?.querySelectorAll('[data-item-id]') || [])]
      .findIndex(c => c.getAttribute('data-item-id') === item.Id) : -1;
  }

  // ── Callable from App via bind:this ─────────────────────────
  export async function restoreView() {
    dropStrays();
    await tick();
    if (libraryScrollContainer) libraryScrollContainer.scrollTop = savedScroll;
    posters.schedule();   // shown again: no scroll event if the offset is the same
    if (lastFocusedId && libraryGrid) {
      const cards = libraryGrid.querySelectorAll('[data-item-id]');
      let btn = libraryGrid.querySelector(`[data-item-id="${lastFocusedId}"]`);
      // Gone: the card that moved up into its place, so focus stays where the offset just put the
      // view — falling back to the FIRST card would tear you out of position 200. Clamped, for an
      // item removed from the end. Landing nowhere is the one option that is not available: the
      // next key press would open the sidebar.
      if (!btn && lastFocusedIdx >= 0 && cards.length) {
        btn = cards[Math.min(lastFocusedIdx, cards.length - 1)];
        dlog('[focus] library restore · card gone, took position', lastFocusedIdx, 'of', cards.length);
      }
      if (btn) btn.focus();
    } else {
      // Neither card nor control (the SyncPlay panel a group's film started from, §260): the first card, not nothing
      (lastFocusedEl?.isConnected ? lastFocusedEl : libraryGrid?.querySelector('button'))?.focus();
    }
    focusChips();
  }
  // No card left to land on — an empty library, the last title taken out of a filtered one: the chips above the message take
  // the focus, on nothing the next key opened the sidebar (§260). Only then: the menu entry a library was opened with keeps it.
  function focusChips() {
    const at = document.activeElement;
    if (!isLoading && (!at || at === document.body || !isShown(at))) chipRow?.querySelector('[data-fav-chip]')?.focus();
  }
  export function removeItem(id) {
    const before = currentItems.length;
    currentItems = currentItems.filter(i => i.Id !== id);
    // Keep the total in sync — otherwise the infinite-scroll sentinel keeps requesting
    // the "missing" item forever (empty responses → endless load-more skeleton).
    totalLibraryItems = Math.max(0, totalLibraryItems - (before - currentItems.length));
    cacheFirstPage();
    if (!listCacheable && currentLibraryType === 'playlists') dropCachedPage();
    if (!currentItems.length) tick().then(focusChips);
  }
  // A playlist deleted, renamed or edited with another sort on screen: back to "Name" the cached page would show it as it was (§260)
  function dropCachedPage() { if (!listCacheable) delete viewCache[currentLibraryId]; }
  export function updateChildCount(id, count) {
    const gi = currentItems.find(x => x.Id === id);
    if (gi) { gi.ChildCount = count; currentItems = [...currentItems]; dropCachedPage(); }
    // Another library open by the time the server answered (§260): the playlist's tile waits in its cached page
    else for (const v of Object.values(viewCache)) for (const i of v.items) if (i.Id === id) i.ChildCount = count;
  }
  export function renamePlaylist(id, name) {
    const gi = currentItems.find(x => x.Id === id);
    if (gi) { gi.Name = name; currentItems = [...currentItems]; dropCachedPage(); }
  }
  export function matchesStatusFilters(item) {
    if (activeFilters.isFavorite  && !item.UserData?.IsFavorite) return false;
    if (activeFilters.isPlayed    && !item.UserData?.Played)     return false;
    if (activeFilters.isNotPlayed &&  item.UserData?.Played)     return false;
    return true;
  }

  // A mark made elsewhere reaches the cards here and the cached first pages (marks.js, §258). One that takes a title out of
  // the active status filter takes its card out too — on screen at once (Back twice after the player is here before the
  // server knows the film was seen to its end), put away on the way back: a mark taken back on the page leaves the card.
  // The same under a card's menu, whose mark can be taken back in it (§260): App calls dropStrays() as it closes.
  let marked = new Set();
  export function cardMarked(id) { marked.add(id); }
  const isStray = (t) => marked.has(t.Id) && !matchesStatusFilters(t);
  export function dropStrays() {
    const gone = currentItems.filter(isStray); marked = new Set();
    for (const t of gone) removeItem(t.Id);
  }
  holdsTitles(() => [currentItems, ...Object.values(viewCache).map(v => v.items)], (write, now) => {
    write();
    for (const id of now.keys()) marked.add(id);
    if (isShown(libraryGrid) && !cardMenuOpen) holdCardFocus(libraryGrid, retryBtn || sharedBtn, dropStrays);   // sharedBtn: the last film "new to both" was just seen (§260)
  });

  // ── Load on library change / reloadKey ──────────────────────
  let appliedKey = -1;
  async function focusFirstCard() {
    await tick();
    const card = libraryGrid?.querySelector('button');
    if (!card) { if (loadFailed) retryBtn?.focus(); else focusChips(); return; }
    quietCard = card;   // set before focus(): its focus handler schedules the info box at once
    card.focus();
  }
  // Has focus moved on while an opened library loaded (§260)? Into a dialog, or by the arrows to another entry of the menu
  // than the library's own. Not yet by the first key after an open from a home tile, which finds nothing focused and lands
  // on the bar's first button; nor by a pointer, which crosses other entries on its way to the cards.
  const barOf = (el) => el?.closest('[data-focus-group="sidebar"]');
  let fromMenu = false;
  function movedOn() {
    const at = document.activeElement, bar = barOf(at), own = bar?.querySelector('[data-group-current]');
    if (at?.closest('[data-focus-trap]')) return true;
    return !!own && at !== own && !focusFromPointer(at) && (fromMenu || at !== bar.querySelector('button'));
  }
  $effect(() => {
    const lib = library;
    const rk  = reloadKey;
    if (!lib) return;
    const newLib = lib.Id !== currentLibraryId;
    const newKey = rk !== appliedKey;
    const ff = focusFirstOnLoad;
    // A mark made since can put a title into a list filtered by its state, which nothing here holds: such an open asks again (§260)
    const newMarks = ff && marksAt() !== marksMade && untrack(() => activeFilters.isFavorite || !!chosenStatus);
    const cutOff = ff && untrack(() => !isLoading && firstLoadedIndex > listStart);   // an open starts at the top, and the list let go of it (§289)
    if (!newLib && !newKey && !newMarks && !cutOff && listsMade === listAddCount(currentLibraryType)) {
      // The SAME library opened again. navigateToLibrary always hands over a fresh object, so this
      // effect runs while nothing actually has to load — items, scroll offset and letter are still
      // there. There is still an explicit open to answer though, and returning early left the view
      // with no focus at all. Starting at the top is the honest answer here: this is an open, not a
      // Back — those go through restoreView() and keep their spot.
      untrack(dropStrays);
      if (ff) {
        if (libraryScrollContainer) libraryScrollContainer.scrollTop = 0;   // the first card in focus alone left half the heading out of view
        // Its list still on the way (a sort or filter chip pressed, then Back): the load itself focuses nothing (§260)
        if (untrack(() => isLoading)) { fromMenu = !!barOf(document.activeElement); focusDue = loadToken; }
        focusFirstCard();
      }
      return;
    }
    appliedKey = rk;
    if (newKey) viewCache = {};            // data changed → discard the cache, another library's pages too
    if (ff && !newLib && libraryScrollContainer) libraryScrollContainer.scrollTop = 0;   // an open starts at the heading, as another library does
    fromMenu = !!barOf(document.activeElement);
    // untrack: loading reads the filters, the sort and the letter — for the same library loaded afresh they stayed what
    // this effect follows, and the first one changed ran it again: focus went to the first card (§260)
    const loaded = untrack(() => loadLibraryItems(lib, newLib ? null : (currentLetter || null))), token = loadToken;
    loaded.then(() => {
      if (token !== loadToken || movedOn()) return;   // a library left meanwhile, or another sort pressed (§260)
      // The same library loaded afresh: only while it is on screen — the cache can be cleared from elsewhere
      if (ff && (newLib || isShown(libraryScrollContainer))) focusFirstCard();
    });
  });

  let focusDue = 0;   // the load whose end the first card is owed (above)
  $effect(() => {
    if (isLoading || !focusDue) return;
    const due = focusDue === loadToken; focusDue = 0;
    if (due && untrack(() => !movedOn() && isShown(libraryScrollContainer))) focusFirstCard();
  });

  // Another try (§172). The message and its button stay while it runs — in the grid's place there is nothing else for
  // focus to wait on, and a held OK must not land on a filter chip. A press meanwhile is ignored; the answer takes focus
  // to the first card if it still sits on the button.
  function retryLoad() {
    if (isLoading || !currentLibraryId) return;
    retryToken = loadToken + 1;
    loadLibraryItems({ Id: currentLibraryId, Name: currentLibraryName }, currentLetter || null).then(() => {
      const at = document.activeElement;
      if (!loadFailed && (at === retryBtn || !at || at === document.body)) focusFirstCard();
    });
  }

  // Shared profile gone → turn "watch together" off (the toggle hides anyway).
  $effect(() => { if (!sharedReady) sharedWatchMode = false; });
</script>

<div bind:this={rootEl} class="flex h-full w-full relative">

  <!-- Backdrop preview — from the screen's edge, under the sidebar's rail (§217) -->
  {#if previewBackdrop}
    <div class="absolute inset-y-0 right-0 -left-24 z-0 pointer-events-none">
      {#key previewBackdrop}
        <img src={previewBackdrop} alt="" class="w-full h-full object-cover object-top preview-fade" />
      {/key}
      <div class="absolute inset-0 bg-gradient-to-r from-gray-900 via-gray-900/85 to-gray-900/40"></div>
      <div class="absolute inset-0 bg-gradient-to-t from-gray-900 via-transparent to-gray-900/60"></div>
    </div>
  {/if}

  <!-- A-Z jump preview -->
  {#if jumpLetterOverlay}
    <div class="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
      <div class="bg-black/70 backdrop-blur-md rounded-3xl w-40 h-40 flex items-center justify-center jump-overlay">
        <span class="text-8xl font-bold text-white">{jumpLetterOverlay}</span>
      </div>
    </div>
  {/if}

  <div bind:this={libraryScrollContainer} onscroll={handleLibraryScroll} onfocusin={posters.schedule}
    class="flex-1 p-10 pt-16 overflow-y-auto hide-scrollbar relative z-10 [scroll-padding-top:4rem] [overflow-anchor:none]">

    <div class="flex justify-between items-center gap-6 mb-10 pr-6">
      <!-- min-w-0 + truncate on the name, shrink-0 on the count and the actions: a very long library
           name would otherwise push "Surprise me / Filter / Watch together" out of view and make them unreachable. -->
      <!-- The count without brackets, as every other heading with one writes it (§176), and not while the first page
           loads: it still held the library before's number (or 0) beside the new name until the answer came. -->
      <h1 class="text-4xl font-bold text-white min-w-0 flex items-baseline gap-3">
        <span class="truncate leading-[1.3] -my-[0.0944em]">{currentLibraryName}</span>
        {#if !loadFailed && !isLoading}<span class="text-xl text-gray-500 font-normal tabular-nums shrink-0">{totalLibraryItems}</span>{/if}
      </h1>
      <div class="flex items-center gap-3 shrink-0">
        <!-- "Surprise me", not "Shuffle": this opens ONE random title, and the sort row below has a
             "Random" ORDER — in German both read "Zufällig", side by side. -->
        <!-- Flat, without the frame and shadow they had (§219): the same grey as the chips below, the white ring on focus -->
        <button onclick={playRandomItem}
          class="flex items-center gap-3 bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 px-6 py-3 rounded-xl text-white font-bold
                 focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 4h4l12 16h4M4 20h4l3-4m4-9l2-3h3M20 4v4m0 12v-4"/>
          </svg>
          {i18n.t.surpriseMe}
        </button>
        <button onclick={openFilterMenu}
          class="flex items-center gap-3 bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 px-6 py-3 rounded-xl text-white font-bold
                 focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"/>
          </svg>
          {i18n.t.filter}
          <!-- How many filters are set — the chips below name them, but the row may scroll them out of sight -->
          {#if filterCount}<span class="min-w-7 h-7 px-2 -my-1 rounded-full bg-blue-600 text-white text-sm font-bold tabular-nums flex items-center justify-center">{filterCount}</span>{/if}
        </button>
        {#if sharedReady}
          <button bind:this={sharedBtn} onclick={toggleSharedWatch}
            class="flex items-center gap-3 px-6 py-3 rounded-xl font-bold focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105
                   {sharedWatchMode ? 'bg-blue-600 text-white' : 'bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white'}">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M17 20h5v-2a4 4 0 00-3-3.87M9 20H4v-2a4 4 0 013-3.87m6-1.13a4 4 0 10-4-4 4 4 0 004 4zm6 0a3 3 0 10-2.5-1.34M5 11a3 3 0 102.5-1.34"/>
            </svg>
            {i18n.t.watchTogether}
          </button>
        {/if}
      </div>
    </div>

    <!-- Quick-filter chips: favorites + sorting. The ONE place to sort — a "Sort" button with a dialog
         of the very same options sat above it; pressing the active chip again flips the direction,
         and its arrow shows which way (hence "Name", no longer "Name (A-Z)" under a Z→A arrow). -->
    <div bind:this={chipRow} class="flex gap-3 mb-6 px-2 py-3 overflow-x-auto hide-scrollbar">
      <button onclick={() => toggleFilter('isFavorite')} data-fav-chip
        class="shrink-0 flex items-center gap-2 px-5 py-2.5 rounded-full font-bold text-sm whitespace-nowrap
               focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105
               {activeFilters.isFavorite ? 'bg-red-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
        {i18n.t.filterFavorites}
      </button>
      <!-- The filters set in the menu, each with its ×: OK takes it out (§219). A rating or a language carries its kind's
           icon — "12" or "English" alone would not say whether it is the age, the audio or the subtitles. -->
      {#each filterChips as chip, i (chip.key)}
        <button onclick={() => dropFilterChip(chip, i)} data-filter-chip
          class="shrink-0 flex items-center gap-2 pl-4 pr-3.5 py-2.5 rounded-full font-bold text-sm whitespace-nowrap bg-blue-600 text-white
                 focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105">
          {#if chip.icon}{@render kindIcon(chip.icon, 'w-4 h-4')}{/if}
          {chip.label}
          <svg class="w-4 h-4 shrink-0 opacity-80" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      {/each}
      {#if filterChips.length}<span class="shrink-0 w-px my-1.5 mx-1 bg-gray-700" aria-hidden="true"></span>{/if}
      {#each sortOptions as opt}
        <button onclick={() => setSort(opt)}
          class="shrink-0 flex items-center gap-1.5 px-5 py-2.5 rounded-full font-bold text-sm whitespace-nowrap
                 focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105
                 {currentSort.by === opt.by ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}">
          {i18n.t[opt.key]}
          {#if currentSort.by === opt.by && opt.by !== 'Random'}
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24">
              {#if currentSort.order === 'Ascending'}
                <path stroke-linecap="round" stroke-linejoin="round" d="M5 15l7-7 7 7"/>
              {:else}
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/>
              {/if}
            </svg>
          {/if}
        </button>
      {/each}
    </div>

    {#if firstLoadedIndex > 0 && !isLoading}
      <div {@attach infiniteScrollUp} class="h-2 w-full"></div>
    {/if}

    <!-- The cards have a grid of their own, apart from the skeletons' (§253): leaving a list — another library, sort,
         filter, letter — then takes ONE element out of the page. In a grid shared with the skeletons every card was
         taken out by itself, which made leaving a library slower the deeper it had been scrolled. -->
    {#if isLoading && !loadFailed}
      <div class={GRID}>
        {#each Array(14).fill(0) as _}
          <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg animate-pulse"></div>
        {/each}
      </div>
    {:else}
    {#key listKey}
      <!-- data-focus-grid: spatialnav looks for the next card among its neighbours first (§126). The long press sits
           on the grid, and the cards' focus handlers are the bubbling events, which Svelte listens for once at the
           root (§253): one card had eleven listeners of its own, thousands of them deep in a library. -->
      <div bind:this={libraryGrid} data-focus-grid class={GRID} {@attach longPress('[data-item-id]')} onlongpress={openCardMenu} {@attach waitAbove}>
        {#each visibleLibraryItems as item (item.Id)}
          <button onclick={() => openDetails(item)} data-item-id={item.Id} data-type={item.Type}
            onfocusin={(e) => { previewItem(item); scheduleInfo(item, e.currentTarget); }} onfocusout={(e) => { cancelPreview(); hideInfo(); if (quietCard === e.currentTarget) quietCard = null; }}
            class="group isolate focus:outline-none text-left scroll-my-4">
            <!-- transition-transform (not -all): animating border-color alongside the scale would
                 invalidate paint on every interpolation step, re-rasterizing the card incl. its
                 shadow-xl per frame (B4). With transform-only the card rasterizes once and the
                 scale runs purely on the compositor; the focus border switches instantly.
                 scale-100 at rest and `isolate` on the button (CODE-HEALTH §126): a card going from NO scale to 105 %
                 changes what it is to the browser (stacking context, containing block) — that relaid out the whole
                 grid on every press — and the grid's cards shared ONE stacking context, so the paint step before
                 drawing walked all of them. Scaled from 100 % and each card its own context, a press touches two
                 cards; 1000 cards deep that was most of the frame. Both look exactly as before. -->
            <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg overflow-hidden border-4 border-transparent scale-100 group-focus:border-white group-focus:scale-105 group-focus:focus-glow transition-transform duration-200 shadow-xl relative">
              {#if item.Type === 'Playlist' && item.ChildCount === 0}
                <div class="w-full h-full flex items-center justify-center text-gray-600">
                  <svg class="w-16 h-16" fill="currentColor" viewBox="0 0 24 24"><path d="M4 6h16v2H4zm2-4h12v2H6zm-4 8h20v10a2 2 0 01-2 2H4a2 2 0 01-2-2V10z"/></svg>
                </div>
              {:else if getItemImageUrl(item)}
                <img {@attach posters.poster(getItemImageUrl(item))} {@attach blurUp(itemBlurHash(item))} alt={item.Name} class="w-full h-full object-cover" decoding="async"/>
              {/if}
              <CardStatus {item} unplayed={displaySettings.episodeCount} />
            </div>
            <div class="mt-3 flex flex-col items-start w-full overflow-hidden">
              <span class="text-sm font-bold text-gray-300 group-focus:text-white truncate block w-full">{item.Type === 'Playlist' ? listLabel(item.Name) : item.Name}</span>
              <span class="text-xs text-gray-400 group-focus:text-gray-300 block truncate w-full mt-0.5">{getItemSubtitle(item)}</span>
            </div>
          </button>
        {/each}
        <!-- Load-more skeleton: fills the freeing grid area with placeholders (same tiles as
             the initial skeleton) so that when scrolling down fast you don't get "stuck" on the last
             card until the next page is there. -->
        {#if isFetchingMore}
          {#each Array(12).fill(0) as _}
            <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg animate-pulse"></div>
          {/each}
        {/if}
      </div>
    {/key}
    {/if}

    {#if sharedWatchMode && !isLoading && currentItems.length > 0 && visibleLibraryItems.length === 0 && firstLoadedIndex + currentItems.length >= totalLibraryItems}
      <PageNote icon="syncplay" text={i18n.t.watchTogetherEmpty} class="py-24" />
    {/if}
    {#if loadFailed}
      <!-- Message and button stay while it reloads (§172), the button dimmed -->
      <PageNote text={i18n.t.loadFailed} onRetry={retryLoad} busy={isLoading} bind:retryBtn class="py-24" />
    <!-- Empty state: empty library or 0 hits due to active filters — instead of a mute empty grid. The funnel only
         when a filter emptied it; an empty library shows its own icon (sidebar, home tile). -->
    {:else if !isLoading && currentItems.length === 0 && !firstLoadedIndex}
      <PageNote icon={hasFilters ? FUNNEL_ICON : libraryIcon(library, displaySettings.navIcons)}
        text={hasFilters ? i18n.t.libraryEmptyFiltered : i18n.t.libraryEmpty} class="py-24" />
    {/if}

    {#if currentItems.length > 0 && firstLoadedIndex + currentItems.length < totalLibraryItems}
      <div {@attach infiniteScroll} class="w-full flex justify-center items-center py-12 mt-8" style="min-height:6rem">
        {#if isFetchingMore}
          <Ring class="w-10 h-10" late />
        {/if}
      </div>
    {/if}
  </div>

  <!-- Info preview (§124): the dim is ONE element over the focused poster whose spread shadow covers the rest
       (no blur, painted once); the box beside the card, OPAQUE (at 95 % the posters below showed through and it read as
       tinted glass, not a card on top), a crisp edge and a 1 px light line on top — no blur, no accent glow beside the
       focused card's. Both ignore the pointer; z-20 over the grid and the A–Z bar. -->
  {#if info}
    <div class={['absolute inset-0 z-20 overflow-hidden pointer-events-none', { 'info-fade': !info.follow }]} data-info-layer>
      <div class="absolute rounded-xl"
        style="left:{info.hole.x}px;top:{info.hole.y}px;width:{info.hole.w}px;height:{info.hole.h}px;box-shadow:0 0 0 200vmax color-mix(in oklab, var(--color-gray-950) 50%, transparent)"></div>
      <div {@attach placeInfo} class="absolute bg-gray-900 border border-white/20 rounded-2xl p-7 shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]"
        style="left:{info.x}px;top:{info.top}px;width:{info.w}px">
        <h2 class="text-3xl leading-[1.3] -my-[0.05em] font-bold text-white line-clamp-2">{info.item.Name}</h2>
        <TitleMeta item={info.item} class="flex items-center flex-wrap gap-x-[0.5em] gap-y-2 mt-3 text-lg text-gray-200" />
        {#if info.extra.Genres.length}
          <div class="mt-2 text-base text-gray-400 truncate">{info.extra.Genres.join(' · ')}</div>
        {/if}
        {#if info.extra.Overview}
          <p class="mt-4 text-lg text-gray-300 leading-relaxed line-clamp-5">{info.extra.Overview}</p>
        {/if}
      </div>
    </div>
  {/if}

  <!-- A-Z (only with name sorting) -->
  <!-- No backdrop-blur here: the bar sits on top of the scrolling grid, so the blur would be
       re-sampled on every scroll frame (expensive on the B4). The slightly denser gradient
       keeps the letters readable over bright posters instead. -->
  {#if showLetterBar}
  <div data-hbar data-hbar-trailing class="w-16 shrink-0 bg-gradient-to-l from-gray-950/90 via-gray-950/65 to-transparent flex flex-col items-center justify-between py-6 overflow-y-auto hide-scrollbar z-10">
    {#each alphabet as letter}
      <button
        onclick={() => { showJumpLetter(letter); loadLibraryItems({ Id: currentLibraryId, Name: currentLibraryName }, letter); }}
        onfocus={() => showJumpLetter(letter)}
        data-hbar-current={activeLetter === letter ? '' : null}
        class="w-10 h-10 flex items-center justify-center rounded-full text-sm font-bold drop-shadow
               focus:outline-none focus:ring-4 focus:ring-white transition-transform transform focus:scale-125
               {activeLetter === letter ? 'text-white bg-blue-600 shadow-lg scale-110' : 'text-gray-300/80 hover:text-white hover:bg-white/10'}"
      >{letter}</button>
    {/each}
  </div>
  {/if}
</div>


<!-- FILTER MENU -->
{#snippet kindIcon(kind, cls)}
  <svg class="{cls} shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d={KIND_ICONS[kind]}/>
  </svg>
{/snippet}

<!-- One option: filled grey, chosen in the accent with a tick (no frame, §219) -->
{#snippet option(on, label, onclick, cls = '')}
  <button {onclick} aria-pressed={on}
    class="flex items-center justify-center gap-2 px-5 py-2.5 rounded-full font-bold text-lg focus:outline-none focus:ring-4 focus:ring-white {cls}
           {on ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-200 hover:bg-gray-600 focus:text-white'}">
    {#if on}<svg class="w-5 h-5 -ml-1 shrink-0" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg>{/if}
    {label}
  </button>
{/snippet}

{#if showFilterMenu}
  <Dialog onBack={closeFilterMenu} onBackdrop={closeFilterMenu}>
    <!-- Laid out like Settings (§219): the kinds left — data-hbar, so ◄ from the options comes back to the shown one and
         ▲▼ stay in the column, down to Reset and Done —, the focused kind's options right. One height for every kind,
         so the panel does not jump while ▲▼ walk the list. Back and Done both close, and apply on closing. -->
    <div class="bg-gray-800 rounded-2xl w-full max-w-4xl h-[min(46rem,90vh)] flex shadow-2xl overflow-hidden">

      <!-- Only the kinds scroll (seven, each with what is chosen, outgrow the panel at 120 %); Reset and Done stay in
           sight below them. p-1/-m-1: room for the focus ring inside the scroller. -->
      <nav data-hbar class="w-80 shrink-0 p-6 flex flex-col">
        <h2 class="shrink-0 text-3xl font-bold text-white mb-4 ml-2">{i18n.t.filter}</h2>
        <div class="flex-1 min-h-0 -m-1 p-1 flex flex-col gap-1 overflow-y-auto hide-scrollbar isolate">
        {#each filterKinds as k (k.id)}
          <!-- ▲▼ show a kind's options at once; the pointer only with OK — on its way to the options it crosses other kinds -->
          <button onfocus={(e) => { if (!focusFromPointer(e.currentTarget)) filterKind = k.id; }} onclick={() => filterKind = k.id} data-kind={k.id}
            data-hbar-current={shownKind === k.id ? '' : null} {@attach focusKindOnOpen}
            class="relative flex items-center gap-4 px-4 py-2.5 rounded-xl text-left hover:bg-gray-700 focus:bg-gray-700
                   focus:outline-none focus:ring-4 focus:ring-white {shownKind === k.id ? 'text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
            {#if shownKind === k.id}<span class="absolute left-1 top-1/2 -translate-y-1/2 h-7 w-1 rounded-full bg-blue-500" aria-hidden="true"></span>{/if}
            {@render kindIcon(k.id, 'w-6 h-6')}
            <span class="min-w-0 flex flex-col">
              <span class="font-bold text-lg">{k.label}</span>
              {#if k.summary.length}<span class="text-sm text-gray-400 truncate">{k.summary.join(', ')}</span>{/if}
            </span>
          </button>
        {/each}
        </div>
        <div class="shrink-0 pt-5 flex flex-col gap-2">
          {#if hasFilters}
            <button onclick={resetFilters}
              class="py-3 rounded-xl text-lg font-bold text-gray-400 hover:text-white hover:bg-gray-700 focus:text-white focus:bg-gray-700
                     focus:outline-none focus:ring-4 focus:ring-white">
              {i18n.t.filterReset}
            </button>
          {/if}
          <button onclick={closeFilterMenu} bind:this={filterDoneBtn}
            class="py-3 rounded-xl text-lg font-bold bg-blue-600 text-white focus:outline-none focus:ring-4 focus:ring-white">
            {i18n.t.filterClose}
          </button>
        </div>
      </nav>

      <!-- data-enter-top: ► from a kind lands on the first option, not on one at its height -->
      <div data-enter-top bind:this={optionsPane} class="flex-1 min-w-0 overflow-y-auto hide-scrollbar isolate p-8 pl-4">
        <h3 class="h-9 mb-4 flex items-center text-lg font-bold text-gray-400 uppercase tracking-wider">
          {filterKinds.find(k => k.id === shownKind)?.label}
        </h3>
        {#if shownKind === 'status'}
          <div class="flex flex-wrap gap-3">
            {#each [['isFavorite', i18n.t.filterFavorites], ['isNotPlayed', i18n.t.filterUnplayed], ['isPlayed', i18n.t.filterPlayed]] as [key, label]}
              {@render option(activeFilters[key], label, () => toggleFilter(key))}
            {/each}
          </div>
        {:else if shownKind === 'rating'}
          <!-- the ages in one row, the letter codes in the next; one width, so each row reads as a scale -->
          <div class="flex flex-col gap-3">
            {#each ratingRows as row}
              <div class="flex flex-wrap gap-3">
                {#each row as group (group.key)}
                  {@render option(ratingSelected(group), group.label, () => toggleRating(group), 'min-w-[5.5rem] tabular-nums')}
                {/each}
              </div>
            {/each}
          </div>
        {:else if shownKind === 'decade'}
          <div class="flex flex-wrap gap-3">
            {#each decadeList as d (d)}
              {@render option(selectedDecades.includes(d), decadeLabel(d), () => toggleDecade(d), 'tabular-nums')}
            {/each}
          </div>
        {:else if shownKind === 'quality'}
          <div class="flex flex-wrap gap-3">
            {#each QUALITIES as q}
              {@render option(selectedQuality === q, QUALITY_LABEL[q], () => setQuality(q), 'min-w-[5.5rem]')}
            {/each}
          </div>
        {:else if shownKind === 'series'}
          <div class="flex flex-wrap gap-3">
            {#each SERIES_STATUSES as st}
              {@render option(selectedSeriesStatus.includes(st), seriesStatusLabel(st), () => toggleSeriesStatus(st))}
            {/each}
          </div>
        {:else if shownKind === 'audio' || shownKind === 'subtitle'}
          {const kind = $derived(shownKind)}
          <div class="flex flex-wrap gap-3">
            {#each kind === 'audio' ? audioLangGroups : subtitleLangGroups as group (group.label)}
              {@render option(langSelected(kind === 'audio' ? selectedAudioLangs : selectedSubtitleLangs, group), group.label, () => toggleLanguage(kind, group))}
            {/each}
          </div>
        {:else if shownKind === 'genres'}
          <div class="flex flex-wrap gap-3">
            {#each availableGenres as genre (genre)}
              {@render option(selectedGenres.includes(genre.Name), genre.Name, () => toggleGenre(genre.Name))}
            {/each}
          </div>
        {/if}
      </div>

    </div>
  </Dialog>
{/if}

<style>
  /* Lost during the extraction from App.svelte (the classes stayed in the markup, the
     rules didn't) — reconstructed here. Component-specific, so local instead of app.css. */
  /* Backdrop preview: fade in gently instead of switching hard ({#key} remounts the <img>) */
  .preview-fade { animation: previewFadeIn 0.5s ease-out; }
  @keyframes previewFadeIn { from { opacity: 0; } to { opacity: 1; } }

  /* Info preview: fades in (opacity only — the compositor's job); leaves at once, no fade out */
  .info-fade { animation: infoFade 0.25s ease-out; }
  @keyframes infoFade { from { opacity: 0; } to { opacity: 1; } }

  /* A-Z jump overlay: a brief pop (scale + fade in) */
  .jump-overlay { animation: jumpPop 0.18s ease-out; }
  @keyframes jumpPop { from { opacity: 0; transform: scale(0.85); } to { opacity: 1; transform: scale(1); } }
</style>
