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
  // The rail's ground and the edge's line (§217): opaque at once when the bar opens, clear only once the closing bar has
  // nearly stopped — by the CURVE, not by a delay or a shorter duration: everything ends with the movement at 300 ms, so
  // the layers are dropped in one step (ending apart, they were repainted twice — +8 ms paint per three openings).
  const groundFade = $derived(isExpanded ? 'opacity-100 ease-[cubic-bezier(0.16,1,0.3,1)]' : 'opacity-0 ease-[cubic-bezier(0.7,0,0.84,0)]');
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
    // The flyout goes first: its trap would pull back the focus the page takes, and SyncPlay's way back be in it (§260)
    if (showProfileMenu) return closeFlyout().then(() => activate(entry));
    if (entry.kind === 'library') onNavigateLibrary?.(entry.lib);
    else                          onNavigate?.(entry.target);
  }

  // The flyout takes its focus with it, so focus goes back on the profile button (D-pad orientation) — once the flyout is
  // gone. While it is still in the page its trap pulls any focus outside it back in (spatialnav), onto a button removed a
  // moment later: focus ended on <body>, the bar closed, and nothing on screen was focused (§143). However it closes: Back,
  // the pointer leaving the bar (which then stays closed), a click — unless something else has focus by then (§260).
  function closeFlyout(barOpen = true) {
    showProfileMenu = false;
    return tick().then(() => {
      if (document.activeElement !== document.body) return;
      profileButton?.focus();
      isExpanded = barOpen;
    });
  }

  function handleFocusOut(e) {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      isExpanded      = false;
      if (showProfileMenu) closeFlyout();   // a press beside it takes focus away before its click arrives
    }
  }

  function handleNavKeyDown(e) {
    if (showProfileMenu && isBackKey(e)) {
      e.stopPropagation();
      closeFlyout();
    }
  }
</script>

<svelte:window onclick={() => { if (showProfileMenu) closeFlyout(); }} />

<!-- The rail (w-24) lies OVER the content area, which starts under it (CODE-HEALTH §217): closed it is only its icons, the
     page and its pictures run through to the screen's edge, and the content keeps its place by the content area's own
     padding (App: main's pl-24). Open, the bar overlaps the content (like modern TV apps) — nothing reflows.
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
  class="absolute inset-y-0 left-0 w-24 z-40"
  onfocusin={() => isExpanded = true}
  onfocusout={handleFocusOut}
  onpointermove={(e) => { if (!isExpanded && (e.movementX || e.movementY)) isExpanded = true; }}
  onmouseleave={() => { isExpanded = false; if (showProfileMenu) closeFlyout(false); }}
  onkeydown={handleNavKeyDown}
>
  <!-- Opening and closing MOVE things, nothing changes its size (CODE-HEALTH §212). The bar is a w-72 panel that clips
       its content (overflow-clip, not hidden: a hidden box scrolls, and focusing a row would scroll it sideways); closed,
       it sits 12rem to the left, so its last 6rem are the rail. Its content is pushed back by the same 12rem and stays put
       on screen while the panel's edge travels over it. Both are transforms with the same timing, so the compositor runs
       the 300 ms on its own: the old width transition laid out, painted and layerized the page in every frame of it.
       Closed, the rail has no ground of its own (§217). The ground sits in the content layer, which stands still on
       screen: right of the rail it is opaque at once and the travelling edge uncovers it. The strip under the rail and
       the edge's line stay opaque for the whole movement, so the bar closes exactly as it did with a ground of its own
       (fading them WITH the movement left the labels' first letters standing on the picture, Ferris saw it on closing):
       they fade in at once when the bar opens and fade out only once it has nearly stopped (the labels are at ~7 % by
       then) — see groundFade. The edge shadow (a gradient, never a blurred box-shadow) travels with the edge and fades
       with the movement, as before. -->
  <div class="absolute inset-y-0 left-24 w-6 bg-gradient-to-r from-black/35 to-transparent pointer-events-none
              transition-[transform,opacity] duration-300 ease-in-out {isExpanded ? 'opacity-100' : 'opacity-0'}"
       style:transform={isExpanded ? 'translateX(12rem)' : 'translateX(0)'} aria-hidden="true"></div>
  <div class="absolute top-0 left-0 h-full w-72 overflow-clip transition-transform duration-300 ease-in-out"
       style:transform={isExpanded ? 'translateX(0)' : 'translateX(-12rem)'}>
  <div class="h-full w-full flex flex-col pt-8 transition-transform duration-300 ease-in-out"
       style:transform={isExpanded ? 'translateX(0)' : 'translateX(12rem)'}>
  <div class="absolute inset-y-0 left-0 w-24 -z-10 bg-gray-900 transition-opacity duration-300 {groundFade}" aria-hidden="true"></div>
  <div class="absolute inset-y-0 left-24 right-0 -z-10 bg-gray-900" aria-hidden="true"></div>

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

  <!-- PROFILE BUTTON — it may have focus in the CLOSED bar (the pointer went away): the bar opens with the flyout, which
       only shows in it (§260) -->
  <button
    bind:this={profileButton} data-secret
    onclick={(e) => { e.stopPropagation(); if (showProfileMenu) closeFlyout(); else { isExpanded = showProfileMenu = true; onProfileMenu?.(); } }}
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
    <div class="overflow-hidden text-ellipsis whitespace-nowrap transition-opacity duration-300
                {isExpanded ? 'opacity-100' : 'opacity-0'}">
      <span class="text-xl font-bold text-gray-300 group-focus:text-white">{selectedUser.Name}</span>
    </div>
  </button>

  <!-- NAV BUTTONS -->
  <!-- The current entry is a white icon with a short accent bar beside it (§217) — no filled square, which on a rail
       without its own ground would float over the page as a blue tile. A row is always full width; it shows a fill and
       the ring only while the bar is OPEN (a class that follows isExpanded, not a fade): opening, the focused row's fill
       is cut by the panel's travelling edge and is round once the bar stands; closed with focus left in it (the pointer
       went away), the icon alone is white. The label fades as before. No colour transition on the rows: a 150 ms fade
       restyled and repainted the page in every frame of every step through the menu (CODE-HEALTH §212). Nothing here
       has a blurred shadow (§17). -->
  <!-- flex-1 + min-h-0 + overflow-y-auto: with more entries than space, the list scrolls
       so even the bottom entry (e.g. Settings) always stays reachable. -->
  <!-- pt-2 + scroll-my-2 on the buttons: the focus ring (ring-4) extends beyond the button
       box; without padding AND scroll-margin the ring gets clipped at the very first/last
       entry once the list scrolls (scrollIntoView aligns the box flush with the edge). The list runs to the screen's
       bottom, the space below its last entry is its own (pb-8): cut above it, it sliced an icon with room to spare (§260). -->
  <div class="w-full flex-1 min-h-0 overflow-y-auto hide-scrollbar flex flex-col gap-2 px-4 pt-2 pb-8">
    {#each navItems as navItem (navItem.id)}
      <button
        onclick={() => activate(navItem)}
        data-group-current={activeNavId === navItem.id ? '' : null}
        onfocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
        class="group relative w-full flex items-center gap-6 px-4 py-3.5 rounded-xl focus:outline-none shrink-0 scroll-my-2
               {activeNavId === navItem.id ? 'text-white' : 'text-gray-400 focus:text-white'}
               {isExpanded ? 'hover:bg-gray-800 hover:text-white focus:bg-gray-800 focus:ring-4 focus:ring-white' : ''}"
      >
        {#if activeNavId === navItem.id}
          <span class="absolute left-1 top-1/2 -translate-y-1/2 h-7 w-1 rounded-full bg-blue-500" aria-hidden="true"></span>
        {/if}
        <svg class="w-8 h-8 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d={navItem.icon}/>
        </svg>
        <div class="overflow-hidden text-ellipsis whitespace-nowrap transition-opacity duration-300 {isExpanded ? 'opacity-100' : 'opacity-0'}">
          <span class="text-xl font-semibold">{navItem.label}</span>
        </div>
      </button>
    {/each}
  </div>
  </div>
  <div class="absolute inset-y-0 right-0 w-px bg-gray-800 transition-opacity duration-300 {groundFade}" aria-hidden="true"></div>
  </div>

  <!-- PROFILE DROPDOWN — outside the panel, whose clip would cut it. As wide as its text,
       at least 220px (w-max: in the w-24 nav it would squeeze to its longest word), past the bar's edge where a language
       needs it: held at that edge, German wrapped and Hungarian ran out of its button (§260). -->
  {#if showProfileMenu && isExpanded}
    <div data-focus-trap class="pop-in origin-top-left absolute top-24 left-20 bg-gray-800 border border-gray-700 shadow-2xl
                rounded-xl p-2 flex flex-col gap-1 z-[60] min-w-[220px] w-max max-w-[22rem]">
      <button
        {@attach focusOnMount()}
        onclick={(e) => { e.stopPropagation(); showProfileMenu = false; onSwitchUser?.(); }}
        class="text-left px-5 py-4 rounded-lg text-white font-semibold text-lg
               hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white
               flex items-center gap-3"
      >
        <svg class="w-5 h-5 shrink-0 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
        <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
        </svg>
        {i18n.t.logout}
      </button>
    </div>
  {/if}

</nav>
