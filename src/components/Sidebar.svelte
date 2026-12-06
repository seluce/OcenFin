<script>
  import { tick } from 'svelte';
  import { i18n } from '../i18n.svelte.js';
  import { isBackKey, focusOnMount, buildNavEntries, applyNavConfig, userImageUrl } from '../utils.js';
  import AppMark from './AppMark.svelte';

  let {
    selectedUser,
    viewState,
    activeLibraryId = null,    // ID of the currently open library (for the active state)
    libraries = [],            // the profile's real libraries (dynamic entries)
    navOrder = [],             // the profile's entry order
    navHidden = [],            // hidden entries (locked ones stay visible)
    navIcons = {},             // per-entry chosen icons {entryId: paletteKey}
    showLogo = true,           // logo at the top of the sidebar (setting, opt-out)
    onNavigate, onNavigateLibrary, onSwitchUser, onLogOutServer,   // callback props
    onProfileMenu,             // the menu opened: App preloads the profile picker (preloadProfiles)
  } = $props();

  let isExpanded      = $state(false);
  let showProfileMenu = $state(false);
  let profileButton;   // for focus return after closing the menu (bind:this)

  // Active entry: fixed views via viewState, libraries via their ID.
  let activeNavId = $derived(
    viewState === 'dashboard' ? 'dashboard' :
    viewState === 'search'    ? 'search'    :
    viewState === 'favorites' ? 'favorites' :
    viewState === 'settings'  ? 'settings'  :
    viewState === 'library'   ? 'lib:' + activeLibraryId : ''
  );

  // Entries from the shared source (utils): fixed views + real libraries,
  // in profile order, hidden ones removed. Click depends on the kind (view/library).
  let navItems = $derived(
    applyNavConfig(buildNavEntries(libraries, i18n.t, navIcons), navOrder, navHidden).filter(e => !e.hidden)
  );
  function activate(entry) {
    if (entry.kind === 'library') onNavigateLibrary?.(entry.lib);
    else                          onNavigate?.(entry.target);
  }

  function handleFocusOut(e) {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      isExpanded      = false;
      showProfileMenu = false;
    }
  }

  function handleNavKeyDown(e) {
    if (showProfileMenu && isBackKey(e)) {
      e.stopPropagation();
      showProfileMenu = false;
      // Focus back on the profile button (D-pad orientation) — once the flyout is gone. While it is still in the page
      // its trap pulls any focus outside it back in (spatialnav), onto a button removed a moment later: focus ended
      // on <body>, the bar closed, and nothing on screen was focused (§143).
      tick().then(() => profileButton?.focus());
    }
  }
</script>

<svelte:window onclick={() => showProfileMenu = false} />

<!-- Fixed placeholder (w-24): keeps the flex layout constant so the content does NOT
     reflow on expand (the main source of jank). The visible bar sits
     absolutely on top and overlaps the content when expanded (like modern TV apps).
     The sidebar expands on focus/hover of its child buttons (a container-level enhancement) and
     delegates D-pad keys to the nav manager. It stays a <nav> landmark; an interactive role would
     misrepresent a navigation region that holds multiple buttons. It is also the focus group, so
     spatialnav measures the group by the collapsed column whatever the bar's state.
     Hover = a pointer that really MOVES over it, not mouseenter (CODE-HEALTH §122): Chrome for Testing 132 (webOS 26's
     engine) reports a resting cursor as entering whatever lies at (0,0) right at start, which is this bar. LG's own
     webOS 26 build (simulator) does not, but a hover is a moving pointer either way, as for spatialnav's focus. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<nav
  data-focus-group="sidebar"
  class="h-full w-24 shrink-0 relative z-40"
  onfocusin={() => isExpanded = true}
  onfocusout={handleFocusOut}
  onpointermove={(e) => { if (!isExpanded && (e.movementX || e.movementY)) isExpanded = true; }}
  onmouseleave={() => { isExpanded = false; showProfileMenu = false; }}
  onkeydown={handleNavKeyDown}
>
  <!-- Opening and closing MOVE things, nothing changes its size (CODE-HEALTH §212). The bar is a w-72 panel that clips
       its content (overflow-clip, not hidden: a hidden box scrolls, and focusing a row would scroll it sideways); closed,
       it sits 12rem to the left, so its last 6rem — the border included — are the visible column. Its content is pushed
       back by the same 12rem and stays put on screen while the panel's edge travels over it. Both are transforms with the
       same timing, so the compositor runs the 300 ms on its own: the old width transition laid out, painted and layerized
       the page in every frame of it. The edge shadow (a gradient, never a blurred box-shadow) travels with the edge. -->
  <div class="absolute inset-y-0 left-24 w-6 bg-gradient-to-r from-black/35 to-transparent pointer-events-none
              transition-[transform,opacity] duration-300 ease-in-out {isExpanded ? 'opacity-100' : 'opacity-0'}"
       style:transform={isExpanded ? 'translateX(12rem)' : 'translateX(0)'} aria-hidden="true"></div>
  <div class="absolute top-0 left-0 h-full w-72 overflow-clip bg-gray-900 border-r border-gray-800 transition-transform duration-300 ease-in-out"
       style:transform={isExpanded ? 'translateX(0)' : 'translateX(-12rem)'}>
  <div class="h-full w-full flex flex-col pt-8 pb-8 transition-transform duration-300 ease-in-out"
       style:transform={isExpanded ? 'translateX(0)' : 'translateX(12rem)'}>

  <!-- LOGO + NAME (above the profile) — hideable via a setting -->
  <!-- ml-1.5 centres the mark on the column axis the avatar and the nav icons share (3rem): same px-5
       as the profile button, but 2.75rem wide against the avatar's 3.5rem — so without it, the
       collapsed bar showed the logo 0.375rem left of everything below it. -->
  {#if showLogo}
  <div class="w-full px-5 mb-5 flex items-center gap-3 select-none">
    <AppMark class="w-11 h-11 shrink-0 drop-shadow ml-1.5" />
    <span class="text-2xl font-bold tracking-wide text-white overflow-hidden whitespace-nowrap transition-opacity duration-300
                 {isExpanded ? 'opacity-100' : 'opacity-0'}">OcenFin</span>
  </div>
  {/if}

  <!-- PROFILE BUTTON -->
  <button
    bind:this={profileButton}
    onclick={(e) => { e.stopPropagation(); showProfileMenu = !showProfileMenu; if (showProfileMenu) onProfileMenu?.(); }}
    class="group w-full px-5 mb-6 focus:outline-none flex items-center gap-4 relative"
  >
    <div class="w-14 h-14 shrink-0 rounded-full overflow-hidden border-4 border-transparent
                group-focus:border-blue-500 shadow-md">
      {#if userImageUrl(selectedUser)}
        <img src={userImageUrl(selectedUser)} alt={i18n.t.profile} class="w-full h-full object-cover" />
      {:else}
        <div class="w-full h-full bg-gray-700 flex items-center justify-center">
          <span class="text-xl font-bold">{selectedUser.Name?.[0] ?? '?'}</span>
        </div>
      {/if}
    </div>
    <div class="overflow-hidden whitespace-nowrap transition-opacity duration-300
                {isExpanded ? 'opacity-100' : 'opacity-0'}">
      <span class="text-xl font-bold text-gray-300 group-focus:text-white">{selectedUser.Name}</span>
    </div>
  </button>

  <!-- NAV BUTTONS -->
  <!-- A row is always full width. Its right END travels with the panel's edge: .sb-cap, a 2rem box that moves with the
       panel (translateX(-12rem) against the content's +12rem), paints the bar's own grey around a transparent rounded
       hole (.sb-hole) — and, on focus, the ring's end around it. So the closed bar shows the same pill as before, and
       while it opens the pill grows with the edge — without the row ever changing its width. The label fades as before.
       No colour transition on the rows: a 150 ms fade restyled and repainted the page in every frame of every step
       through the menu (CODE-HEALTH §212). -->
  <!-- The active row deliberately has NO box-shadow. It used to carry shadow-lg shadow-blue-600/30: a BLURRED shadow
       on an element whose width animated was re-rasterized on every frame of the expand on the B4 (§17). The focus
       ring stays — ring-4 has no blur radius, so it rasterizes cheaply. Cost of dropping it: the active row is flat
       blue instead of blue with a soft glow. -->
  <!-- flex-1 + min-h-0 + overflow-y-auto: with more entries than space, the list scrolls
       so even the bottom entry (e.g. Settings) always stays reachable. -->
  <!-- py-2 + scroll-my-2 on the buttons: the focus ring (ring-4) extends beyond the button
       box; without padding AND scroll-margin the ring gets clipped at the very first/last
       entry once the list scrolls (scrollIntoView aligns the box flush with the edge). -->
  <div class="w-full flex-1 min-h-0 overflow-y-auto hide-scrollbar flex flex-col gap-2 px-4 py-2">
    {#each navItems as navItem (navItem.id)}
      <button
        onclick={() => activate(navItem)}
        data-group-current={activeNavId === navItem.id ? '' : null}
        onfocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
        class="group relative w-full flex items-center gap-6 px-4 py-3.5 rounded-xl focus:outline-none shrink-0 scroll-my-2
               {activeNavId === navItem.id
                 ? 'bg-blue-600 text-white focus:ring-4 focus:ring-white'
                 : 'text-gray-400 hover:bg-gray-800 hover:text-white focus:bg-gray-800 focus:text-white focus:ring-4 focus:ring-white'}"
      >
        <svg class="w-8 h-8 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d={navItem.icon}/>
        </svg>
        <div class="overflow-hidden whitespace-nowrap transition-opacity duration-300 {isExpanded ? 'opacity-100' : 'opacity-0'}">
          <span class="text-xl font-semibold">{navItem.label}</span>
        </div>
        <span class="sb-cap transition-transform duration-300 ease-in-out" aria-hidden="true"
              style:transform={isExpanded ? 'translateX(0)' : 'translateX(-12rem)'}><span class="sb-hole"></span></span>
      </button>
    {/each}
  </div>
  </div>
  </div>

  <!-- PROFILE DROPDOWN — outside the panel, whose clip would cut it. As wide as it was inside the open bar: its text's
       width, at least 220px, at most up to the bar's edge (w-max: in the w-24 nav it would squeeze to its longest word). -->
  {#if showProfileMenu && isExpanded}
    <div data-focus-trap class="pop-in origin-top-left absolute top-24 left-20 bg-gray-800 border border-gray-700 shadow-2xl
                rounded-xl p-2 flex flex-col gap-1 z-[60] min-w-[220px] w-max max-w-[calc(13rem-1px)]">
      <button
        {@attach focusOnMount()}
        onclick={(e) => { e.stopPropagation(); showProfileMenu = false; onSwitchUser?.(); }}
        class="text-left px-5 py-4 rounded-lg text-white font-semibold text-lg
               hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white
               flex items-center gap-3"
      >
        <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7"/>
        </svg>
        {i18n.t.switchUser}
      </button>
      <button
        onclick={(e) => { e.stopPropagation(); showProfileMenu = false; onLogOutServer?.(); }}
        class="text-left px-5 py-4 rounded-lg text-red-400 font-semibold text-lg
               hover:bg-red-900/60 focus:bg-red-900/60 focus:outline-none focus:ring-2 focus:ring-red-500
               flex items-center gap-3"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
        </svg>
        {i18n.t.logout}
      </button>
    </div>
  {/if}

</nav>

<style>
  /* The cap covers the row from 1rem left of its end to 1rem past it (the panel's edge), 4px above and below for the
     ring; the hole is the row's own box, so its grey surround — the bar's colour — draws the row's rounded end. */
  .sb-cap { position: absolute; top: -4px; bottom: -4px; right: -1rem; width: 2rem; overflow: clip; pointer-events: none; }
  .sb-hole { position: absolute; top: 4px; bottom: 4px; left: -4rem; right: 1rem; border-radius: var(--radius-xl);
             box-shadow: 0 0 0 3rem var(--color-gray-900); }
  :global(.group:focus) .sb-hole { box-shadow: 0 0 0 4px #fff, 0 0 0 3rem var(--color-gray-900); }
</style>
