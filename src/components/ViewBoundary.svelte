<script>
  // A view that throws while it builds or updates (CODE-HEALTH §155) — a repeated key in server data, a field of an
  // unexpected shape — left the screen half drawn with nothing to focus; only a restart helped. Inside this boundary
  // the error goes to the log and the view gives way to a short message: Retry builds it again, Back leaves it (the
  // Back key does the same through App). Svelte catches what is thrown while rendering and in effects and
  // attachments, not in event handlers or after an await — utils.js logs those from window.
  // `onRetry` instead of building it again here: a view that reads a cache of App's (the dashboard) would only meet the
  // same answer — App drops the cache and builds it anew. `onRetried`: Retry's button is gone with the message, so App
  // brings focus into the view again unless the view takes it itself. `shown`: a view kept mounted while hidden
  // (Library, Search, the home screen) builds again when it is shown again — otherwise it reopened onto the old message,
  // unfocused; through `onRetry` where the view has one (the home screen's cache would bring the same answer, §227).
  // `trap`: over a screen not to be reached around (the Player).
  import { untrack } from 'svelte';
  import { i18n } from '../i18n.svelte.js';
  import { focusOnMount, describeError, DIALOG } from '../utils.js';
  import PageNote from './PageNote.svelte';

  let { children, name, onBack = null, onRetry = null, onRetried = null, shown = true, trap = false } = $props();

  let again = null;   // the boundary's reset while the message is up — a plain variable: reading it must not re-run
  function report(error, reset) {
    again = reset;
    console.error(`[view] ${name} failed: ${describeError(error)}`);
  }
  function retry() {
    const reset = again; again = null;
    if (onRetry) onRetry(); else reset?.();
    onRetried?.();
  }
  $effect(() => { if (shown) untrack(() => { if (again) { const reset = again; again = null; if (onRetry) onRetry(); else reset(); } }); });
</script>

<svelte:boundary onerror={report}>
  {@render children()}

  {#snippet failed()}
    <div class="h-full w-full flex items-center justify-center" data-focus-group={trap ? 'view-error' : undefined}
      data-focus-trap={trap || undefined}>
      <PageNote text={i18n.t.viewFailed} class="px-8"
        detail={i18n.t.viewFailedDesc.replace('{where}', `${i18n.t.settings} › ${i18n.t.statusSection}`)}>
        {#snippet actions()}
          <div class="flex gap-3 mt-1">
            <button onclick={retry} {@attach focusOnMount()} class="{DIALOG.primary} text-lg px-8 py-3.5">
              {i18n.t.retry}
            </button>
            {#if onBack}
              <button onclick={() => onBack()}
                class="bg-gray-700 text-white text-lg font-bold px-8 py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
                {i18n.t.back}
              </button>
            {/if}
          </div>
        {/snippet}
      </PageNote>
    </div>
  {/snippet}
</svelte:boundary>
