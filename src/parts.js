// A film (or an episode) in several files — "Film - part1.mkv", "Film - part2.mkv" (CODE-HEALTH §297).
//
// For Jellyfin the title itself IS the first file: its running time, its tracks, its marks. Every further file is an entry of
// its own with its own place to resume at, known only through /Videos/{id}/AdditionalParts; PartCount on the title says
// that there are any. The Player plays them one after the other, each as a title of its own — asFile() gives a file the
// film's name, pictures and heart — and the title page counts over all of them (wholeFilm).
import { session } from './session.svelte.js';
import { authHeaders, storeLocal, dlog } from './utils.js';

// The files after the first, in their order; [] for a title in one file and when the server did not answer.
export async function filmParts(film, userId, token) {
  if (!(film?.PartCount > 1)) return [];
  try {
    const res = await fetch(`${session.serverUrl}/Videos/${film.Id}/AdditionalParts?UserId=${userId}`, { headers: authHeaders(token) });
    if (res.ok) return (await res.json()).Items || [];
    console.warn('[parts]', film.Id, '→ HTTP', res.status);
  } catch (e) { dlog('[parts]', e?.message); }
  return [];
}

// File `index` of a film, as a title to play. PartOf = the film, from the second file on; PartIndex = "this file", so the
// Player does not look for another one to go on with.
export function asFile(film, part, index) {
  if (!index) return { ...film, PartIndex: 0 };
  const { Id, RunTimeTicks, MediaSources, MediaStreams, Chapters, Trickplay, Container, UserData } = part;
  return { ...film, Id, RunTimeTicks, MediaSources, MediaStreams, Chapters, Trickplay, Container,
           UserData: { ...UserData, IsFavorite: film.UserData?.IsFavorite }, PartOf: film, PartIndex: index };
}

// Which file a film goes on in: of those left somewhere in the middle the one played last. None: the first.
const placeIn = (file) => file?.UserData?.PlaybackPositionTicks || 0;
export function fileNow(files) {
  let now = 0;
  files.forEach((f, i) => {
    if (placeIn(f) && (!placeIn(files[now]) || (f.UserData.LastPlayedDate || '') > (files[now].UserData.LastPlayedDate || ''))) now = i;
  });
  return now;
}

// The film as one title: the running time of all files and the place in it. PartCount 1 = "these numbers are the whole film's".
export function wholeFilm(film, parts) {
  if (!parts.length) return film;
  const files = [film, ...parts], now = fileNow(files), sum = (list) => list.reduce((n, f) => n + (f.RunTimeTicks || 0), 0);
  const at = placeIn(files[now]);
  return { ...film, PartCount: 1, RunTimeTicks: sum(files), UserData: { ...film.UserData, PlaybackPositionTicks: at ? sum(files.slice(0, now)) + at : 0 } };
}

// ── Continue watching ──
// A film left in its second file comes back there as THAT file, under the file's name and without a picture, and nothing in
// the answer says which film it belongs to. So the Player notes it as it starts one, the last 50, and the row shows the film.
const KEY = 'ocenfin_film_parts';   // { part's id: [film's id, index] }, the newest last
function noted() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch { return {}; }
}
export function noteFile(file) {
  const { [file.Id]: _, ...rest } = noted();
  storeLocal(KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest).slice(-49), [file.Id, [file.PartOf.Id, file.PartIndex]]])));
}
// Once per film: both files can have a place, and the newer one stands first. PartsDone = the files before this one.
export async function filmsForParts(items, userId) {
  const known = noted(), ids = new Set(items.map(i => known[i.Id]?.[0]).filter(Boolean));
  if (!ids.size) return items;
  let films = [];
  try {
    const res = await fetch(`${session.serverUrl}/Items?UserId=${userId}&Ids=${[...ids].join(',')}&EnableImageTypes=Primary,Backdrop,Thumb&ImageTypeLimit=1&EnableTotalRecordCount=false`, { headers: authHeaders() });
    if (res.ok) films = (await res.json()).Items || [];
  } catch (e) { dlog('[parts]', e?.message); }
  const shown = items.map(i => {
    const [id, index] = known[i.Id] || [], film = films.find(f => f.Id === id);
    return film ? { ...film, RunTimeTicks: i.RunTimeTicks, UserData: { ...film.UserData, ...i.UserData, IsFavorite: film.UserData?.IsFavorite }, PartsDone: index } : i;
  });
  return shown.filter((x, i) => shown.findIndex(y => y.Id === x.Id) === i);
}
