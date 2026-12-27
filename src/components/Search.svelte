<script>
  import { i18n } from '../i18n.svelte.js';
  import { storeLocal, authHeaders, blurUp, itemBlurHash, getItemSubtitle, episodeCode, getItemImageUrlWithFallbacks as getItemImageUrl, asArray, longPress, hint, matchRank, rankRows, holdCardFocus } from '../utils.js';
  import CardStatus from './CardStatus.svelte';
  import PersonCard from './PersonCard.svelte';
  import PageNote from './PageNote.svelte';
  import { session } from '../session.svelte.js';
  import { holdsTitles } from '../marks.js';
  import { onMount, onDestroy, tick } from 'svelte';

  let { selectedUser, onOpenDetails, onOpenPerson, onContextMenu } = $props();

  // This view stays mounted for the whole session (see App.svelte), so a trip into Details or a
  // person page comes back to the same query, the same results and the same per-person cache
  // instead of an empty field. Hiding is display:none, which drops focus and the scroll offset —
  // hence the same save/restore pair the library uses.
  let scrollEl = $state();
  let savedScroll = 0;
  let lastFocusedId = null;
  function leaveTo(fn, item) {
    rememberSpot(item);
    fn?.(item);
  }
  // Also called from App: the card menu's "Details" and "Play" leave from a card without going through leaveTo (§174),
  // and Back then landed on the card of an earlier trip, or in the field.
  export function rememberSpot(item) {
    savedScroll   = scrollEl?.scrollTop || 0;
    lastFocusedId = item?.Id ?? null;
    typed = ''; saveToHistory(shownTerm); typed = '';   // the term it was found by, a step back to a shorter one too (§260)
  }

  // Called from App when the view is shown again after Details/a person page.
  export async function restoreView() {
    await tick();
    const card = lastFocusedId && scrollEl?.querySelector(`[data-item-id="${lastFocusedId}"]`);
    // Opened from the last term's titles while the new term was still out (§255): the answer came meanwhile and may not
    // hold that card — then the first one, not the field, which would bring up the keyboard.
    const gone = lastFocusedId && !card;
    if (scrollEl) scrollEl.scrollTop = gone ? 0 : savedScroll;
    (card || (gone && scrollEl?.querySelector('[data-item-id]')) || searchInput)?.focus();
  }

  // Called from App when the view is opened FRESH from the menu. A search screen that reopens on
  // the query from two days ago reads as stale, so this is where everything is dropped — including
  // a debounce that may still be pending, which would otherwise fire into a discarded state.
  export function reset() {
    clearTimeout(searchTimeout); clearTimeout(revealTimer);
    query = ''; askedTerm = ''; typed = ''; results = []; people = []; isLoading = false; searchFailed = false; rowOrder = ROWS;
    savedScroll = 0; lastFocusedId = null; focusResults = false;
    personHasTitles.clear();
    searchToken++;                 // any response still in flight is discarded
    tick().then(() => searchInput?.focus());
  }

  let query   = $state("");
  let results = $state([]);
  holdsTitles(() => [results]);   // a mark made elsewhere reaches the titles found (§258)
  let isLoading = $state(false);
  // The search did not go through (§172) — the titles did not come, or none came and the people did not either. It used
  // to say "No results" then, and a failed title request left the previous term's titles under the new one.
  let searchFailed = $state(false);
  let retryBtn = $state();
  let searchTimeout;
  let searchInput;

  let searchHistory  = $state([]);
  const MAX_HISTORY  = 8;

  // Loads the history and focuses the input field (one onMount for both).
  onMount(() => {
    if (searchInput) searchInput.focus();
    try {
      const hist = localStorage.getItem(`search_history_${selectedUser.Id}`);
      // Strings in an array, or nothing (CODE-HEALTH §15): valid JSON of another shape broke
      // saveToHistory (.filter on a non-array) and the history list.
      if (hist) searchHistory = asArray(JSON.parse(hist)).filter(t => typeof t === 'string');
    } catch { }
  });

  onDestroy(() => clearTimeout(searchTimeout));

  // One word typed with pauses is one entry (§260): every step that found something went in, and a word spelled out on
  // the remote pushed out most of the eight. `typed` is what this typing put in, `before` the history without it: a longer
  // word takes its place, a step back adds nothing. An emptied field, a pick and a title opened start afresh.
  let typed = '', before = [];
  let shownTerm = '';   // the term the titles on screen were found by
  function saveToHistory(term) {
    const trimmed = term.trim(), word = trimmed.toLowerCase();
    if (trimmed.length < 2 || typed.startsWith(word)) return;
    if (!typed || !word.startsWith(typed)) before = searchHistory;
    typed = word;
    searchHistory = [trimmed, ...before.filter(t => t.toLowerCase() !== word)].slice(0, MAX_HISTORY);
    storeLocal(`search_history_${selectedUser.Id}`, JSON.stringify(searchHistory));
  }

  function clearHistory() {
    searchHistory = []; typed = '';
    localStorage.removeItem(`search_history_${selectedUser.Id}`);
    // The button that was just pressed sits INSIDE the block this empties, so it dies with it and
    // the view is left without focus. The field is where a cleared history leaves you anyway.
    tick().then(() => searchInput?.focus());
  }

  // Picking a term hides the history block (it is gated on a query shorter than two characters),
  // so the focused pill is gone the moment the query is set — and the results that replace it are
  // not there yet. The spinner in their place holds focus until then (§260: with nothing focused, the next key opened
  // the sidebar) — not the field, which brings up the keyboard. The search hands focus on when it lands; see performSearch.
  let focusResults = false;
  let waitEl = $state();
  function useHistory(term) {
    query = term; typed = '';
    clearTimeout(searchTimeout);
    isLoading = true;
    focusResults = true;
    performSearch();
    tick().then(() => waitEl?.focus());
  }

  let movies   = $derived(results.filter(r => r.Type === 'Movie'));
  let series   = $derived(results.filter(r => r.Type === 'Series'));
  let episodes = $derived(results.filter(r => r.Type === 'Episode'));
  let boxSets  = $derived(results.filter(r => r.Type === 'BoxSet'));
  let people   = $state([]);
  // Titles on screen. They stay while the next term is looked for (§255) — every letter used to put the spinner in their
  // place, through the pause after it and the request — and a small one turns in the field instead of the magnifier.
  let standing = $derived(results.length > 0 || people.length > 0);

  // The rows in order of their best hit (§237): "Matrix" puts the film called Matrix above a series named "The Matrix
  // Files", "tom hanks" the person above the titles that merely hold the words. Fixed when the results are SHOWN —
  // the people come a request round later and must never push a row that is already on screen down (rankRows).
  const ROWS = ['series', 'movies', 'collections', 'episodes', 'people'];
  let rowOrder = $state(ROWS);
  let revealTimer;
  const PEOPLE_WAIT = 1500;   // titles that only hold the term somewhere wait this long for the people, at most


  // Stale guard (pattern like subtitleFetchToken in the Player): only the MOST RECENT search may accept
  // results. Without it an earlier, slow response can overwrite a later one —
  // you'd then see hits for the second-to-last search term.
  let searchToken = 0;
  // personId → boolean. Search stays mounted for the whole session, so this is emptied on every fresh
  // open from the menu (reset) — otherwise it grew for days, and a "no titles" answer was never
  // asked again even after the library gained some.
  const personHasTitles = new Map();

  // The term the last search was started or scheduled for, trimmed (§175). A space between two words on the TV keyboard
  // changed the query but not the term, and started the whole search again — spinner, the same titles, a request round —
  // while the next letter was still being looked for. The term goes out trimmed as well.
  let askedTerm = '';
  function onSearchInput() {
    focusResults = false;          // typing: focus stays in the field, whatever came before
    const term = query.trim();
    if (term === askedTerm) return;   // only spaces changed: the search for this term is pending, running or shown
    clearTimeout(searchTimeout); clearTimeout(revealTimer);
    if (term.length < 2) { askedTerm = ''; typed = ''; searchToken++; results = []; people = []; isLoading = false; searchFailed = false; return; }
    askedTerm = term;
    isLoading = true;
    searchTimeout = setTimeout(performSearch, 600);
  }

  async function performSearch() {
    const term = askedTerm = query.trim();
    const myToken = ++searchToken;
    const stale = () => myToken !== searchToken;   // a new search meanwhile → discard this response
    // Off at the start, not only at the end: titles that come before the people would otherwise land under the last
    // try's message, and the hand-over below would focus its Retry a moment before it goes.
    searchFailed = false;
    // The titles show as soon as THEY are in. They used to wait for the people, which take a second
    // round (a count per person, below) and sit at the very bottom anyway, so those now follow when
    // they are ready (§132). Without titles the spinner stays until the people are known, so a
    // people-only hit never flashes "nothing found" first.
    let shown = false, titlesOk = false, peopleOk = false, failed = false;
    // What this search found, kept back until show(): the last term's titles stand on screen until then (§255).
    let titles = [], persons = [];
    clearTimeout(revealTimer);
    // `withPeople`: the people are in and take their place by their best hit; otherwise they will come below the rest.
    const show = (withPeople = peopleOk) => {
      if (shown || stale()) return;
      // The next letter is typed already and its search about to start (§260): what this one found shows meanwhile, but
      // the search goes on — and nothing found, or a failure, is no answer to the word now in the field.
      const older = term !== askedTerm;
      if (older && !titles.length && !persons.length) return;
      shown = true; shownTerm = term;
      clearTimeout(revealTimer);
      const names = (type) => titles.filter(r => r.Type === type).map(r => r.Name);
      const order = rankRows([
        { key: 'series', names: names('Series') }, { key: 'movies', names: names('Movie') },
        { key: 'collections', names: names('BoxSet') }, { key: 'episodes', names: names('Episode') },
        { key: 'people', names: withPeople ? persons.map(p => p.Name) : [] },
      ], term).filter(k => withPeople || k !== 'people').concat(withPeople ? [] : ['people']);
      // Focus may already be on one of the last term's titles: it stays on that title if the new term finds it too, else
      // goes to its neighbour, and with nothing left to Retry or the field. From the field the new list starts at its top.
      const inList = !!scrollEl?.contains(document.activeElement);
      holdCardFocus(scrollEl, { focus: () => (retryBtn || searchInput)?.focus() }, () => {
        results = titles; people = withPeople ? persons : []; rowOrder = order; searchFailed = failed; isLoading = older;
      });
      tick().then(() => {
        if (stale() || !scrollEl) return;
        if (inList) { document.activeElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); return; }   // its row may have moved
        scrollEl.scrollTop = 0;
        for (const row of scrollEl.querySelectorAll('[data-focus-grid="row"]')) row.scrollLeft = 0;
      });
      // Started from the history or Retry: nothing on screen holds focus, so the results take it over. Retry again
      // when it failed once more; the field for a term that finds nothing.
      if (focusResults) {
        focusResults = false;
        tick().then(() => { if (!stale()) (scrollEl?.querySelector('[data-item-id]') || retryBtn || searchInput)?.focus(); });
      }
    };
    try {
      // Titles + people in parallel. The titles in lists of their own (§174): films and series, the episodes — under one
      // shared limit a term that hits many episodes crowded the films and series out — and the collections (§206). No
      // Fields: the cards read none (Overview came along and was shown nowhere). A collection says how much this profile
      // sees in it: one empty by its age limit stays out, as on the home screen.
      const base = `${session.serverUrl}/Items?UserId=${selectedUser.Id}&searchTerm=${encodeURIComponent(term)}&Recursive=true` +
        `&Limit=24&ImageTypeLimit=1&SortBy=SortName&EnableTotalRecordCount=false`;
      const kinds = ['Movie,Series', 'Episode', 'BoxSet&Fields=ChildCount'];
      const pTitles = kinds.map(k => fetch(`${base}&IncludeItemTypes=${k}`, { headers: authHeaders() }));
      const pPeople = fetch(`${session.serverUrl}/Persons?searchTerm=${encodeURIComponent(term)}&Limit=10&userId=${selectedUser.Id}`,
        { headers: authHeaders() });
      pPeople.catch(() => {});   // awaited below — only so a failure before that is not reported as unhandled
      const answers = await Promise.all(pTitles);
      if (stale()) return;
      // All lists or none: films without the episodes would read as everything there is.
      if (answers.every(r => r.ok)) {
        const lists = await Promise.all(answers.map(r => r.json()));
        if (stale()) return;
        // Each list keeps its own types, so a title can never come twice — the rows are keyed by Id. (A server that
        // groups films into collections may answer the first list with collections.)
        titles = lists.flatMap((d, i) => (d.Items || []).filter(r => kinds[i].includes(r.Type) && r.ChildCount !== 0));
        titlesOk = true;
        // A title that is the term, starts with it or has a word starting with it shows at once, the people follow at the
        // bottom as before. Titles that only hold it somewhere ("es" in "Messe") wait a moment for the people: a person
        // of that name is then the likelier aim, and goes on top — never later, above rows already shown.
        if (titles.length) {
          if (Math.min(...titles.map(r => matchRank(r.Name, term))) < 3) show(false);
          else revealTimer = setTimeout(() => show(false), PEOPLE_WAIT);
        }
      }

      // People: keep only those that actually appear in the library.
      // Jellyfin's /Persons also returns names that don't appear in any own title —
      // hence a quick count query per person (Limit=0 = only TotalRecordCount). Episodes count too (§174): a guest
      // role is credited on the episode alone, and the person page shows it — such a person was left out here.
      // Cache the result per person (lifetime = the open search view): while typing,
      // consecutive debounced searches mostly return the same people —
      // without a cache that's a full query burst each time. The title search is independent
      // and always fresh; errors are deliberately NOT cached.
      const peopleRes = await pPeople;
      if (stale()) return;
      if (peopleRes.ok) {
        const found = (await peopleRes.json()).Items || [];
        const checked = await Promise.all(found.map(async p => {
          if (personHasTitles.has(p.Id)) return personHasTitles.get(p.Id) ? p : null;
          try {
            const c = await fetch(
              `${session.serverUrl}/Items?UserId=${selectedUser.Id}&PersonIds=${p.Id}&Recursive=true&IncludeItemTypes=Movie,Series,Episode&Limit=0`,
              { headers: authHeaders() }
            );
            if (!c.ok) return null;   // an error answer is no "no titles" (§175): not kept, asked again by the next term
            const has = ((await c.json()).TotalRecordCount || 0) > 0;
            personHasTitles.set(p.Id, has);
            return has ? p : null;
          } catch { return null; }
        }));
        if (stale()) return;
        persons = checked.filter(Boolean);
        peopleOk = true;
        if (shown) people = persons;
      }

      if (titlesOk && term.length >= 2 && (titles.length > 0 || persons.length > 0)) saveToHistory(term);
    } catch (e) { console.error("search failed:", e); }
    // Only the current search may end the spinner — an old response would otherwise clear the one
    // of the search already running.
    finally {
      failed = !titlesOk || (!titles.length && !peopleOk);
      if (failed) { titles = []; persons = []; }
      show();
    }
  }

  // Another try. Focus waits in the field meanwhile — the button goes with the message, and OK held down there types
  // nothing; the answer hands it on as one from the history does.
  function retrySearch() {
    if (isLoading) return;
    searchInput?.focus();
    isLoading = true;
    focusResults = true;
    performSearch();
  }


</script>

<!-- -ml-24 + pl-34: the page and its glow run under the sidebar's rail to the screen's edge (§217) -->
<div class="-ml-24 p-10 pl-34 pt-16 h-full flex flex-col ambient">

  <!-- SEARCH FIELD — the field's chrome (background, rounding, border) sits on the WRAPPER, so the
       clear button can be a real sibling of the input and still look like it is inside the field.
       That matters for the remote: as siblings their boxes lie next to each other, so Right at the
       end of the text reaches the button geometrically. spatialnav only releases a text field once
       the caret sits at its edge, so typing and correcting still work exactly as before.
       The button only exists while something is typed — its whole purpose is emptying a long entry
       without holding Backspace on the remote or leaving the view and coming back. -->
  <div class="mb-8 shrink-0 relative flex items-center bg-gray-800 rounded-2xl border-2 border-transparent
              focus-within:border-white shadow-xl">
    {#if isLoading && standing}
      <div class="w-8 h-8 absolute left-6 top-1/2 -mt-4 border-4 border-blue-500 border-t-transparent rounded-full animate-spin pointer-events-none"></div>
    {:else}
      <svg class="w-8 h-8 absolute left-6 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>
      </svg>
    {/if}
    <input
      bind:this={searchInput}
      bind:value={query}
      oninput={onSearchInput}
      type="text"
      placeholder={i18n.t.searchPlaceholder}
      class="flex-1 min-w-0 bg-transparent text-white text-3xl pl-20 pr-4 py-6 rounded-2xl
             focus:outline-none placeholder-gray-500"
    />
    {#if query.length > 0}
      <button onclick={reset} aria-label={i18n.t.clearSearch} {@attach hint()}
        class="mr-4 shrink-0 w-14 h-14 rounded-full flex items-center justify-center text-gray-400
               hover:bg-gray-700 hover:text-white focus:bg-gray-700 focus:text-white
               focus:outline-none focus:ring-4 focus:ring-white">
        <svg class="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/>
        </svg>
      </button>
    {/if}
  </div>

  <!-- SEARCH HISTORY -->
  {#if query.trim().length < 2 && searchHistory.length > 0}
    <div class="mb-8 flex flex-col gap-4">
      <div class="px-2">
        <h2 class="text-xl font-bold text-gray-400 uppercase tracking-wider">{i18n.t.searchHistory}</h2>
      </div>
      <div class="flex flex-wrap gap-4 px-2">
        {#each searchHistory as term (term)}
          <button onclick={() => useHistory(term)}
            class="max-w-[22rem] truncate bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-gray-300 focus:text-white
                   px-6 py-3 rounded-full font-bold focus:outline-none focus:ring-4 focus:ring-blue-500 border border-gray-700">
            {term}
          </button>
        {/each}
        <!-- Clear history: as the LAST element of the pill row → reachable via D-pad to the right of the
             last term (previously top right in the header, which you couldn't reach). -->
        <button onclick={clearHistory}
          class="flex items-center gap-2 bg-gray-800 hover:bg-red-900/80 focus:bg-red-900/80 text-gray-400 hover:text-red-200 focus:text-red-200
                 px-6 py-3 rounded-full text-sm font-bold focus:outline-none focus:ring-4 focus:ring-red-500 border border-gray-700 shrink-0">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
          </svg>
          {i18n.t.clearHistory}
        </button>
      </div>
    </div>
  {/if}

  <!-- One result row (§142: series, films and episodes spelled it out three times). `wide` = episodes: landscape
       stills, and the series with its episode code as the second line instead of the year. -->
  {#snippet resultRow(heading, list, wide = false)}
    {#if list.length > 0}
      <div>
        <h2 class="text-3xl font-bold text-white mb-6 px-2">{heading}</h2>
        <div data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-4 px-2">
          {#each list as it (it.Id)}
            {const img = $derived(getItemImageUrl(it, wide ? 'landscape' : 'portrait'))}
            {const sub = $derived(wide ? [it.SeriesName, episodeCode(it)].filter(Boolean).join(' · ') : getItemSubtitle(it))}
            <button onclick={() => leaveTo(onOpenDetails, it)} data-item-id={it.Id} data-type={it.Type}
              {@attach longPress()} onlongpress={() => onContextMenu?.(it)} class="shrink-0 {wide ? 'w-80' : 'w-48'} scroll-m-4 group isolate focus:outline-none text-left">
              <div class="{wide ? 'aspect-video' : 'aspect-[2/3]'} w-full bg-gray-800 rounded-lg overflow-hidden border-4 border-transparent group-focus:border-white scale-100 group-focus:scale-105 group-focus:focus-glow transition-transform duration-200 shadow-xl relative">
                {#if img}<img src={img} {@attach blurUp(itemBlurHash(it))} alt={it.Name} class="w-full h-full object-cover" loading="lazy" />{/if}
                <CardStatus item={it} />
              </div>
              <div class="mt-3 flex flex-col w-full overflow-hidden">
                <span class="text-sm font-bold text-gray-300 group-focus:text-white truncate">{it.Name}</span>
                {#if sub}<span class="text-xs text-gray-400 truncate mt-0.5">{sub}</span>{/if}
              </div>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  {/snippet}

  <!-- RESULTS -->
  {#if isLoading && !standing}
    <div bind:this={waitEl} tabindex="-1" role="status" aria-label={i18n.t.loading} class="flex-1 flex justify-center mt-20 focus:outline-none">
      <div class="w-16 h-16 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
    </div>

  {:else if searchFailed && query.trim().length >= 2}
    <PageNote text={i18n.t.searchFailed} onRetry={retrySearch} bind:retryBtn class="flex-1" />

  {:else if standing}
    <div bind:this={scrollEl} class="flex flex-col gap-12 overflow-y-auto hide-scrollbar pb-32">

      <!-- In the order of their best hit (rowOrder, §237); the people at the bottom unless they were in when it was set -->
      {#each rowOrder as row (row)}
        {#if row === 'series'}{@render resultRow(i18n.t.series, series)}
        {:else if row === 'movies'}{@render resultRow(i18n.t.movies, movies)}
        {:else if row === 'collections'}{@render resultRow(i18n.t.collections, boxSets)}
        {:else if row === 'episodes'}{@render resultRow(i18n.t.episodes, episodes, true)}
        {:else if people.length > 0}
          <div>
            <h2 class="text-3xl font-bold text-white mb-6 px-2">{i18n.t.people}</h2>
            <div data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-4 px-2">
              {#each people as p (p.Id)}
                <PersonCard person={p} onclick={() => leaveTo(onOpenPerson, p)} class="shrink-0 w-40 scroll-m-4" />
              {/each}
            </div>
          </div>
        {/if}
      {/each}

    </div>

  {:else if query.trim().length >= 2}
    <PageNote icon="search" text={i18n.t.noResults} class="flex-1" />
  {/if}

</div>

