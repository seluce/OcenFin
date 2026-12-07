<script>
  // What a page shows in place of its titles — empty, all watched, or not loaded — ONE look (CODE-HEALTH §222). There
  // were twelve, at three sizes and two greys, three of them with an icon, their Retry buttons in an older shape and
  // the view boundary's white. An icon (red for a failure, as the playback error's; a quiet grey for the rest), one
  // line, a second one if needed, and Retry in the dialogs' look. Where it stands and how tall its space is stays the
  // caller's (`class`); `inline` is the home screen's note where the rows begin. `retryBtn` is bindable, for the views
  // that hand focus to it; `busy` dims the button while a retry is out (it stays, and takes no second press — the
  // caller's handler ignores one; no fallback value, or `bind:` with the views' undefined `retryBtn` throws
  // props_invalid_value — it took the search down). `actions` replaces the Retry button (the view boundary: Retry and Back).
  import { i18n } from '../i18n.svelte.js';
  import { DIALOG, NAV_ICON_PALETTE } from '../utils.js';

  const ICONS = {
    failed: 'M12 9v3.75m0 3.75h.008M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
    seen:   'M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
    ...NAV_ICON_PALETTE,
  };

  let { icon = 'failed', text, detail = '', onRetry = null, busy = false, retryBtn = $bindable(),
        inline = false, actions = null, class: cls = '' } = $props();
  // A key of ICONS, else a path of the caller's own (a library's icon, the filter funnel)
  let d = $derived(ICONS[icon] ?? icon);
</script>

<div class="flex {inline ? 'items-center gap-5' : 'flex-col items-center justify-center gap-5 text-center'} {cls}">
  <svg class="{inline ? 'w-9 h-9' : 'w-14 h-14'} shrink-0 {icon === 'failed' ? 'text-red-400' : 'text-gray-600'}"
    fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" {d}/>
  </svg>
  <div class="max-w-3xl">
    <p class="{inline ? 'text-xl' : 'text-2xl'} font-bold text-gray-300">{text}</p>
    {#if detail}<p class="text-lg text-gray-400 mt-2">{detail}</p>{/if}
  </div>
  {#if actions}
    {@render actions()}
  {:else if onRetry}
    <button bind:this={retryBtn} onclick={onRetry}
      class="{DIALOG.primary} text-lg px-8 py-3.5 {inline ? '' : 'mt-1'} {busy ? 'opacity-60' : ''}">
      {i18n.t.retry}
    </button>
  {/if}
</div>
