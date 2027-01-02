<script>
  import { i18n } from '../i18n.svelte.js';
  import { storeLocal, listAddCount, minutesLeft, backdropPreview, backdropUrl, logoUrl, longPress, authHeaders, blurUp, itemBlurHash, uiFade, lateFade, getItemSubtitle, isShownLibrary, getItemImageUrl, libraryIcon, orderHomeRows, HOME_ROWS, isNewEpisode, dlog } from '../utils.js';
  import CardStatus from './CardStatus.svelte';
  import TitleMeta from './TitleMeta.svelte';
  import PageNote from './PageNote.svelte';
  import { focusFromPointer } from '../spatialnav.js';
  import { session } from '../session.svelte.js';
  import { watchlist, refreshWatchlist } from '../watchlist.svelte.js';
  import { holdsTitles } from '../marks.js';
  import { filmsForParts } from '../parts.js';
  import { onMount, onDestroy, untrack, tick } from 'svelte';

  let {
    selectedUser,
    apiCache,
    reduceAnimations = false,   // only the loading skeleton's pulse — the banner rotates either way (CODE-HEALTH §61)
    showHero         = true,    // show the hero banner (setting)
    paused           = false,   // App's screensaver or PIN lock is up: the banner holds (§190) — it rotated and loaded pictures unseen
    dashboardBackdrop = true,   // backdrop of the focused title behind the dashboard (opt-out)
    showLibraries    = true,    // show the "My Libraries" row
    showHistory      = true,    // show the "Recently Watched" row
    showNextUp       = true,    // show the "Up Next" row
    nextUpRewatch    = false,   // …with the next episode of a finished series being watched again (§206)
    playDirect       = true,    // OK on a card of Continue watching / Next up plays it (§237); off: the title page
    showWatchlist    = true,    // show the watchlist row (unwatched titles only)
    showRecommendations = true, // show the "Because you watched …" row
    recommendationRows   = 1,   // 1 or 2 recommendation rows
    showLatest       = true,    // "Recently Added" (movies + series)
    showCollections  = true,    // "Collections" (BoxSets)
    homeOrder        = [],      // the profile's row order (Settings → Content → Home screen, CODE-HEALTH §103)
    sharedSuggestions = [],     // "For you both" — titles that match the shared preference
    showSharedSuggestions = false, // show the row (only when a shared profile is set up)
    sharedSuggestionsReady = true, // App has computed the row for the current members (its scan is slow)
    resumeStale = 0,            // App: played or marked (un)watched since Resume/NextUp were asked → fetch them fresh
    onResumeRefreshed,          // (upTo) => void — the rows know everything up to that count: App sets it back
    onLibrariesLoaded, onOpenCollection, onOpenContext, onOpenDetails, onOpenLibrary,   // callback props
    onPlay,                     // (item, el) => void — the banner's Play: App plays it straight away
    onWarmPlayer,               // () => void — a direct-start card took focus: App may fetch the Player chunk ahead
    navIcons = {},              // the profile's sidebar icon picks — a library tile without a picture shows the same
    onRetry,                    // () => void — the note's Retry: App builds the home screen anew, as its boundary's does (§173)
    shown            = true,    // false: hidden under another view — App keeps the home screen mounted (§227)
    keptTop          = null,    // () => number — main's offset as the home screen was left (App's pre-effect)
    onStale,                    // () => void — shown again on an outdated cache: App builds the home screen anew
  } = $props();

  let isLoading        = $state(false);
  // Libraries and Continue watching did not come (§173) — an error answer, the 30 s bound, a proxy's page. What goes out
  // beside them still comes (the banner, the recommendations, the watchlist), so a note with Retry stands where the rows
  // begin: the first thing focus finds below the banner. Before, the missing rows were simply not there, unexplained.
  // Retry builds the page anew (App), as the view's boundary does.
  let loadFailed       = $state(false);
  let libraries        = $state([]);
  // Report to App as soon as the libraries are there (cache hit or fetch) — feeds the
  // sidebar/navigation reactively without App having to fetch separately (prevents a race).
  $effect(() => { if (libraries.length) onLibrariesLoaded?.(libraries); });
  let continueWatching = $state([]);
  let nextUp           = $state([]);
  let latestMovies     = $state([]);
  let latestSeries     = $state([]);
  let recentlyWatched  = $state([]);
  // Watchlist row: watched titles are hidden here but stay in the playlist until removed
  // manually. Series are stored as ONE representative episode (see watchlist.svelte.js)
  // and are displayed as the series itself (poster + name, opens the series details).
  let watchlistDisplay = $derived.by(() => {
    const seen = new Set(); const out = [];
    for (const it of (watchlist.items || [])) {
      if (it.UserData?.Played) continue;
      if (it.Type === 'Episode' && it.SeriesId) {
        if (seen.has(it.SeriesId)) continue;
        seen.add(it.SeriesId);
        out.push({ Id: it.SeriesId, Type: 'Series', Name: it.SeriesName || it.Name,
          // Same as in dedupeHistory: carry the episode's inherited series backdrop along
          // so the focus backdrop preview works for series entries too.
          ParentBackdropItemId: it.ParentBackdropItemId ?? it.SeriesId,
          ParentBackdropImageTags: it.ParentBackdropImageTags,
          _imgUrl: `${session.serverUrl}/Items/${it.SeriesId}/Images/Primary?fillHeight=400&fillWidth=266&quality=80&format=webp${it.SeriesPrimaryImageTag ? `&tag=${it.SeriesPrimaryImageTag}` : ''}` });
      } else {
        if (seen.has(it.Id)) continue;
        seen.add(it.Id);
        out.push(it);
      }
    }
    return out.slice(0, ROW_LIMIT);   // uniform row length, like the other dashboard rows
  });
  let recommendations  = $state([]);   // [{ seedTitle, items }] — "Because you watched X"
  let collections      = $state([]);   // BoxSets ("Collections")

  // Derive "Continue Watching" reactively: an item marked/reset as watched in place
  // (the ContextMenu mutates item.UserData directly) disappears from the row immediately — without a reload.
  // By the position alone, which every such mark sets to 0: a title seen past its end and stopped further back is
  // "watched" WITH a position, and the server lists it here (§260).
  let resumeRow = $derived(continueWatching.filter(i => (i.UserData?.PlaybackPositionTicks || 0) > 0));

  // Rows in the profile's order. Keyed {#each} below: a new order MOVES the rows, nothing reloads.
  let homeRows = $derived(orderHomeRows(homeOrder));

  // "Recently watched" leaves out what the rows above already show (CODE-HEALTH §102): a series being
  // watched sits in Up next or Continue watching and used to be repeated here as the series. What stays
  // is what was finished — the way Netflix's "watch it again" works. Only against rows that are shown:
  // with Up next switched off, its series stay here. Reactive, so it follows refreshResume() too.
  let historyRow = $derived.by(() => {
    const above = new Set();
    for (const i of [...resumeRow, ...(showNextUp ? nextUp : [])]) { above.add(i.Id); if (i.SeriesId) above.add(i.SeriesId); }
    return recentlyWatched.filter(i => !above.has(i.Id)).slice(0, ROW_LIMIT);
  });

  // ── Built top-down (CODE-HEALTH §106) ──
  // Every row loads on its own. In the default order the slow ones sit below the first screen, but with
  // the profile's own order (§103) a late row could land ABOVE the tile focus was on: Up next on top
  // pushed the focused library tile off the screen, and with Recently watched on top the arriving Up next
  // took the focused series out of it (§102) — focus fell to the page. So a row shows only once every
  // row above it has its answer; a row switched off counts as answered. Recently watched also waits for
  // Up next, wherever it sits — before, it showed those series for a moment and took them out again.
  // HOLD_MAX ends the wait (inside App's 3 s start-focus window): a request that hangs must not hide
  // the rest of the page.
  const HOLD_MAX = 2500;
  // A row that comes after the first frame fades in (§213); from the cache the whole page stands at once
  const rowIn = lateFade();
  let answered = $state({});   // row → its request is through, with data or without
  let holdOver = $state(false);
  let holdTimer;
  function answer(...rows) {
    for (const r of rows) { answered[r] = true; if (myCache) myCache.answered[r] = true; }
  }
  function rowReady(row) {
    switch (row) {
      case 'nextUp':            return !showNextUp || !!answered.nextUp;
      case 'watchlist':         return !showWatchlist || watchlist.loaded;
      case 'history':           return !showHistory || (!!answered.history && (!showNextUp || !!answered.nextUp));
      case 'sharedSuggestions': return !showSharedSuggestions || sharedSuggestionsReady;
      case 'recommendations':   return !showRecommendations || !!answered.recommendations;
      case 'latest':            return !showLatest || !!answered.latest;
      case 'collections':       return !showCollections || !!answered.collections;
      default:                  return !!answered[row];   // libraries, resume: the first response round
    }
  }
  let shownRows = $derived.by(() => {
    if (holdOver) return homeRows;
    const n = homeRows.findIndex(r => !rowReady(r));
    return n < 0 ? homeRows : homeRows.slice(0, n);
  });
  let holding = $derived(shownRows.length < homeRows.length);
  // Past the cap a late row lands above what is on screen again, as before — the log says which one.
  function endHold() {
    if (holding) dlog('[dashboard] rows held', HOLD_MAX, 'ms — still waiting for', homeRows.filter(r => !rowReady(r)).join(', '));
    holdOver = true;
  }
  // One cap per visit, from the first moment anything is held: the fresh load, a return before that load
  // was through, or "For you both" recomputed for new members on a visit served from the cache.
  $effect(() => { if (holding && !holdOver && !holdTimer) holdTimer = setTimeout(endHold, HOLD_MAX); });

  // HERO BANNER: rotating featured item
  let heroItems  = $state([]);
  let heroIndex  = $state(0);
  let prevHeroIndex = $state(-1);   // the previous image stays as a base during the switch (crossfade instead of dip-to-black)
  let heroTimer;
  let heroBuilt  = false;   // per load: true once the hero is built (prevents reshuffling on the second latest fetch)
  let heroForYouPending = false;   // true while the "For You" fetch runs → the new-additions fallback waits until it has decided
  let heroLoading = $state(false);   // true while the featured data is still loading → reserve the space (no shifting up)
  let heroCurrent = $derived(heroItems[heroIndex] || null);

  const skeletons = Array(6).fill(0);

  // The loads below run on after this instance is gone (Back into a library before the hero chain is
  // through, a profile switch). `alive` stops them arming a hero timer nothing would clear, and
  // `myCache` — the cache object THIS instance fills — keeps their late results out of whatever
  // apiCache.dashboard holds by then: after a profile switch that is the NEXT profile's cache.
  let alive = true;
  let myCache = null;
  onMount(() => { loadDashboardData(); });
  // Continue watching and Up next follow whatever was played or marked since they were asked (§140): on a visit
  // from the cache, and while the home screen is up — the card menu on a series whose episode sits in Continue
  // watching. Not during a fresh load, which asks them anyway (and clears the flag as it starts).
  // Only while shown (§227): hidden, the home screen waits for its next visit, as it did when every visit built it anew.
  let rowsShown = $state(false);
  $effect(() => { if (resumeStale && rowsShown && shown) untrack(() => { if (!outdated()) refreshResume(); }); });
  onDestroy(() => { alive = false; clearInterval(heroTimer); backdrop.stop(); clearTimeout(holdTimer); });

  // ── Kept under the other views (§227) ──
  // App keeps the home screen mounted while another view is up, hidden, so Back finds it standing
  // instead of building it again (§226: the slowest step left in the app's own navigation). Hidden is
  // not off: the banner stops turning (armHero) and holds nothing busy (aria-busy — App's focus waits and lookahead()
  // read it document-wide). Shown again, the page goes back to where it was left — main scrolls the home screen, and
  // every other view fills main to its own height, which takes the offset away — and what a visit did at mount happens
  // here: the watchlist synced, the rows held for "one cap per visit", Continue watching asked again when something was
  // played or marked meanwhile (the effect above), and a cache App dropped (an hour in the background), a failed load
  // or a cache without a row switched on since (cacheCovers) builds the page anew.
  // What a fresh visit would not take: App dropped the cache, this page's load failed, or a row switched on was not asked
  const outdated = () => !isLoading && (apiCache.dashboard !== myCache || !cacheCovers(myCache?.asked));
  let onScreen = false;   // shown before — main's kept offset belongs to this page (a page built while hidden starts at the top)
  $effect(() => {
    const on = shown;
    untrack(() => {
      armHero();
      if (!on) { askMissed(); return; }
      const again = onScreen;
      onScreen = true;
      // …or a collection made here is not in its row yet (§260) — asked on a visit only: on screen the page stays as it is
      if (again && (outdated() || (showCollections && myCache && myCache.made !== listAddCount('boxsets')))) { onStale?.(); return; }
      if (again && scroller && keptTop) scroller.scrollTop = keptTop();
      handoff?.();
      // Focus left without a focusout (an element hidden while focused is not always blurred) — ask the page itself
      heroHasFocus = !!document.activeElement?.closest?.('[data-hero]');
      if (!again) return;
      holdOver = false; clearTimeout(holdTimer); holdTimer = 0;   // a cap of its own, should a row be held again
      refreshWatchlist(selectedUser?.Id);
    });
  });

  // ── Backdrop preview (like in the Library; backdropPreview, utils.js): 700 ms after focusing a card, fade in its
  //    backdrop behind the dashboard; remove it again on leaving. Opt-out via dashboardBackdrop. ──
  let previewBackdrop = $state("");
  const backdrop = backdropPreview(url => { previewBackdrop = url; });
  function previewItem(item) { if (dashboardBackdrop && item) backdrop.show(item); }

  // ── The banner: whole or not at all (CODE-HEALTH §49) ──
  // The banner and the focused card's backdrop never share the screen. Two states only:
  //  • top  — the banner fully visible (focus in it, or in a row that fits below it whole): it
  //           rotates, no backdrop;
  //  • rows — the banner fully scrolled away: the focused card's backdrop fades in.
  // spatialnav scrolls "nearest", so one step from the libraries into Continue watching moved the
  // page by half a banner — the banner's lower half on top, the card's backdrop already half faded
  // in below it: two pictures with a hard edge between. After every focus change the position is
  // settled into one of the two states; a microtask, so it runs after spatialnav's scrollIntoView
  // (still inside its key handler) and before the frame is drawn — no visible double step.
  let bgOpacity = $state(1);
  let heroFull = true;       // plain: read by the rotation timer — the banner only turns while whole
  let handoff = null;        // the attachment's update(), for the effect below
  let scroller = null;       // App's main area, which scrolls the dashboard — the visit puts its offset back (§227)
  function heroHandoff(node) {
    let sc = node.parentElement;   // the App's main area scrolls the dashboard
    while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    if (!sc) return;
    scroller = sc;
    // The banner's bottom edge in the scroller's content coordinates; 0 = no banner on screen.
    // Read from the DOM, not from props: the attachment must not track a rune (CLAUDE.md).
    const heroBottom = () => {
      const h = node.querySelector('[data-hero]');
      return h ? h.getBoundingClientRect().bottom - sc.getBoundingClientRect().top + sc.scrollTop : 0;
    };
    let raf = 0;
    const update = () => {
      raf = 0;
      const hb = heroBottom();
      heroFull = sc.scrollTop <= 2;
      bgOpacity = !hb || sc.scrollTop >= hb - 2 ? 1 : 0;   // no banner → nothing to share the screen with
    };
    const settle = () => {
      const el = document.activeElement, hb = heroBottom();
      if (!hb || !el || !node.contains(el)) return;
      // Focus the pointer brought: the page must not move under it (§70) — it settles on the next key.
      if (focusFromPointer(el)) return;
      const top = sc.getBoundingClientRect().top;
      // fits below the whole banner? (24 px: the focused card's zoom and glow)
      if (el.getBoundingClientRect().bottom - top + sc.scrollTop + 24 <= sc.clientHeight) {
        if (sc.scrollTop) sc.scrollTop = 0;
      } else if (sc.scrollTop < hb) sc.scrollTop = hb;
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    const onFocusIn = () => queueMicrotask(settle);
    sc.addEventListener('scroll', onScroll, { passive: true });
    node.addEventListener('focusin', onFocusIn);
    handoff = update;
    update();
    return () => {
      sc.removeEventListener('scroll', onScroll); node.removeEventListener('focusin', onFocusIn);
      if (raf) cancelAnimationFrame(raf);
      handoff = null; scroller = null;
    };
  }
  // The banner appears (data loaded) or goes (setting) without a scroll — recompute.
  const heroShown = $derived(showHero && !!heroCurrent);
  $effect(() => { heroShown; handoff?.(); });

  // Focus leaves a card: the backdrop clears after a moment — unless another card takes focus at once (no flicker).
  // Focus going to the banner, the library tiles or the navigation lets it clear.
  const cancelPreview = () => backdrop.hide();

  // Preloads the image of the next hero item → seamless switch without popping in.
  function preloadHero(index) {
    const next = heroItems[index];
    if (!next) return;
    const url = getHeroBackdrop(next);
    if (url) { const img = new Image(); img.src = url; }
  }

  // Exclude titles already in "Continue Watching" (no duplication); series also via SeriesId.
  function heroInProgressSet() {
    const inProgress = new Set();
    continueWatching.forEach(i => { inProgress.add(i.Id); if (i.SeriesId) inProgress.add(i.SeriesId); });
    return inProgress;
  }

  // Back from a title opened in the hero should find that title in the hero again; the rotation
  // otherwise starts over at the first slide (heroIndex 0) and the slide that was opened is gone.
  function openFromHero() {
    if (myCache) myCache.heroIndex = heroIndex;
    onOpenDetails?.(heroCurrent);
  }
  // The banner's Play really plays — it used to open the details page under a "Play" label. A series
  // starts its next episode (App: playFromCard).
  function playFromHero(e) {
    if (myCache) myCache.heroIndex = heroIndex;
    onPlay?.(heroCurrent, e.currentTarget);
  }
  // The banner holds still while you stand on its buttons: it moved on every 8 s, so OK could land on
  // the next title while you were still reading the previous one.
  let heroHasFocus = false;

  // Start the rotation for the already-set heroItems (shared by "For You" and the fallback).
  function startHeroRotation() {
    // Switched off, the banner does not rotate unseen: every turn asked for the next 1920 backdrop (§186).
    if (!alive || !showHero) return;
    heroIndex = (myCache?.heroIndex ?? 0) % Math.max(heroItems.length, 1);
    if (myCache) myCache.heroIndex = 0;   // once — a later visit starts at the beginning again
    prevHeroIndex = -1;
    heroBuilt = true;
    heroLoading = false;   // hero is ready → skeleton gone
    if (myCache) myCache.heroItems = heroItems;   // cache-proof: switching dashboards doesn't reload
    // Rotates with "Reduce animations" too, as a plain cut: what costs is the crossfade, and that
    // setting zeroes it with every other transition; the swap alone is one paint per 8 s (§61).
    rotating = heroItems.length > 1;
    if (rotating) {
      // The next slide's picture once the one on screen is in (§186): asked together, the two 1920 backdrops shared the
      // line, and the banner's first picture came later. Same URL as the banner's <img>: one request, not two.
      const first = getHeroBackdrop(heroItems[heroIndex]);
      if (first) { const img = new Image(); img.onload = img.onerror = () => { if (alive) preloadHero((heroIndex + 1) % heroItems.length); }; img.src = first; }
      else preloadHero((heroIndex + 1) % heroItems.length);
    }
    armHero();
  }
  // The turn every 8 s — only while the home screen is on screen with its banner (§227): hidden under another view it
  // turned unseen and asked for the next 1920 backdrop each time. Shown again it starts a full 8 s, as a visit did.
  let rotating = false;   // this load's banner has more than one title
  function armHero() {
    clearInterval(heroTimer);
    heroTimer = 0;
    if (!rotating || !alive || !shown || !showHero) return;
    heroTimer = setInterval(() => {
      if (heroHasFocus || !heroFull || paused || document.hidden) return;   // held while you are on it, while it is not whole, while covered or behind another app (§276)
      prevHeroIndex = heroIndex;
      heroIndex = (heroIndex + 1) % heroItems.length;
      preloadHero((heroIndex + 1) % heroItems.length);
    }, 8000);
  }

  // Take the "For You" pool (rating-sorted) into the hero. Shuffle slightly among the
  // top-rated so quality stays on top, but not always the same 5 in the same order.
  // false = pool too thin → the caller uses the new-additions fallback.
  function applyHeroPool(pool) {
    if (heroBuilt) return true;
    const inProgress = heroInProgressSet();
    const filtered = (pool || []).filter(i => i.BackdropImageTags?.length > 0 && !inProgress.has(i.Id));
    if (filtered.length < HERO_MIN) return false;
    heroItems = filtered.slice(0, 12).sort(() => Math.random() - 0.5).slice(0, 5);
    startHeroRotation();
    return true;
  }

  // New-additions fallback: newest movies/series with a backdrop, random. Kicks in when "For You"
  // had no/too thin a signal (new profile, empty genres) or the fetch failed.
  function buildHero() {
    if (heroBuilt || heroForYouPending || !showHero) return;   // already built OR "For You" is still deciding OR off
    const inProgress = heroInProgressSet();
    const pool = [...latestMovies, ...latestSeries]
      .filter(i => i.BackdropImageTags?.length > 0 && !inProgress.has(i.Id));
    if (pool.length === 0) return;   // no usable items yet → the next call tries again
    heroItems = pool.sort(() => Math.random() - 0.5).slice(0, 5);
    startHeroRotation();
  }

  // Only the first picture of each type is ever shown, so every list asks for that one alone (ImageTypeLimit=1) —
  // a title with a dozen backdrops brought every tag and BlurHash along (CODE-HEALTH §126/§128). /Items/{id}/Similar
  // has no such parameter in 12.2. Fields carries ItemFields only: everything else (BackdropImageTags, SeriesName,
  // ProductionYear, UserData …) comes anyway, and the server drops an unknown name without a word (§129).
  // Only the banner's titles show their plot (§260), name their genres (§139) and a series its seasons (§141, ChildCount —
  // the library asks it for every page as well): its pool, and the two "recently added" rows it falls back to
  const HERO_FIELDS = "Overview,Genres,ChildCount";
  const ROW_LIMIT = 12;   // uniform row length: rows are teasers, the catalog is the library
  const HERO_MIN = 3;     // use the "For You" pool only from this many usable titles on, otherwise new-additions fallback
                          // (exceptions deliberate: hero = 5-item rotation, collections = curated, their own cap)

  // DateCreated: the row's "New" label (isNewEpisode, §237) — an ItemField, and only this row reads it
  const askNextUp = (uId, opts) => fetch(`${session.serverUrl}/Shows/NextUp?UserId=${uId}&Limit=${ROW_LIMIT}&Fields=DateCreated` +
    `&EnableImageTypes=Primary,Backdrop,Thumb&ImageTypeLimit=1&EnableTotalRecordCount=false${nextUpRewatch ? '&enableRewatching=true' : ''}`, opts);

  // Clean NextUp of titles already in "Continue Watching" (by episode or series ID), and to one entry per series: with
  // enableRewatching the server may send two, even the same one twice, and keeps a watched special for ever
  // (jellyfin#18509, #18510). What is still unwatched comes first — it is where the series goes on.
  function filterNextUp(raw) {
    const inProgress = heroInProgressSet();
    const entryOf = (id) => raw.find(i => i.SeriesId === id && !i.UserData?.Played) || raw.find(i => i.SeriesId === id && i.ParentIndexNumber !== 0);
    return raw.filter(i => !inProgress.has(i.Id) && !inProgress.has(i.SeriesId) && i === entryOf(i.SeriesId));
  }

  // The fresh answer can take the focused card away: the title Back returned to was finished or marked watched, and
  // the card restore had found it in the cache rows a moment before (§140). Focus then goes to the same series' card in
  // that row — its next episode, which Up next may have put first — else to the card now at its place there, else to the
  // next card down the page, not to nothing. A card that is still there but was MOVED (the title just watched comes first
  // in Continue watching) lost focus with the move and gets it back (§260).
  function holdFocus() {
    const was = document.activeElement, page = was?.closest?.('.home-rows');
    if (!page || !was.dataset.itemId) return () => {};
    const cards = [...page.querySelectorAll('[data-item-id]')], at = cards.indexOf(was);
    const row = was.parentElement, i = [...row.children].indexOf(was);
    const episodes = () => [...continueWatching, ...nextUp], show = episodes().find(t => t.Id === was.dataset.itemId)?.SeriesId;
    return () => {
      if (document.activeElement && document.activeElement !== document.body) return;
      if (was.isConnected) { was.focus(); return; }
      const left = row.isConnected ? [...row.children] : [];
      const own = show ? episodes().filter(t => t.SeriesId === show).map(t => t.Id) : [];
      const next = left.find(c => own.includes(c.dataset.itemId)) ?? left[Math.min(i, left.length - 1)]
        ?? [...cards.slice(at + 1), ...cards.slice(0, at).reverse()].find(c => c.isConnected);
      next?.focus();
      dlog('[focus] refreshed row took the focused card →', next?.dataset.itemId ?? 'none left');
    };
  }

  // A mark made anywhere reaches every card here, on screen or not (marks.js, §258). Which titles the rows hold stays
  // refreshResume()'s; only the watchlist's and Continue watching's leave out what was watched, and may take the focused card.
  holdsTitles(() => [continueWatching, nextUp, latestMovies, latestSeries, recentlyWatched, collections, heroItems,
                     sharedSuggestions, watchlist.items, ...recommendations.map(r => r.items)],
    (write) => { const refocus = holdFocus(); write(); tick().then(refocus); });
  // The watchlist's row follows its mirror, which is written elsewhere — asked again on every visit, it can lose the card Back
  // has just landed on. A pre-effect runs before the row does, so the card is still there to ask (§260).
  $effect.pre(() => { watchlistDisplay; untrack(() => { const refocus = holdFocus(); tick().then(refocus); }); });

  // A row's request and what it brings. One that failed left its row away for as long as the app ran, without a word: that row
  // alone is asked for again, as the home screen is left (§260) — not at the next visit, where a row coming in above pushed
  // the card Back had just landed on off the screen.
  let missed = {};   // row → asks again
  function fill(row, ask, take, first = ask()) {
    return first.then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }).then(take)
      .catch(err => { console.warn('dashboard row', row, err?.message); missed[row] = () => fill(row, ask, take); });
  }
  function askMissed() {
    const again = Object.values(missed);
    missed = {};
    for (const ask of again) ask();
  }

  // History: recently watched movies/episodes. Fetch more (40), since series are then
  // collapsed to one entry each (buffer for a good mix).
  const askHistory = (uId, opts) => fetch(`${session.serverUrl}/Items?UserId=${uId}&SortBy=DatePlayed&SortOrder=Descending&Filters=IsPlayed` +
    `&IncludeItemTypes=Movie,Episode&Recursive=true&Limit=40&ImageTypeLimit=1&EnableTotalRecordCount=false`, opts);
  async function takeHistory(d, uId, opts, cache, ask = 0) {
    if (!alive) return;   // signed out meanwhile: the next request would take this server's token to the next one (§260)
    // Twice the row: historyRow drops what Up next/Continue watching show, and the row should stay full.
    // Still capped BEFORE the enrichment, which looks the series up in one request.
    let items = dedupeHistory(d.Items || []).slice(0, ROW_LIMIT * 2);
    // Show series with a real year range like in the library ("2016 – 2019" / "2024 – today"):
    // load the real series info (year/status/EndDate) once for all series entries.
    const seriesIds = items.filter(i => i.Type === 'Series').map(i => i.Id);
    if (seriesIds.length) {
      try {
        const r2 = await fetch(`${session.serverUrl}/Items?UserId=${uId}&Ids=${seriesIds.join(',')}&EnableImages=false&EnableTotalRecordCount=false`, opts);
        // Enrichment only — on an error response keep the items we already have rather than
        // letting res.json() throw and lose the whole row.
        const info = r2.ok ? new Map(((await r2.json()).Items || []).map(s => [s.Id, s])) : new Map();
        items = items.map(i => {
          const s = i.Type === 'Series' ? info.get(i.Id) : null;
          // Take the REAL series' UserData along: the pseudo-entries from dedupeHistory have
          // none — without it the watched tick stays blind for fully watched series.
          return s ? { ...i, ProductionYear: s.ProductionYear, Status: s.Status, EndDate: s.EndDate, UserData: s.UserData } : i;
        });
      } catch { /* enrichment optional — if it fails, only the title remains */ }
    }
    if (ask < shows.history) return;   // a later refresh was quicker
    shows.history = ask;
    const refocus = holdFocus();
    recentlyWatched = items;
    cache.recentlyWatched = recentlyWatched;
    tick().then(refocus);
  }

  // After playback or a watched mark: fetch ONLY the rows it changes — Resume, NextUp and the history (§207: a film just
  // seen was missing there until the next start) — and merge them into the cache. The instant display from the cache
  // stays. No full reload, the hero stays put (no reshuffle).
  // Asked again for everything that comes while an answer is out — a second mark, the player's report after two quick Backs —
  // and only the refresh asked last writes: an older one tells the state from before (§260).
  let resumeAsk = 0;
  const shows = { nextUp: 0, history: 0 };   // which refresh a row shows — 0: the load's own answer, dropped when it comes later
  async function refreshResume() {
    const cache = myCache, ask = ++resumeAsk, upTo = resumeStale;
    delete missed.nextUp; delete missed.history;   // asked here
    try {
      const uId  = selectedUser.Id;
      const opts = { headers: authHeaders() };
      const [rRes, rNext] = await Promise.all([
        fetch(`${session.serverUrl}/UserItems/Resume?UserId=${uId}&MediaTypes=Video&Limit=${ROW_LIMIT}&EnableImageTypes=Primary,Backdrop,Thumb&ImageTypeLimit=1&EnableTotalRecordCount=false`, opts),
        showNextUp ? askNextUp(uId, opts) : noRow(),
      ]);
      // An error answer must not empty the rows — it parsed as "no items" and went into the cache.
      if (!rRes.ok || !rNext.ok) { console.warn('dashboard refresh: HTTP', rRes.status, rNext.status); return; }
      const resume = await filmsForParts((await rRes.json()).Items || [], uId);
      const dNext  = await rNext.json();
      if (!alive || ask !== resumeAsk) return;
      const refocus = holdFocus();
      continueWatching = resume;
      nextUp = filterNextUp(dNext.Items || []);
      shows.nextUp = ask;
      if (cache) {
        cache.continueWatching = continueWatching; cache.nextUp = nextUp;
        // A row switched off was not asked with them: switched on again it loads afresh (cacheCovers, §260), not as it was before
        if (!showNextUp) cache.asked.nextUp = false;
        if (!showHistory) cache.asked.history = false;
      }
      onResumeRefreshed?.(upTo);
      tick().then(refocus);
      if (showHistory && cache) await fill('history', () => askHistory(uId, opts), d => ask === resumeAsk && takeHistory(d, uId, opts, cache, ask));
    } catch { /* the count stays → the next dashboard visit tries again */ }
  }

  const askCollections = (uId, opts) => fetch(`${session.serverUrl}/Items?UserId=${uId}&IncludeItemTypes=BoxSet&Recursive=true&SortBy=SortName&Fields=ChildCount&ImageTypeLimit=1&Limit=50&EnableTotalRecordCount=false`, opts);
  function takeCollections(d, cache) {
    // ChildCount only comes when asked for (Fields above) — without it this filter saw undefined
    // and let a collection through that is empty for this profile (e.g. by its age limit).
    collections = (d.Items || []).filter(c => c.ChildCount !== 0);
    cache.collections = collections;
  }

  // A playlist or collection was made, renamed or deleted in the app, and its library may have come or gone with it: App
  // hands the new list on — "My media" kept the old one until the next start. In place, nothing is built anew (§260).
  export async function takeLibraries(libs, made) {
    const cache = myCache;
    if (!cache || isLoading || outdated()) return;   // loads afresh, now or at its next visit
    libraries = libs.filter(isShownLibrary);
    cache.libraries = libraries;
    if (made !== 'collection' || !showCollections) return;
    // The row has it from here on: the next visit need not build the page anew for it — unless this one fails
    const was = cache.made, now = cache.made = listAddCount('boxsets');
    try {
      const res = await askCollections(selectedUser.Id, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      if (alive && cache.made === now) takeCollections(d, cache);   // else one made since is asked for already
    } catch { if (cache.made === now) cache.made = was; }   // the row stays as it was
  }

  // Recently watched films and series, newest first, WITH genres — one query for two readers: the For-You hero counts
  // the genres of all 25, the recommendations take the first two as seeds. It used to go out twice, as Limit=25 and
  // Limit=4, same filter, same order (CODE-HEALTH §129). null = the server answered with an error.
  function loadRecentlyPlayed(uId, opts) {
    return fetch(
      `${session.serverUrl}/Items?UserId=${uId}&SortBy=DatePlayed&SortOrder=Descending&Filters=IsPlayed` +
      `&IncludeItemTypes=Movie,Series&Recursive=true&Limit=25&Fields=Genres&EnableImages=false&EnableTotalRecordCount=false`, opts
    ).then(res => {
      if (!res.ok) { console.warn('recently played: HTTP', res.status); return null; }
      return res.json().then(d => d.Items || []);
    });
  }

  // Recommendations: seeds from recently watched items, then /Items/{id}/Similar.
  // Best practice: shown right in the dashboard, no separate tab.
  async function loadRecommendations(uId, opts, cache, pPlayed, n) {
    try {
      const seeds = await pPlayed;   // the hook: recently played movies/series
      if (!alive) return;   // as in takeHistory()
      if (!seeds) throw new Error('no seeds');

      // As many lookups as rows are shown (§186). Both used to go out for the one row of the default setting, so that
      // switching to two showed at once — one of the server's slower requests on every start, for a row nobody saw;
      // switching now loads the home screen afresh (cacheCovers). Two rows: both in parallel, they are independent.
      // One row: the second seed only as a stand-in when the first brings too few titles (rare, one round trip more).
      let failed = false;
      const similar = (seed) =>
        fetch(`${session.serverUrl}/Items/${seed.Id}/Similar?userId=${uId}&limit=${ROW_LIMIT}`, opts)
          .then(r => { if (!r.ok) failed = true; return r.json(); }).then(d => d.Items || []).catch(() => { failed = true; return []; });
      const rows = [];
      // seedId is the row's key: two recently watched titles can share a name (a remake, a film and
      // a series called "Fargo"), and a duplicate key makes Svelte abort the whole render.
      const add = (seed, items) => { if (items.length >= 4) rows.push({ seedId: seed.Id, seedTitle: seed.Name, items }); };
      const picked = seeds.slice(0, 2);
      if (n >= 2) { const results = await Promise.all(picked.map(similar)); picked.forEach((seed, i) => add(seed, results[i])); }
      else for (const seed of picked) { add(seed, await similar(seed)); if (rows.length || !alive) break; }
      if (failed && !rows.length) throw new Error('no similar titles');
      recommendations = rows;
      cache.recommendations = rows;
    } catch {   // recommendations are optional — asked again as in fill()
      missed.recommendations = () => loadRecommendations(uId, opts, cache, loadRecentlyPlayed(uId, opts), n);
    }
  }

  // "For You" hero: derives the most frequent genres from recently watched and pulls
  // UNWATCHED, well-rated titles with a backdrop from them — instead of "newest additions, random".
  // Returns the candidate pool (rating-sorted). Empty = no signal / error → the caller
  // falls back to the previous new-additions logic so the hero never looks empty.
  //
  // Two round trips by nature (taste seeds, then the pool), and the seeds are the slower of the two — so the pool
  // goes out at once with the genres the LAST load found, kept per profile, and this load's seeds only update them
  // for the next one (CODE-HEALTH §130). Taste moves slowly: the top four genres of the last 25 titles rarely change
  // with one more film. No genres kept yet (first start, new profile) or their pool too thin: the old chain.
  async function loadHeroForYou(uId, opts, pPlayed) {
    const t0 = performance.now();
    try {
      const known = knownHeroGenres(uId);
      const pKnown = known.length ? loadHeroPool(uId, opts, known) : null;
      // Taste signal: recently watched movies/series with their genres (loadRecentlyPlayed).
      const pTaste = pPlayed.then(seeds => seeds ? topGenresOf(seeds) : null);
      pTaste.then(g => { if (g) keepHeroGenres(uId, g); }).catch(() => {});
      if (pKnown) {
        const pool = await pKnown;
        dlog('[dashboard] hero pool (kept genres)', pool.length, 'in', Math.round(performance.now() - t0), 'ms');
        if (pool.length >= HERO_MIN) return pool;
      }
      const fresh = await pTaste;
      if (!alive || !fresh?.length) return [];   // no signal (new profile) or no answer → fallback at the caller
      if (pKnown && fresh.join('|') === known.join('|')) return [];   // that pool was just asked for: too thin
      const pool = await loadHeroPool(uId, opts, fresh);
      dlog('[dashboard] hero pool (seeds first)', pool.length, 'in', Math.round(performance.now() - t0), 'ms');
      return pool;
    } catch {
      return [];   // error → new-additions fallback at the caller
    }
  }

  // Count genres weighted — recently watched (higher up in the DatePlayed list) counts a bit more. Top four.
  function topGenresOf(seeds) {
    const counts = new Map();
    seeds.forEach((it, idx) => {
      const weight = 1 + (seeds.length - idx) / seeds.length;
      (it.Genres || []).forEach(g => counts.set(g, (counts.get(g) || 0) + weight));
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([g]) => g);
  }

  // "For You" pool: unwatched, well-rated titles from these genres, with a backdrop. Genres= is pipe-separated (OR).
  function loadHeroPool(uId, opts, genres) {
    return fetch(
      `${session.serverUrl}/Items?UserId=${uId}&IncludeItemTypes=Movie,Series&Recursive=true` +
      `&Filters=IsUnplayed&Genres=${genres.map(encodeURIComponent).join('|')}&SortBy=CommunityRating&SortOrder=Descending` +
      `&Limit=40&Fields=${HERO_FIELDS}&EnableImageTypes=Backdrop,Primary,Logo&ImageTypeLimit=1&EnableTotalRecordCount=false`, opts
    ).then(res => {
      if (!res.ok) { console.warn('hero pool: HTTP', res.status); return []; }
      return res.json().then(d => (d.Items || []).filter(i => i.BackdropImageTags?.length > 0));
    }).catch(() => []);
  }

  // The hero's genres per profile, device-local like the search history (removed with the server's profiles, App).
  const heroGenresKey = (uId) => `ocenfin:herogenres:${uId}`;
  function knownHeroGenres(uId) {
    try {
      const g = JSON.parse(localStorage.getItem(heroGenresKey(uId)) || 'null');
      return Array.isArray(g) && g.every(x => typeof x === 'string') ? g.slice(0, 4) : [];
    } catch { return []; }
  }
  function keepHeroGenres(uId, genres) {
    // history emptied: no taste to start from next time; storage full — the next load takes the old chain
    storeLocal(heroGenresKey(uId), genres.length ? JSON.stringify(genres) : null);
  }

  // What a load asks for, by the settings (§186): a row switched off asks nothing — its request used to go out anyway.
  // What rows share stays: the played list feeds the banner AND the recommendations, "recently added" its rows AND the
  // banner's fallback. Recommendations: one lookup per shown row. Kept with the cache, so a visit after a row was switched
  // on (in Settings, with the home screen hidden) loads afresh (outdated()) instead of showing that row empty.
  function askedRows() {
    return { nextUp: showNextUp && (nextUpRewatch ? 'rewatch' : 'new'), latest: showLatest || showHero, history: showHistory, collections: showCollections,
             hero: showHero, recs: showRecommendations ? (recommendationRows >= 2 ? 2 : 1) : 0 };
  }
  // A row switched off answers as an empty list without asking: the code that reads the answers stays one path.
  const noRow = () => Promise.resolve({ ok: true, json: () => ({}) });
  function cacheCovers(a) {
    const w = askedRows();
    return !!a && (!w.nextUp || a.nextUp === w.nextUp) && (!w.latest || a.latest) && (!w.history || a.history)
      && (!w.collections || a.collections) && (!w.hero || a.hero) && a.recs >= w.recs;
  }

  async function loadDashboardData() {
    // Fire-and-forget re-sync: picks up Played changes made outside the watchlist flows
    // (e.g. marked as watched via the context menu) so the row hides them reliably.
    refreshWatchlist(selectedUser?.Id);
    heroBuilt = false;   // rebuild per load
    // Cache hit: load from cache immediately, no network
    if (apiCache.dashboard && cacheCovers(apiCache.dashboard.asked)) {
      const cache = myCache = apiCache.dashboard;
      const rowsFromCache = () => {
        ({ libraries, continueWatching, nextUp, latestMovies, latestSeries, recentlyWatched, recommendations } = cache);
        recentlyWatched = recentlyWatched || [];
        recommendations = recommendations || [];
        collections     = cache.collections || [];
      };
      // Take the previously built "For You" selection directly (instant, no network); only if
      // none is cached, build the new-additions fallback.
      const heroFromCache = () => {
        if (cache.heroItems?.length) { heroItems = cache.heroItems; startHeroRotation(); }
        else buildHero();
      };
      rowsFromCache();
      heroFromCache();
      // Back before the load behind this cache had finished: its later rows land in the cache, not
      // here — Up next, the recent rows and the hero stayed missing until the next remount. Take
      // them over once that load is through; a hero already rotating is left alone. Until then the
      // rows that load has not answered yet hold back the ones below them, as on a fresh load.
      if (cache.loading) {
        Object.assign(answered, cache.answered);
        cache.loading.then(() => {
          if (!alive || apiCache.dashboard !== cache) return;
          rowsFromCache();
          answer(...HOME_ROWS);
          if (!heroItems.length) heroFromCache();
        });
      } else answer(...HOME_ROWS);
      rowsShown = true;   // → refreshResume() when stale, in the background — the UI is already up from the cache
      return;
    }

    isLoading   = true;
    heroLoading = true;   // reserve the hero space from the first paint until the featured data is there
    onResumeRefreshed?.(resumeStale);   // Resume and Up next go out below, after whatever made them stale
    let resumeKnown;   // opened once continueWatching holds this load's answer — or none is coming (every exit below)
    const pResumeKnown = new Promise(r => { resumeKnown = r; });
    try {
      const uId   = selectedUser.Id;
      const opts  = { headers: authHeaders() };

      // Dispatch order is deliberate. Views + Resume go on the wire first — they release the UI and
      // keep their priority on an HTTP/1.1 connection pool. Directly after them, still BEFORE the
      // await they used to sit behind, the hero chain: it depends on nothing but uId and the
      // headers, yet is the longest serial path on screen — loadHeroForYou is two round trips by
      // construction (taste seeds, then the genre pool), so every round trip it queues behind is
      // one more skeleton second before the banner appears. Until the chain decides, buildHero stays blocked (heroForYouPending) — same trade as
      // before: a bit more skeleton time for the better hero, reserved space prevents shift-up.
      const pViews        = fetch(`${session.serverUrl}/UserViews?UserId=${uId}`, opts);
      // MediaTypes=Video, in refreshResume() too: without it the server returns every type in
      // progress — an audiobook or an e-book read in another Jellyfin app landed in Continue
      // watching with a play button that did nothing (§66). Jellyfin's own row asks the same; Video
      // and not Movie,Episode, so a half-watched extra still comes back.
      const pResume       = fetch(`${session.serverUrl}/UserItems/Resume?UserId=${uId}&MediaTypes=Video&Limit=${ROW_LIMIT}&EnableImageTypes=Primary,Backdrop,Thumb&ImageTypeLimit=1&EnableTotalRecordCount=false`, opts);
      const asked = askedRows();   // rows switched off ask nothing (§186)
      const none = noRow();
      heroForYouPending = asked.hero;
      // The hero leaves out what Continue watching shows, so it is built only once that row is known. With the pool
      // now often back first (kept genres) it would have taken a half-watched title along; before, the seeds' round
      // trip merely happened to outlast Resume. Costs nothing on screen: the banner shows with the rows anyway.
      const pPlayed     = asked.hero || asked.recs ? loadRecentlyPlayed(uId, opts) : Promise.resolve(null);   // shared by the hero and the recommendations
      const pHeroForYou = !asked.hero ? Promise.resolve() : loadHeroForYou(uId, opts, pPlayed)
        .then(pool => pResumeKnown.then(() => pool))
        .then(pool => { heroForYouPending = false; if (!heroBuilt && !applyHeroPool(pool)) buildHero(); })
        .catch(() => { heroForYouPending = false; if (!heroBuilt) buildHero(); });
      // Derive recommendations ("Because you watched X") from recently watched — independent of
      // Views/Resume, so it also goes out before the await.
      const cache = myCache = { libraries: [], continueWatching: [], nextUp: [], latestMovies: [], latestSeries: [], recentlyWatched: [], recommendations: [], collections: [], heroItems: [], answered: {}, asked, made: listAddCount('boxsets') };
      const pRecs = (asked.recs ? loadRecommendations(uId, opts, cache, pPlayed, asked.recs) : Promise.resolve()).then(() => answer('recommendations'));
      const pNextUp       = asked.nextUp ? askNextUp(uId, opts) : none;
      // Both "recently added" rows ask by DateCreated rather than through /Items/Latest. Measured
      // against a real library, that endpoint answers in 504 ms for Movie but 9951 ms for Series —
      // same endpoint, same fields — and neither dropping the fields nor GroupItems=false changes it
      // (9635 ms, 9132 ms), so the cost is in how the server resolves that type. The plain sort
      // returned the same twelve titles in 197 ms. Series was the one that hurt; movies follow the
      // same shape so both rows mean the same thing and are built the same way.
      //
      // The meanings are not identical for series: this lists series whose own entry is new, while
      // Latest also surfaces a long-running one that just gained an episode. "Recently added" is
      // what the rows are called, and new episodes are what Up next and Continue watching cover.
      // For a movie the two coincide anyway — it has no episodes to gain.
      //
      // Deliberately NO played filter. "Recently added" is a statement about the library, not about
      // what is left to watch — hiding what you have seen would misreport what actually arrived.
      // Rows about what to watch next exist separately: Continue watching and Up next.
      const latestQuery = (type) =>
        `${session.serverUrl}/Items?UserId=${uId}&IncludeItemTypes=${type}&Recursive=true` +
        `&SortBy=DateCreated&SortOrder=Descending&Limit=${ROW_LIMIT}&Fields=${HERO_FIELDS}&ImageTypeLimit=1&EnableTotalRecordCount=false`;
      const pLatestMovies = asked.latest ? fetch(latestQuery('Movie'), opts) : none;
      const pLatestSeries = asked.latest ? fetch(latestQuery('Series'), opts) : none;
      const pHistory      = asked.history ? askHistory(uId, opts) : none;
      // Collections (BoxSets)
      const pCollections  = asked.collections ? askCollections(uId, opts) : none;

      // Priority: Views + Resume → release the UI immediately
      const [resViews, resResume] = await Promise.all([pViews, pResume]);
      // An answer, but an error: the server IS reachable, so no "server unreachable" banner (a 401
      // made json() throw into the catch below and raised exactly that), and nothing is cached — the
      // next visit loads again. A revoked token is App's to handle (session.authLost).
      if (!resViews.ok || !resResume.ok) {
        console.warn('dashboard: HTTP', resViews.status, resResume.status);
        loadFailed = true;
        isLoading = false; heroLoading = false; resumeKnown();
        answer(...HOME_ROWS);   // nothing else is coming — no placeholder rows
        return;
      }
      // The same libraries as the sidebar (isShownLibrary: films, series, collections, playlists, mixed).
      libraries        = ((await resViews.json()).Items || []).filter(isShownLibrary);
      continueWatching = await filmsForParts((await resResume.json()).Items || [], uId);
      resumeKnown();
      answer('libraries', 'resume');
      loadFailed       = false;
      isLoading        = false;
      session.connectionLost = false;   // server reachable

      // Fill the cache early → sidebar navigation works immediately. Only while this instance is
      // still the dashboard on screen — after a profile switch the cache belongs to the next one.
      cache.libraries = libraries; cache.continueWatching = continueWatching;
      if (alive) apiCache.dashboard = cache;
      rowsShown = true;

      // Load collections independently
      const pCols = fill('collections', () => askCollections(uId, opts), d => takeCollections(d, cache), pCollections).then(() => answer('collections'));


      const pHist = fill('history', () => askHistory(uId, opts), d => takeHistory(d, uId, opts, cache), pHistory).then(() => answer('history'));

      // Update secondary sections independently — the fastest comes first; each has its own
      // .catch (fill) so a single error doesn't block the rest.
      const pNext = fill('nextUp', () => askNextUp(uId, opts), d => {
        if (shows.nextUp) return;   // a mark's refresh was quicker than this answer from before it (§260)
        const raw = d.Items || [];
        // Exclude in-progress titles (already in "Continue Watching") — like the Jellyfin app.
        const refocus = holdFocus();   // past HOLD_MAX it can take the focused series out of "Recently watched" (§260)
        nextUp = filterNextUp(raw);
        cache.nextUp = nextUp;
        tick().then(refocus);
      }, pNextUp).then(() => answer('nextUp'));

      // Process the latest fetches INDEPENDENTLY: each row fills immediately, and the hero is
      // built as soon as the FIRST usable data is there — not only when the slower
      // of the two fetches returns (that was the actual skeleton bottleneck).
      const pmDone = fill('latestMovies', () => fetch(latestQuery('Movie'), opts), d => {
        latestMovies = d.Items || [];
        cache.latestMovies = latestMovies;
      }, pLatestMovies).then(buildHero);
      const psDone = fill('latestSeries', () => fetch(latestQuery('Series'), opts), d => {
        latestSeries = d.Items || [];
        cache.latestSeries = latestSeries;
      }, pLatestSeries).then(buildHero);
      // Safety net: end the skeleton only once Latest AND "For You" have decided
      // (otherwise the placeholder would vanish while the For-You fetch is still running → gap/jump).
      Promise.all([pmDone, psDone, pHeroForYou]).then(() => { heroLoading = false; });
      Promise.allSettled([pmDone, psDone]).then(() => answer('latest'));
      // Everything that still fills this cache — a dashboard mounted before it is done takes over.
      cache.loading = Promise.allSettled([pmDone, psDone, pHeroForYou, pNext, pHist, pRecs, pCols]).then(() => { cache.loading = null; });

    } catch (err) {
      console.error("Dashboard load failed:", err);
      if (isLoading) loadFailed = true;   // still before the rows were released: nothing is on screen
      isLoading   = false;
      heroLoading = false;
      resumeKnown();
      answer(...HOME_ROWS);
      // No banner from here (§172): the fetch wrapper raises it when the server is gone, and for a timeout only if the
      // server does not answer a quick check either (§157). A proxy's error page under 200 lands here too.
    }
  }

  // Collapse history by series: only the most recently watched episode per series
  // (the list is already sorted by date descending → the first is the newest).
  // Movies stay individual. Prevents "10× the same series" while binge-watching.
  function dedupeHistory(items) {
    const seenSeries = new Set();
    const out = [];
    for (const it of items) {
      let entry = it;
      if (it.Type === 'Episode' && it.SeriesId) {
        if (seenSeries.has(it.SeriesId)) continue;
        seenSeries.add(it.SeriesId);
        // History: show the series as ONE entry (not the individual episode). "Continue Watching"
        // already covers the specific episode; here only which series ran last matters.
        entry = {
          Id: it.SeriesId,
          Name: it.SeriesName,
          Type: 'Series',
          ImageTags: it.SeriesPrimaryImageTag ? { Primary: it.SeriesPrimaryImageTag } : undefined,
          ImageBlurHashes: it.ImageBlurHashes,
          // Carry the episode's INHERITED series backdrop along — the focus backdrop
          // preview (previewItem) builds its URL from BackdropImageTags/Parent*; without
          // these the preview silently keeps showing the previous title's backdrop.
          ParentBackdropItemId: it.ParentBackdropItemId ?? it.SeriesId,
          ParentBackdropImageTags: it.ParentBackdropImageTags,
        };
      }
      out.push(entry);
    }
    return out;
  }

  function getItemTitle(item) {
    return (item.Type === 'Episode' && item.SeriesName) ? item.SeriesName : item.Name;
  }

  // Hero backdrop in high resolution, and the logo (transparent title lettering) in place of the text title if there is
  // one — the banner's titles are films and series, so both are their own (backdropUrl / logoUrl, utils.js). The
  // backdrop is the title page's very URL (1920, quality 80, §185 — it was 85): OK on the banner finds it in the cache.
  const getHeroBackdrop = (item) => backdropUrl(item, 1920, 80);
  const getHeroLogo = (item) => logoUrl(item, 130);
  // A CSS animation starts again whenever its element is displayed again, and the home screen is hidden under every
  // other view now (§227): the banner faded in anew on each Back. Once it has run, the picture keeps no animation.
  const faded = (e) => e.currentTarget.classList.remove('hero-fade', 'preview-fade');</script>

<!-- aria-busy while rows are held back: App's start focus must not settle for the banner then (§106). Only while shown:
     App's focus waits and lookahead() read it document-wide, and a hidden home screen must not hold another view (§227). -->
<div class="relative" aria-busy={shown && (isLoading || holding)} {@attach heroHandoff}>
  <!-- Dashboard backdrop: backdrop of the focused title, pinned to the top of the viewport
       (sticky, not absolute — the dashboard scrolls in the App container). -mb-[100vh] cancels its
       own height again, so the content sits above it instead of sliding underneath. Shown only
       while the banner is fully away (heroHandoff); the fade is opacity, run by the compositor. -->
  {#if dashboardBackdrop && previewBackdrop}
    <div style="opacity:{bgOpacity}" class="sticky top-0 h-screen -ml-24 w-[calc(100%+6rem)] -mb-[100vh] z-0 pointer-events-none overflow-hidden transition-opacity duration-300">
      {#key previewBackdrop}
        <img src={previewBackdrop} alt="" class="w-full h-full object-cover object-top preview-fade" onanimationend={faded} />
      {/key}
      <div class="absolute inset-0 bg-gradient-to-r from-gray-900 via-gray-900/85 to-gray-900/40"></div>
      <div class="absolute inset-0 bg-gradient-to-t from-gray-900 via-transparent to-gray-900/60"></div>
    </div>
  {/if}
  <!-- With the banner the page is as high as the banner (48vh) and one screen, or two low rows could not scroll it away:
       it stood half cut, and the card's backdrop never showed (heroHandoff, §260). -->
  <div class={['relative z-10 px-10 pt-16 pb-20 flex flex-col gap-12', { 'min-h-[148vh]': heroShown }]}>

  <!-- Reusable card snippets (instead of 8 nearly identical blocks) -->
  <!-- Continue watching and Next up: OK plays (§237, the banner's playFromCard and its way back), the title page is in
       the card menu; switched off, OK opens the title page as before. "New" only comes with Next up's DateCreated. -->
  {#snippet landscapeCard(item)}
    {const img = $derived(getItemImageUrl(item, 'landscape', true))}
    {const rem = $derived(minutesLeft(item))}
    {const sub = $derived(getItemSubtitle(item))}
    <button onclick={(e) => playDirect ? onPlay?.(item, e.currentTarget) : onOpenDetails?.(item)} data-item-id={item.Id} data-type={item.Type}
      {@attach longPress()} onlongpress={() => onOpenContext?.(item)}
      onfocus={() => { previewItem(item); if (playDirect) onWarmPlayer?.(); }} onblur={cancelPreview}
      class="shrink-0 w-80 group isolate flex flex-col focus:outline-none text-left scroll-mt-24 scroll-mx-4">
      <div class="aspect-video w-full bg-gray-800 rounded-lg overflow-hidden
                  border-4 border-transparent group-focus:border-white scale-100 group-focus:scale-105 group-focus:focus-glow
                  transition-transform duration-200 shadow-xl relative">
        {#if img}
          <img src={img} {@attach blurUp(itemBlurHash(item, 'Backdrop'))} alt={item.Name}
            class="w-full h-full object-cover" loading="lazy" />
        {/if}
        {#if isNewEpisode(item)}
          <div class="absolute top-2 left-2 bg-blue-600 text-white text-xs font-bold px-2 py-1 rounded-md shadow-md">{i18n.t.newEpisode}</div>
        {/if}
        <CardStatus {item} remaining={rem} />
      </div>
      <div class="mt-3 flex flex-col w-full overflow-hidden">
        <span class="text-sm font-bold text-gray-200 group-focus:text-white truncate w-full">{getItemTitle(item)}</span>
        {#if sub}
          <span class="text-xs text-gray-400 group-focus:text-gray-300 truncate w-full mt-0.5">{sub}</span>
        {/if}
      </div>
    </button>
  {/snippet}

  <!-- `_imgUrl`: a watchlist episode shows its series' poster (watchlistDisplay) -->
  {#snippet portraitCard(item)}
    {const img = $derived(item._imgUrl || getItemImageUrl(item))}
    {const sub = $derived(getItemSubtitle(item))}
    <button onclick={() => onOpenDetails?.(item)} data-item-id={item.Id} data-type={item.Type} {@attach longPress()} onlongpress={() => onOpenContext?.(item)}
      onfocus={() => previewItem(item)} onblur={cancelPreview}
      class="shrink-0 w-48 group isolate flex flex-col focus:outline-none text-left scroll-mt-24 scroll-mx-4">
      <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg overflow-hidden relative
                  border-4 border-transparent group-focus:border-white scale-100 group-focus:scale-105 group-focus:focus-glow
                  transition-transform duration-200 shadow-xl">
        {#if img}
          <img src={img} {@attach blurUp(itemBlurHash(item))} alt={item.Name}
            class="w-full h-full object-cover" loading="lazy" />
        {/if}
        <CardStatus {item} />
      </div>
      <div class="mt-3 flex flex-col w-full overflow-hidden">
        <span class="text-sm font-bold text-gray-200 group-focus:text-white truncate w-full">{getItemTitle(item)}</span>
        {#if sub}
          <span class="text-xs text-gray-400 group-focus:text-gray-300 truncate w-full mt-0.5">{sub}</span>
        {/if}
      </div>
    </button>
  {/snippet}

  {#snippet collectionCard(col)}
    {const img = $derived(getItemImageUrl(col))}
    <!-- data-item-id: Back from the collection returns to this card (focusCardAgain). The row comes
         from the cache on the way back, so it is there in time. -->
    <button onclick={() => onOpenCollection?.(col)} onfocus={() => previewItem(col)} onblur={cancelPreview} data-item-id={col.Id}
      class="shrink-0 w-48 group isolate flex flex-col focus:outline-none text-left scroll-mt-24 scroll-mx-4">
      <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg overflow-hidden relative
                  border-4 border-transparent group-focus:border-white scale-100 group-focus:scale-105 group-focus:focus-glow
                  transition-transform duration-200 shadow-xl">
        {#if img}
          <img src={img} {@attach blurUp(itemBlurHash(col))} alt={col.Name}
            class="w-full h-full object-cover" loading="lazy" />
        {:else}
          <div class="w-full h-full flex items-center justify-center text-gray-600">
            <svg class="w-14 h-14" fill="currentColor" viewBox="0 0 24 24"><path d="M4 6h16v2H4zm2-4h12v2H6zm-4 8h20v10a2 2 0 01-2 2H4a2 2 0 01-2-2V10z"/></svg>
          </div>
        {/if}
      </div>
      <span class="mt-3 text-sm font-bold text-gray-200 group-focus:text-white truncate w-full">{col.Name}</span>
    </button>
  {/snippet}

  <!-- A library tile of "My media" -->
  {#snippet libraryCard(library)}
    <!-- data-item-id: Back out of a library returns to the tile it was opened from. This row
         comes out of the first response round, so it satisfies the rule that only rows which
         arrive quickly carry the attribute. -->
    <button onclick={() => onOpenLibrary?.(library)} data-item-id={library.Id}
      class="shrink-0 scroll-mt-24 scroll-mx-4 group isolate flex flex-col text-left focus:outline-none">
      <div class="w-64 h-36 bg-gray-800 rounded-xl flex items-center justify-center
                  border-4 border-transparent group-focus:border-white scale-100 group-focus:scale-105 group-focus:focus-glow group-hover:border-gray-400
                  transition-transform duration-200 shadow-lg overflow-hidden">
        {#if getItemImageUrl(library)}
          <img src={getItemImageUrl(library)} {@attach blurUp(itemBlurHash(library))} alt={library.Name}
            class="w-full h-full object-cover opacity-80 group-focus:opacity-100" loading="lazy" />
        {:else}
          <!-- No picture: the library's icon (as in the sidebar), not its name — the name is
               already written right under the tile. -->
          <svg class="w-14 h-14 text-gray-500 group-focus:text-gray-300" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d={libraryIcon(library, navIcons)}/>
          </svg>
        {/if}
      </div>
      <!-- block + w-64 (= tile width) + truncate: without a width bound a long library name
           makes the button wider than its tile, which breaks the spacing of the row. -->
      <span class="mt-3 text-lg text-gray-300 group-focus:text-white block w-64 truncate">{library.Name}</span>
    </button>
  {/snippet}

  <!-- One row of the home screen: heading + a card row, shown only when it has cards (§142: written out ten times).
       `card` is one of the card snippets above. -mx-4 px-4 on every card row of the app: the first card stands on the
       page's left edge, under its heading, and its focus ring and glow still have room inside the row's clip (§295). -->
  {#snippet shelf(heading, items, card)}
    {#if items.length > 0}
      <div {@attach rowIn}>
        <h2 class="text-2xl font-bold text-white mb-4">{heading}</h2>
        <div data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar py-4 -mx-4 px-4">
          {#each items as it (it.Id)}{@render card(it)}{/each}
        </div>
      </div>
    {/if}
  {/snippet}

  <!-- Hero skeleton: reserves the banner height + hints at the title/text/button. ONE snippet for both
       loading phases (initial skeleton AND heroLoading) so nothing shifts up from the first paint. -->
  {#snippet heroSkeleton()}
    <div class="relative -ml-34 -mr-10 -mt-16 mb-2 h-[48vh] min-h-[320px] overflow-hidden bg-gradient-to-br from-gray-800/40 via-gray-900/70 to-gray-900">
      <div class="absolute inset-0 bg-gradient-to-t from-gray-900 via-gray-900/40 to-transparent"></div>
      <div class="absolute bottom-0 left-24 p-10 pb-8 max-w-3xl flex flex-col gap-3 {reduceAnimations ? '' : 'animate-pulse'}">
        <div class="h-14 w-80 max-w-[60%] bg-white/10 rounded-lg"></div>
        <div class="h-4 w-44 bg-white/10 rounded"></div>
        <div class="h-3.5 w-full max-w-xl bg-white/10 rounded"></div>
        <div class="h-3.5 w-2/3 max-w-md bg-white/10 rounded"></div>
        <div class="h-12 w-44 bg-white/10 rounded-xl mt-2"></div>
      </div>
    </div>
  {/snippet}

  {#snippet rowSkeletons()}
    {#each [1, 2, 3] as _}
      <div>
        <div class="h-8 w-48 bg-gray-800 rounded animate-pulse mb-4"></div>
        <div class="flex gap-6 overflow-hidden">
          {#each skeletons as __}
            <div class="shrink-0 w-48 aspect-[2/3] bg-gray-800 rounded-lg animate-pulse"></div>
          {/each}
        </div>
      </div>
    {/each}
  {/snippet}

  {#if isLoading}
    <!-- Skeleton loader — mirrors the real layout: first the hero height (when active), then rows,
         so nothing jumps when loading finishes. -->
    {#if showHero}{@render heroSkeleton()}{/if}
    {@render rowSkeletons()}

  {:else}

    <!-- HERO BANNER — rotating featured item -->
    {#if showHero && heroCurrent}
      <!-- data-hero: the app's start focus (App.svelte) skips this section and takes the first
           tile below it instead, so a session opens on a library rather than on a rotating title.
           48vh (and the skeleton's) is the ceiling: the most at which the first row still fits below the whole banner
           at every UI size — Continue watching first at 120 % with 13 px to spare; any more and the start scrolls the
           banner away (heroHandoff, §146). The page's min-h-[148vh] above goes with it. -->
      <!-- -ml-34: the page's own padding AND the rail's (§217) — the picture runs to the screen's edge, under the sidebar's
           icons; the left gradient starts a little short of opaque there, so it shows through dimly, and the text keeps its
           place (left-24). -->
      <div data-hero transition:uiFade class="relative -ml-34 -mr-10 -mt-16 mb-2 h-[48vh] min-h-[320px] overflow-hidden bg-gray-900">
        <!-- Full-bleed backdrop: crossfade — the PREVIOUS image stays as a base,
             the new one fades in on top (no more dip-to-black). Blurhash → sharp. -->
        {#if prevHeroIndex >= 0 && prevHeroIndex !== heroIndex && heroItems[prevHeroIndex] && getHeroBackdrop(heroItems[prevHeroIndex])}
          <img src={getHeroBackdrop(heroItems[prevHeroIndex])} alt="" aria-hidden="true" decoding="async"
            class="absolute inset-0 w-full h-full object-cover object-[center_20%]" />
        {/if}
        {#key heroCurrent?.Id}
          {#if heroCurrent && getHeroBackdrop(heroCurrent)}
            <img src={getHeroBackdrop(heroCurrent)} {@attach blurUp(itemBlurHash(heroCurrent, 'Backdrop'))} alt={heroCurrent.Name} fetchpriority="high" loading="eager" decoding="async"
              class="absolute inset-0 w-full h-full object-cover object-[center_20%] hero-fade" onanimationend={faded} />
          {/if}
        {/key}
        <!-- Gradients: left for text legibility, bottom for a seamless transition into the rows below -->
        <div class="absolute inset-0 bg-gradient-to-r from-gray-900/85 via-gray-900/50 to-transparent"></div>
        <div class="absolute inset-0 bg-gradient-to-t from-gray-900 via-gray-900/50 to-transparent"></div>

        <!-- Content -->
        <div class="absolute bottom-0 left-24 p-10 pb-8 max-w-3xl flex flex-col gap-3">
          {#if getHeroLogo(heroCurrent)}
            <img src={getHeroLogo(heroCurrent)} alt={getItemTitle(heroCurrent)}
              class="max-h-[130px] max-w-[60%] object-contain object-left drop-shadow-lg" />
          {:else}
            <h1 class="text-5xl font-bold text-white drop-shadow-lg">{getItemTitle(heroCurrent)}</h1>
          {/if}
          <!-- The same meta line as the library's preview and the title page (TitleMeta, §141), with the genres at its
               end. It does not wrap: the genres shorten instead, so the banner keeps its height from title to title. -->
          <TitleMeta item={heroCurrent} genres={heroCurrent.Genres} class="flex items-center gap-x-[0.5em] min-w-0 text-gray-200" />
          {#if heroCurrent.Overview}
            <p class="text-gray-300 text-lg line-clamp-2 max-w-2xl drop-shadow">{heroCurrent.Overview}</p>
          {/if}
          <div class="flex items-center gap-4 mt-2" onfocusin={() => heroHasFocus = true} onfocusout={() => heroHasFocus = false}>
            <!-- data-item-id + the remembered slide (heroIndex): back from the title or the player, the
                 hero shows it again and its two buttons are the FIRST elements carrying its id, so
                 focusCardAgain lands on the one that was pressed (occurrence 0 or 1) — it used to pick
                 the same title in "Recently added", deep down the page. -->
            <button onclick={playFromHero} data-scroll-top data-item-id={heroCurrent?.Id} data-type={heroCurrent?.Type}
              class="bg-white hover:bg-gray-200 focus:bg-gray-200 text-black font-bold text-lg px-8 py-3 rounded-xl
                     focus:outline-none focus:ring-4 focus:ring-blue-500 flex items-center gap-2 shadow-lg">
              <svg class="w-6 h-6" fill="currentColor" viewBox="0 0 20 20"><path d="M4 4l12 6-12 6z"/></svg>
              {(heroCurrent?.UserData?.PlaybackPositionTicks || 0) > 0 ? i18n.t.resumePlay : i18n.t.play}
            </button>
            <button onclick={openFromHero} data-item-id={heroCurrent?.Id} data-type={heroCurrent?.Type}
              class="bg-gray-800/80 hover:bg-gray-700 focus:bg-gray-700 text-white font-bold text-lg px-7 py-3 rounded-xl
                     focus:outline-none focus:ring-4 focus:ring-white flex items-center gap-2 shadow-lg">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z"/></svg>
              {i18n.t.moreInfo}
            </button>
            <!-- Dot indicators — whenever it rotates (with reduced motion too, there it simply cuts). The current dot is
                 1rem longer, and that grows by transform alone (§224): a round end moves out, the middle stretches,
                 the dots after it move along — in every frame the shape a `width` transition drew, without its layout
                 and paint per frame. The dim is the dot's opacity (white at 40 %), so its three pieces never overlap
                 visibly; pr-4 keeps the 1rem the long dot takes. -->
            {#if heroItems.length > 1}
              <div class="flex gap-2 ml-2 pr-4">
                {#each heroItems as h, i (h.Id)}
                  <div class="relative w-2 h-2 transition-[translate,opacity] {i === heroIndex ? '' : 'opacity-40'} {i > heroIndex ? 'translate-x-4' : ''}">
                    <div class="absolute inset-0 rounded-full bg-white"></div>
                    <div class="absolute inset-y-0 left-1 w-4 bg-white origin-left transition-transform {i === heroIndex ? '' : 'scale-x-0'}"></div>
                    <div class="absolute inset-0 rounded-full bg-white transition-transform {i === heroIndex ? 'translate-x-4' : ''}"></div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      </div>
    {:else if showHero && heroLoading}
      {@render heroSkeleton()}
    {/if}

    <!-- Libraries and Continue watching did not come (loadFailed, §173): the note where the rows begin -->
    {#if loadFailed}
      <PageNote inline text={i18n.t.homeRowsFailed} onRetry={() => onRetry?.()} class="py-2" />
    {/if}

    <!-- ROWS in the profile's order, as far down as they have their answers (shownRows, §106). Each
         branch keeps its own visibility condition. `contents`: the rows stay items of the column above
         (its gap), the wrapper only scopes the placeholder rule in <style>. -->
    <div class="contents home-rows">
    {#each shownRows as row (row)}
      {#if row === 'libraries'}
        {#if showLibraries}{@render shelf(i18n.t.myMedia, libraries, libraryCard)}{/if}
      {:else if row === 'resume'}
        {@render shelf(i18n.t.continueWatchingRow, resumeRow, landscapeCard)}
      {:else if row === 'nextUp'}
        {#if showNextUp}{@render shelf(i18n.t.nextUp, nextUp, landscapeCard)}{/if}
      {:else if row === 'watchlist'}
        <!-- the user-curated "watch later" playlist (see watchlist.svelte.js) -->
        {#if showWatchlist}{@render shelf(i18n.t.watchlist, watchlistDisplay, portraitCard)}{/if}
      {:else if row === 'history'}
        <!-- episodes arrive as their series (dedupeHistory) -->
        {#if showHistory}{@render shelf(i18n.t.recentlyWatched, historyRow, portraitCard)}{/if}
      {:else if row === 'sharedSuggestions'}
        <!-- "For you both" — only with a shared profile set up -->
        {#if showSharedSuggestions}{@render shelf(i18n.t.sharedSuggestions, sharedSuggestions, portraitCard)}{/if}
      {:else if row === 'recommendations'}
        <!-- "Because you watched X" — personalized -->
        {#each (showRecommendations ? recommendations.slice(0, recommendationRows) : []) as rec (rec.seedId ?? rec.seedTitle)}
          {@render shelf(i18n.t.becauseSeen.replace('{x}', rec.seedTitle), rec.items, portraitCard)}
        {/each}
      {:else if row === 'latest'}
        {#if showLatest}
          {@render shelf(i18n.t.latestMovies, latestMovies, portraitCard)}
          {@render shelf(i18n.t.latestSeries, latestSeries, portraitCard)}
        {/if}
      {:else if row === 'collections'}
        <!-- BoxSets — browse-oriented, hence at the bottom -->
        {#if showCollections}{@render shelf(i18n.t.collections, collections, collectionCard)}{/if}
      {/if}
    {/each}
    <!-- Placeholders while rows are still held back — shown only as long as no row above them is
         on screen (style: not the first child → hidden), so the first paint's skeleton carries on
         when the row that opens the page is a slow one. -->
    {#if holding}<div class="home-skel flex flex-col gap-12">{@render rowSkeletons()}</div>{/if}
    <!-- A profile without a library the app shows (a new user, a server with music alone) had a blank page (§260). Like the
         placeholders only while no row stands above. -->
    {#if !libraries.length && !loadFailed && !heroShown && !heroLoading && homeRows.every(rowReady)}
      <div class="home-none"><PageNote icon="folder" text={i18n.t.homeNoLibraries} class="py-24" /></div>
    {/if}
    </div>

  {/if}
  </div>
</div>

<style>
  /* Placeholder rows only while no real row precedes them (comments of Svelte's blocks do not count). */
  .home-rows > .home-skel:not(:first-child), .home-rows > .home-none:not(:first-child) { display: none; }
  /* Backdrop preview: fade in gently instead of switching hard ({#key} remounts the <img>) */
  .preview-fade { animation: previewFadeIn 0.5s ease-out; }
  @keyframes previewFadeIn { from { opacity: 0; } to { opacity: 1; } }
  /* Deliberately NO scroll-snap on the rows: on D-pad devices only the focus scrolls
     (scrollIntoView) — proximity snapping pulled its position back phase-dependently
     and cut off the scaled border of the edge card (webOS/B4). */

  /* Gentle fade-in on the hero switch */
  .hero-fade { animation: heroFadeIn 1.2s ease; }
  @keyframes heroFadeIn { from { opacity: 0; } to { opacity: 1; } }
</style>
