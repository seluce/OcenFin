<script>
  import { timeOfDay } from '../utils.js';
  import { onMount, onDestroy } from 'svelte';

  // viewState is passed to shift left in the library view (A-Z bar)
  let { viewState = '', use24h = true } = $props();   // use24h: time format from the setting

  let timeString = $state('');
  let ticker;

  function updateTime() {
    timeString = timeOfDay(new Date(), use24h);
  }

  // Language + format reactive: $effect tracks the reads in updateTime (i18n.lang inside timeOfDay, use24h)
  // and reformats the time on every change.
  $effect(() => { updateTime(); });

  // The A-Z bar is w-16 (64px): in the library view the clock moves 3rem left (right-8 → where right-20 was). By
  // translate, not by `right` — a moving `right` laid the clock out in every frame of the 300 ms, right while the library
  // builds; translate runs on the compositor (CODE-HEALTH §212).
  let shiftClass = $derived(viewState === 'library' ? '-translate-x-12' : '');

  onMount(() => {
    updateTime();
    // Sync to the full second
    const delay = 1000 - (Date.now() % 1000);
    const init  = setTimeout(() => {
      updateTime();
      ticker = setInterval(updateTime, 1000);
    }, delay);
    return () => clearTimeout(init);
  });

  onDestroy(() => clearInterval(ticker));
</script>

<div class="fixed top-6 right-8 z-[90] pointer-events-none select-none transition-transform duration-300 {shiftClass}"
  aria-hidden="true">
  <span class="text-2xl font-medium text-white/60 tabular-nums tracking-wide drop-shadow-md">
    {timeString}
  </span>
</div>
