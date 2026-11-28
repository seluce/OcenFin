<script>
  // The chips of the person page and the favourites (§166, §168, §169) — ONE place, as the library's: "Unplayed" first,
  // a filter with its icon (the library's favourites chip stands first the same way), then the three orders of
  // SORT_CHIPS; the active one again turns it round, its arrow says which way. Each sits in its view's top row, where
  // it costs no height. Without `sort` only "Unplayed" (a collection or playlist keeps its own order, §171).
  import { i18n } from '../i18n.svelte.js';
  import { SORT_CHIPS } from '../utils.js';

  let { sort = null, onSort, unseen = false, onUnseen, class: cls = '' } = $props();
  const chip = 'shrink-0 flex items-center px-5 py-2.5 rounded-full font-bold text-sm whitespace-nowrap focus:outline-none focus:ring-4 focus:ring-white transition-transform focus:scale-105';
  const tone = (on) => on ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700';
</script>

<div class="flex items-center gap-3 {cls}">
  <button onclick={onUnseen} aria-pressed={unseen} class="{chip} gap-2 {tone(unseen)}">
    <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
      <path stroke-linecap="round" stroke-linejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/>
    </svg>
    {i18n.t.filterUnplayed}
  </button>
  {#each sort ? SORT_CHIPS : [] as opt}
    <button onclick={() => onSort(opt)} class="{chip} gap-1.5 {tone(sort.by === opt.by)}">
      {i18n.t[opt.key]}
      {#if sort.by === opt.by}
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d={sort.desc ? 'M19 9l-7 7-7-7' : 'M5 15l7-7 7 7'}/>
        </svg>
      {/if}
    </button>
  {/each}
</div>
