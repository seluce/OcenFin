<script>
  // A card of an episode row on the title page and in the Player's episode list (2026-12-17): a still (16:9, w-80) with
  // its number before the name (a series page's seasons are chips since §239, no posters any more). Top left a label
  // ("Next up", "Now playing"), top right its status (CardStatus). An episode the spoiler protection covers is blurred
  // (isSpoiler in utils.js — the caller says). Carries data-item-id, which every focus return reads. The picture comes
  // with the title page's fallbacks: a still of its own, else the episode's backdrop, else the series' poster.
  // `onmenu`: long OK opens the card menu (the title page, §238) — read once; without it OK stays a plain click (the
  // Player's list, where a held OK must still play).
  // The picture's transition is the un-blurring alone (watched from the menu): `transition-all` also faded the BlurHash's
  // background position as it went in, on the main thread, for every card (§240).
  import { getItemImageUrlWithFallbacks as getItemImageUrl, blurUp, itemBlurHash, longPress } from '../utils.js';
  import CardStatus from './CardStatus.svelte';
  import { untrack } from 'svelte';

  // `enter`: where the row is entered the first time (spatialnav's data-enter-here — the next episode, §239)
  let { item, onclick, onfocus = undefined, onmenu = undefined, label = '', spoiler = false, enter = false } = $props();
  const press = untrack(() => onmenu) ? longPress() : null;
  let img = $derived(getItemImageUrl(item, 'landscape'));
</script>

<button {onclick} {onfocus} data-item-id={item.Id} data-type={item.Type} data-enter-here={enter || null} {@attach press} onlongpress={() => onmenu?.()}
  class="shrink-0 scroll-m-4 group isolate flex flex-col focus:outline-none text-left relative w-80">
  <div class="aspect-video w-full bg-gray-800 rounded-xl overflow-hidden border-4 border-transparent group-focus:border-white group-hover:border-gray-500 scale-100 group-focus:scale-105 group-focus:focus-glow transition-transform duration-200 shadow-xl relative">
    {#if img}
      <img src={img} {@attach blurUp(itemBlurHash(item))} alt={item.Name} loading="lazy"
        class="w-full h-full object-cover transition-[filter,scale] duration-200 {spoiler ? 'blur-md scale-110' : ''}" />
    {/if}
    {#if label}
      <div class="absolute top-2 left-2 bg-blue-600 text-white text-xs font-bold px-2 py-1 rounded-md shadow-md">{label}</div>
    {/if}
    <CardStatus {item} />
  </div>
  <span class="mt-3 text-sm font-bold text-gray-300 group-focus:text-white truncate w-full">
    {#if item.IndexNumber}{item.IndexNumber}{#if item.IndexNumberEnd > item.IndexNumber}–{item.IndexNumberEnd}{/if}.&nbsp;{/if}{item.Name}
  </span>
</button>
