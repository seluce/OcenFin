<script>
  import { tick } from 'svelte';
  import { i18n } from '../i18n.svelte.js';
  import { focusOnMount, DIALOG } from '../utils.js';
  import Dialog from './Dialog.svelte';

  let {
    group   = null,   // current group { GroupId, GroupName, Participants: [name] } or null
    groups  = [],     // available groups
    loading = false,
    error   = '',     // the server refused create/join (App: syncCreate/syncJoin)
    onClose, onLeave, onCreate, onRefresh, onJoin,   // callback props
  } = $props();

  // The group whose row has focus can end (§260). Then to Refresh: on "Create group" or the next group's row an OK already
  // on its way would do something nobody meant. A row that only changed its place takes its focus back.
  let refreshBtn = $state();
  $effect.pre(() => {
    void groups;
    const el = document.activeElement;
    tick().then(() => { if (el !== document.body && document.activeElement === document.body) (el?.isConnected ? el : refreshBtn)?.focus(); });
  });
</script>

<!-- Back is App's, a click on the darkening closes it too; no Close button (§220). -->
<Dialog z="z-[130]" onBackdrop={() => onClose?.()}>
  <div class="{DIALOG.panel} w-full max-w-2xl max-h-[85vh] overflow-y-auto hide-scrollbar p-8 flex flex-col gap-7">

    <div class="flex items-start gap-4">
      <svg class="w-10 h-10 text-blue-400 shrink-0 mt-1" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z"/>
      </svg>
      <div>
        <h2 class={DIALOG.title}>{i18n.t.syncPlay}</h2>
        <p class="text-gray-400 text-lg mt-1">{i18n.t.syncPlayIntro}</p>
      </div>
    </div>

    {#if group}
      <!-- In a group: its name, the members, leave -->
      <div class="flex flex-col gap-1">
        <span class={DIALOG.heading}>{i18n.t.syncGroupActive}</span>
        <span class="text-2xl font-bold text-white">{group.GroupName}</span>
      </div>
      <div class="flex flex-col gap-1">
        <span class={DIALOG.heading}>{i18n.t.groupMembers}</span>
        <!-- no key: one profile on two TVs is the same name twice -->
        {#each (group.Participants || []) as p}
          <span class="text-xl text-gray-200">{p}</span>
        {/each}
      </div>
      <button onclick={() => onLeave?.()} {@attach focusOnMount()}
        class="w-full bg-red-800 hover:bg-red-700 focus:bg-red-700 text-white font-bold text-xl py-4 rounded-xl
               focus:outline-none focus:ring-4 focus:ring-white">
        {i18n.t.leaveGroup}
      </button>
    {:else}
      <!-- Not in a group: create one, or join one of the list (a whole row is the button) -->
      <button onclick={() => onCreate?.()} {@attach focusOnMount()}
        class="{DIALOG.primary} w-full text-xl py-4 flex items-center justify-center gap-3">
        <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/>
        </svg>
        {i18n.t.createGroup}
      </button>

      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-4">
          <span class={DIALOG.heading}>{i18n.t.availableGroups}</span>
          <button bind:this={refreshBtn} onclick={() => onRefresh?.()} class="{DIALOG.quiet} text-base px-4 py-2 flex items-center gap-2">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>
            {i18n.t.refresh}
          </button>
        </div>
        {#if groups.length > 0}
          {#each groups as g (g.GroupId)}
            <button onclick={() => onJoin?.(g.GroupId)} data-secret
              class="w-full flex items-center gap-4 px-5 py-4 rounded-xl text-left hover:bg-gray-700 focus:bg-gray-700
                     focus:outline-none focus:ring-4 focus:ring-white">
              <span class="flex-1 min-w-0">
                <span class="block text-xl font-bold text-white truncate">{g.GroupName}</span>
                <span class="block text-base text-gray-400 truncate">{(g.Participants || []).join(', ')}</span>
              </span>
              <span class="shrink-0 text-lg font-bold text-blue-400">{i18n.t.joinGroup}</span>
            </button>
          {/each}
        {:else}
          <p class="text-gray-400 text-lg text-center py-6">{loading ? '…' : i18n.t.noSyncGroups}</p>
        {/if}
      </div>
    {/if}

    {#if error}<p class="text-red-400 text-lg font-semibold text-center">{error}</p>{/if}
  </div>
</Dialog>
