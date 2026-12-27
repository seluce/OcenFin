// A title asked for before OK is pressed (CODE-HEALTH §259).
//
// The title page showed its spinner until /Items/{id} had answered — one whole round trip, on every opening. The focus says
// earlier which title comes next: a card it has rested on for REST is asked for then, and the title page (or the Player, on
// a card that plays at once) takes that answer. Moving on quickly asks nothing, and only one such request is out at a time:
// against a slow server they would otherwise take the connections the posters need.
// An answer is taken once, and by nobody after LIFE or once a mark went out (dropAhead, from marks.js) — it is from before it.
import { session } from './session.svelte.js';
import { authHeaders, clockMark, ageOf } from './utils.js';

const REST = 300, LIFE = 30000, MAX = 4;
const NO_PAGE = new Set(['BoxSet', 'Playlist']);   // they open their list, not a title page
const kept = new Map();   // user + title → { at, text, error }

const keyOf = (id, userId) => `${session.serverUrl}|${userId}|${id}`;
const fresh = (entry) => !!entry && ageOf(entry.at) < LIFE;

async function ask(id, userId) {
  const res = await fetch(`${session.serverUrl}/Items/${id}?UserId=${userId}`, { headers: authHeaders() });
  if (res.ok) return res.text();
  console.warn('[title]', id, '→ HTTP', res.status);
  if (res.status === 404) return null;
  throw new Error(`HTTP ${res.status}`);
}

// Resolves to the answer's text, null when it did not come; it stays for whoever opens the title.
export function askAhead(id, userId) {
  const key = keyOf(id, userId), had = kept.get(key);
  if (fresh(had)) return had.text;
  kept.delete(key);
  const entry = { at: clockMark(), text: null, error: null };
  entry.text = ask(id, userId).catch((e) => { entry.error = e; return null; });
  kept.set(key, entry);
  if (kept.size > MAX) kept.delete(kept.keys().next().value);
  return entry.text;
}

// The title now: the answer asked ahead, one still on its way included, else asked here. null = the server has no such title;
// throws when it did not answer or could not.
export async function titleText(id, userId) {
  const key = keyOf(id, userId), entry = kept.get(key);
  kept.delete(key);
  if (fresh(entry)) {
    const text = await entry.text;
    if (text) return text;
    if (entry.error?.name === 'TimeoutError') throw entry.error;   // no answer in 30 s — asking again doubled the wait
  }
  return ask(id, userId);
}

export const dropAhead = () => kept.clear();

// {@attach askOnRest(() => userId)} on the box the views are in. A card says what it opens with data-type. Not before the
// first key press: the start focus is nobody's choice, and the start's requests come first (§186).
export function askOnRest(userId) {
  return (box) => {
    let timer = 0, out = false, due = false;
    const rested = async () => {
      if (out) { due = true; return; }
      const card = document.activeElement?.closest('[data-item-id][data-type]');
      if (!card || !box.contains(card) || NO_PAGE.has(card.dataset.type)) return;
      out = true;
      await askAhead(card.dataset.opens || card.dataset.itemId, userId());
      out = false;
      if (due) { due = false; rested(); }
    };
    const moved = () => {
      clearTimeout(timer);
      due = false;
      if (navigator.userActivation?.hasBeenActive) timer = setTimeout(rested, REST);
    };
    box.addEventListener('focusin', moved);
    return () => { clearTimeout(timer); due = false; box.removeEventListener('focusin', moved); };
  };
}
