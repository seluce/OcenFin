// SyncPlay — group playback via Jellyfin's /SyncPlay API: groups (list/create/join/leave) via
// REST + polling, playback synchronization via the WebSocket's SyncPlayCommand messages.

import { authHeaders, dlog } from './utils.js';

// ── Clock offset against the server ─────────────────────────────────────────────────────────
// Every SyncPlay timestamp is server UTC, and every comparison here used the TV's own clock. A
// television whose clock is a few seconds off therefore acted that many seconds early or late on
// every play, pause and seek — the whole group drifting by exactly the offset, with nothing in the
// interface hinting why. Outgoing Buffering/Ready reports had the same problem in reverse.
//
// Measured the way NTP does it: four samples, keep the one with the shortest round trip (the least
// distorted by network jitter), and derive the offset from the two server timestamps around it.
//
// Failure is deliberately silent and total: any error leaves the offset at 0, which is exactly the
// behaviour before this existed. The feature can improve sync or do nothing — it cannot break it.
let _clockOffset = 0;        // serverNow - localNow, in ms

// The local side is the page's start plus performance.now(), not Date.now() (§245): the TV's clock can jump while a
// group plays (it sets its time from the network or the broadcast), and every command then fired that much early or
// late until the next join. performance.now() never jumps, but may stand still while the TV sleeps — App measures
// again when the app comes back from the background while in a group. Unmeasured, the offset is 0 and this is the TV's
// clock as it was at the start.
const localNow = () => performance.timeOrigin + performance.now();

/** Server time as best we know it. Use instead of Date.now() for anything SyncPlay compares. */
export function syncNow() { return localNow() + _clockOffset; }

export async function measureClockOffset(serverUrl, token, samples = 4) {
  let best = null;
  for (let i = 0; i < samples; i++) {
    const t0 = localNow();
    let data;
    try {
      const res = await fetch(`${serverUrl}/GetUtcTime`, { headers: authHeaders(token) });
      if (!res.ok) return _clockOffset;                 // endpoint absent → keep whatever we have
      data = await res.json();
    } catch { return _clockOffset; }
    const t3 = localNow();
    const t1 = Date.parse(data?.RequestReceptionTime);
    const t2 = Date.parse(data?.ResponseTransmissionTime);
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return _clockOffset;
    const rtt    = (t3 - t0) - (t2 - t1);
    const offset = ((t1 - t0) + (t2 - t3)) / 2;
    if (!best || rtt < best.rtt) best = { rtt, offset };
  }
  if (!best) return _clockOffset;
  _clockOffset = Math.round(best.offset);
  dlog('[SyncPlay] clock offset', _clockOffset, 'ms (best round trip', Math.round(best.rtt), 'ms)');
  return _clockOffset;
}

// Registers the session as controllable — a prerequisite for SyncPlay to address the session
// within a group. Idempotent; with every socket that opens: a server that restarted has forgotten it (§260).
export async function registerSession(serverUrl, token) {
  try {
    await fetch(`${serverUrl}/Sessions/Capabilities/Full`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        PlayableMediaTypes: ['Video'],
        SupportedCommands: ['PlayState', 'Play', 'DisplayMessage'],
        SupportsMediaControl: true,
        SupportsPersistentIdentifier: true,
      }),
    });
    return true;
  } catch { return false; }
}

// Available groups incl. participants. null = no answer, which says nothing about the groups (§260).
export async function listSyncGroups(serverUrl, token) {
  try {
    const res = await fetch(`${serverUrl}/SyncPlay/List`, { headers: authHeaders(token) });
    if (!res.ok) return null;
    return await res.json();   // [{ GroupId, GroupName, Participants: [name], LastUpdatedAt }]
  } catch { return null; }
}

export async function createSyncGroup(serverUrl, token, groupName) {
  try {
    const res = await fetch(`${serverUrl}/SyncPlay/New`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ GroupName: groupName }),
    });
    return res.ok;
  } catch { return false; }
}

export async function joinSyncGroup(serverUrl, token, groupId) {
  try {
    const res = await fetch(`${serverUrl}/SyncPlay/Join`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ GroupId: groupId }),
    });
    return res.ok;
  } catch { return false; }
}

export async function leaveSyncGroup(serverUrl, token) {
  try {
    const res = await fetch(`${serverUrl}/SyncPlay/Leave`, { method: 'POST', headers: authHeaders(token) });
    return res.ok;
  } catch { return false; }
}

// WebSocket URL for real-time updates (group status + playback commands).
// http→ws, https→wss. Jellyfin pushes SyncPlayGroupUpdate / SyncPlayCommand over it.
export function syncSocketUrl(serverUrl, token, deviceId) {
  const base = serverUrl.replace(/^http/i, 'ws');
  return `${base}/socket?ApiKey=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(deviceId)}`;
}

// ── Playback synchronization ─────────────────────────────────────────────────

// One request after the other (§260): the group acts on them in the order they arrive, and two on the way at once can
// overtake each other — a Buffering behind its own Ready leaves the group waiting for this TV. Bounded far below the
// wrapper's 30 s (§157): one of them without an answer (the Wi-Fi gone for a moment) held the others back as long.
let line = Promise.resolve();
function inOrder(url, init) {
  const sent = line.then(() => fetch(url, { ...init, timeout: 5000 }));
  line = sent.catch(() => {});
  return sent;
}

// Whether the group waits for every member's Buffering/Ready report before a command takes effect.
// Create/join pass false: the group waits, and the Player sends that handshake.
export async function setSyncIgnoreWait(serverUrl, token, ignore) {
  try {
    await inOrder(`${serverUrl}/SyncPlay/SetIgnoreWait`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ IgnoreWait: ignore }),
    });
    return true;
  } catch { return false; }
}

// Sets the group queue to play (one item). The server then distributes
// a PlayQueue update to all members.
export async function setSyncQueue(serverUrl, token, itemId, startPositionTicks) {
  try {
    const res = await inOrder(`${serverUrl}/SyncPlay/SetNewQueue`, {
      method: 'POST', headers: authHeaders(token),
      body: JSON.stringify({ PlayingQueue: [itemId], PlayingItemPosition: 0, StartPositionTicks: startPositionTicks }),
    });
    return res.ok;
  } catch { return false; }
}

// Sends a local control event to the group. action: 'Pause' | 'Unpause' | 'Seek' | 'Stop'.
// Only 'Seek' carries a position; the server distributes the command to all (incl. the sender).
export async function sendSyncCommand(serverUrl, token, action, positionTicks) {
  try {
    const body = action === 'Seek' ? JSON.stringify({ PositionTicks: positionTicks }) : undefined;
    const res = await inOrder(`${serverUrl}/SyncPlay/${action}`, { method: 'POST', headers: authHeaders(token), body });
    return res.ok;
  } catch { return false; }
}

// Buffer handshake. Buffering: "I'm buffering/seeking, NOT ready" → the group waits. Ready: "I'm ready (at this
// position)" → when all are ready, the server releases playback (Unpause). One sender for both (§142); true when the
// server took it.
function sendSyncState(state, serverUrl, token, positionTicks, isPlaying, playlistItemId) {
  const body = JSON.stringify({ When: new Date(syncNow()).toISOString(), PositionTicks: positionTicks, IsPlaying: isPlaying, PlaylistItemId: playlistItemId });
  return inOrder(`${serverUrl}/SyncPlay/${state}`, { method: 'POST', headers: authHeaders(token), body })
    .then(r => r.ok, () => false);
}
export const sendSyncBuffering = (...report) => sendSyncState('Buffering', ...report);
export const sendSyncReady     = (...report) => sendSyncState('Ready', ...report);
