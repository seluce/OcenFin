// Marks — watched, favourite, where a title was left — and every card that shows them (CODE-HEALTH §257).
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
let dueUser = null;

// A title's marks changed on the server. `family`: its whole series did ("mark earlier episodes").
export function titleChanged(item, userId, family = false) {
  if (!item?.Id || !userId) return;
  dropAhead();
  if (dueUser !== userId) { due = []; dueUser = userId; }
  due.push({ Id: item.Id, Type: item.Type, SeriesId: item.SeriesId, SeasonId: item.SeasonId,
             family: family || item.Type === 'Series' || item.Type === 'Season' });
  if (!out) askMarks();
}
// Around whatever writes marks: the cards are asked for only once none is on its way any more — an answer from before a mark
// would take it back from the card it was just made on.
export async function sending(run) {
  out++; begun++;
  dropAhead();
  try { return await run(); }
  finally { if (!--out && due.length) askMarks(); }
}

const concerns = (x, t) => t.Id === x.Id || t.Id === x.SeriesId || t.Id === x.SeasonId
  || (x.family && (t.SeriesId || t.Id) === (x.SeriesId || x.Id));
async function askMarks() {
  const changed = due, at = begun, user = dueUser, { token } = session;
  due = [];
  const ids = new Set();
  for (const h of holders) for (const list of h.lists()) for (const t of list)
    if (t && !ids.has(t.Id) && changed.some(x => concerns(x, t))) ids.add(t.Id);
  const all = [...ids], asks = [];
  for (let i = 0; i < all.length; i += 100) asks.push(`Ids=${all.slice(i, i + 100).join(',')}`);   // 1000 ids are 33 kB of address
  // A collection's mark is its titles' (they carry no word of it)
  for (const x of changed) if (x.Type === 'BoxSet') asks.push(`ParentId=${x.Id}&Limit=${LIST_MAX}`);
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
  return sending(() => fetch(`${session.serverUrl}/${route}/${item.Id}?UserId=${userId}`, { method: on ? 'POST' : 'DELETE', headers: authHeaders(token) })
    .then(r => { if (!r.ok) console.warn(`[OcenFin] ${route} ${on ? 'POST' : 'DELETE'}: HTTP ${r.status}`); return r.ok; },
          e => { console.warn(`[OcenFin] ${route}:`, e?.message || e); return false; })
    .then(ok => { if (ok && !token) titleChanged(item, userId); return ok; }));
}
// Every favourite mark the server took, numbered (§170): the favourites' kept page asks whether the ones since it was
// kept are already on it — a title marked on a page not opened from there is not, and would pop in a moment later.
// The last 100; whoever asks about an older number gets null ("cannot tell").
const favMarks = [];
let favSeq = 0;
export const favoriteSeq = () => favSeq;
export const favoriteMarksSince = (seq) => favMarks.length && favMarks[0].seq > seq + 1 ? null : favMarks.filter(m => m.seq > seq);
export const setFavorite = (item, userId, on) => markItem('UserFavoriteItems', item, userId, on).then(ok => {
  if (ok) { favMarks.push({ seq: ++favSeq, id: item.Id, on }); if (favMarks.length > 100) favMarks.shift(); }
  return ok;
});
// token: another profile's — a shared profile's members (§208), whose marks no card here shows; none = the signed-in one
export const setPlayed = (item, userId, on, token) => markItem('UserPlayedItems', item, userId, on, token);
