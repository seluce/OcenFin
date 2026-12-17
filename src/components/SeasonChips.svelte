<script>
  // A series' seasons as chips (2026-12-17) — the Player's episode list, and the shape the series page takes up later.
  // The shape is CHIP (utils.js, the sort chips'); a season watched to the end carries the green tick, a long name is cut.
  // The chip under the focus is picked a moment after it got there, so ◄► run along the chips without asking for every
  // season on the way; OK picks at once. A chip the POINTER focused is not picked by that — on its way across the
  // pointer touches others (focusFromPointer, as the library's filter kinds) — only by OK.
  import { CHIP } from '../utils.js';
  import { focusFromPointer } from '../spatialnav.js';

  let { seasons, current, onPick, class: cls = '' } = $props();   // seasons: [{ Id, Name, watched }]
  const PICK_AFTER = 200;
  let timer = 0;
  $effect(() => () => clearTimeout(timer));

  function focused(e, id) {
    clearTimeout(timer);
    const el = e.currentTarget;
    if (id === current || focusFromPointer(el)) return;
    timer = setTimeout(() => { if (document.activeElement === el) onPick(id); }, PICK_AFTER);
  }
  function picked(id) { clearTimeout(timer); if (id !== current) onPick(id); }
</script>

<div data-focus-grid="row" class="flex gap-3 overflow-x-auto hide-scrollbar px-1 py-2 {cls}">
  {#each seasons as s (s.Id)}
    <button onclick={() => picked(s.Id)} onfocus={(e) => focused(e, s.Id)} aria-pressed={s.Id === current}
      data-season-id={s.Id} class="{CHIP.base} gap-2 max-w-[16rem] {s.Id === current ? CHIP.on : CHIP.off}">
      {#if s.watched}
        <svg class="w-4 h-4 shrink-0 {s.Id === current ? 'text-white' : 'text-green-400'}" fill="none" stroke="currentColor" stroke-width="3.5"
          stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
      {/if}
      <span class="truncate">{s.Name}</span>
    </button>
  {/each}
</div>
