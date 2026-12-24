<script>
  // A series' seasons as chips (2026-12-17) — the Player's episode list, and the shape the series page takes up later.
  // The shape is CHIP (utils.js, the sort chips'); a season watched to the end carries the green tick, a long name is cut.
  // The chip under the focus is picked a moment after it got there, so ◄► run along the chips without asking for every
  // season on the way; OK picks at once, and so does leaving the chips before the moment is over (► ► ▼ in one go went
  // into the season shown before, §240). A chip the POINTER focused is not picked by that — on its way across the
  // pointer touches others (focusFromPointer, as the library's filter kinds) — only by OK.
  // On the series page (§239) the chips are cards too: `onmenu` — long OK opens the season's card menu, and the chip
  // carries data-item-id, which the ways back look for; `markCurrent` — the shown season is where its focus group is
  // entered (data-group-current); `chipClass` — the chips' scroll margin there. The Player's list passes none of them.
  import { CHIP, longPress } from '../utils.js';
  import { focusFromPointer } from '../spatialnav.js';
  import { untrack } from 'svelte';

  let { seasons, current, onPick, onmenu = undefined, markCurrent = false, chipClass = '', class: cls = '' } = $props();   // seasons: [{ Id, Name, watched }]
  const press = untrack(() => onmenu) ? longPress() : null;   // read once (an attachment rebuilt mid-press loses it)
  const PICK_AFTER = 200;
  let box = $state();
  let timer = 0;
  const stop = () => { clearTimeout(timer); timer = 0; };
  $effect(() => stop);

  // The shown season's chip is in view while focus is elsewhere: thirty seasons are wider than the row (§240).
  $effect(() => {
    const on = current && seasons.length ? box?.querySelector('[aria-pressed="true"]') : null;
    if (!on || box.contains(document.activeElement)) return;
    const at = on.offsetLeft - box.firstElementChild.offsetLeft;
    if (at < box.scrollLeft || at + on.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = at - (box.clientWidth - on.offsetWidth) / 2;
  });

  function focused(e, id) {
    stop();
    const el = e.currentTarget;
    if (id === current || focusFromPointer(el)) return;
    timer = setTimeout(() => { timer = 0; if (document.activeElement === el) onPick(id); }, PICK_AFTER);
  }
  // After the press (microtask): focus stands where it went by then, and onPick can hand it on.
  function left(e, id) {
    if (!timer || !e.relatedTarget || box.contains(e.relatedTarget)) return;
    stop();
    queueMicrotask(() => { if (id !== current) onPick(id); });
  }
  function picked(id) { stop(); if (id !== current) onPick(id); }
</script>

<!-- px-3 and scroll-mx-3: room for the ring of a chip at either end, which grows by up to 8 px on focus (§260) -->
<div bind:this={box} data-focus-grid="row" class="flex gap-3 overflow-x-auto hide-scrollbar px-3 -mx-2 py-2 {cls}">
  {#each seasons as s (s.Id)}
    <button onclick={() => picked(s.Id)} onfocus={(e) => focused(e, s.Id)} onblur={(e) => left(e, s.Id)} aria-pressed={s.Id === current}
      data-season-id={s.Id} data-item-id={onmenu ? s.Id : null} data-group-current={markCurrent && s.Id === current ? '' : null}
      {@attach press} onlongpress={() => { stop(); onmenu?.(s.Id); }}
      class="{CHIP.base} gap-2 max-w-[16rem] scroll-mx-3 {chipClass} {s.Id === current ? CHIP.on : CHIP.off}">
      {#if s.watched}
        <svg class="w-4 h-4 shrink-0 {s.Id === current ? 'text-white' : 'text-green-400'}" fill="none" stroke="currentColor" stroke-width="3.5"
          stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
      {/if}
      <span class="truncate">{s.Name}</span>
    </button>
  {/each}
</div>
