<script>
  // The loading ring, ONE for the whole app (§270) — the logo's, as the splash turns it. The caller gives size and place:
  // w-16 for a page, w-10 inside a panel, the size of the icon it stands in for on a button. `late`: only once the wait is
  // worth a sign (.late in app.css) — wherever an answer usually comes at once. Not on a button, whose icon it replaces.
  let { class: klass = 'w-16 h-16', tone = 'text-blue-500', late = false } = $props();
</script>

<div class={[tone, klass, { late }]}>
  <div class="turn animate-spin w-full h-full">
    <svg class="block w-full h-full" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="4.5" aria-hidden="true">
      <circle cx="16" cy="16" r="13.5" stroke-opacity=".25"/>
      <circle cx="16" cy="16" r="13.5" stroke-linecap="round" stroke-dasharray="23 62"/>
    </svg>
  </div>
</div>

<style>
  /* "Reduce animations" zeroes every duration, and a ring that stands still looks like an app that hangs: it says so itself. */
  .turn { animation-duration: 1.4s !important; }
</style>
