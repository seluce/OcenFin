<script module>
  import { pageMemory } from '../utils.js';
  // The list as it was left (§165), for the last five collections or playlists (§168: a film's "Included in" leads
  // from one to the next): Back from a title shows it at once and asks again behind it, as the person page does
  // (§164). Keyed by server, profile and list; an edit of a playlist's entries writes it too. The view's own reactive
  // list (§166), not the raw answer: a tick set on the title page or in the card menu is already on the list Back shows.
  // known: the watchlist's titles when it was asked for; hidden: "Unplayed"; adds: listAddCount() then (§171).
  const kept = pageMemory(5);   // pages { key, items, shape, known, hidden, adds }
  // The edits of playlists on their way, by the page's key (sendEdit), and a count of all of them. Here, not in the page
  // (§260): Done, Back and the list opened again is a new page, and its request must not bring the state before them.
  const runs = new Map();
  let listEdits = 0;
</script>

<script>
  import { tick, onDestroy, untrack } from 'svelte';
  import { i18n, plural } from '../i18n.svelte.js';
  import { itemBlurHash, blurUp, authHeaders, focusOnMount, getItemImageUrl, getItemSubtitle, holdCardFocus, answerShape, takeMarks, hint, isShown, listAddCount, popIcon, LIST_MAX } from '../utils.js';
  import { setFavorite, holdsTitles, askBehind } from '../marks.js';
  import { cardSteps } from '../cardsteps.svelte.js';
  import { buildPlayQueue, isContainer } from '../playback.js';
  import { watchlist, WATCHLIST_NAME, listLabel, isWatchlistName, handleWatchlistConverted } from '../watchlist.svelte.js';
  import PosterCard from './PosterCard.svelte';
  import SortChips from './SortChips.svelte';
  import PageNote from './PageNote.svelte';
  import { session } from '../session.svelte.js';

  // focusItemId: the card to land on after the parent brought us back (from Details, say). Passed
  // in rather than resolved here, because this view can be gone meanwhile (App keeps only the list view left last,
  // §256) — the memory has to live in App.svelte.
  // While one is pending the Back button does NOT grab focus on mount, or it would win the race
  // against the card, which only exists once the items have loaded.
  let {
    collection, selectedUser, focusItemId = null, focusScrollTop = 0,
    onBack, onOpenDetails, onContextMenu, onPlayVideo, onPlayQueue,
    onChildCountChanged, onPlaylistRenamed, onPlaylistDeleted,
  } = $props();
  let backBtn;   // bind:this → fallback focus when the remembered card is gone
  let scrollEl;  // own scroll container — can be gone with the view, so App remembers the offset
  // $state, unlike backBtn/scrollEl above: both of these sit inside a conditional block, so the
  // binding is written twice — the element on mount and null on destroy — and the compiler requires
  // a rune for that (verified against the compiler; being read at all makes no difference).
  let editList = $state();  // the row list in edit mode, where reordering and removing move focus
  let editBtn  = $state();  // Edit/Done, the landing when the last entry is removed

  let items     = $state([]);
  let shape     = '';              // the answer they came from, without the marks (answerShape, utils.js)
  holdsTitles(() => [items]);      // a mark made elsewhere (marks.js, §258)
  let isLoading = $state(false);
  let failed    = $state(false);   // the list did not come (§166) — "could not be loaded", not "empty"
  let retryBtn  = $state();
  let name      = $state('');

  // The watchlist (§171): a title taken out of it — in the card menu here, or on its page — goes at once. The mirror
  // (watchlist.svelte.js) drops it before the server answers and takes it back if refused. Only a title the mirror
  // held when the list was ASKED for counts as taken out: one added in another client since is not in the mirror, and
  // a refresh answered before the removal reached the server still brings the old one.
  let known = $state.raw(null);   // a Set of item ids, null = not the watchlist
  let isWatchlist = $derived(collection?.Type === 'Playlist' && !!collection.Id && collection.Id === watchlist.playlistId);
  let present = $derived.by(() => {
    if (!isWatchlist || !known) return items;
    const held = new Set(watchlist.items.map(i => i.Id));
    return items.filter(i => !known.has(i.Id) || held.has(i.Id));
  });
  const mirrorIds = () => isWatchlist ? new Set(watchlist.items.map(i => i.Id)) : null;

  // "Unplayed" (§171), the person page's (§168): what was watched when the chip was pressed stays away until it is
  // pressed again — a title watched meanwhile keeps its place, so the card Back returns to is still there. A Set of ids,
  // null = off; kept with the page. No sort chips: a collection's and a playlist's own order is the point of them.
  let hidden  = $state(null);
  let visible = $derived(hidden ? present.filter(i => !hidden.has(i.Id)) : present);
  let allSeen = $derived(!!hidden && present.length > 0 && !visible.length);
  function toggleUnseen() {
    hidden = hidden ? null : new Set(present.filter(i => i.UserData?.Played).map(i => i.Id));
    const page = kept.get(keyOf());
    if (page) page.hidden = hidden;
    // Turned off with one title left, the chip goes with the press (§260)
    tick().then(() => { if (document.activeElement === document.body) (scrollEl?.querySelector('[data-item-id]') || backBtn)?.focus(); });
  }

  // By type, in the list's own order; a playlist's 300 entries put up in steps (§165). `count` for the heading is all
  // of a group, the grid itself goes up in steps.
  const GROUPS = [
    { key: 'movies',   has: (i) => i.Type === 'Movie',   label: () => i18n.t.movies },
    { key: 'series',   has: (i) => i.Type === 'Series',  label: () => i18n.t.series },
    { key: 'episodes', has: (i) => i.Type === 'Episode', label: () => i18n.t.episodes },
    { key: 'other',    has: (i) => !['Movie', 'Series', 'Episode'].includes(i.Type), label: () => '' },
  ];
  let groups = $derived(GROUPS.map(g => ({ key: g.key, label: g.label(), items: visible.filter(g.has) }))
    .filter(g => g.items.length).map(g => ({ ...g, count: g.items.length })));
  const steps = cardSteps();
  let ordered = $derived(groups.flatMap(g => g.items));
  // What an empty one is called: it used to say "No items found in this library"
  let emptyText = $derived(collection?.Type !== 'Playlist' ? i18n.t.collectionEmpty
    : name === WATCHLIST_NAME ? i18n.t.watchlistEmpty : i18n.t.playlistEmpty);
  let emptyIcon = $derived(collection?.Type !== 'Playlist' ? 'grid' : name === WATCHLIST_NAME ? 'bookmark' : 'queue');
  let shown   = $derived(steps.slice(groups));

  const keyOf = () => `${session.serverUrl}|${selectedUser.Id}|${collection.Id}`;
  // A playlist edit writes the kept list too, and outranks a refresh that was asked before it (listEdits)
  function keepEdit(key, list) {
    const page = kept.get(key);
    if (page) page.items = list;
  }

  // Playlist management
  let playlistEditMode     = $state(false);   // edit mode (remove/reorder)
  let confirmDeletePlaylist = $state(false);
  let renamingPlaylist     = $state(false);
  let renameValue          = $state('');
  let renameError          = $state('');      // '' | 'failed' | 'taken' (a watchlist name, §211)


  // Random playback from a collection/playlist — counterpart to the series shuffle in the details.
  // Movies/episodes play directly. If the pick lands on a series/season (normal in BoxSets),
  // a random episode is drawn from it (specials/season 0 excluded), because a
  // series itself isn't playable. Uniformly distributed, incl. already watched (comfort rewatch).
  // Both starts below wait on the server; Back meanwhile, another list or a title page opened over this one (it stays
  // mounted under it, §256) must not have the Player pop up afterwards.
  // While they wait the button spins and a second press does nothing; a series that could not be listed starts nothing
  // and says so beside the buttons (§176) — Shuffle did not spin, and either just stopped.
  let alive = true;
  onDestroy(() => { alive = false; });
  const stillOn = (id) => alive && id === loadedId && isShown(scrollEl);
  let busy       = $state(null);    // 'all' | 'random' | null — the button that spins
  let playFailed = $state(false);
  async function playRandom() {
    if (!visible.length || busy) return;
    playFailed = false;
    const from = visible.filter(i => !isContainer(i)), pick = from[Math.floor(Math.random() * from.length)];
    if (!pick) { playFailed = true; return; }
    if (pick.Type === 'Series' || pick.Type === 'Season') {
      // Same expansion as playAll: buildPlayQueue resolves series/seasons to episodes with the
      // shared specials rule; the random draw ignores its ordering. Was an inline copy of that
      // query — the third one in the codebase.
      const on = loadedId;
      busy = 'random';
      let pool = null;
      try { pool = await buildPlayQueue([pick], { serverUrl: session.serverUrl, userId: selectedUser.Id, headers: authHeaders() }); }
      finally { busy = null; }
      if (!stillOn(on)) return;   // left meanwhile — no Player popping up over another view
      if (!pool) { playFailed = true; return; }
      if (pool.length) onPlayVideo?.({ item: pool[Math.floor(Math.random() * pool.length)], audioIndex: -1, subtitleIndex: -1 });
      else playFailed = true;
    } else {
      onPlayVideo?.({ item: pick, audioIndex: -1, subtitleIndex: -1 });
    }
  }

  // "Play all": resolve the elements in list order into a flat queue.
  // Series/seasons are expanded into their episodes (without specials, in season/episode
  // order) — the same resolution as the random button, just ordered instead of drawn.
  // Playback with advancing is handled by App (playQueue) + Player (queueNext). Both play what is shown (§171).
  async function playAll() {
    if (!visible.length || busy) return;
    playFailed = false;
    const on = loadedId;
    busy = 'all';
    let queue = null;
    try { queue = await buildPlayQueue(visible, { serverUrl: session.serverUrl, userId: selectedUser.Id, headers: authHeaders() }); }
    finally { busy = null; }
    if (!stillOn(on)) return;
    if (!queue) { playFailed = true; return; }
    if (queue.length) onPlayQueue?.(queue); else playFailed = true;   // nothing in it to play (§260)
  }

  // What this profile may do with the playlist. Jellyfin: renaming and editing the entries is for
  // its owner or a share with edit rights, deleting for the owner or an administrator (the item's
  // CanDelete says exactly that). Edit and Delete used to be offered on every playlist, other
  // users' shared ones included, and the server's refusal went unseen. Optimistic until known.
  let canEdit   = $state(true);
  let canDelete = $state(true);
  async function loadPlaylistRights(id) {
    canEdit = canDelete = true;
    const norm = (v) => String(v || '').replace(/-/g, '').toLowerCase();
    try {
      // One title by id always comes with every field, CanDelete included (the route has no Fields parameter, §129).
      const r = await fetch(`${session.serverUrl}/Items/${id}?UserId=${selectedUser.Id}`, { headers: authHeaders() });
      if (!r.ok || id !== loadedId) return;
      const owner = (await r.json()).CanDelete;
      if (id !== loadedId || owner !== false) return;   // owner/admin, or unknown → leave everything on
      canDelete = false; confirmDeletePlaylist = false;
      handOn();
      const p = await fetch(`${session.serverUrl}/Playlists/${id}`, { headers: authHeaders() });
      const shares = p.ok ? ((await p.json()).Shares || []) : [];
      if (id !== loadedId) return;
      canEdit = shares.some(sh => sh.CanEdit && norm(sh.UserId) === norm(selectedUser.Id));
      if (!canEdit) { playlistEditMode = false; renamingPlaylist = false; confirmRemoveWatched = false; }
      handOn();
    } catch { /* stays permissive — a refusal is still reported */ }
  }
  // The rights can come late, with Edit already in use (§260): what goes with them takes its focus along
  function handOn() {
    tick().then(() => { if (document.activeElement === document.body) (editList?.querySelector('[data-rename-btn]') || editBtn || backBtn)?.focus(); });
  }

  // A collection's heart (§179), as the person page has one: favourite collections have their own row in the favourites,
  // and only the card menu could set it. Shown at once from the card that opened the page, then as the server has it —
  // a card the home screen kept can be older (the same request playlists ask for their rights). Into that card too, as
  // the person page does (§170): opened from the favourites, a collection taken out here is gone from the page Back shows.
  // Not for playlists: nothing in the app lists favourite playlists.
  let isBoxSet = $derived(collection?.Type === 'BoxSet');
  let fav = $state(false);
  let favEdits = 0;
  async function loadFavorite(id) {
    const edits = favEdits;
    try {
      const r = await fetch(`${session.serverUrl}/Items/${id}?UserId=${selectedUser.Id}`, { headers: authHeaders() });
      const d = r.ok ? await r.json() : null;
      if (d && id === loadedId && favEdits === edits) fav = !!d.UserData?.IsFavorite;
    } catch { /* the card's state stays */ }
  }
  function markFav(col, on) {
    if (col === collection) fav = on;
    if (col.UserData) col.UserData.IsFavorite = on; else col.UserData = { IsFavorite: on };
  }
  async function toggleFavorite(e) {
    favEdits++;
    const col = collection, next = !fav;
    if (next) popIcon(e?.currentTarget);
    markFav(col, next);
    if (!(await setFavorite(col, selectedUser.Id, next))) markFav(col, !next);
  }

  // `standing`: Back onto the page still standing (restoreView) — nothing is put up, only the landing and the refresh
  let loads = 0;
  async function loadCollection(standing = false, nth = 0) {
    // Superseded — a second collection opened while the first is still fetching, or this one asked again on Back while
    // the refresh before it is out: the slower, older answer must not win. Same guard as in Details/Library/Search.
    const me = ++loads, myId = collection.Id, key = keyOf(), adds = listAddCount(myId);
    if (isLoading || failed) standing = false;
    // The list as it was left, if it is this one: on screen and focused at once, the request below only brings it up
    // to date — the keyed cards stay, and so does the focus. Opened afresh after a title was added to it elsewhere, it
    // loads anew (§171): the title would pop in a moment after the page came up. Back takes it regardless.
    const page = standing ? null : kept.get(key);
    const hit = standing || !!page && (!!focusItemId || page.adds === adds);
    if (!standing) {
      name      = collection.Name;
      items     = hit ? page.items : [];
      shape     = hit ? page.shape : '';
      known     = hit ? page.known : null;
      hidden    = page ? page.hidden : null;
      isLoading = !hit;
      failed    = false;
      steps.reset();
      if (collection.Type === 'Playlist') loadPlaylistRights(myId);
    }
    // On the way back too (§260): playback started from outside leaves the page in its edit mode, where no card can take
    // the focus
    playlistEditMode = false; confirmDeletePlaylist = false; renamingPlaylist = false; editFailed = false;
    confirmRemoveWatched = false; watchedFailed = false;
    playFailed = false;
    fav = !!collection.UserData?.IsFavorite;
    if (collection.Type === 'BoxSet') loadFavorite(myId);
    if (hit) land(nth);
    // Playlists via their own endpoint (reliable + in list order),
    // collections/BoxSets via ParentId — WITHOUT SortBy: a BoxSet lists in its own order (release date
    // unless the admin set another), and any SortBy replaces it. SortName put part 3 of a trilogy
    // before part 2, and "Play all" played it that way (CODE-HEALTH §92).
    const url = collection.Type === 'Playlist'
      ? `${session.serverUrl}/Playlists/${collection.Id}/Items?UserId=${selectedUser.Id}&ImageTypeLimit=1&Limit=${LIST_MAX}`
      : `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${collection.Id}&ImageTypeLimit=1&Limit=${LIST_MAX}&EnableTotalRecordCount=false`;
    let loaded, answer, edits, mirror;
    const ask = () => { mirror = mirrorIds(); return fetch(url, { headers: authHeaders() }).then(res => res.ok ? res.text() : null); };
    // Asked once this list's edits are in, and again if one came in meanwhile: that answer may be from before it (§260)
    do {
      while (runs.has(key)) await runs.get(key).last;
      if (me !== loads || !alive) return;
      loaded = null; answer = ''; edits = listEdits;
      try {
        const text = hit ? await askBehind(ask, () => alive && me === loads) : await ask();
        if (text) { loaded = JSON.parse(text).Items || []; answer = answerShape(text); }
      } catch { /* below: a kept list stays as it was, a fresh one says so */ }
      if (me !== loads) return;
    } while (loaded && listEdits !== edits);
    // Left meanwhile (§250): the memory still takes the answer, for the next visit; the page itself is gone
    if (loaded) {
      if (hit && answer === shape && takeMarks(items, loaded)) known = mirror;   // the same titles: their marks alone
      else if (hit && alive) { holdCardFocus(scrollEl, backBtn, () => { items = loaded; known = mirror; }); steps.grow(() => ordered.length); }
      else { items = loaded; known = mirror; }
      shape = answer;
      kept.put({ key, items, shape, known, hidden, adds });
    } else if (!hit) failed = true;   // it used to show the library's "no items" line (§166)
    isLoading = false;
    // Edit pressed while the list was out (§260): its rows go up from here, the cards too, and focus stays on Done
    if (playlistEditMode) { editSteps.grow(() => present.length); steps.grow(() => ordered.length); }
    else if (!hit && alive) land();
  }
  // Another try: focus waits on Back meanwhile — the button goes with the message, and focus would fall to <body>
  function retry() {
    backBtn?.focus();
    loadCollection();
  }

  // The card a return lands on: the title itself — or, taken out of the watchlist on its page meanwhile (§171), the one
  // now standing at its place (the next in its group, the previous at its end), at the offset left. Its group's last one
  // (§180): the next group's first card, at the end the previous group's last — it fell to the first card.
  function cardFor(id) {
    if (!id) return null;
    const hit = ordered.find(i => i.Id === id);
    if (hit) return hit;
    const at = items.findIndex(i => i.Id === id);
    if (at < 0) return null;
    const rank = GROUPS.findIndex(t => t.has(items[at])), rankOf = (g) => GROUPS.findIndex(t => t.key === g.key);
    const group = groups.find(g => rankOf(g) === rank);
    if (!group) return groups.find(g => rankOf(g) > rank)?.items[0] || groups.findLast(g => rankOf(g) < rank)?.items.at(-1) || null;
    const after = group.items.find(i => items.indexOf(i) > at);
    return after || group.items.findLast(i => items.indexOf(i) < at) || null;
  }

  // Land on the card we came back from; failing that the first one, and only if the list is empty Retry or the Back
  // button. Opened FRESH there is no card to return to, but the first one is still the right place to stand — the Back
  // button holds focus while the skeletons are up (nothing else there can) and hands it on here. cardSteps' land()
  // (§243), the same landing favourites and the person page give.
  function land(nth = 0) {
    const me = loads;
    steps.land(() => scrollEl, { target: cardFor(focusItemId), nth, list: () => ordered, top: focusItemId ? focusScrollTop : null,
      still: () => me === loads, fallback: () => (retryBtn || backBtn)?.focus() });
  }

  // Reorder: optimistically local, then confirm server-side. On `present`, as the edit list shows it: a title already
  // taken out of the watchlist is gone on the server too, and the server's index counts without it.
  async function movePlaylistItem(fromIndex, toIndex) {
    const list = present;
    if (toIndex < 0 || toIndex >= list.length) return;
    const item = list[fromIndex];
    if (!item?.PlaylistItemId) return;
    const id = collection.Id;
    editFailed = false;
    const arr = [...list];
    const [moved] = arr.splice(fromIndex, 1);
    arr.splice(toIndex, 0, moved);
    const done = sendEdit(arr, 'POST', `/${item.PlaylistItemId}/Move/${toIndex}`);
    // Focus stays on the arrow pressed, for the next press (§260). The each is keyed: going down, the pressed row is the
    // one put in again in the page, which drops its focus to <body> — going up it is the other row. At either end the
    // arrow turns disabled, though it still counts as focused at this point: the opposite one takes over there.
    tick().then(() => {
      const held = document.activeElement;
      if (held && held !== document.body && !held.disabled) return;
      const down = toIndex === 0 || (toIndex > fromIndex && toIndex < arr.length - 1);
      editList?.querySelectorAll(down ? '[data-move-down]' : '[data-move-up]')[toIndex]?.focus();
    });
    if (!(await done) && id === loadedId) editFailed = true;
  }
  // A refused or failed change puts the list back as the server still has it, and says so — it used
  // to stay changed on screen only (another user's playlist answers 403).
  let editFailed = $state(false);
  // The edits go out one after another (§260): two at once could overtake each other, and each went back to the list as it
  // stood at its own press, the other's change in it or not. A refused one puts back what the server last confirmed
  // (`sure`), and what was pressed after it is not sent any more. The list's id and key are taken at the press: by the
  // time a slow server answers, `collection` can be another list — its kept page got this one's titles.
  function sendEdit(after, method, path) {
    const key = keyOf();
    if (!runs.has(key)) runs.set(key, { id: collection.Id, key, sure: items, count: present.length, left: 0, last: Promise.resolve() });
    const r = runs.get(key), url = `${session.serverUrl}/Playlists/${r.id}/Items${path}`, headers = authHeaders();
    items = after;
    listEdits++;
    keepEdit(r.key, items);
    const list = items, count = present.length;
    r.left++;
    return r.last = r.last.then(async () => {
      if (r.refused) return false;
      try {
        const res = await fetch(url, { method, headers });
        if (!res.ok) { console.warn('[OcenFin] playlist edit failed', method, res.status); r.refused = true; }
      } catch (e) { console.warn('[OcenFin] playlist edit error', method, e); r.refused = true; }
      if (!r.refused) { r.sure = list; r.count = count; r.removed ||= method === 'DELETE'; }
      if (--r.left && !r.refused) return true;
      if (runs.get(r.key) === r) runs.delete(r.key);
      listEdits++;   // a refresh asked meanwhile may be from before the edit
      if (r.refused) {
        if (r.id === loadedId) {
          const held = document.activeElement;
          items = r.sure;
          // A row put back at its place drops the focus as well (as in movePlaylistItem), and its arrow may be at an end now
          tick().then(() => { if (document.activeElement === document.body && held?.isConnected) (held.disabled ? held.parentElement.querySelector('[data-remove]') : held)?.focus(); });
        }
        keepEdit(r.key, r.sure);
      }
      // The overview tile's ChildCount — and for the watchlist its mirror, which asks the server again: only now (§180).
      // Called before the DELETE, that question could be answered first, with the entry still in: its bookmark stayed
      // set and the home screen's row kept it until the next home load.
      if (r.refused || r.removed) onChildCountChanged?.(r.id, r.count);
      return !r.refused;
    });
  }

  async function removePlaylistItem(item) {
    if (!item?.PlaylistItemId) return;
    editFailed = false;
    const gap = present.findIndex(i => i.PlaylistItemId === item.PlaylistItemId);
    const done = removeEntries([item]);
    // The pressed button dies with its row (measured: activeElement falls to <body>), and clearing
    // out several entries one after another is the normal way to use this list — so land on the row
    // that moved up into the gap, the last one if the last was removed, and on Edit once the list
    // is empty. Without this the second press of the remote already opens the sidebar.
    tick().then(() => {
      const rows = editList?.querySelectorAll('[data-remove]') || [];
      (rows[Math.min(gap, rows.length - 1)] || editBtn)?.focus();
    });
    if (!(await done)) editFailed = true;
  }

  // "Remove watched" (§179): the watchlist is the big pot and keeps what was watched (FAQ) — "Unplayed" only hides it,
  // and clearing it out took one press per entry, three buttons across each. Asked first, in place, as deleting the
  // playlist is; then gone at once, and back if the server refused (what it took stays gone). Watched as everywhere in
  // the app: the entry's own mark — a series kept in the watchlist is its one episode there (watchlist.svelte.js), the
  // home screen's row lets it go then too. Asked 100 at a time: 1000 entry ids are 33 kB of address, past what a
  // server or proxy reads (Kestrel: 8 kB).
  let watchedEntries = $derived(present.filter(i => i.UserData?.Played && i.PlaylistItemId));
  let confirmRemoveWatched = $state(false);
  // With nothing left to ask about — taken out one by one, the watchlist cleared — the question is over: still set, it took
  // the next Back for itself, unseen (§260)
  $effect(() => { if (confirmRemoveWatched && !watchedEntries.length) confirmRemoveWatched = false; });
  let watchedFailed = $state(false);
  // Takes entries out, 100 at a time — one, "Remove watched" and the watchlist's "Clear" (§211). Resolves false when the
  // server refused some while the list is still on screen: those are back then, what it took stays gone.
  async function removeEntries(entries) {
    const gone = entries.map(i => i.PlaylistItemId).filter(Boolean), id = collection.Id, sent = [];
    for (let at = 0; at < gone.length; at += 100) {
      const part = new Set(gone.slice(at, at + 100));
      sent.push(sendEdit(items.filter(i => !part.has(i.PlaylistItemId)), 'DELETE', `?EntryIds=${[...part].join(',')}`));
    }
    return (await Promise.all(sent)).every(Boolean) || id !== loadedId;
  }
  async function removeWatched() {
    if (!watchedEntries.length) return;
    editFailed = false; watchedFailed = false; confirmRemoveWatched = false;
    const done = removeEntries(watchedEntries);
    tick().then(() => editBtn?.focus());   // the confirmation and the button go — Done, at the top, takes it
    if (!(await done)) watchedFailed = true;
  }
  // "Clear watchlist" (§211) in place of "Delete playlist": every entry out, the list itself stays — the page with it,
  // and the "Playlists" library, which Jellyfin drops with its last playlist. Done takes the focus, as above.
  async function clearWatchlist() {
    confirmDeletePlaylist = false; editFailed = false; watchedFailed = false;
    const done = removeEntries(present);
    tick().then(() => editBtn?.focus());
    if (!(await done)) editFailed = true;
  }
  function endRemoveWatched() {
    confirmRemoveWatched = false;
    tick().then(() => editList?.querySelector('[data-remove-watched]')?.focus());
  }

  // Delete the whole playlist (inline confirmation in edit mode).
  async function deletePlaylist() {
    if (collection.Type !== 'Playlist') return;
    const id = collection.Id;   // by the answer another list can be open (§260)
    try {
      const res = await fetch(`${session.serverUrl}/Items/${id}`, { method: 'DELETE', headers: authHeaders() });
      if (!res.ok) { console.warn('[OcenFin] playlist delete failed', res.status); if (id === loadedId) { editFailed = true; endDeleteConfirm(); } return; }
    } catch (e) { console.warn('[OcenFin] playlist delete error', e); if (id === loadedId) { editFailed = true; endDeleteConfirm(); } return; }
    if (id === loadedId) { confirmDeletePlaylist = false; playlistEditMode = false; }
    onPlaylistDeleted?.(id);   // App: remove from the grid, reload the sidebar, navigation
  }

  // On the watchlist the same field TURNS IT INTO a playlist (§211): the app knows its watchlist by the name, so a
  // renamed one is an ordinary playlist — said beforehand, and let go of at once (bookmarks off, the next one starts a
  // new watchlist). The field starts empty there: its name on the server is the English "Watchlist".
  function startRename() {
    renameValue           = isWatchlist ? '' : name;
    confirmDeletePlaylist = false;
    renameError           = '';
    renamingPlaylist      = true;
    showManage();
  }
  // The line under the field (the hint, a refusal) belongs in view with it: focus brings only the field itself, and at
  // the end of a long list the hint stayed below the screen's edge.
  const showManage = () => tick().then(() => editList?.lastElementChild?.scrollIntoView({ block: 'nearest' }));
  async function savePlaylistName() {
    const newName = renameValue.trim(), converting = isWatchlist, id = collection.Id;
    if (!newName) return;   // nothing typed yet — the field says what goes in
    if (newName === name && !converting) { endRename(); return; }
    if (isWatchlistName(newName)) { renameError = 'taken'; showManage(); return; }
    renameError = '';
    try {
      // Playlist's own update endpoint: uses the user's ownership rights (no admin right needed).
      const res = await fetch(`${session.serverUrl}/Playlists/${id}`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ Name: newName })
      });
      if (!res.ok) { console.warn('[OcenFin] rename failed', res.status); renameError = 'failed'; showManage(); return; }
    } catch (e) { console.warn('[OcenFin] rename error', e); renameError = 'failed'; showManage(); return; }
    if (converting) handleWatchlistConverted(id);
    onPlaylistRenamed?.(id, newName);   // App: update the grid tile + sidebar
    if (id !== loadedId) return;        // another list is open by now
    name = newName;
    endRename();
  }

  // Each edit sub-state takes the control that has the focus away with it (the input, Save, Cancel,
  // the whole list), and focus fell to <body> — the next key then opened the sidebar. Closing one
  // hands the focus to the button that opened it. (§23 had covered remove and reorder only.)
  function endRename() {
    renamingPlaylist = false;
    tick().then(() => editList?.querySelector('[data-rename-btn]')?.focus());
  }
  function endDeleteConfirm() {
    confirmDeletePlaylist = false;
    tick().then(() => editList?.querySelector('[data-delete-btn]')?.focus());
  }
  // An empty watchlist has no Edit button (nothing to do there, §211): leaving edit mode lands on Back then.
  function endEditMode() {
    playlistEditMode = false;
    tick().then(() => (editBtn || backBtn)?.focus());
  }
  // Up to LIST_MAX entries (§176) — the edit list goes up in steps too, as the grid does: three buttons and a picture per
  // row, all at once for a long playlist. Its indexes stay those of `present`, it is cut from the start.
  const editSteps = cardSteps();
  let editRows = $derived(playlistEditMode ? (editSteps.slice([{ items: present }])[0]?.items ?? []) : []);
  function toggleEditMode() {
    playlistEditMode = !playlistEditMode; confirmDeletePlaylist = false; renamingPlaylist = false;
    confirmRemoveWatched = false; watchedFailed = false;
    editSteps.reset();
    if (playlistEditMode) editSteps.grow(() => present.length);
    else tick().then(() => { if (!editBtn) backBtn?.focus(); });   // Done went with the edit mode (an empty watchlist)
  }

  // Back key: first unwind the edit states, then (false) → App navigates back.
  export function handleBackKey() {
    if (confirmRemoveWatched)  { endRemoveWatched(); return true; }
    if (renamingPlaylist)      { endRename();        return true; }
    if (confirmDeletePlaylist) { endDeleteConfirm(); return true; }
    if (playlistEditMode)      { endEditMode();      return true; }
    return false;
  }

  // Loads on mount and when a different collection/playlist is opened.
  let loadedId = null;
  $effect(() => {
    if (collection && collection.Id !== loadedId) { loadedId = collection.Id; loadCollection(); }
  });
  // App: Back onto this page, which stood under what was opened from it (§256). `nth`: which card of that
  // title — a playlist can hold it twice (§260)
  export function restoreView(nth) { loadCollection(true, nth); }
  // Back takes the focus on mount only when no card is to get it. Read ONCE: as the expression
  // focusOnMount(!focusItemId) the attachment was rebuilt whenever the prop changed — and building
  // one runs it, so opening a nested collection (focusItemId → null) put focus on Back first
  // (CLAUDE.md: never feed {@attach} a value that flips).
  function focusBackOnMount(node) { if (!untrack(() => focusItemId)) node.focus(); }
</script>

<!-- -ml-24 + pl-34: the page and its glow run under the sidebar's rail to the screen's edge (§217) -->
<div bind:this={scrollEl} class="-ml-24 p-10 pl-34 pt-16 h-full overflow-y-auto hide-scrollbar ambient [scroll-padding-top:4rem]">

  <!-- Label under the poster; the card itself is shared (PosterCard). -->
  {#snippet cardCaption(item)}
    {#if item.Type === 'Episode'}
      <span class="text-sm font-bold text-gray-300 group-focus:text-white block truncate w-full mt-2">{item.SeriesName || item.Name}</span>
      <span class="text-xs text-gray-400 block truncate w-full">{getItemSubtitle(item)}</span>
    {:else}
      <span class="text-sm font-bold text-gray-300 group-focus:text-white block truncate w-full mt-2">{item.Name}</span>
      {#if getItemSubtitle(item)}<span class="text-xs text-gray-400 block truncate w-full">{getItemSubtitle(item)}</span>{/if}
    {/if}
  {/snippet}
  <!-- "Unplayed" beside Back (§171), where it costs no height, as on the person page; not while editing, where every
       entry is listed -->
  <div class="flex items-center gap-6 mb-8">
    <button onclick={onBack} bind:this={backBtn} {@attach focusBackOnMount}
      class="bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 px-6 py-2 rounded-lg text-white font-bold focus:outline-none focus:ring-4 focus:ring-white">
      {i18n.t.back}
    </button>
    {#if isBoxSet}
      <button onclick={toggleFavorite} {@attach hint()} aria-label={fav ? i18n.t.removeFavorite : i18n.t.addFavorite}
        class="w-10 h-10 rounded-lg focus:outline-none focus:ring-4 focus:ring-white flex items-center justify-center
               {fav ? 'bg-red-600 text-white' : 'bg-gray-800 text-gray-400 hover:bg-gray-700 focus:bg-gray-700'}">
        <svg class="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M11.645 20.91l-.007-.003-.022-.012a15.247 15.247 0 01-.383-.218 25.18 25.18 0 01-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0112 5.052 5.5 5.5 0 0116.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 01-4.244 3.17 15.247 15.247 0 01-.383.219l-.022.012-.007.004-.003.001a.752.752 0 01-.704 0z"/></svg>
      </button>
    {/if}
    {#if !isLoading && !playlistEditMode && (present.length > 1 || hidden)}
      <SortChips unseen={!!hidden} onUnseen={toggleUnseen} />
    {/if}
  </div>
  <!-- Title row: the name is truncated with "…" when too long (min-w-0 + truncate), icon and
       buttons are shrink-0 — so Random/Edit ALWAYS stay visible, no matter how long
       the playlist/collection name is (otherwise they'd be pushed out of view). min-h-12: as high as
       with the buttons, which come with the list (§260). -->
  <div class="flex items-center gap-4 mb-10 min-h-12">
    <svg class="w-10 h-10 shrink-0 text-blue-400" fill="currentColor" viewBox="0 0 24 24"><path d="M4 6h16v2H4zm2-4h12v2H6zm-4 8h20v10a2 2 0 01-2 2H4a2 2 0 01-2-2V10z"/></svg>
    <h1 class="text-4xl leading-[1.3] -my-[0.0944em] font-bold text-white min-w-0 truncate">{listLabel(name)}</h1>
    {#if visible.length > 0 && !playlistEditMode}
      <button onclick={playAll}
        class="ml-4 shrink-0 bg-blue-600 text-white font-bold px-6 py-3 rounded-xl
               focus:outline-none focus:ring-4 focus:ring-white flex items-center gap-2">
        {#if busy === 'all'}
          <div class="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
        {:else}
          <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
        {/if}
        {i18n.t.playAll}
      </button>
      <button onclick={playRandom}
        class="shrink-0 bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white font-bold px-6 py-3 rounded-xl
               focus:outline-none focus:ring-4 focus:ring-blue-500 flex items-center gap-2">
        {#if busy === 'random'}
          <div class="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
        {:else}
          <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24">
            <polyline points="16 3 21 3 21 8"/>
            <line x1="4" y1="20" x2="21" y2="3"/>
            <polyline points="21 16 21 21 16 21"/>
            <line x1="15" y1="15" x2="21" y2="21"/>
            <line x1="4" y1="4" x2="9" y2="9"/>
          </svg>
        {/if}
        {i18n.t.shuffle}
      </button>
    {/if}
    {#if collection?.Type === 'Playlist' && canEdit && (playlistEditMode || !isWatchlist || present.length > 0)}
      <button bind:this={editBtn}
        onclick={toggleEditMode}
        class="shrink-0 px-6 py-3 rounded-xl font-bold focus:outline-none focus:ring-4 focus:ring-white
               {playlistEditMode ? 'bg-blue-600 text-white' : 'bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white'}">
        {playlistEditMode ? i18n.t.done : i18n.t.edit}
      </button>
    {/if}
    <!-- At the row's end, beside the buttons (§176): lower than they are, so nothing moves — the name truncates
         instead -->
    {#if playFailed && !playlistEditMode}
      <p class="shrink-0 text-red-400 text-sm font-semibold">{i18n.t.actionFailed}</p>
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
  {:else if playlistEditMode}
    <div bind:this={editList} class="flex flex-col gap-2 pr-4 max-w-4xl">
      <!-- "Remove watched" above the entries, where it is reached at once — rename and delete wait below all of them -->
      {#if watchedEntries.length || watchedFailed}
        <div class="flex items-center gap-4 flex-wrap mb-2">
          {#if confirmRemoveWatched}
            <span class="text-gray-200 font-semibold">{plural('removeWatchedConfirm', watchedEntries.length)}</span>
            <button onclick={removeWatched}
              class="px-6 py-3 rounded-lg font-bold bg-red-700 hover:bg-red-600 focus:bg-red-600 text-white focus:outline-none focus:ring-4 focus:ring-white">
              {i18n.t.remove}
            </button>
            <button onclick={endRemoveWatched} {@attach focusOnMount()}
              class="px-6 py-3 rounded-lg font-bold bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white focus:outline-none focus:ring-4 focus:ring-white">
              {i18n.t.cancel}
            </button>
          {:else if watchedEntries.length}
            <button onclick={() => { watchedFailed = false; confirmRemoveWatched = true; }} data-remove-watched
              class="flex items-center gap-3 px-6 py-3 rounded-lg font-bold bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white focus:outline-none focus:ring-4 focus:ring-white">
              <svg class="w-5 h-5 text-green-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
              {i18n.t.removeWatched}
            </button>
          {/if}
          {#if watchedFailed && !confirmRemoveWatched}
            <p class="text-red-400 text-sm font-semibold">{i18n.t.actionFailed}</p>
          {/if}
        </div>
      {/if}
      {#if present.length > 0}
        {#each editRows as item, i (item.PlaylistItemId)}
          <div class="flex items-center gap-4 bg-gray-800/60 rounded-xl p-3">
            <div class="w-14 h-20 shrink-0 bg-gray-900 rounded-lg overflow-hidden">
              {#if getItemImageUrl(item)}<img src={getItemImageUrl(item)} {@attach blurUp(itemBlurHash(item))} alt={item.Name} class="w-full h-full object-cover" loading="lazy" decoding="async"/>{/if}
            </div>
            <div class="flex-1 min-w-0">
              {#if item.Type === 'Episode'}
                <div class="text-lg font-bold text-white truncate">{item.SeriesName || item.Name}</div>
                <div class="text-sm text-gray-400 truncate">{getItemSubtitle(item)}</div>
              {:else}
                <div class="text-lg font-bold text-white truncate">{item.Name}</div>
                {#if getItemSubtitle(item)}<div class="text-sm text-gray-400">{getItemSubtitle(item)}</div>{/if}
              {/if}
            </div>
            <!-- The three without text name themselves in a hint (§171), as the title page's icon buttons do -->
            <button data-ok-repeats onclick={() => movePlaylistItem(i, i - 1)} disabled={i === 0} data-move-up {@attach hint()} aria-label={i18n.t.moveUp}
              class="p-3 rounded-lg text-gray-300 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white disabled:opacity-30 disabled:cursor-not-allowed">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 15l7-7 7 7"/></svg>
            </button>
            <button data-ok-repeats onclick={() => movePlaylistItem(i, i + 1)} disabled={i === present.length - 1} data-move-down {@attach hint()} aria-label={i18n.t.moveDown}
              class="p-3 rounded-lg text-gray-300 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white disabled:opacity-30 disabled:cursor-not-allowed">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
            </button>
            <button onclick={() => removePlaylistItem(item)} data-remove {@attach hint()} aria-label={i18n.t.remove}
              class="p-3 rounded-lg text-red-400 hover:bg-red-900/40 focus:bg-red-900/40 focus:outline-none focus:ring-2 focus:ring-red-500">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 7h12M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-7 0v12a1 1 0 001 1h6a1 1 0 001-1V7"/></svg>
            </button>
          </div>
        {/each}
      {:else}
        <!-- Not loaded is not empty (§260): it stood right above the delete button of a full playlist -->
        <PageNote icon={failed ? 'failed' : emptyIcon} text={failed ? i18n.t.loadFailed : emptyText} class="py-8" />
      {/if}

      <!-- Manage playlist: rename / delete (reachable even with an empty list). On the watchlist "Turn into a playlist"
           and "Clear watchlist" (§211) — and nothing while it is empty, where neither has anything to work on. -->
      {#if !isWatchlist || present.length > 0 || renamingPlaylist}
      <div class="mt-4 border-t border-gray-700/70 pt-4 scroll-mb-10">
        {#if renamingPlaylist}
          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-3 flex-wrap">
              <input
                bind:value={renameValue}
                {@attach focusOnMount()}
                maxlength="100"
                placeholder={i18n.t.playlistNamePlaceholder}
                oninput={() => renameError = ''}
                onkeydown={(e) => { if (e.key === 'Enter') savePlaylistName(); }}
                class="flex-1 min-w-[220px] bg-gray-900 text-white text-lg px-4 py-3 rounded-lg border border-gray-600 placeholder-gray-500
                       focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
              <button onclick={savePlaylistName}
                class="px-6 py-3 rounded-lg font-bold bg-blue-600 text-white focus:outline-none focus:ring-4 focus:ring-white">
                {isWatchlist ? i18n.t.watchlistConvertDo : i18n.t.save}
              </button>
              <button onclick={endRename}
                class="px-6 py-3 rounded-lg font-bold bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white focus:outline-none focus:ring-4 focus:ring-white">
                {i18n.t.cancel}
              </button>
            </div>
            {#if renameError}
              <p class="text-red-400 text-sm font-semibold">{renameError === 'taken' ? i18n.t.watchlistNameTaken : i18n.t.actionFailed}</p>
            {:else if isWatchlist}
              <p class="text-gray-400 text-sm">{i18n.t.watchlistConvertHint}</p>
            {/if}
          </div>
        {:else if confirmDeletePlaylist}
          <div class="flex items-center gap-4 flex-wrap">
            <span class="text-gray-200 font-semibold">{isWatchlist ? i18n.t.watchlistClearConfirm : i18n.t.deletePlaylistConfirm}</span>
            <button onclick={isWatchlist ? clearWatchlist : deletePlaylist}
              class="px-6 py-3 rounded-lg font-bold bg-red-700 hover:bg-red-600 focus:bg-red-600 text-white focus:outline-none focus:ring-4 focus:ring-white">
              {isWatchlist ? i18n.t.watchlistClear : i18n.t.deletePlaylist}
            </button>
            <button onclick={endDeleteConfirm} {@attach focusOnMount()}
              class="px-6 py-3 rounded-lg font-bold bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white focus:outline-none focus:ring-4 focus:ring-white">
              {i18n.t.cancel}
            </button>
          </div>
        {:else}
          <div class="flex items-center gap-3 flex-wrap">
            <button onclick={startRename} data-rename-btn
              class="flex items-center gap-3 px-6 py-3 rounded-lg font-bold bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white focus:outline-none focus:ring-4 focus:ring-white">
              {#if isWatchlist}
                <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5"/></svg>
                {i18n.t.watchlistConvert}
              {:else}
                <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                {i18n.t.renamePlaylist}
              {/if}
            </button>
            {#if canDelete}
            <button onclick={() => confirmDeletePlaylist = true} data-delete-btn
              class="flex items-center gap-3 px-6 py-3 rounded-lg font-bold bg-red-900/40 hover:bg-red-900/60 focus:bg-red-900/60 text-red-300 hover:text-white focus:text-white focus:outline-none focus:ring-4 focus:ring-red-500">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 7h12M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-7 0v12a1 1 0 001 1h6a1 1 0 001-1V7"/></svg>
              {isWatchlist ? i18n.t.watchlistClear : i18n.t.deletePlaylist}
            </button>
            {/if}
          </div>
        {/if}
        {#if editFailed}
          <p class="text-red-400 text-sm font-semibold mt-3">{i18n.t.actionFailed}</p>
        {/if}
      </div>
      {/if}
    </div>
  {:else if allSeen}
    <PageNote icon="seen" text={i18n.t.listAllSeen} class="h-64" />
  {:else if visible.length > 0}
    <!-- Headings as the person page's and the favourites', with the count (§171): they were a size larger and stood
         10 px right of the cards' edge -->
    <div class="flex flex-col gap-10 pr-4">
      {#each shown as group (group.key)}
        <div>
          {#if group.label}
            <h2 class="text-2xl font-bold text-white mb-4">{group.label}<span class="ml-3 text-gray-500 tabular-nums">{group.count}</span></h2>
          {/if}
          <div data-focus-grid class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-6">
            {#each group.items as item (item.PlaylistItemId ?? item.Id)}
              <PosterCard {item} {onOpenDetails} {onContextMenu} caption={cardCaption} />
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {:else if failed}
    <PageNote text={i18n.t.loadFailed} onRetry={retry} bind:retryBtn class="h-64" />
  {:else}
    <PageNote icon={emptyIcon} text={emptyText} class="h-64" />
  {/if}
</div>
