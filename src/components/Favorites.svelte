<script module>
  import { pageMemory } from '../utils.js';
  // The page as it was left (§169), per server and profile: Back from a title shows it at once and asks again behind
  // it, as the person page and collections do (§164/§165) — it loaded all over again, skeletons first, on every return
  // (260 cards: 280 ms and a 150 ms long task at 4×). The view's own reactive list (§166): a title taken out of the
  // favourites on its page (Details writes into the card's item) is already gone from the page Back shows.
  const kept = pageMemory(1);   // pages { key, items, shape, sort, hidden, seq } — seq: favoriteSeq() when it was asked for
</script>

<script>
  import { onMount, onDestroy, tick } from 'svelte';
  import { i18n } from '../i18n.svelte.js';
  import { getItemSubtitle, itemBlurHash, blurUp, longPress, authHeaders, dlog, getItemImageUrl, holdCardFocus, answerShape, takeMarks, orderTitles, nextSort } from '../utils.js';
  import { favoriteSeq, favoriteMarksSince, holdsTitles, askBehind, marksAt, markedSince, afterMarks } from '../marks.js';
  import { cardSteps } from '../cardsteps.svelte.js';
  import { session } from '../session.svelte.js';
  import PosterCard from './PosterCard.svelte';
  import CardStatus from './CardStatus.svelte';
  import PersonCard from './PersonCard.svelte';
  import SortChips from './SortChips.svelte';
  import PageNote from './PageNote.svelte';

  // focusItemId: the card to land on after the parent brought us back (from Details, say). Passed in
  // rather than resolved here, because this view can be gone meanwhile (App keeps only the list view left last, §256) —
  // the memory has to live in App.svelte.
  // Given as a prop instead of letting App focus it from outside on purpose: this component focuses
  // at the END of its own load, so an outside call would either be overridden by it or race it.
  let { selectedUser, focusItemId = null, focusScrollTop = 0,
        onOpenDetails, onContextMenu, onOpenPerson, onFocusFallback } = $props();
  let scrollEl;   // own scroll container — it unmounts with the view, so App remembers the offset
  let retryBtn = $state();   // inside a conditional block: the binding is written on mount AND on destroy

  let items     = $state([]);   // titles and people as the server listed them
  let shape     = '';           // the answers they came from, without the marks (answerShape, utils.js)
  // A mark made elsewhere (marks.js, §258); a heart taken away takes its card along
  holdsTitles(() => [items], (write) => holdCardFocus(scrollEl, { focus: () => onFocusFallback?.() }, write));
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
    // Turned off with no group of two titles left, the chips go, the pressed one with them (§260)
    tick().then(() => { if (document.activeElement === document.body) scrollEl?.querySelector('[data-item-id]')?.focus(); });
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

  // `again`: Retry — the message and its button stay (and keep the focus) until the answer is there. `standing`: Back
  // onto the page still standing (restoreView) — nothing is put up, only the landing and the refresh; 'behind': the
  // refresh alone.
  let loads = 0;
  let alive = true;
  onDestroy(() => { alive = false; });
  async function loadFavorites(again = false, standing = false) {
    const me = ++loads, key = keyOf(), seq = favoriteSeq(), at = marksAt();
    if (isLoading || failed) standing = false;
    // The page as it was left, if there is one: on screen and focused at once, the requests below only bring it up to
    // date — the keyed cards stay, and so does the focus. Opened from the menu after a favourite was marked where the
    // page could not see it (a title page not opened from here, the player, another view's card menu), it loads afresh
    // with its sort and filter (§170): the title would pop in a moment later, maybe before the focused first card.
    // Back always takes the page.
    const page = again || standing ? null : kept.get(key);
    const hit = standing || !!page && (!!focusItemId || showsMarks(page));
    if (!standing) {
      items  = hit ? page.items : (again ? items : []);
      shape  = hit ? page.shape : '';
      sort   = page?.sort ?? sort;
      hidden = page ? page.hidden : (again ? hidden : null);
      if (!again) failed = false;
      isLoading = !hit && !again;
      steps.reset();
    }
    if (hit && standing !== 'behind') land();
    // People are NOT library items → the /Items query (Recursive) never returns them.
    // Instead the dedicated /Persons endpoint with the IsFavorite filter (UserId for the context).
    let content = null, persons = null, answer = '';
    try {
      const text = (r) => r.ok ? r.text() : null;
      const ask = async () => Promise.all((await Promise.all([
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
      ])).map(text));
      const [contentText, personText] = (hit ? await askBehind(ask, () => alive && me === loads) : await ask()) || [];
      content = contentText ? (JSON.parse(contentText).Items || []) : null;
      // /Persons has no sort parameters (12.1) — sorted here (`all`), like the titles above them
      persons = personText ? (JSON.parse(personText).Items || []).map(p => ({ ...p, Type: 'Person' })) : null;
      if (content && persons) answer = answerShape(contentText + personText);
    } catch (e) { dlog('[OcenFin] favorites error:', e?.message); }
    if (me !== loads) return;   // superseded by a newer load
    // Left meanwhile (§250): the memory still takes the answer, for the next visit; the page itself is gone
    dlog('[OcenFin] favorites:', content?.length ?? 'failed', 'titles,', persons?.length ?? 'failed', 'persons');
    // Both lists or nothing (§169): the people alone read as "no favourite titles", nothing at all as "no favourites
    // yet". A kept page stays as it was; a fresh one says it could not be loaded.
    if (content && persons) {
      const fresh = [...content, ...persons];
      // The same titles as on screen: their marks alone. Else, should the answer take the focused card away, focus goes
      // to its neighbour, or to the menu.
      if (!(hit && answer === shape && takeMarks(items, fresh))) {
        if (hit && alive) { holdCardFocus(scrollEl, { focus: () => onFocusFallback?.() }, () => { items = fresh; }); steps.grow(() => ordered.length); }
        else { items = fresh; failed = false; }
      }
      shape = answer;
      kept.put({ key, items, shape, sort, hidden, seq });
    } else if (!hit) failed = true;
    isLoading = false;
    if (!hit && alive) await land();
    // Asked while a heart was still on its way to the server (§260): that title was missing for as long as the page stood.
    // Landed first: a newer load calls the landing off
    if (!hit && !failed && markedSince(at)) afterMarks(() => { if (alive && me === loads) loadFavorites(false, 'behind'); });
  }

  // Retry takes one press at a time (§260): the button stays while it runs, and OK held on it sent two requests a repeat
  let retrying = $state(false);
  async function retry() {
    if (retrying) return;
    retrying = true;
    try { await loadFavorites(true); } finally { retrying = false; }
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
  // else the menu (App's fallback). cardSteps' land() (§243).
  function land() {
    const me = loads;
    return steps.land(() => scrollEl, { target: cardFor(focusItemId), list: () => ordered, top: focusItemId ? focusScrollTop : null,
      still: () => me === loads, fallback: () => retryBtn ? retryBtn.focus() : onFocusFallback?.() });
  }

  onMount(() => { loadFavorites(); });
  // App: Back onto this page, which stood under what was opened from it (§256)
  export function restoreView() { loadFavorites(false, true); }
  export const busy = () => isLoading;   // App: chosen again in the menu meanwhile
</script>

<!-- -ml-24 + pl-34: the page and its glow run under the sidebar's rail to the screen's edge (§217) -->
<div bind:this={scrollEl} class="-ml-24 p-10 pl-34 pt-16 h-full overflow-y-auto hide-scrollbar ambient [scroll-padding-top:4rem]">

  <!-- Label under the poster; the card itself is shared (PosterCard). -->
  {#snippet cardCaption(item)}
    <span class="text-sm font-bold text-gray-300 group-focus:text-white block truncate w-full mt-2">{item.Type === 'Season' ? (item.SeriesName || item.Name) : item.Name}</span>
    {#if item.Type === 'Season'}
      <span class="text-xs text-gray-400 block truncate w-full">{item.Name}</span>
    {:else if getItemSubtitle(item)}
      <span class="text-xs text-gray-400 block truncate w-full">{getItemSubtitle(item)}</span>
    {/if}
  {/snippet}
  <!-- The chips in the title row (§169), where they cost no height, as on the person page. With "Unplayed" on they stay
       with the last title too (§260): a favourite taken out could leave the rest hidden for good. -->
  <div class="flex items-center gap-4 mb-10">
    <svg class="w-10 h-10 shrink-0 text-blue-400" fill="currentColor" viewBox="0 0 24 24"><path d="M11.645 20.91l-.007-.003-.022-.012a15.247 15.247 0 01-.383-.218 25.18 25.18 0 01-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0112 5.052 5.5 5.5 0 0116.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 01-4.244 3.17 15.247 15.247 0 01-.383.219l-.022.012-.007.004-.003.001a.752.752 0 01-.704 0z"/></svg>
    <h1 class="text-4xl font-bold text-white shrink-0">{i18n.t.favorites}</h1>
    {#if !isLoading && (sortable || (hidden && hasTitles))}
      <SortChips {sort} onSort={setSort} unseen={!!hidden} onUnseen={toggleUnseen} class="ml-8" />
    {/if}
  </div>

  {#if isLoading}
    <!-- The bar stands for the first heading, or the cards come in further down than their placeholders (§260) -->
    <div class="h-8 w-48 bg-gray-800 rounded animate-pulse mb-4"></div>
    <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6 pr-4">
      {#each Array(12).fill(0) as _}
        <div class="aspect-[2/3] w-full bg-gray-800 rounded-lg animate-pulse"></div>
      {/each}
    </div>
  {:else if failed}
    <PageNote text={i18n.t.loadFailed} onRetry={retry} busy={retrying} bind:retryBtn class="h-64" />
  {:else if all.length === 0}
    <PageNote icon="heart" text={i18n.t.noFavorites} class="py-24" />
  {:else}
    {#if allSeen}
      <!-- less room when the people follow below it -->
      <PageNote icon="seen" text={i18n.t.favoritesAllSeen} class={groups.length ? 'h-40 mb-4' : 'h-64'} />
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
            <button onclick={() => onOpenDetails(item)} data-item-id={item.Id} data-type={item.Type}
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
