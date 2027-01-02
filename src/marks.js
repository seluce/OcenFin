// Marks — watched, favourite, where a title was left — and every card that shows them (CODE-HEALTH §258).
//
// The same title stands in many places at once: rows of the home screen, a library and its cached first page, the search, a
// list kept under a title page. All of them stay mounted or cached, and each holds an object of its own from its own request —
// a mark reached only the card it was made on, and the others kept the old state until they loaded afresh.
// Now a view says which titles it holds (holdsTitles), and whatever changes a title's marks here says which one
// (setPlayed, setFavorite, sending + titleChanged): once the server has it, ONE request asks for the marks of the cards
// concerned — an episode's series and season, a series' or season's episodes too, whose counts only the server knows — and
// writes them where they differ. No card is built again.
import { onDestroy } from 'svelte';
import { session } from './session.svelte.js';
import { authHeaders, dlog, takeMark, LIST_MAX } from './utils.js';
import { dropAhead } from './ahead.js';
import { filmParts } from './parts.js';

const holders = new Set();   // { lists, take }
// Called while a view is set up. `lists` → the arrays of titles it holds right now. `take(write, ids)` writes the marks, for a
// view where one can take a card out of its row: it wraps write() in what keeps the focus.
export function holdsTitles(lists, take = (write) => write()) {
  const holder = { lists, take };
  holders.add(holder);
  onDestroy(() => holders.delete(holder));
}

let out = 0;      // marks on their way to the server
let begun = 0;    // counted as each one starts
let due = [];     // changed titles whose cards were not asked for yet
let dueUser = null, dueToken = null;   // whose they are

// For a view that asks for marks itself (the title page, CODE-HEALTH §260): an answer asked for at `at` (marksAt()) may be from
// before a mark — one went out or was answered since, or is on its way. afterMarks() runs `again` once none is any more.
let steps = 0;    // the signed-in profile's marks: counted as one goes out and as it is answered, and as a Stopped report is through
let mine = 0;     // … and how many of them are out
const waiting = new Set();
export const marksAt = () => steps;
export const markedSince = (at) => mine > 0 || steps !== at;
export const afterMarks = (again) => { if (mine) waiting.add(again); else again(); };
// The list behind a page that stands already (Back onto the favourites, a collection, a person; §260): an answer from
// before a mark brought back the title just taken out, or took its tick. Such a one is dropped and asked for once more;
// null when the page needs it no more by then (`wanted`).
export async function askBehind(ask, wanted) {
  for (;;) {
    const at = marksAt(), got = await ask();
    if (!markedSince(at)) return got;
    await new Promise(afterMarks);
    if (!wanted()) return null;
  }
}

// A title's marks changed on the server. `family`: its whole series did ("mark earlier episodes"). `watched` false: only
// its heart did, which no episode of a series and no title of a collection shares (§260).
export function titleChanged(item, userId, family = false, watched = true) {
  if (!item?.Id || !userId) return;
  steps++;
  dropAhead();
  if (dueUser !== userId || dueToken !== session.token) { due = []; dueUser = userId; dueToken = session.token; }
  due.push({ Id: item.Id, Type: item.Type, SeriesId: item.SeriesId, SeasonId: item.SeasonId, watched,
             family: watched && (family || item.Type === 'Series' || item.Type === 'Season') });
  if (!out) askMarks();
}
// What became of titles here lately, for whatever was asked for before it — a title page kept for the way back, a row still on
// its way (Details' asLeft(), §260): they showed the state from before, and Play started there. In order, the last 50.
let made = [], madeBy = null;   // { at, ids, marks }; whose sign-in they are
export function noteMarks(ids, marks) {
  if (madeBy !== session.token) { made = []; madeBy = session.token; }
  made.push({ at: steps, ids, marks });
  if (made.length > 50) made.shift();
}
// … of one title since `at` (marksAt()), null for nothing. A series' or season's watched mark is its episodes' too.
export function marksSince(it, at) {
  let marks = null;
  if (madeBy === session.token) for (const m of made)
    if (m.at > at && (m.ids.includes(it.Id) || ('Played' in m.marks && (m.ids.includes(it.SeriesId) || m.ids.includes(it.SeasonId))))) marks = { ...marks, ...m.marks };
  return marks;
}
// Around whatever writes marks: the cards are asked for only once none is on its way any more — an answer from before a mark
// would take it back from the card it was just made on. `others`: another profile's marks, which no view here shows.
export async function sending(run, others = false) {
  out++; begun++;
  if (!others) { mine++; steps++; }
  dropAhead();
  try { return await run(); }
  finally {
    if (!others) { mine--; steps++; }
    if (!mine) { const again = [...waiting]; waiting.clear(); again.forEach(f => f()); }
    if (!--out && due.length) askMarks();
  }
}

const concerns = (x, t) => t.Id === x.Id || t.Id === x.SeriesId || t.Id === x.SeasonId
  || (x.family && (t.SeriesId || t.Id) === (x.SeriesId || x.Id));
async function askMarks() {
  const changed = due, at = begun, user = dueUser, { token } = session;
  due = [];
  if (dueToken !== token) return;   // changed under the profile before this one (§260)
  const ids = new Set();
  for (const h of holders) for (const list of h.lists()) for (const t of list)
    if (t && !ids.has(t.Id) && changed.some(x => concerns(x, t))) ids.add(t.Id);
  const all = [...ids], asks = [];
  for (let i = 0; i < all.length; i += 100) asks.push(`Ids=${all.slice(i, i + 100).join(',')}`);   // 1000 ids are 33 kB of address
  // A collection marked as watched is its titles' mark (they carry no word of it)
  for (const x of changed) if (x.watched && x.Type === 'BoxSet') asks.push(`ParentId=${x.Id}&Limit=${LIST_MAX}`);
  if (!asks.length) return;
  const answers = await Promise.all(asks.map(q =>
    fetch(`${session.serverUrl}/Items?UserId=${user}&${q}&EnableImages=false&EnableTotalRecordCount=false`, { headers: authHeaders() })
      .then(r => r.ok ? r.json() : null).catch(() => null)));   // not answered: the cards stand as they were
  if (token !== session.token) return;   // another profile's cards by now
  if (begun !== at) {                    // a mark went out meanwhile: asked again with it
    due = [...changed, ...due];
    if (!out) askMarks();
    return;
  }
  if (answers.includes(null)) due = [...changed, ...due];   // asked again with the next mark (§260)
  const now = new Map(answers.flatMap(d => d?.Items || []).map(i => [i.Id, i.UserData]));
  if (!now.size) return;
  for (const { lists, take } of holders) take(() => {
    for (const list of lists()) for (const t of list) {
      const marks = t && now.get(t.Id);
      if (marks) takeMark(t, { ...marks });   // a copy each: the card menu writes into its card's
    }
  }, now);
  dlog('[marks]', changed.map(x => x.Id).join(','), '→', now.size, 'titles asked');
}

// A title's favourite and watched marks on the server (§142: five places wrote the request out). Resolves to whether
// the server took it — an error ANSWER (403, 404, 500) never throws, so `res.ok` is the test, and a network error is
// false as well. The optimistic flip and the rollback stay with the view: each has its own state to put back.
function markItem(route, item, userId, on, token) {
  const as = session.token;   // answered after a profile switch: the cards are another profile's by then (§260)
  const seen = route === 'UserPlayedItems';
  // The server writes a whole series episode by episode before it answers, and goes on when nobody waits any more (§157, §260)
  const timeout = seen && ['Series', 'Season', 'BoxSet'].includes(item.Type) ? 120000 : undefined;
  return sending(() => fetch(`${session.serverUrl}/${route}/${item.Id}?UserId=${userId}`, { method: on ? 'POST' : 'DELETE', headers: authHeaders(token), timeout })
    .then(r => { if (!r.ok) console.warn(`[OcenFin] ${route} ${on ? 'POST' : 'DELETE'}: HTTP ${r.status}`); return r.ok; },
          e => { console.warn(`[OcenFin] ${route}:`, e?.message || e); return false; })
    .then(ok => {
      if (!token && as === session.token) {
        titleChanged(item, userId, false, seen);   // refused as well: only the server knows what stands now — a guest series' episodes had lost their ticks (§260)
        if (ok) noteMarks([item.Id], seen ? { Played: on, PlaybackPositionTicks: 0, PlayedPercentage: 0 } : { IsFavorite: on });
      }
      return ok;
    }), !!token);
}
// The same mark made and taken back at once goes out one after the other (§260): side by side, a busy server could take the
// second first and keep the opposite of what the button shows.
const turns = new Map();   // "route title profile" → its last mark, until that is answered
function inTurn(route, item, userId, on, token) {
  const key = `${route} ${item.Id} ${userId}`, before = turns.get(key), ask = () => markItem(route, item, userId, on, token);
  const mark = before ? sending(() => before.then(ask), !!token) : ask();   // it counts as on its way from the press
  turns.set(key, mark);
  mark.then(() => { if (turns.get(key) === mark) turns.delete(key); });
  return mark;
}
// Every favourite mark the server took, numbered (§170): the favourites' kept page asks whether the ones since it was
// kept are already on it — a title marked on a page not opened from there is not, and would pop in a moment later.
// The last 100; whoever asks about an older number gets null ("cannot tell").
const favMarks = [];
let favSeq = 0;
export const favoriteSeq = () => favSeq;
export const favoriteMarksSince = (seq) => favMarks.length && favMarks[0].seq > seq + 1 ? null : favMarks.filter(m => m.seq > seq);
export const setFavorite = (item, userId, on) => inTurn('UserFavoriteItems', item, userId, on).then(ok => {
  if (ok) { favMarks.push({ seq: ++favSeq, id: item.Id, on }); if (favMarks.length > 100) favMarks.shift(); }
  return ok;
});
// token: another profile's — a shared profile's members (§208), whose marks no card here shows; none = the signed-in one
// A film in several files: the server marks the first one only, and a place left in the second stayed — "Resume" on a film
// just marked as watched (§297).
export const setPlayed = (item, userId, on, token) => !(item.PartCount > 1) ? inTurn('UserPlayedItems', item, userId, on, token)
  : sending(async () => {
    const ok = await inTurn('UserPlayedItems', item, userId, on, token);
    if (ok) await Promise.all((await filmParts(item, userId, token)).map(p => inTurn('UserPlayedItems', p, userId, on, token)));
    return ok;
  }, !!token);
