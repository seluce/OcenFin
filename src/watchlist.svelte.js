// Watchlist — a real per-user Jellyfin playlist with a fixed, language-independent
// internal name (WATCHLIST_NAME) so the app can find it again after a language switch;
// the UI shows a localized label instead (i18n.t.watchlist). The playlist is created
// lazily on the first add (POST /Playlists creates it together with the first item).
// Removal needs the PlaylistItemId (EntryId), not the item id → entries maps
// itemId → playlistItemId. Being a real playlist it also shows up in other clients.
import { session } from './session.svelte.js';
import { i18n } from './i18n.svelte.js';
import { authHeaders, noteListAdd, LIST_MAX } from './utils.js';
import { marksAt, markedSince, afterMarks } from './marks.js';
import { playableFor } from './playback.js';

export const WATCHLIST_NAME = 'Watchlist';   // the playlist's fixed name on the server

// A list's name as the app shows it: the watchlist under its label in the app's language, everything else as it is.
export const listLabel = (name) => name === WATCHLIST_NAME ? i18n.t.watchlist : name;
// The watchlist's names (§211): the server's fixed one and its label in the app's language. A playlist under either
// would be taken for the watchlist — at the next start by name, or by the eye (a second "Merkliste" in the picker) — so
// no playlist may be renamed or created under one.
export function isWatchlistName(name) {
  const n = String(name ?? '').trim().toLocaleLowerCase(i18n.lang);
  return n === WATCHLIST_NAME.toLowerCase() || n === i18n.t.watchlist.toLocaleLowerCase(i18n.lang);
}

export const watchlist = $state({
  playlistId: null,
  entries: {},       // { [itemId]: playlistItemId }
  items: [],         // full playlist items — feeds the dashboard row reactively
  loaded: false,     // this profile's first load is through (found, none yet, or failed) — the dashboard
                     // holds the rows below the watchlist until then (CODE-HEALTH §106)
  made: 0,           // counted up when a first bookmark made the playlist: App asks for the libraries again (§260)
});

let currentUserId = null;
let initSeq = 0;     // the newest initWatchlist() — only it may report the load as through
let unsure = true;   // whether the server has a watchlist is not known: the look for it got no answer (§260)
// Bookmark changes made here (§181). A list asked for before a change, or while one is on its way, can tell the state
// from before it — the home screen asks on every load — and wrote that over the change: a title just taken off came
// back as bookmarked. So a list is asked for only once no change is on its way, and asked again if one started meanwhile.
let changes = 0;     // counted when a change starts and when the server has it
let busy = 0;        // changes on their way
let waiting = [];    // lists waiting for them
let creating = null; // the first bookmark on its way, which creates the list (§260)
function changeStarts() { busy++; changes++; }
function changeDone() {
  changes++;
  if (--busy) return;
  const go = waiting; waiting = [];
  for (const f of go) f();
}

// Find the user's watchlist playlist by its fixed name. Resolves to whether the server said if there is one.
async function findWatchlist(userId) {
  const res = await fetch(
    `${session.serverUrl}/Items?UserId=${userId}&IncludeItemTypes=Playlist&Recursive=true&Fields=CanDelete&EnableImages=false&EnableUserData=false&EnableTotalRecordCount=false`,
    { headers: authHeaders() }
  );
  if (!res.ok) return false;
  const d = await res.json();
  if (userId !== currentUserId) return false;   // profile switched meanwhile → discard
  if (!unsure) return true;                     // another look had its answer first, the list may have changed since
  unsure = false;
  // This profile's OWN watchlist: another user's playlist of the same name can be visible too
  // (public or shared), and adding to it fails. CanDelete is Jellyfin's "owner (or admin)".
  const pl = (d.Items || []).find(p => p.Name === WATCHLIST_NAME && p.CanDelete !== false);
  if (pl) watchlist.playlistId = pl.Id;         // none yet → created lazily on the first add
  return true;
}

// Find the watchlist and load its members. Called by App whenever the active profile changes.
export async function initWatchlist(userId) {
  const seq = ++initSeq;
  currentUserId = userId;
  watchlist.playlistId = null;
  watchlist.entries = {};
  watchlist.items = [];
  watchlist.loaded = false;
  unsure = true;
  try {
    if (await findWatchlist(userId) && watchlist.playlistId) await refreshEntries(userId);
  } catch { /* watchlist is optional — the UI simply shows nothing as bookmarked */ }
  finally { if (seq === initSeq) watchlist.loaded = true; }
}

// (Re)load the member list. The POST that adds an item does not return its EntryId,
// so after every add we re-fetch once to get the PlaylistItemId needed for removal.
async function refreshEntries(userId) {
  for (let ask = 0; ask < 3; ask++) {
    if (busy) await new Promise(f => waiting.push(f));   // never called between a change's start and its end
    const id = watchlist.playlistId;
    if (!id) return;
    const seen = changes, at = marksAt();
    const res = await fetch(
      `${session.serverUrl}/Playlists/${id}/Items?UserId=${userId}&ImageTypeLimit=1&Limit=${LIST_MAX}`,
      { headers: authHeaders() }
    );
    // Let go of meanwhile (deleted or turned into a playlist here, §211): its titles are no bookmarks any more
    if (id !== watchlist.playlistId) return;
    // Deleted in another client: forget it, so the next bookmark creates a new one instead of every
    // add failing against a playlist that no longer exists (with the icon stuck on "saved").
    if (res.status === 404 && userId === currentUserId) {
      watchlist.playlistId = null; watchlist.entries = {}; watchlist.items = [];
      return;
    }
    if (!res.ok) return;
    const d = await res.json();
    if (userId !== currentUserId || id !== watchlist.playlistId) return;
    if (seen !== changes) continue;   // a bookmark changed meanwhile — the answer may be from before it
    // … or a title was marked (§260): a film just watched stood in the home screen's row again. The last answer counts
    // whatever is out: without it a new bookmark has no entry id to take it off by.
    if (ask < 2 && markedSince(at)) { await new Promise(afterMarks); continue; }
    const map = {};
    for (const it of (d.Items || [])) map[it.Id] = it.PlaylistItemId;
    watchlist.entries = map;
    watchlist.items = d.Items || [];
    return;
  }
}

// Called by App when a playlist is deleted in the UI. If it was the watchlist itself,
// clear the local state — otherwise the bookmark icons would keep answering from the
// stale in-memory entries until the next full re-init (app reload / profile switch).
export function handlePlaylistDeleted(playlistId) {
  if (!playlistId || playlistId !== watchlist.playlistId) return;
  watchlist.playlistId = null;
  watchlist.entries = {};
  watchlist.items = [];
}
// The watchlist turned into a playlist of its own (§211): renamed on the server, so from the next start on it would
// not be found by name anyway. Let go of it now, as after a delete — bookmarks off, the home screen's row gone, and
// the next bookmark starts a new watchlist. Before, the app went on adding to the renamed list until the next start.
export const handleWatchlistConverted = handlePlaylistDeleted;

// Re-sync with the server: refreshes Played states and drops entries that were
// removed elsewhere (e.g. edited in the playlist view). Called on dashboard load.
export function refreshWatchlist(userId) {
  // The home screen of a profile just entered asks before App has named it here: initWatchlist() is about to load its list,
  // and this one is still the profile's before (§260)
  if (userId !== currentUserId) return;
  // Fire and forget, so it needs its own catch: every OTHER caller of refreshEntries() sits inside
  // a try, and a rejection here would be unhandled. It can happen without the server being down —
  // a reverse proxy answering with an HTML error page under status 200 makes res.json() throw, and
  // this app is explicitly used behind such proxies. Failing silently is right, the watchlist is
  // optional: the UI then simply shows nothing as bookmarked until the next sync.
  if (currentUserId && watchlist.playlistId) refreshEntries(currentUserId).catch(() => {});
  // The look at the start got no answer: look again (§260), or the row and the bookmarks stay away for the whole run
  else if (currentUserId && unsure && watchlist.loaded) findWatchlist(currentUserId).then(known => known && refreshEntries(currentUserId)).catch(() => {});
}

// Called by App when a playlist's members changed in the UI (remove in the playlist
// view). If it was the watchlist, re-sync so icons and the dashboard row stay honest.
export function handlePlaylistItemsChanged(playlistId) {
  if (playlistId && playlistId === watchlist.playlistId) refreshWatchlist(currentUserId);
}

// An item counts as bookmarked if it is in the playlist itself OR (for series/seasons)
// if any stored entry belongs to it — series are stored as ONE representative episode.
export function inWatchlist(itemId) {
  if (watchlist.entries[itemId]) return true;
  return watchlist.items.some(it => it.SeriesId === itemId || it.SeasonId === itemId);
}

// Series/seasons cannot live in a playlist — the server would expand them into ALL of
// their episodes (playlists are playable queues). We store ONE representative episode
// instead: the next unwatched one, falling back to the first — the same choice as Details'
// play button (playback.js: no specials, no placeholder episodes).
async function representativeEpisode(item, userId) {
  return playableFor(item, { serverUrl: session.serverUrl, userId, headers: authHeaders() });
}

// Toggle membership. Remove is optimistic; for add the icon flips immediately via a
// placeholder entry, then the refresh replaces it with the real PlaylistItemId.
export async function toggleWatchlist(item) {
  const userId = currentUserId;
  if (!userId || !item?.Id) return;
  // Everything that belongs to this item: itself, or (for series/seasons) its representative episode(s).
  const related = watchlist.items.filter(it => it.Id === item.Id || it.SeriesId === item.Id || it.SeasonId === item.Id);
  try {
    if (related.length) {
      // Remove — optimistic; a series/season may own several entries, delete them all at once.
      const ids = related.map(it => it.PlaylistItemId).filter(Boolean);
      watchlist.items = watchlist.items.filter(it => !related.includes(it));
      for (const it of related) delete watchlist.entries[it.Id];
      if (ids.length) {
        let res;
        changeStarts();
        try {
          res = await fetch(`${session.serverUrl}/Playlists/${watchlist.playlistId}/Items?EntryIds=${ids.join(',')}`,
            { method: 'DELETE', headers: authHeaders() });
        } finally { changeDone(); }
        if (!res.ok) await refreshEntries(userId);   // refused → show what the server still has
      }
    } else if (!watchlist.entries[item.Id]) {
      watchlist.entries[item.Id] = 'pending';   // instant icon feedback; refresh replaces it
      changeStarts();
      try {
        let target = item;
        if (item.Type === 'Series' || item.Type === 'Season') {
          target = await representativeEpisode(item, userId);
          if (!target) { delete watchlist.entries[item.Id]; return; }   // series without episodes
        }
        // Not known yet whether there is one: look before creating (§260) — a second list of that name took the first
        // one's place in the app. Still no answer: nothing is created, as after a refusal below.
        if (unsure && !(await findWatchlist(userId))) { delete watchlist.entries[item.Id]; return; }
        // The first one is still being created (§260): this one goes into it — or creates one, if that failed
        while (creating) await creating;
        if (userId !== currentUserId) return;   // profile switched meanwhile: neither its list nor its token
        if (watchlist.playlistId) {
          const res = await fetch(`${session.serverUrl}/Playlists/${watchlist.playlistId}/Items?Ids=${target.Id}&UserId=${userId}`,
            { method: 'POST', headers: authHeaders() });
          // Refused: the 'pending' marker must go — it showed "saved" and, being truthy, blocked every
          // further press until a restart. A 404 means the playlist is gone: the refresh below forgets
          // it, and the next press creates a new one.
          if (!res.ok) { console.warn('[watchlist] add: HTTP', res.status); delete watchlist.entries[item.Id]; }
          else noteListAdd(watchlist.playlistId);   // the watchlist view's kept page is out of date now (§171)
        } else {
          // First ever add: creating the playlist and adding the item is one call.
          // Body, not the query form 12.x marks obsolete. IsPublic stated on purpose: the body's default
          // is TRUE, while the query form made a private playlist — the watchlist must stay private.
          let created;
          creating = new Promise(f => created = f);
          try {
            const res = await fetch(`${session.serverUrl}/Playlists`, {
              method: 'POST', headers: authHeaders(),
              body: JSON.stringify({ Name: WATCHLIST_NAME, Ids: [target.Id], UserId: userId, IsPublic: false }),
            });
            const id = res.ok && (await res.json()).Id;
            if (userId !== currentUserId) return;
            if (id) { watchlist.playlistId = id; watchlist.made++; noteListAdd('playlists'); }   // the Playlists library's next visit shows it (§260)
            // Creation failed (403/500): drop the placeholder. refreshEntries can't clean it up
            // (it early-returns while playlistId is null), the icon would show a saved state that
            // doesn't exist, and the truthy 'pending' entry would block every retry.
            else delete watchlist.entries[item.Id];
          } finally { creating = null; created(); }
        }
      } finally { changeDone(); }   // the server has it (or refused it) — before the refresh, which waits for it
      // The refresh rebuilds entries (dropping the pending marker) and items — for a
      // series the SeriesId match in inWatchlist takes over seamlessly.
      await refreshEntries(userId);
    }
  } catch {
    // Network error → drop an unconfirmed placeholder first: while no playlist exists yet,
    // refreshEntries early-returns and could never clean it up. Then re-sync with the server.
    if (watchlist.entries[item.Id] === 'pending') delete watchlist.entries[item.Id];
    refreshEntries(userId).catch(() => {});   // fire and forget inside a catch — see refreshWatchlist
  }
}
