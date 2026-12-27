<script module>
  import { pageMemory } from '../utils.js';
  // The page as it was left (§164), for the last five persons (§168: one was too few for a chain person → film →
  // person): Back from a title shows it at once and asks again behind it, where up to a dozen requests (a person with
  // many titles and episodes) stood between Back and the page. Keyed by server, profile and person. The lists are kept
  // as the page's own reactive state (§166), not the raw answer: a tick set on the title page (Details writes into the
  // card's item) or in the card menu is then already on the page Back shows, where the raw answer had the old state
  // until the refresh came.
  const kept = pageMemory(5);   // pages { key, info, items, shape, seriesOf, fav, sort, hidden }
</script>

<script>
  import { i18n, plural } from '../i18n.svelte.js';
  import { dlog, authHeaders, getItemSubtitle, episodeCode, personImageUrl, blurUp, itemBlurHash, clampWatch, makeFocusReturn, holdCardFocus, answerShape, takeMarks, orderTitles, nextSort, hint, popIcon, DIALOG } from '../utils.js';
  import { setFavorite, holdsTitles, askBehind, marksAt, markedSince, afterMarks } from '../marks.js';
  import { cardSteps } from '../cardsteps.svelte.js';
  import { session } from '../session.svelte.js';
  import PosterCard from './PosterCard.svelte';
  import TextDialog from './TextDialog.svelte';
  import ShareDialog from './ShareDialog.svelte';
  import Dialog from './Dialog.svelte';
  import PageNote from './PageNote.svelte';
  import SortChips from './SortChips.svelte';
  import { tick, untrack, onDestroy } from 'svelte';

  // focusItemId: the title to land on after the parent brought us back from a detail page. Passed
  // in rather than resolved here, because this view can be gone meanwhile (App keeps only the list view left last,
  // §256) — the memory lives in App.svelte.
  // While one is pending the Back button does NOT grab focus on mount, or it would win the race
  // against the card, which only exists once the filmography has loaded.
  let { person, selectedUser, focusItemId = null, focusScrollTop = 0,
        onBack, onOpenDetails, onContextMenu } = $props();
  let backBtn;   // bind:this → the landing when a person has no titles at all
  let scrollEl;  // own scroll container — can be gone with the view, so App remembers the offset
  let retryBtn = $state();   // inside a conditional block: the binding is written on mount AND on destroy

  let fav       = $state(false);
  let info      = $state(null);   // the person as /Items/{id} has it: photo, life data, biography
  let items     = $state([]);
  let shape     = '';             // the answers they came from, without the marks (answerShape, utils.js)
  let seriesOf  = $state({});     // guest series as the server has them, by Id (their watched state)
  holdsTitles(() => [items, Object.values(seriesOf)]);   // a mark made elsewhere (marks.js, §258)
  let isLoading = $state(false);
  let failed    = $state(false);  // the filmography did not come (§166) — "could not be loaded", not "no titles"

  // How far each list reaches (§163, §164). A series' regular cast is credited on EVERY episode (TMDb), so 200
  // episodes could all be a long-running series' own — dropped below, its tile stands there already — and older guest
  // roles fell off the end; films/series carry every role (music, writing, directing), past 100 for a film composer in
  // a big library. ONE request each with the higher limit, not pages: the page waits for all of it anyway, and pages
  // one after another cost a round trip each (450 episodes: 379 instead of 165 ms at 100 ms latency). A person with
  // fewer credits gets the very same answer as before.
  const MAIN_MAX = 500, EP_MAX = 1000;

  // Sorting (§166), the library's three that a person's titles carry (SORT_CHIPS, orderTitles — utils.js, shared with
  // the favourites since §169): the year (newest first — the server's order), the rating, the name. It belongs to the
  // page — kept with it for Back, a new person starts by year. A guest series' tile counts by its newest guest episode
  // (`_date`), which is there from the start (the series' own data comes a round trip later and would move the tile
  // under the focus).
  const BY_YEAR = { by: 'year', desc: true };
  let sort = $state(BY_YEAR);
  function setSort(opt) {
    sort = nextSort(sort, opt);
    const page = kept.get(keyOf());
    if (page) page.sort = sort;
  }
  let collator = $derived(new Intl.Collator(i18n.lang, { sensitivity: 'base', numeric: true }));
  let byName = $derived((a, b) => collator.compare(a.SortName || a.Name || '', b.SortName || b.Name || ''));
  const order = (list) => orderTitles(list, sort, byName);

  // Group the filmography by type. Episodes are COLLAPSED per series into a single
  // "Series (N episodes)" tile — so guest stars (only credited on individual episodes,
  // not on the series) finally show up, without a main-cast actor drowning the page in
  // hundreds of episode tiles. The tile leads to the guest role itself (§166, openCard).
  // SeriesId → the person's episodes of it, for every series the person is a guest in
  let guest = $derived.by(() => {
    const directIds = new Set(items.filter(i => i.Type === 'Series').map(x => x.Id));
    const map = new Map();
    for (const ep of items) {
      if (ep.Type !== 'Episode' || !ep.SeriesId) continue;
      if (directIds.has(ep.SeriesId)) continue;   // person is regular cast → series tile already shown
      const eps = map.get(ep.SeriesId);
      if (eps) eps.push(ep);
      else map.set(ep.SeriesId, [ep]);
    }
    return map;
  });
  // A guest tile's status is the guest role's (§168), not the series': it showed the tick only once the WHOLE series
  // was watched, and leads to the episode since §166. One episode → its tick and progress (its UserData, the very
  // object Details and the card menu write into); several → the tick once all of them are watched, no bar.
  let all = $derived.by(() => {
    const tiles = [...guest].map(([id, eps]) => {
      const series = seriesOf[id], one = eps.length === 1 ? eps[0] : null;
      return {
        ...(series || { Id: id, Type: 'Series', Name: eps[0].SeriesName || eps[0].Name,
            ImageTags: eps[0].SeriesPrimaryImageTag ? { Primary: eps[0].SeriesPrimaryImageTag } : undefined }),
        UserData: one ? one.UserData : { Played: !!series?.UserData?.Played || eps.every(e => e.UserData?.Played) },
        RunTimeTicks: one?.RunTimeTicks,
        _episodes: eps,
        _date: eps.reduce((d, e) => (e.PremiereDate || '') > d ? e.PremiereDate : d, ''),
      };
    });
    return [
      { label: i18n.t.movies, items: order(items.filter(i => i.Type === 'Movie')) },
      { label: i18n.t.series, items: order([...items.filter(i => i.Type === 'Series'), ...tiles]) },
    ].filter(g => g.items.length > 0);
  });

  // "Unplayed" (§168): what was watched when the chip was pressed stays away until it is pressed again — a title
  // watched meanwhile keeps its place (with its tick), so the card Back returns to is still there and nothing moves
  // under the focus. A Set of ids, null = off; kept with the page like the sort, a new person starts with it off.
  let hidden = $state(null);
  function toggleUnseen() {
    hidden = hidden ? null : new Set(all.flatMap(g => g.items).filter(i => i.UserData?.Played).map(i => i.Id));
    const page = kept.get(keyOf());
    if (page) page.hidden = hidden;
  }
  // `count` for the heading (§168): what the group shows, all of it — the grid itself goes up in steps
  let groups = $derived((hidden ? all.map(g => ({ ...g, items: g.items.filter(i => !hidden.has(i.Id)) })) : all)
    .filter(g => g.items.length).map(g => ({ ...g, count: g.items.length })));
  // Up to 500 films and the series besides — put up in steps (§165), the first screenful at once
  const steps = cardSteps();
  let ordered = $derived(groups.flatMap(g => g.items));
  let shown   = $derived(steps.slice(groups));
  // The chips go by the whole list: with "Unplayed" on and everything watched they must stay, to turn it off again
  let sortable = $derived(all.some(g => g.items.length > 1));

  // A guest series' tile leads to the guest role (§166): it used to open the series, where the episode was to be found
  // by hand, in whichever season. One episode → its page; several → a short list of them, and the series from there.
  // The way back is the tile: Details is opened with focus ON it (App remembers the card and its scroll offset from the
  // focused element), and a return naming one of its episodes lands on it (cardFor).
  let pick   = $state(null);   // the tile whose episodes are listed
  let pickEl = null;
  let pickEpisodes = $derived(pick ? [...pick._episodes].sort((a, b) =>
    (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) || (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0)) : []);
  function openCard(item) {
    const eps = item._episodes;
    if (!eps) onOpenDetails(item);
    else if (eps.length === 1) onOpenDetails(eps[0]);
    else { pickEl = document.activeElement; pick = item; }
  }
  // The card menu speaks for what the tile stands for (§168): the title itself, the ONE guest episode, or — with
  // several — the series. The server passes a series' watched mark on to all its episodes, and so does the tile's menu
  // here (to the guest episodes it shows): "mark as unwatched" left the tick of all-watched guest episodes standing.
  function menuFor(item) {
    const eps = item._episodes;
    if (!eps) return onContextMenu(item);
    if (eps.length === 1) return onContextMenu(eps[0]);
    const series = seriesOf[item.Id];
    if (!series?.UserData) return onContextMenu(item);   // the series' data still on its way: its menu, unmirrored
    // The target is the series' own (reactive) data, so Svelte takes this wrapper as state and never wraps it again
    onContextMenu({ ...series, UserData: new Proxy(series.UserData, {
      set(data, key, value) {
        data[key] = value;
        if (key === 'Played') for (const e of eps) if (e.UserData) e.UserData.Played = value;
        return true;
      },
    }) });
  }
  // Closes the list and puts focus back on the tile — after the flush that removes the list's trap, which would pull
  // focus back in (CLAUDE.md) — and only then goes on, so App takes the tile for the way back, not a button in here.
  function closePick(then) {
    const el = pickEl;
    pick = null; pickEl = null;
    tick().then(() => { el?.focus(); then?.(); });
  }
  // The card a return lands on: the title itself, or the guest tile one of whose episodes it was
  const cardFor = (id) => id ? ordered.find(i => i.Id === id) || ordered.find(i => i._episodes?.some(e => e.Id === id)) : null;

  // Born and died, from what /Items/{id} carries for a person (TMDb's data): PremiereDate is the birthday, EndDate the
  // day of death, ProductionLocations[0] the place of birth. In UTC: the dates are midnight UTC, and local time west of
  // Greenwich showed the day before (as Details' episode date). The age goes beside the birthday while alive, beside
  // the day of death after; none where it comes out impossible (a placeholder date).
  let life = $derived.by(() => {
    const day = (s) => { const d = s ? new Date(s) : null; return d && !isNaN(d) && d.getUTCFullYear() > 1800 ? d : null; };
    const born = day(info?.PremiereDate), died = day(info?.EndDate);
    const place = info?.ProductionLocations?.[0] || '';
    const date = (d) => d.toLocaleDateString(i18n.lang, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const age = (to) => {
      if (!born) return '';
      let n = to.getUTCFullYear() - born.getUTCFullYear();
      if (to.getUTCMonth() * 32 + to.getUTCDate() < born.getUTCMonth() * 32 + born.getUTCDate()) n--;
      return n >= 0 && n < 130 ? ` (${plural('ageYears', n)})` : '';
    };
    const now = new Date(), today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    const rows = [];
    if (born || place) rows.push({ label: i18n.t.personBorn,
      value: [born ? date(born) + (died ? '' : age(today)) : '', place].filter(Boolean).join(' · ') });
    if (died) rows.push({ label: i18n.t.personDied, value: date(died) + age(died) });
    return rows;
  });

  // The photo the cast card or the search showed (same address, so it comes from the cache), else the one
  // /Items/{id} names
  let photo = $derived(personImageUrl(session.serverUrl, person) || (info && personImageUrl(session.serverUrl, info)));

  // The biography stays clamped to three lines; where that cuts it, it is a button and OK shows all of it — the title
  // page's plot does the same (TextDialog, §136).
  let bioClamped = $state(false);
  let showBio    = $state(false);
  let bioBtn     = $state();
  const bioFocus = makeFocusReturn();
  $effect(() => { if (!showBio && bioFocus.pending) bioFocus.restore(); });

  // Share (§164): a QR code of the person's public page, as the title page has one — IMDb (prefered there too), else
  // TMDb, else the name to look up. Jellyfin's TMDb data brings both ids with the person.
  let showShare   = $state(false);
  let shareBtn    = $state();
  let shareTarget = $state(null);
  const shareFocus = makeFocusReturn();
  $effect(() => { if (!showShare && shareFocus.pending) shareFocus.restore(); });
  function openShare() {
    shareFocus.capture(shareBtn);
    const ids = (info || person)?.ProviderIds || {};
    shareTarget = ids.Imdb ? `https://www.imdb.com/name/${ids.Imdb}/`
      : ids.Tmdb ? `https://www.themoviedb.org/person/${ids.Tmdb}` : (person.Name || '');
    dlog('[share] person →', shareTarget);
    showShare = true;
  }

  const keyOf = () => `${session.serverUrl}|${selectedUser.Id}|${person.Id}`;

  // `standing`: Back onto the page still standing (restoreView) — nothing is put up, only the landing and the refresh
  let loads = 0;
  async function loadPerson(standing = false) {
    // Superseded — another person opened while the first is still loading, or this one asked again on Back while the
    // refresh before it is out: the slower, older answer must not win. Same guard as in Details/Library/Search.
    const me = ++loads, key = keyOf(), edits = favEdits;
    if (isLoading || failed) standing = false;
    // The page as it was left, if it is this person's: on screen and focused at once, the requests below only bring it
    // up to date — the keyed cards stay, and so does the focus.
    const page = standing ? null : kept.get(key);
    const hit = standing || !!page;
    if (!standing) {
      fav       = page ? page.fav : !!person.UserData?.IsFavorite;
      info      = page?.info ?? null;
      items     = page?.items ?? [];
      shape     = page?.shape ?? '';
      seriesOf  = page?.seriesOf ?? {};
      sort      = page?.sort ?? BY_YEAR;
      hidden    = page?.hidden ?? null;
      failed    = false;
      isLoading = !hit;
      steps.reset();
    }
    // On the way back too (§260): playback started from outside leaves a dialog open here. The focus is the card's, so
    // the button that opened it does not get it back.
    bioFocus.cancel(); shareFocus.cancel();
    showBio = false; showShare = false; pick = null; pickEl = null;
    if (hit) land();
    const auth = { headers: authHeaders() };
    const json = (r) => r.ok ? r.json() : null;
    // The person itself: /Items/{id} carries every field — the favourite status (from search and the cast, UserData is
    // often missing), the photo, the life data, the biography, the ids to share. Awaited together with the filmography,
    // so the head of the page is complete when the grids go up and nothing below moves once a card has focus.
    const personReq = fetch(`${session.serverUrl}/Items/${person.Id}?UserId=${selectedUser.Id}`, auth).then(json).catch(() => null);
    // Two lists in parallel: films/series, and the episodes (for guest roles), so a long-running series' episodes can
    // never crowd films and series out of a single limit.
    const base = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&PersonIds=${person.Id}` +
      `&Recursive=true&SortBy=PremiereDate&SortOrder=Descending&ImageTypeLimit=1&EnableTotalRecordCount=false`;
    let main = null, eps = null, p = null, answer = '';
    try {
      const text = (r) => r.ok ? r.text() : null;
      const ask = () => Promise.all([
        fetch(`${base}&IncludeItemTypes=Movie,Series&Limit=${MAIN_MAX}`, auth).then(text),
        fetch(`${base}&IncludeItemTypes=Episode&Limit=${EP_MAX}`, auth).then(text),
        personReq,
      ]);
      [main, eps, p] = (hit ? await askBehind(ask, () => alive && me === loads) : await ask()) || [];
      if (main && eps) { answer = answerShape(main + eps); main = JSON.parse(main); eps = JSON.parse(eps); }
    } catch {
      main = null;
      p = await personReq;   // no filmography — the person's own data may still have come (personReq never rejects)
    }
    if (me !== loads) return;
    // Left meanwhile (§250): the memory still takes the answer, for the next visit — the page itself is gone, so nothing
    // of it is read again (its deriveds are dead; Svelte hands back their last value) and nothing more is asked for it.
    if (p) { info = p; if (favEdits === edits) fav = !!p.UserData?.IsFavorite; }
    // Both lists or nothing: half of them would read as the whole filmography. A kept page stays as it was; a fresh one
    // says so and offers another try (§166) — it used to show the library's "no items" line.
    if (main && eps) {
      const fresh = [...(main.Items || []), ...(eps.Items || [])];
      if (!(hit && answer === shape && takeMarks(items, fresh))) {   // the same titles: their marks alone
        if (hit && alive) { holdCardFocus(scrollEl, backBtn, () => { items = fresh; }); steps.grow(() => ordered.length); }
        else items = fresh;
      }
      shape = answer;
      kept.put({ key, info, items, shape, seriesOf, fav, sort, hidden });
    } else if (!hit) failed = true;
    isLoading = false;
    if (!alive) return;
    loadGuestSeries(me, [...guest.keys()], key);
    if (!hit) land();
  }
  // Another try: focus waits on Back meanwhile — the button itself goes with the message, and focus would fall to
  // <body>, where the next key opens the sidebar
  function retry() {
    backBtn?.focus();
    loadPerson();
  }

  // Same landing as favourites and collections (cardSteps' land(), §243): the title we came back from, failing that the
  // first one, and only for a person with no titles Retry or the Back button — which holds focus while the skeletons
  // are up, since nothing else there can.
  function land() {
    const me = loads;
    steps.land(() => scrollEl, { target: cardFor(focusItemId), list: () => ordered, top: focusItemId ? focusScrollTop : null,
      still: () => me === loads, fallback: () => (retryBtn || backBtn)?.focus() });
  }

  // The guest series as the server has them (§163). Their tile is put together from episodes, which name the series
  // and its poster but not whether it is watched, so it never had the tick a series the person is regular cast of has.
  // Asked by Ids once the page is up, 100 at a time (the length of the address); the answer replaces the tile's data
  // in place — the keyed card stays, and so does the focus. A series not in the answer keeps its tile as it was.
  async function loadGuestSeries(me, ids, key) {
    if (!ids.length) return;
    const found = {}, at = marksAt();
    const asks = [];
    for (let i = 0; i < ids.length; i += 100) {
      asks.push(fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&Ids=${ids.slice(i, i + 100).join(',')}` +
        `&ImageTypeLimit=1&EnableTotalRecordCount=false`, { headers: authHeaders() })
        .then(r => r.ok ? r.json() : null)
        .then(d => { for (const s of d?.Items || []) if (s.Type === 'Series') found[s.Id] = s; })
        .catch(() => {}));
    }
    await Promise.all(asks);
    if (me !== loads || !Object.keys(found).length) return;
    if (markedSince(at)) { afterMarks(() => { if (alive) loadGuestSeries(me, ids, key); }); return; }   // from before a mark (askBehind)
    seriesOf = found;
    const page = kept.get(key);
    if (page) page.seriesOf = seriesOf;
  }

  // Set/remove the person as a favorite (optimistic; roll back on error). A press while the page loads — a kept page
  // takes presses at once — outranks the answer that load brings (asked before the press).
  let favEdits = 0;
  async function toggleFavorite(e) {
    favEdits++;
    const next = !fav;
    if (next) popIcon(e?.currentTarget);
    markFav(next);
    if (!(await setFavorite(person, selectedUser.Id, next))) markFav(!next);
    const page = kept.get(keyOf());
    if (page) page.fav = fav;
  }
  // Into the person the page was opened with as well (§170), as Details does with its card's item: opened from the
  // favourites, that is their card, and a person taken out here is already gone from the page Back shows — it stood
  // there, focused, and vanished a moment later.
  function markFav(on) {
    fav = on;
    if (person.UserData) person.UserData.IsFavorite = on; else person.UserData = { IsFavorite: on };
  }

  // Loads on mount and when a different person is opened.
  let loadedId = null;
  let alive = true;
  onDestroy(() => { alive = false; });
  $effect(() => {
    if (person && person.Id !== loadedId) { loadedId = person.Id; loadPerson(); }
  });
  // App: Back onto this page, which stood under what was opened from it (§256)
  export function restoreView() { loadPerson(true); }
  // Back takes the focus on mount only when no card is to get it. Read ONCE: as the expression
  // focusOnMount(!focusItemId) the attachment was rebuilt whenever the prop changed — and building
  // one runs it, so a later prop change could put focus on Back after a card had it
  // (CLAUDE.md: never feed {@attach} a value that flips).
  function focusBackOnMount(node) { if (!untrack(() => focusItemId)) node.focus(); }
  // The episode list opens on its first episode
  function focusFirstButton(node) { node.querySelector('button')?.focus(); }
</script>

<!-- -ml-24 + pl-34: the page and its glow run under the sidebar's rail to the screen's edge (§217) -->
<div bind:this={scrollEl} class="-ml-24 p-10 pl-34 pt-16 h-full overflow-y-auto hide-scrollbar ambient [scroll-padding-top:4rem]">

  <!-- Label under the poster; the card itself is shared (PosterCard). A guest tile names its one episode, or counts
       them. -->
  {#snippet cardCaption(item)}
    {const sub = $derived(item._episodes?.length === 1 ? getItemSubtitle(item._episodes[0])
                : item._episodes ? plural('episodeCount', item._episodes.length) : getItemSubtitle(item))}
    <span class="text-sm font-bold text-gray-300 group-focus:text-white block truncate w-full mt-2">{item.Name}</span>
    {#if sub}<span class="text-xs text-gray-400 block truncate w-full">{sub}</span>{/if}
  {/snippet}
  <!-- Every button of this row is as high as Back (50 px at UI size 100, §167): the heart and Share were 60 px squares
       beside it and the chips, and set the row's height. The two without text name themselves in a hint, as the title
       page's icon buttons do (§170); the heart says what OK will do, in the title page's words. -->
  <div class="flex items-center gap-6 mb-6">
    <button onclick={onBack} bind:this={backBtn} {@attach focusBackOnMount}
      class="bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 px-6 py-2 rounded-lg text-white font-bold focus:outline-none focus:ring-4 focus:ring-white">
      {i18n.t.back}
    </button>
    <button onclick={toggleFavorite} {@attach hint()} aria-label={fav ? i18n.t.removeFavorite : i18n.t.addFavorite}
      class="w-10 h-10 rounded-lg focus:outline-none focus:ring-4 focus:ring-white flex items-center justify-center
             {fav ? 'bg-red-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700 focus:bg-gray-700'}">
      <svg class="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M11.645 20.91l-.007-.003-.022-.012a15.247 15.247 0 01-.383-.218 25.18 25.18 0 01-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0112 5.052 5.5 5.5 0 0116.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 01-4.244 3.17 15.247 15.247 0 01-.383.219l-.022.012-.007.004-.003.001a.752.752 0 01-.704 0z"/></svg>
    </button>
    <button bind:this={shareBtn} onclick={openShare} {@attach hint()} aria-label={i18n.t.share}
      class="w-10 h-10 rounded-lg bg-gray-800 text-gray-400 hover:bg-gray-700 focus:bg-gray-700 focus:text-white focus:outline-none focus:ring-4 focus:ring-white flex items-center justify-center">
      <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/></svg>
    </button>
    <!-- The library's sort chips (§166), in this row: below the head they would push the first row of cards off the
         screen again (§165). Only where sorting changes something. -->
    {#if !isLoading && sortable}
      <SortChips {sort} onSort={setSort} unseen={!!hidden} onUnseen={toggleUnseen} class="ml-4" />
    {/if}
  </div>
  <!-- Photo, name and life data; the biography below them, starting at the grid's left edge — beside the photo it
       began over the second card, and ▼ from it landed there. The photo as round and as big as the cast card that led
       here. Kept that low (§165) for the first row of cards to fit whole under it at UI size 100 with a three-line
       biography (43 px to spare since §167): it stood 12 px over, and focus scrolled the page on opening — at 110 and
       120 it still does, by 13 and 69 px instead of 73 and 135. -->
  <div class="flex items-center gap-8 {info?.Overview ? 'mb-4' : 'mb-8'}">
    <div class="w-36 h-36 shrink-0 rounded-full overflow-hidden bg-gray-800 shadow-xl">
      {#if photo}
        <img src={photo} {@attach blurUp(itemBlurHash(person))} alt={person.Name} class="w-full h-full object-cover" decoding="async"/>
      {:else}
        <div class="w-full h-full flex items-center justify-center text-gray-600">
          <svg class="w-[40%] h-[40%]" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
        </div>
      {/if}
    </div>
    <div class="min-w-0 flex-1">
      <h1 class="text-4xl leading-[1.3] -my-[0.0944em] font-bold text-white truncate">{person?.Name}</h1>
      {#if life.length}
        <div class="flex flex-col gap-1 mt-3 text-lg text-gray-200">
          {#each life as row (row.label)}<span><span class="text-gray-400">{row.label}</span> {row.value}</span>{/each}
        </div>
      {/if}
    </div>
  </div>
  {#if info?.Overview}
    <!-- The padding sits outside the text (negative margins): it wraps and clamps like a plain paragraph, and the focus
         ring gets room around it. Not cut → disabled, out of the D-pad's way. -->
    <button bind:this={bioBtn} disabled={!bioClamped}
      onclick={() => { bioFocus.capture(bioBtn); showBio = true; }}
      class="block max-w-[57.5rem] text-left -mx-3 px-3 py-2 mb-6 rounded-xl focus:outline-none focus:ring-4 focus:ring-white">
      <span {@attach clampWatch(info.Overview, (cut) => bioClamped = cut)} class="text-lg text-gray-300 line-clamp-3 leading-relaxed">{info.Overview}</span>
    </button>
  {/if}

  {#if isLoading}
    <!-- The bar stands for the first heading, or the cards come in further down than their placeholders (§260) -->
    <div class="h-8 w-48 bg-gray-800 rounded animate-pulse mb-4"></div>
    <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 pr-4">
      {#each Array(12).fill(0) as _}
        <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg animate-pulse"></div>
      {/each}
    </div>
  {:else if groups.length > 0}
    {#each shown as group (group.label)}
      <h2 class="text-2xl font-bold text-white mb-4">{group.label}<span class="ml-3 text-gray-500 tabular-nums">{group.count}</span></h2>
      <div data-focus-grid class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 pr-4 mb-10">
        {#each group.items as item (item.Id)}
          <PosterCard {item} onOpenDetails={openCard} onContextMenu={menuFor} caption={cardCaption} />
        {/each}
      </div>
    {/each}
  {:else if hidden && all.length}
    <PageNote icon="seen" text={i18n.t.personAllSeen} class="h-64" />
  {:else if failed}
    <PageNote text={i18n.t.loadFailed} onRetry={retry} bind:retryBtn class="h-64" />
  {:else}
    <PageNote icon="movies" text={i18n.t.personNoTitles} class="h-64" />
  {/if}
</div>

{#if showBio && info?.Overview}
  <TextDialog title={person.Name} text={info.Overview} onClose={() => showBio = false} />
{/if}

{#if showShare}
  <ShareDialog target={shareTarget} hint={i18n.t.sharePersonHint} onClose={() => showShare = false}>
    <p class="text-white font-bold text-center break-words">{person.Name}</p>
  </ShareDialog>
{/if}

<!-- A guest series' episodes (§166): the series first, then the episodes in their order; OK opens one -->
{#if pick}
  <Dialog z="z-[200]" onBack={() => closePick()} onBackdrop={() => closePick()}>
    <div class="{DIALOG.panel} w-full max-w-2xl max-h-[85vh] overflow-y-auto hide-scrollbar p-8 flex flex-col gap-5">
      <h2 class="{DIALOG.title} leading-[1.3] -my-[0.05em] truncate">{pick.Name}</h2>
      <button onclick={() => { const s = seriesOf[pick.Id] || pick; closePick(() => onOpenDetails(s)); }}
        class="flex items-center gap-3 self-start px-5 py-3 rounded-xl text-lg font-bold bg-gray-700/60 hover:bg-gray-700 focus:bg-gray-700 text-white focus:outline-none focus:ring-4 focus:ring-white">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
        {i18n.t.goToShow}
      </button>
      <div class="flex flex-col gap-1" {@attach focusFirstButton}>
        {#each pickEpisodes as ep (ep.Id)}
          <button onclick={() => closePick(() => onOpenDetails(ep))}
            class="flex items-center gap-4 text-left px-4 py-3 rounded-xl text-gray-200 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-4 focus:ring-white">
            <span class="shrink-0 min-w-[5.5rem] font-bold tabular-nums text-gray-400">{episodeCode(ep)}</span>
            <span class="flex-1 min-w-0 truncate text-lg">{ep.Name}</span>
            {#if ep.UserData?.Played}
              <svg class="w-5 h-5 shrink-0 text-green-500" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
            {/if}
          </button>
        {/each}
      </div>
    </div>
  </Dialog>
{/if}
