<script module>
  import { pageMemory } from '../utils.js';
  // The page as it was left (§169), per server and profile: Back from a title shows it at once and asks again behind
  // it, as the person page and collections do (§164/§165) — it loaded all over again, skeletons first, on every return
  // (260 cards: 280 ms and a 150 ms long task at 4×). The view's own reactive list (§166): a title taken out of the
  // favourites on its page (Details writes into the card's item) is already gone from the page Back shows.
  const kept = pageMemory(1);   // pages { key, items, sort, hidden, seq } — seq: favoriteSeq() when it was asked for
</script>

<script>
  import { i18n } from '../i18n.svelte.js';
  import { getItemSubtitle, itemBlurHash, blurUp, longPress, authHeaders, dlog, getItemImageUrl, holdCardFocus, orderTitles, nextSort, favoriteSeq, favoriteMarksSince } from '../utils.js';
  import { cardSteps } from '../cardsteps.svelte.js';
  import { session } from '../session.svelte.js';
  import PosterCard from './PosterCard.svelte';
  import CardStatus from './CardStatus.svelte';
  import PersonCard from './PersonCard.svelte';
  import SortChips from './SortChips.svelte';
  import { tick } from 'svelte';

  // focusItemId: the card to land on after the parent brought us back (from Details, say). Passed in
  // rather than resolved here, because this view unmounts — the memory has to live in App.svelte.
  // Given as a prop instead of letting App focus it from outside on purpose: this component focuses
  // at the END of its own load, so an outside call would either be overridden by it or race it.
  let { selectedUser, reloadKey = 0, focusItemId = null, focusScrollTop = 0,
        onOpenDetails, onContextMenu, onOpenPerson, onFocusFallback } = $props();
  let scrollEl;   // own scroll container — it unmounts with the view, so App remembers the offset
  let retryBtn = $state();   // inside a conditional block: the binding is written on mount AND on destroy

  let items     = $state([]);   // titles and people as the server listed them
  let isLoading = $state(false);
  let failed    = $state(false);   // a list did not come (§169) — "could not be loaded", not "no favourites yet"

  // The chips (§169, the person page's): sorted on the TV, by name to start with — the order the page always had.
  // Kept with the page for Back. "Unplayed" hides what was watched when it was pressed (§168's rule: a title watched
  // meanwhile stays, nothing moves under the focus); people have no watched state and stay.
  const BY_NAME = { by: 'name', desc: false };
  let sort   = $state(BY_NAME);
  let hidden = $state(null);   // a Set of ids, null = off
  let collator = $derived(new Intl.Collator(i18n.lang, { sensitivity: 'base', numeric: true }));
  let byTitle  = $derived((a, b) => collator.compare(a.SortName || a.Name || '', b.SortName || b.Name || ''));
  // Seasons and episodes by their series, then their number: by their own name every series' "Season 1" stood together
  let bySeries = $derived((a, b) => collator.compare(a.SeriesName || '', b.SeriesName || '')
    || (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) || (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0));
  const TITLES = [
    { key: 'movies',      type: 'Movie',   kind: 'poster',  label: () => i18n.t.movies },
    { key: 'series',      type: 'Series',  kind: 'poster',  label: () => i18n.t.series },
    { key: 'seasons',     type: 'Season',  kind: 'poster',  label: () => i18n.t.seasons },
    { key: 'collections', type: 'BoxSet',  kind: 'poster',  label: () => i18n.t.collections },
    { key: 'episodes',    type: 'Episode', kind: 'episode', label: () => i18n.t.episodes },
  ];
  const nameOrder = (type) => type === 'Season' || type === 'Episode' ? bySeries : byTitle;
  function setSort(opt) {
    sort = nextSort(sort, opt);
    const page = kept.get(keyOf());
    if (page) page.sort = sort;
  }
  function toggleUnseen() {
    hidden = hidden ? null : new Set(items.filter(i => i.UserData?.Played).map(i => i.Id));
    const page = kept.get(keyOf());
    if (page) page.hidden = hidden;
  }

  // A title taken out of the favourites — here in the card menu or on its page — goes at once (its UserData says so).
  // `all` before "Unplayed", `groups` after it; `count` for the heading is all of a group, the grid goes up in steps.
  const isFav = (i) => i.UserData?.IsFavorite;
  let all = $derived([
    ...TITLES.map(t => ({ key: t.key, kind: t.kind, label: t.label(),
      items: orderTitles(items.filter(i => i.Type === t.type && isFav(i)), sort, nameOrder(t.type)) })),
    // People separately (round cards, their own section) — by name, whatever the chips say. One taken out on their page
    // is marked in the card's item there (§170); /Persons may answer without UserData, so only `false` counts.
    { key: 'people', kind: 'person', label: i18n.t.people,
      items: items.filter(i => i.Type === 'Person' && i.UserData?.IsFavorite !== false).sort(byTitle) },
  ].filter(g => g.items.length));
  let groups = $derived((hidden ? all.map(g => g.kind === 'person' ? g : { ...g, items: g.items.filter(i => !hidden.has(i.Id)) }) : all)
    .filter(g => g.items.length).map(g => ({ ...g, count: g.items.length })));
  let hasTitles = $derived(all.some(g => g.kind !== 'person'));
  let sortable  = $derived(all.some(g => g.kind !== 'person' && g.items.length > 1));
  let allSeen   = $derived(!!hidden && hasTitles && !groups.some(g => g.kind !== 'person'));
  // Up to a few hundred cards — put up in steps (§165), the first screenful at once
  const steps = cardSteps();
  let ordered = $derived(groups.flatMap(g => g.items));
  let shown   = $derived(steps.slice(groups));

  const keyOf = () => `${session.serverUrl}|${selectedUser.Id}`;

  // `again`: Retry — the message and its button stay (and keep the focus) until the answer is there
  let loads = 0;
  async function loadFavorites(again = false) {
    const me = ++loads, key = keyOf(), seq = favoriteSeq();
    // The page as it was left, if there is one: on screen and focused at once, the requests below only bring it up to
    // date — the keyed cards stay, and so does the focus. Opened from the menu after a favourite was marked where the
    // page could not see it (a title page not opened from here, the player, another view's card menu), it loads afresh
    // with its sort and filter (§170): the title would pop in a moment later, maybe before the focused first card.
    // Back always takes the page.
    const page = again ? null : kept.get(key);
    const hit = page && (focusItemId || showsMarks(page)) ? page : null;
    items  = hit?.items ?? (again ? items : []);
    sort   = page?.sort ?? sort;
    hidden = page ? page.hidden : (again ? hidden : null);
    if (!again) failed = false;
    isLoading = !hit && !again;
    steps.reset();
    if (hit) land();
    // People are NOT library items → the /Items query (Recursive) never returns them.
    // Instead the dedicated /Persons endpoint with the IsFavorite filter (UserId for the context).
    let content = null, persons = null;
    try {
      const [contentRes, personRes] = await Promise.all([
        fetch(
          `${session.serverUrl}/Items?UserId=${selectedUser.Id}&Filters=IsFavorite&Recursive=true` +
          `&IncludeItemTypes=Movie,Series,BoxSet,Season,Episode&SortBy=SortName&SortOrder=Ascending` +
          `&EnableImageTypes=Primary,Backdrop,Thumb&ImageTypeLimit=1&EnableTotalRecordCount=false`,
          { headers: authHeaders() }
        ),
        fetch(
          `${session.serverUrl}/Persons?UserId=${selectedUser.Id}&IsFavorite=true`,
          { headers: authHeaders() }
        ),
      ]);
      content = contentRes.ok ? ((await contentRes.json()).Items || []) : null;
      // /Persons has no sort parameters (12.1) — sorted here (`all`), like the titles above them
      persons = personRes.ok ? ((await personRes.json()).Items || []).map(p => ({ ...p, Type: 'Person' })) : null;
    } catch (e) { dlog('[OcenFin] favorites error:', e?.message); }
    if (me !== loads) return;   // superseded by a newer load
    dlog('[OcenFin] favorites:', content?.length ?? 'failed', 'titles,', persons?.length ?? 'failed', 'persons');
    // Both lists or nothing (§169): the people alone read as "no favourite titles", nothing at all as "no favourites
    // yet". A kept page stays as it was; a fresh one says it could not be loaded.
    if (content && persons) {
      const fresh = [...content, ...persons];
      // Should the answer take the focused card away, focus goes to its neighbour, else to the menu
      if (hit) { holdCardFocus(scrollEl, { focus: () => onFocusFallback?.() }, () => { items = fresh; }); steps.grow(() => ordered.length); }
      else { items = fresh; failed = false; }
      kept.put({ key, items, sort, hidden, seq });
    } else if (!hit) failed = true;
    isLoading = false;
    if (!hit) land();
  }

  // Whether the page shows every favourite mark since it was asked for: its own cards — their menu, Details or a person
  // page opened from one — write into the very items it holds. Older than the marks remembered → cannot tell, no.
  function showsMarks(page) {
    const marks = favoriteMarksSince(page.seq);
    return !!marks && marks.every(m => {
      const item = page.items.find(i => i.Id === m.id);
      return item ? (item.UserData?.IsFavorite ?? true) === m.on : !m.on;
    });
  }

  // The card a return lands on: the title or person itself — or, taken out of the favourites on its page meanwhile, the
  // one now standing at its place (the next in its group, the previous at its end), at the offset left. It used to land
  // on the first card, at the top of the page. The group's last one taken out (§180): its heading goes too, and the
  // place is the next group's first card, at the page's end the previous group's last — it fell to the first card.
  const GROUP_KEYS = [...TITLES.map(t => t.key), 'people'];
  function cardFor(id) {
    if (!id) return null;
    const hit = ordered.find(i => i.Id === id);
    if (hit) return hit;
    const gone = items.find(i => i.Id === id);
    if (!gone) return null;
    const t = TITLES.find(t => t.type === gone.Type);   // none: a person (§170)
    const key = t ? t.key : 'people';
    const group = groups.find(g => g.key === key);
    if (!group) {
      const rank = GROUP_KEYS.indexOf(key), rankOf = (g) => GROUP_KEYS.indexOf(g.key);
      return groups.find(g => rankOf(g) > rank)?.items[0] || groups.findLast(g => rankOf(g) < rank)?.items.at(-1) || null;
    }
    const list = t ? orderTitles([...group.items, gone], sort, nameOrder(t.type)) : [...group.items, gone].sort(byTitle);
    const at = list.indexOf(gone);
    return list[at + 1] || list[at - 1] || null;
  }
  // Back from a title → that card (cardFor); opened fresh from the menu → the first one; nothing to land on → Retry,
  // else the menu (App's fallback). The card returned to is built first if it lies beyond the first screenful (§165).
  async function land() {
    const me = loads;
    const target = cardFor(focusItemId);
    if (target) steps.reach(ordered.indexOf(target));
    await tick();
    if (me !== loads) return;
    const card = (target && scrollEl?.querySelector(`[data-item-id="${target.Id}"]`))
              || scrollEl?.querySelector('[data-item-id]');
    // Put the view back where it was BEFORE focusing. Without this the container starts at 0 and
    // focus() only drags the card barely into view, landing on a different part of the page than
    // the one that was left. Focusing afterwards then moves nothing, because it is already visible.
    if (scrollEl && focusItemId) scrollEl.scrollTop = focusScrollTop;
    const to = card || retryBtn;
    if (to) to.focus(); else onFocusFallback?.();
    steps.grow(() => ordered.length);
  }

  // Loads on mount and whenever the parent reload key changes (e.g. after a favorite change in the details).
  let loadedKey = -1;
  $effect(() => {
    if (reloadKey !== loadedKey) { loadedKey = reloadKey; loadFavorites(); }
  });
</script>

<!-- -ml-24 + pl-34: the page and its glow run under the sidebar's rail to the screen's edge (§217) -->
<div bind:this={scrollEl} class="-ml-24 p-10 pl-34 pt-16 h-full overflow-y-auto hide-scrollbar ambient">

  <!-- Label under the poster; the card itself is shared (PosterCard). -->
  {#snippet cardCaption(item)}
    <span class="text-sm font-bold text-gray-300 group-focus:text-white block truncate w-full mt-2">{item.Type === 'Season' ? (item.SeriesName || item.Name) : item.Name}</span>
    {#if item.Type === 'Season'}
      <span class="text-xs text-gray-400 block truncate w-full">{item.Name}</span>
    {:else if getItemSubtitle(item)}
      <span class="text-xs text-gray-400 block truncate w-full">{getItemSubtitle(item)}</span>
    {/if}
  {/snippet}
  <!-- The chips in the title row (§169), where they cost no height, as on the person page -->
  <div class="flex items-center gap-4 mb-10">
    <svg class="w-10 h-10 shrink-0 text-blue-400" fill="currentColor" viewBox="0 0 24 24"><path d="M11.645 20.91l-.007-.003-.022-.012a15.247 15.247 0 01-.383-.218 25.18 25.18 0 01-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0112 5.052 5.5 5.5 0 0116.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 01-4.244 3.17 15.247 15.247 0 01-.383.219l-.022.012-.007.004-.003.001a.752.752 0 01-.704 0z"/></svg>
    <h1 class="text-4xl font-bold text-white shrink-0">{i18n.t.favorites}</h1>
    {#if !isLoading && sortable}
      <SortChips {sort} onSort={setSort} unseen={!!hidden} onUnseen={toggleUnseen} class="ml-8" />
    {/if}
  </div>

  {#if isLoading}
    <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 pr-4">
      {#each Array(12).fill(0) as _}
        <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg animate-pulse"></div>
      {/each}
    </div>
  {:else if failed}
    <div class="flex flex-col items-center justify-center gap-6 h-64">
      <p class="text-2xl text-gray-500 font-bold">{i18n.t.loadFailed}</p>
      <button bind:this={retryBtn} onclick={() => loadFavorites(true)}
        class="bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 px-6 py-3 rounded-lg text-white font-bold focus:outline-none focus:ring-4 focus:ring-white">
        {i18n.t.retry}
      </button>
    </div>
  {:else if all.length === 0}
    <!-- Empty state: no favorites yet — a friendly hint instead of a blank page -->
    <div class="flex flex-col items-center justify-center py-24 text-center">
      <svg class="w-16 h-16 text-gray-700 mb-4" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z"/></svg>
      <p class="text-xl text-gray-400 font-bold">{i18n.t.noFavorites}</p>
    </div>
  {:else}
    {#if allSeen}
      <!-- less room when the people follow below it -->
      <div class="flex items-center justify-center {groups.length ? 'h-40 mb-4' : 'h-64'}">
        <p class="text-2xl text-gray-500 font-bold">{i18n.t.favoritesAllSeen}</p>
      </div>
    {/if}
    <!-- Headings as the person page's, with the count (§169): they were a size larger and stood 10 px right of the
         cards' edge -->
    {#each shown as group (group.key)}
      <h2 class="text-2xl font-bold text-white mb-4">{group.label}<span class="ml-3 text-gray-500 tabular-nums">{group.count}</span></h2>
      {#if group.kind === 'poster'}
        <div data-focus-grid class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 pr-4 mb-10">
          {#each group.items as item (item.Id)}
            <PosterCard {item} {onOpenDetails} {onContextMenu} caption={cardCaption} />
          {/each}
        </div>
      {:else if group.kind === 'episode'}
        <div data-focus-grid class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 pr-4 mb-10">
          {#each group.items as item (item.Id)}
            <button onclick={() => onOpenDetails(item)} data-item-id={item.Id}
              {@attach longPress()} onlongpress={() => onContextMenu(item)}
              class="group isolate focus:outline-none text-left scroll-my-4">
              <div class="aspect-video w-full bg-gray-800 rounded-lg overflow-hidden border-4 border-transparent group-focus:border-white scale-100 group-focus:scale-105 group-focus:focus-glow transition-transform duration-200 shadow-xl relative">
                {#if getItemImageUrl(item, 'landscape')}
                  <img src={getItemImageUrl(item, 'landscape')} {@attach blurUp(itemBlurHash(item))} alt={item.Name} class="w-full h-full object-cover" loading="lazy" decoding="async"/>
                {/if}
                <CardStatus {item} />
              </div>
              <span class="text-sm font-bold text-gray-300 group-focus:text-white block truncate w-full mt-2">{item.SeriesName || item.Name}</span>
              <span class="text-xs text-gray-400 block truncate w-full">{getItemSubtitle(item)}</span>
            </button>
          {/each}
        </div>
      {:else}
        <div data-focus-grid class="grid grid-cols-3 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-6 pr-4 mb-10">
          {#each group.items as p (p.Id)}
            <PersonCard person={p} onclick={() => onOpenPerson(p)} class="scroll-my-4" />
          {/each}
        </div>
      {/if}
    {/each}
  {/if}
</div>
