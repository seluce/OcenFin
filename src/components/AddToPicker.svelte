<script>
  // Shared dialog: add a title to a collection or playlist.
  // Used by Details, Player and App (card menu). Controlled via the `mode` prop
  // (null = closed). Closing calls onClose.
  import { i18n } from '../i18n.svelte.js';
  import { focusOnMount, authHeaders, noteListAdd, LIST_MAX } from '../utils.js';
  import Dialog from './Dialog.svelte';
  import { WATCHLIST_NAME, listLabel, isWatchlistName } from '../watchlist.svelte.js';
  import { session } from '../session.svelte.js';
  import { tick, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';

  let { mode = null, item = null, selectedUser, onCreated, onClose } = $props();

  let items     = $state([]);              // existing collections/playlists
  let loading   = $state(false);
  let newName   = $state('');
  let busy      = $state(false);
  let msg       = $state('');
  let msgError  = $state(false);       // true → render the message as an error (red), otherwise success (green)
  let alreadyIn = new SvelteSet();         // reactive set: .add()/.clear() trigger updates

  // The fixed-name watchlist playlist is shown with its localized label.
  const displayName = (t) => listLabel(t.Name);
  let childrenOf = $state({});             // target ID → contained titles (deep reactivity)
  let previewWait = new SvelteSet();       // collections whose preview line is still on its way (keeps its height)

  // Load fresh on every open (the parent sets mode from null to a value); closing stops the previews still waiting.
  // Untracked: what loadList reads (the title, the profile) must not reload an open list when it changes.
  $effect(() => { if (mode) { const m = mode; untrack(() => loadList(m)); } else loadListToken++; });

  // Stale guard (pattern like in Search/Details): quickly closing + reopening the dialog
  // can overlap two loadList runs — only the most recent may write the list/spinner.
  let loadListToken = 0;

  async function loadList(m) {
    const myToken = ++loadListToken;
    items = []; newName = ''; msg = ''; msgError = false; loading = true; alreadyIn.clear(); childrenOf = {}; previewWait.clear();
    const type = m === 'collection' ? 'BoxSet' : 'Playlist';
    // Which collections already hold the title: ONE request (§198), the one Details' "Included in" makes, alongside
    // the list. Reading every collection whole for it cost the server a DTO per title in each, before anything showed.
    const held = m === 'collection' && item
      ? fetch(`${session.serverUrl}/Items/${item.Id}/Collections?UserId=${selectedUser.Id}`, { headers: authHeaders() })
          .then(r => r.ok ? r.json() : null).then(d => d && (d.Items || []).map(c => c.Id)).catch(() => null)
      : null;
    try {
      const res = await fetch(
        `${session.serverUrl}/Items?UserId=${selectedUser.Id}&Recursive=true&IncludeItemTypes=${type}&SortBy=SortName&SortOrder=Ascending&EnableImages=false&EnableUserData=false&EnableTotalRecordCount=false`,
        { headers: authHeaders() }
      );
      // The watchlist has its own dedicated button — offering it here as a target again
      // would be confusing duplication, so it is hidden from the playlist picker.
      if (res.ok) { const d = await res.json(); if (myToken !== loadListToken) return; items = (d.Items || []).filter(t => m === 'collection' || t.Name !== WATCHLIST_NAME); }
    } catch { }
    if (myToken !== loadListToken) return;
    if (m === 'collection') {
      const ids = item ? await held : [];
      if (myToken !== loadListToken) return;
      if (ids) {
        for (const id of ids) alreadyIn.add(id);
        loading = false;
        loadPreviews(items, myToken);
        return;
      }
    }
    // Playlists — no route names the playlists holding a title — and collections when that request failed: read
    // each target whole → membership (no duplicates) + a preview of what's inside
    await Promise.all(items.map(async (target) => {
      try {
        const url = m === 'collection'
          ? `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${target.Id}&EnableImages=false&EnableUserData=false&Limit=${LIST_MAX}&EnableTotalRecordCount=false`
          : `${session.serverUrl}/Playlists/${target.Id}/Items?UserId=${selectedUser.Id}&EnableImages=false&EnableUserData=false&Limit=${LIST_MAX}`;
        const r = await fetch(url, { headers: authHeaders() });
        if (r.ok) {
          const kids = (await r.json()).Items || [];
          childrenOf[target.Id] = kids;
          if (item && kids.some(k => k.Id === item.Id)) alreadyIn.add(target.Id);
        }
      } catch { }
    }));
    if (myToken === loadListToken) loading = false;
  }

  // A collection's line of titles under its name: ten of them, asked for after the list is up, a few at a time in the
  // list's order and only while this list is open — two of HTTP/1.1's six connections stay free for an add (§198).
  const PREVIEW_ASKS = 4;
  async function loadPreviews(targets, myToken) {
    for (const t of targets) previewWait.add(t.Id);
    let next = 0;
    const worker = async () => {
      while (next < targets.length && myToken === loadListToken) {
        const target = targets[next++];
        try {
          const r = await fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${target.Id}&EnableImages=false&EnableUserData=false&Limit=10&EnableTotalRecordCount=false`, { headers: authHeaders() });
          const kids = r.ok ? (await r.json()).Items || [] : null;
          if (kids && myToken === loadListToken) {
            const own = childrenOf[target.Id];   // added here while the preview was out
            childrenOf[target.Id] = own ? [...kids, ...own.filter(o => !kids.some(k => k.Id === o.Id))] : kids;
          }
        } catch { }
        if (myToken === loadListToken) previewWait.delete(target.Id);
      }
    };
    await Promise.all(Array.from({ length: PREVIEW_ASKS }, worker));
  }

  let closeBtn = $state();
  // After a successful add/create the clicked button becomes disabled (already-added / input
  // cleared) and would drop focus to <body>. Move focus to the always-enabled close button.
  async function focusClose() { await tick(); closeBtn?.focus(); }

  function close() { onClose?.(); }

  async function addTo(target) {
    if (!item || busy || alreadyIn.has(target.Id)) return;   // no duplicates
    busy = true;
    const url = mode === 'collection'
      ? `${session.serverUrl}/Collections/${target.Id}/Items?Ids=${item.Id}`
      : `${session.serverUrl}/Playlists/${target.Id}/Items?Ids=${item.Id}&UserId=${selectedUser.Id}`;
    try {
      const res = await fetch(url, { method: 'POST', headers: authHeaders() });
      if (res.ok) {
        msg = `${i18n.t.added}: ${displayName(target)}`; msgError = false;
        alreadyIn.add(target.Id);
        noteListAdd(target.Id);   // its kept page is out of date now (§171)
        childrenOf[target.Id] = [...(childrenOf[target.Id] || []), { Id: item.Id, Name: item.Name }];
        focusClose();
      } else {
        console.warn('[OcenFin] add failed', mode, res.status, await res.text().catch(() => ''));
        msg = (mode === 'collection' && res.status === 403) ? i18n.t.collectionPermissionDenied : i18n.t.actionFailed; msgError = true;
      }
    } catch (e) { console.warn('[OcenFin] add error', mode, e); msg = i18n.t.actionFailed; msgError = true; }
    busy = false;
  }

  async function createNew() {
    const name = newName.trim();
    if (!name || !item || busy) return;
    // A playlist under the watchlist's name would be taken for it (§211) — refused before anything is asked
    if (mode !== 'collection' && isWatchlistName(name)) { msg = i18n.t.watchlistNameTaken; msgError = true; return; }
    busy = true;
    // Collections still take the query form; playlists a body (12.x marks their query form obsolete),
    // private as before — the body's IsPublic defaults to TRUE.
    const req = mode === 'collection'
      ? [`${session.serverUrl}/Collections?Name=${encodeURIComponent(name)}&Ids=${item.Id}`, { method: 'POST', headers: authHeaders() }]
      : [`${session.serverUrl}/Playlists`, { method: 'POST', headers: authHeaders(),
          body: JSON.stringify({ Name: name, Ids: [item.Id], UserId: selectedUser.Id, IsPublic: false }) }];
    try {
      const res = await fetch(...req);
      if (res.ok) {
        msg = `${i18n.t.created}: ${name}`; msgError = false;
        const created = await res.json().catch(() => null);
        const newTarget = { Id: created?.Id, Name: name };
        items = [newTarget, ...items];
        if (created?.Id) {
          alreadyIn.add(created.Id);
          childrenOf[created.Id] = [{ Id: item.Id, Name: item.Name }];
        }
        newName = '';
        onCreated?.();   // the parent can refresh libraries/sidebar
        focusClose();
      } else {
        console.warn('[OcenFin] create failed', mode, res.status, await res.text().catch(() => ''));
        msg = (mode === 'collection' && res.status === 403) ? i18n.t.collectionPermissionDenied : i18n.t.actionFailed; msgError = true;
      }
    } catch (e) { console.warn('[OcenFin] create error', mode, e); msg = i18n.t.actionFailed; msgError = true; }
    busy = false;
  }

</script>

{#if mode}
  <Dialog z="z-[200]" onBack={close}>
    <div class="bg-gray-800 border border-gray-700 rounded-2xl w-full max-w-xl max-h-[85vh] overflow-y-auto hide-scrollbar shadow-2xl p-8 flex flex-col gap-5">
      <div class="flex justify-between items-center">
        <h2 class="text-3xl text-white font-bold">{mode === 'collection' ? i18n.t.addToCollection : i18n.t.addToPlaylist}</h2>
        <button bind:this={closeBtn} onclick={close} {@attach focusOnMount()} aria-label={i18n.t.close}
          class="text-gray-400 hover:text-white focus:text-white focus:outline-none focus:ring-4 focus:ring-white rounded-full p-2">
          <svg class="w-7 h-7" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>

      {#if msg}
        <div class="border rounded-lg px-4 py-3 font-semibold
          {msgError ? 'bg-red-600/20 border-red-600/40 text-red-300' : 'bg-green-600/20 border-green-600/40 text-green-300'}">{msg}</div>
      {/if}

      <!-- Create new -->
      <div class="flex gap-2">
        <input bind:value={newName} placeholder={i18n.t.createNew} maxlength="100"
          class="flex-1 bg-gray-900 text-white text-lg px-4 py-3 rounded-lg border border-gray-600 focus:outline-none focus:ring-2 focus:ring-white placeholder-gray-500"/>
        <!-- Not disabled while busy: disabling the FOCUSED button drops the focus to <body>, and on a
             failed request it stayed there — Back then bypassed this picker and went to App (in the
             player: playback ended). createNew/addTo ignore a press while busy anyway. -->
        <button onclick={createNew} disabled={!newName.trim()}
          class="bg-blue-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold px-6 py-3 rounded-lg focus:outline-none focus:ring-4 focus:ring-white transition-colors">
          {i18n.t.create}
        </button>
      </div>

      <!-- Existing -->
      {#if loading}
        <div class="text-gray-400 py-4 text-center">…</div>
      {:else if items.length}
        <div class="flex flex-col gap-1">
          {#each items as target (target.Id)}
            {@const has = alreadyIn.has(target.Id)}
            <button onclick={() => addTo(target)} disabled={has}
              class="text-left px-4 py-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white flex items-start gap-3
                     {has ? 'opacity-70 cursor-not-allowed' : 'text-gray-200 hover:bg-gray-700 focus:bg-gray-700'}">
              <svg class="w-5 h-5 shrink-0 mt-1 {has ? 'text-green-500' : 'text-gray-500'}" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                {#if has}<path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/>{:else}<path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/>{/if}
              </svg>
              <div class="flex-1 min-w-0">
                <div class="text-lg truncate {has ? 'text-gray-300' : ''}">{displayName(target)}</div>
                {#if childrenOf[target.Id]?.length}
                  <div class="text-sm text-gray-400 truncate">{childrenOf[target.Id].slice(0, 10).map(c => c.Name).join(', ')}</div>
                {:else if previewWait.has(target.Id)}
                  <div class="text-sm">&nbsp;</div>
                {/if}
                {#if has}<div class="text-sm text-green-400">{i18n.t.alreadyAdded}</div>{/if}
              </div>
            </button>
          {/each}
        </div>
      {:else}
        <div class="text-gray-500 py-2">{mode === 'collection' ? i18n.t.noCollectionsYet : i18n.t.noPlaylistsYet}</div>
      {/if}
    </div>
  </Dialog>
{/if}

