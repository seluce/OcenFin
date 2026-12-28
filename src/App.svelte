<script>
  import { onMount, tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { storeLocal, clockMark, ageOf, isBackKey, mediaKey, focusOnMount, authHeaders, dlog, setDebug, uiFade, makeFocusReturn, installConnectionGuard, installEnterRepeatGuard, isRepeatedEnter, noteListAdd, perfMark, startPerfSampler, asArray, asObject, asNumber, asUiSize, asSubSize, asSubPosition, SEEK_BACK_STEPS, SEEK_FORWARD_STEPS, LIST_MAX, userImageUrl, isShown, DIALOG } from './utils.js';
  import Dialog from './components/Dialog.svelte';
  import { startPlatformDiagnostics } from './diag.js';
  import { buildPlayQueue, playableFor } from './playback.js';
  import { setPlayed, titleChanged, holdsTitles, marksAt, markedSince } from './marks.js';
  import { session } from './session.svelte.js';
  import { watchlist, initWatchlist, handlePlaylistDeleted, handlePlaylistItemsChanged } from './watchlist.svelte.js';
  import { APP_VERSION } from './version.js';
  import { createFocusManager, sidebarFrom } from './spatialnav.js';
  import { lookahead } from './lookahead.js';
  import { askOnRest, titleText } from './ahead.js';
  import { i18n, setLang, detectUiLang } from './i18n.svelte.js';
  import Clock       from './components/Clock.svelte';
  import Screensaver from './components/Screensaver.svelte';
  import Dashboard   from './components/Dashboard.svelte';
  import Sidebar     from './components/Sidebar.svelte';
  import Details     from './components/Details.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import AddToPicker from './components/AddToPicker.svelte';
  import Search      from './components/Search.svelte';
  import Favorites   from './components/Favorites.svelte';
  import Person      from './components/Person.svelte';
  import Library     from './components/Library.svelte';
  import Collection  from './components/Collection.svelte';
  import ViewBoundary from './components/ViewBoundary.svelte';
  import { registerSession, listSyncGroups, createSyncGroup, joinSyncGroup, leaveSyncGroup, syncSocketUrl, setSyncIgnoreWait, measureClockOffset } from './syncplay.js';
  import { suppressTheme } from './thememusic.js';
  import { setTrackMemoryUser } from './trackmemory.js';
  import { parental, needsPin, isKidProfile, ageLimit, noteProfileEntered } from './parentalpin.svelte.js';

  // Lazy-loaded views (Vite code-splitting): loaded only on first open, then cached.
  // Keeps the cold-start bundle small — especially the Player pulls the heavy deps (hls.js, libbitsub, JASSUB) only on
  // first playback instead of loading them on every app start.
  let _settingsP, _playerP, _syncP;
  const lazySettings = () => (_settingsP ??= import('./components/Settings.svelte').then(m => m.default));
  const lazyPlayer   = () => (_playerP   ??= import('./components/Player.svelte').then(m => m.default));
  const lazySyncPlay = () => (_syncP     ??= import('./components/SyncPlay.svelte').then(m => m.default));
  let _loginP;
  const lazyLogin    = () => (_loginP    ??= import('./components/Login.svelte').then(m => m.default));
  let _pinP;   // the parental PIN's pad — only on a TV that has a PIN, and there only when it asks
  const lazyPin      = () => (_pinP      ??= import('./components/PinDialog.svelte').then(m => m.default));
  let loginRef = $state();   // bind:this → handleBackKey (back in login sub-dialogs)

  // ============================================================
  // APP PHASE
  // 'servers' → 'users' → 'app'
  // ============================================================
  let appPhase = $state('servers');   // current step in the onboarding flow

  // The home screen, Search, Library and a kept list view stay mounted while inactive. Any document-wide lookup
  // therefore also sees THEIR cards — which cannot take focus (so focusing one fails silently)
  // and, worse, would be counted in the card occurrence index and shift it. Every focus lookup in
  // this file is filtered through isShown() (utils.js).

  const CONTENT_FOCUSABLE =
    'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

  // Focus the first usable element in the CONTENT area, outside the hero. The view it belongs to
  // may still be loading, so this retries in the bounded, self-terminating shape used throughout
  // this file — never an interval. Four callers share it, and they differ only in when to stand
  // down, which is why `heldByOther` is a parameter (required — without it the first attempt
  // throws and nothing gets focus): at app start anything already focused wins,
  // while a sidebar selection has to take focus OUT of the sidebar and may only stop for focus that
  // has gone somewhere else entirely.
  function focusContent({ why, heldByOther, maxTries = 12, gap = 100, onGiveUp, patient = !onGiveUp }) {
    let done = false, tries = 0, timer = 0, frame = 0, watcher = null;
    const from = document.activeElement;
    const stop = () => { done = true; clearTimeout(timer); cancelAnimationFrame(frame); watcher?.disconnect(); };
    const attempt = () => {
      if (done) return;
      const active = document.activeElement;
      // Past the usual wait anything a key press has reached since counts, the sidebar too: nobody is pulled out of it so late
      if (heldByOther(active) || (tries >= maxTries && active && active !== document.body && active !== from)) {
        stop();
        dlog('[focus]', why, '· stood down, already on', (active.textContent || '').trim().slice(0, 24));
        return;
      }
      const main = document.querySelector('[data-focus-group="main"]');
      // The hero only as the last resort — not while the view is still building (aria-busy: the dashboard
      // holds rows back, §106), or start focus lands on the banner a moment before the first row appears.
      let target = null, first = null;
      for (const el of main ? main.querySelectorAll(CONTENT_FOCUSABLE) : []) {
        if (!isShown(el)) continue;
        if (!el.closest('[data-hero]')) { target = el; break; }
        first ??= el;
      }
      target ??= main?.querySelector('[aria-busy="true"]') ? null : first;
      // A jump bar is entered at its current entry, as spatialnav does: Settings opens on the category it had
      // open last (§210), and focus belongs on that one, not on the first.
      const current = target?.closest('[data-hbar]')?.querySelector('[data-hbar-current]');
      if (current && isShown(current)) target = current;
      if (target) { stop(); target.focus(); dlog('[focus]', why, '→', (target.textContent || '').trim().slice(0, 24)); }
    };
    const step = () => {
      attempt();
      if (done) return;
      // A home screen that loads afresh says so (aria-busy) and is waited for as long as a request may take (§157, §260): given
      // up after the usual wait, its rows came to a page with nothing focused. Not the start: it has the sidebar to fall back on.
      if (++tries < maxTries || (patient && tries < 300 && document.querySelector('[data-focus-group="main"] [aria-busy="true"]'))) {
        timer = setTimeout(step, gap); return;
      }
      stop();
      onGiveUp?.();
    };
    tick().then(() => {
      if (done) return;
      // The view usually appears BETWEEN two timer steps, and the wait for the next one was the
      // slowest part of the start and of opening Settings (§132). So try again as soon as the content
      // area changes too — at most once per frame, before it is painted. The timer stays: it bounds
      // the whole wait and gives up in the end.
      const main = document.querySelector('[data-focus-group="main"]');
      if (main) {
        watcher = new MutationObserver(() => {
          frame ||= requestAnimationFrame(() => { frame = 0; attempt(); });
        });
        watcher.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy', 'class', 'disabled'] });
      }
      step();
    });
    return stop;
  }

  // Stand-down rule for everything except the app start. A HIDDEN element never counts as holding
  // focus: some views stay mounted while hidden, and until style is recomputed the
  // browser still reports the element they had — without isShown() a return to the dashboard would
  // stand down for a card that cannot be focused at all.
  const heldOutsideSidebar = (a) =>
    !!a && a !== document.body && isShown(a) && !a.closest('[data-focus-group="sidebar"]');

  // On first entering the app, put focus into the CONTENT — normally the first tile of "My media".
  // A freshly loaded app has no focus at all, and the first D-pad press would otherwise be spent
  // establishing it, landing top-left across hero and first row: with nothing focused, spatialnav
  // picks a group geometrically from a synthetic corner origin, and the sidebar owns x=0.
  //
  // This used to solve that by grabbing the sidebar's active entry one tick in — the only element
  // that reliably exists that early. It worked, but opened the app with the menu unfolded over the
  // artwork. The content is the app's default surface, so that entry is now the FALLBACK and the
  // first content tile is the target.
  //
  // Waiting is unavoidable: one tick in, the dashboard is still loading and its skeletons are plain
  // <div>s, so nothing there is focusable yet. Bounded retries (focusContent above) — no interval,
  // ends by itself, and cancelled if the phase changes underneath it. The window is short in practice: the libraries row comes out of the FIRST
  // response round (Views/Resume), the same one that releases the rest of the screen.
  //
  // The hero ([data-hero]) is skipped deliberately: OK on its play button jumps into a rotating
  // random title, whereas a library tile is a calm and predictable landing spot. Rows are
  // configurable, so the pick is "first focusable that is not in the hero" rather than any fixed
  // assumption about what the page shows; with every row hidden the hero button is taken after all,
  // and with nothing focusable at all the sidebar entry closes the chain.
  //
  // Guard: it only ever acts while nothing holds focus, so it never steals from a modal,
  // the connection-lost retry button or a restore path.
  $effect(() => {
    if (appPhase !== 'app') return;
    return focusContent({
      why: 'start',
      heldByOther: (a) => !!a && a !== document.body,   // at start, anyone else wins
      maxTries: 30, gap: 100,                           // ~3 s while the dashboard loads
      onGiveUp: () => {
        dlog('[focus] start → sidebar (no content to focus)');
        document.querySelector('[data-focus-group="sidebar"] [data-group-current]')?.focus();
      },
    });
  });
  let initializing = $state(true);    // splash screen until auto-login/startup is done
  let dashboardReloadKey = $state(0); // incrementing forces a fresh reload of the dashboard
  let resumeStale = $state(0);        // counted up by playback and marks: dashboard fetches Resume/NextUp fresh (cache stays otherwise)
  let currentLibrary     = $state(null);  // { Id, Name, CollectionType } — active library (to Library.svelte)
  let libraryReloadKey   = $state(0);     // increment → Library discards its view cache + reloads
  let libraryOld         = false;         // an hour in the background on another page (§260): raised at its next open
  let libraryFocusFirst  = $state(false); // set on every explicit open (navigateToLibrary): Library focuses its first card
  let librarySharedOn    = $state(false); // "watch together" active (reported by Library)
  let libraryMounted     = $state(false); // permanently mounted from the first library visit on (state persists)
  let searchMounted      = $state(false); // same for Search — mounted from its first visit on
  let searchRef          = $state();      // bind:this → reset() on a fresh open, restoreView() on the way back
  let libraryRef = $state();              // bind:this → restoreView / grid mutations
  let dashboardRef = $state();            // bind:this → takeLibraries

  // The home screen built anew: its cache dropped, the {#key} around it bumped. Its boundary's and its note's Retry, and
  // the home screen itself when it is shown again on a cache that went old meanwhile (onStale, §227).
  function reloadHome() {
    apiCache.dashboard = null;
    dashboardReloadKey++;
    // "For you both" is App's own: its scan failed with the rest, and Retry changes no view (§260)
    if (_sugMissed) { sharedSugDoneKey = ''; scanShared(); }
  }

  // Clear cache (settings): discard the in-memory cache and reload the dashboard fresh.
  function clearCache() {
    libraryOld = false;
    apiCache.dashboard = null;
    partnersPlayedCache = {};
    forgetSharedSuggestions();
    libraryReloadKey++;        // Library discards its own view cache + reloads
    dashboardReloadKey++;
    viewState = 'dashboard';
    scanShared();              // from here: on the home screen already, no view changes and its effect stays still (§260)
  }

  // ============================================================
  // SERVER MANAGEMENT
  // ============================================================
  let savedServers      = $state([]);   // [{ id, url, name }]
  let selectedServer    = $state(null); // currently connected server

  // ============================================================
  // AUTH / USERS
  // ============================================================
  let users            = $state([]);
  let selectedUser     = $state(null);
  let isLoggedIn       = $state(false);
  let serverVersion    = $state('');      // Jellyfin server version (for the status page)
  let savedTokens      = $state({});  // { serverId: { userId: token } } — quick switch (only via the profile switch)
  let sharedTokens     = $state({});  // { serverId: { userId: token } } — watch together, SEPARATE from quick switch

  // Device base ID: generated randomly once per installation and kept in localStorage so that
  // the same profile on two TVs does NOT get the same DeviceId (Jellyfin allows only one token per
  // DeviceId → otherwise the second TV would log out the first). An installation keeps the base it
  // has stored — the oldest ones the fixed 'oceonfin-tv-001' — or its tokens would stop counting.
  function randomDeviceBase() {
    try {
      const a = new Uint8Array(16); crypto.getRandomValues(a);   // needs NO secure context
      return 'ocenfin-' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      return 'ocenfin-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }
  function loadDeviceBase() {
    try {
      let base = localStorage.getItem('ocenfin_device_base');
      if (!base) { base = randomDeviceBase(); localStorage.setItem('ocenfin_device_base', base); }
      return base;
    } catch { return 'oceonfin-tv-001'; }   // no storage: one fixed base rather than a new device on every start
  }
  const BASE_DEVICE_ID = loadDeviceBase();
  // Unique DeviceId per user: Jellyfin allows only ONE token per DeviceId. Without this separation
  // signing in a second profile (e.g. for watch together) invalidates the first one's
  // token. The hashed username is the user-specific part — it also sanitizes
  // special characters that could break the header format (quoted values).
  function deviceIdHash(name) {
    let h = 5381; const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }
  function deviceIdFor(name) { return `${BASE_DEVICE_ID}-${deviceIdHash(name)}`; }
  function authHeaderFor(name) {
    return `MediaBrowser Client="OcenFin-TV", Device="LG Smart TV", DeviceId="${deviceIdFor(name)}", Version="${APP_VERSION}"`;
  }
  // Base header without user reference — only for Quick Connect, since the user is still unknown at initiate time.
  const CLIENT_AUTH_HEADER =
    `MediaBrowser Client="OcenFin-TV", Device="LG Smart TV", DeviceId="${BASE_DEVICE_ID}", Version="${APP_VERSION}"`;
  // Watch together's Quick Connect gets a DeviceId of its own. Jellyfin keeps one token per device
  // AND user and signs the older one out when it issues a new one — with the sign-in's header, a
  // code confirmed by the TV's current user (refused as "yourself" anyway) ended the LIVE session
  // whenever that one had come from Quick Connect as well.
  const SHARED_QC_AUTH_HEADER =
    `MediaBrowser Client="OcenFin-TV", Device="LG Smart TV", DeviceId="${BASE_DEVICE_ID}-shared", Version="${APP_VERSION}"`;

  // Derive session.serverUrl from the selected server — in the pre phase so children
  // (Dashboard etc.) already read the current URL on remount. The token is written imperatively on
  // login/switch/logout directly into session.token.
  $effect.pre(() => { session.serverUrl = selectedServer?.url ?? ''; });

  // ============================================================
  // ANIMATIONS
  // ============================================================
  let reduceAnimations = $state(false);

  // Display elements (clock, hero banner, episode count, libraries) — individually toggleable
  // ONE source for the profile-pref defaults, consumed twice: the $state initializers here and
  // the applyUserPrefs merge on login. A key added to only one copy ships its feature dead for
  // existing profiles (their stored prefs are spread over the OTHER copy) — that paste-twice trap
  // fired once already (theme music). Functions, not shared literals: navOrder/navHidden/navIcons
  // must be fresh references on every call.
  const defaultDisplaySettings = () => ({ clock: true, hero: true, episodeCount: true, letterBar: true, libraries: true, history: true, nextUp: true, nextUpRewatch: false, homePlayDirect: true, watchlist: true, recommendations: true, latest: true, collections: true, sharedSuggestions: true, backdropPreview: true, infoPreview: true, dashboardBackdrop: true, spoilerProtection: true, detailsBackdrop: true, detailsLogo: false, showChapters: true, clockFormat: 'auto', uiSize: 100, theme: 'blue', uiFont: 'system', showLogo: true, recommendationRows: 1, homeOrder: [], seekBack: 10, seekForward: 30, navOrder: [], navHidden: [], navIcons: {} });
  const defaultPlaybackPrefs   = () => ({ audioLanguage: 'default', subtitleLanguage: 'default', subtitleSmart: false, rememberAudioTrack: true, rememberSubtitleTrack: true, autoSkipIntro: false, autoSkipRecap: false, autoSkipCredits: false, subtitleSize: 0, subtitlePosition: 7, subtitleColor: 'white', subtitleEdge: 'shadow', subtitleBackground: 'none', subtitleFont: 'system', subtitleHdrDim: 100, autoPlayNext: true, resumeRewind: true, burnSubtitles: false, pgsRendering: true, assRendering: true, stillWatching: true, stillWatchingEpisodes: 3, showPlaybackInfo: false, sleepButton: false, trickplay: true, themeMusic: false, themeMusicScope: 'both', themeMusicVolume: 40, remoteDigitSeek: true, remoteChannelZap: true, remoteColorRed: 'off', remoteColorGreen: 'off', remoteColorYellow: 'off', remoteColorBlue: 'off' });
  let displaySettings = $state(defaultDisplaySettings());

  // Playback and subtitle preferences
  let playbackPrefs = $state(defaultPlaybackPrefs());

  // ── Profile-specific settings ───────────────────────────────
  // Language + display + playback + animations + screensaver are stored PER USER (the screensaver since
  // 2026-11-17, §115). Before login (server/user selection) there is no profile yet — there the last
  // chosen device language ('app_language') applies, and the TV's own screensaver.
  let activeUserId = $state(null);

  // Load (or reset) the user's watchlist whenever the active profile changes.
  // untrack: initWatchlist reads session.token/serverUrl, which made them dependencies — a logout
  // re-ran it for the old profile with an empty token and a relative URL. Only the profile counts.
  $effect(() => { const id = activeUserId; if (id) untrack(() => initWatchlist(id)); });
  let prefsReady   = false;   // prevents saving during the initial load
  let applyingPrefs = false;  // prevents saving DURING applyUserPrefs (otherwise a half-finished state)

  // Persist language changes (including from the settings) centrally. Tracks i18n.lang reactively.
  $effect(() => {
    const v = i18n.lang;
    if (!prefsReady || applyingPrefs) return;
    storeLocal('app_language', v);   // device language for pre-login screens
    // + save in the active profile. untrack: every setting and the chosen server became dependencies, so signing out
    // and picking another server saved the old profile again, as that server's (§260).
    untrack(saveUserPrefs);
  });

  // 12h/24h format for both clocks (top right + screensaver).
  // "auto" follows the language: English → 12h, every other language → 24h. Overridable.
  let use24h = $derived(displaySettings.clockFormat === '24h' ? true
            : displaySettings.clockFormat === '12h' ? false
            : i18n.lang !== 'en');

  // Safety net: never leave the grab lock active beyond the settings.
  $effect(() => { if (viewState !== 'settings' && navReordering) navReordering = false; });

  function userPrefsKey(userId) { return `user_prefs_${userId}`; }

  function loadUserPrefs(userId) {
    try { return asObject(JSON.parse(localStorage.getItem(userPrefsKey(userId)) || '{}')); } catch { return {}; }
  }

  function saveUserPrefs() {
    if (!activeUserId || applyingPrefs) return;
    storeLocal(userPrefsKey(activeUserId), JSON.stringify({
      serverId: selectedServer?.id,   // which saved server entry wrote this — see forgetServerProfiles
      serverIds: profileServers,
      language: i18n.lang,
      displaySettings,
      playbackPrefs,
      reduceAnimations,
      librarySorts,
      libraryFilters,
      sharedProfile,
      screensaver: screensaverSettings
    }));
  }

  // The saved server entries a profile was used through: one server can be saved under two addresses, and removing one of
  // them must not cost what is kept under the other (§260). Stored prefs may name the last one alone.
  const serversOf = (p) => [p.serverId, ...asArray(p.serverIds)];
  let profileServers = [];   // the active profile's

  // On login, apply the profile's settings (or keep the device defaults)
  function applyUserPrefs(userId) {
    applyingPrefs = true;
    activeUserId = userId;
    setTrackMemoryUser(userId);   // the per-series track memory is per profile too
    const p = loadUserPrefs(userId);
    if (p.language) {
      setLang(p.language);
      storeLocal('app_language', p.language);   // update "last used"
    }
    displaySettings  = { ...defaultDisplaySettings(), ...asObject(p.displaySettings) };
    // Three fields whose TYPE is load-bearing, so the merge above is not enough: a stored object
    // or number here crashed the sidebar outright (for..of over a non-iterable, .includes on a
    // non-array — both verified). Everything else in displaySettings is a flag or an enum that
    // simply falls back to its default at the point of use.
    displaySettings.navOrder  = asArray(displaySettings.navOrder);
    displaySettings.navHidden = asArray(displaySettings.navHidden);
    displaySettings.navIcons  = asObject(displaySettings.navIcons);
    displaySettings.uiSize    = asUiSize(displaySettings.uiSize);
    if (!SEEK_BACK_STEPS.includes(Number(displaySettings.seekBack)))       displaySettings.seekBack = 10;
    if (!SEEK_FORWARD_STEPS.includes(Number(displaySettings.seekForward))) displaySettings.seekForward = 30;
    displaySettings.seekBack = Number(displaySettings.seekBack); displaySettings.seekForward = Number(displaySettings.seekForward);
    playbackPrefs    = { ...defaultPlaybackPrefs(), ...asObject(p.playbackPrefs) };
    playbackPrefs.subtitleSize = asSubSize(playbackPrefs.subtitleSize);
    playbackPrefs.subtitlePosition = asSubPosition(playbackPrefs.subtitlePosition);
    reduceAnimations = p.reduceAnimations ?? false;
    screensaverSettings = asScreensaver(p.screensaver);   // per profile since 2026-11-17 (CODE-HEALTH §115)
    librarySorts     = asObject(p.librarySorts);   // remembered sort per library
    libraryFilters   = asObject(p.libraryFilters); // remembered filters per library (Library checks each field)
    sharedProfile    = p.sharedProfile && Array.isArray(p.sharedProfile.members)
                       ? { enabled: !!p.sharedProfile.enabled,
                           members: [p.sharedProfile.members[0] || null, p.sharedProfile.members[1] || null],
                           markWatched: p.sharedProfile.markWatched !== false }
                       : { enabled: false, members: [], markWatched: true };
    librarySharedOn  = false;   // filter starts off per session
    partnersPlayedIds = null;
    partnersPlayedCache = {};   // partner cache belongs to the old session
    applyingPrefs = false;
    // Signing in saves nothing by itself, but two things have to be known from here on (§260): which server entries the
    // profile was used through (forgetServerProfiles) and its language, or it takes the next profile's.
    profileServers = savedServers.map(s => s.id).filter(id => id === selectedServer?.id || serversOf(p).includes(id));
    if (p.serverId !== selectedServer?.id || !p.language)
      storeLocal(userPrefsKey(userId), JSON.stringify({ ...p, serverId: selectedServer?.id, serverIds: profileServers, language: i18n.lang }));
  }

  $effect.pre(() => {
    if (typeof document !== 'undefined') {
      document.body.dataset.reduceMotion = reduceAnimations ? '1' : '0';
    }
  });

  // Apply appearance — lightweight via CSS: the root font size scales the
  // entire UI (Tailwind computes in rem), data-theme switches the accent color.
  // Runs reactively on every change of displaySettings (login, toggling, startup).
  $effect.pre(() => { if (typeof document !== 'undefined') {
    document.documentElement.style.fontSize = `${asUiSize(displaySettings.uiSize) / 5}px`;   // 100 % = 20px
    document.documentElement.setAttribute('data-theme', displaySettings.theme || 'blue');
    // UI font: set on the root, everything inherits. Only the Quick Connect code (typed off the screen: 0 and O, 1 and l
    // must differ) and the diagnostic log stay font-mono; times and numbers use tabular-nums in the UI font (§214).
    // 'system' → remove the inline style → Chromium/webOS default as before. Does NOT apply to
    // ASS subtitles (their own fonts from the script), but does apply to the VTT display.
    const fonts = { arimo: "'Arimo', sans-serif", noto: "'Noto Sans', sans-serif" };
    document.documentElement.style.fontFamily = fonts[displaySettings.uiFont] || '';
  } });

  function onReduceAnimationsChange(v) {
    reduceAnimations = v;
    saveUserPrefs();
  }

  function onDisplayChange(v) {
    displaySettings = v;
    saveUserPrefs();
  }

  function onPlaybackPrefsChange(v) {
    playbackPrefs = v;
    saveUserPrefs();
  }

  // Settings → Profile & Account → "Reset settings" (CODE-HEALTH §112): this profile's own settings back to the
  // defaults a new profile starts with. Kept: the language (a new profile takes the device's current one too),
  // watch together (signed-in members, not a setting), the saved password, the search history and the per-series
  // track memory (history, not settings). The screensaver goes back too — it is per profile since §115. Library reads
  // sort and filters only when a library opens, so the mounted one is dropped and comes back fresh on the next visit —
  // as after a profile switch.
  function resetUserPrefs() {
    displaySettings  = defaultDisplaySettings();
    playbackPrefs    = defaultPlaybackPrefs();
    reduceAnimations = false;
    screensaverSettings = defaultScreensaverSettings();
    librarySorts     = {};
    libraryFilters   = {};
    libraryMounted   = false;
    librarySharedOn  = false;   // the fresh library starts with "New for us" off
    saveUserPrefs();
  }

  // The screensaver is PER PROFILE (CODE-HEALTH §115): each profile chooses OcenFin's own or — switched off — the TV's,
  // and a new profile starts with these defaults instead of whatever another one set. Before any sign-in (server and
  // profile selection) OcenFin's never runs and the TV's takes over, see scheduleScreensaver and the Luna veto.
  // One source for the defaults: the initializer here and the merge in applyUserPrefs — the same paste-twice trap
  // as the profile prefs above.
  const defaultScreensaverSettings = () => ({ enabled: true, timeout: 90, mode: 'clock', artSource: 'random', brightness: 0.45 });
  // timeout drives setTimeout: a non-numeric value makes that NaN, which fires IMMEDIATELY and then again on every
  // reschedule — a screensaver flashing over the whole interface, hard to escape with a remote. Clamped rather than
  // merely defaulted, so an absurd stored number cannot disable it either. brightness likewise, since it reaches CSS.
  function asScreensaver(v) {
    const s = { ...defaultScreensaverSettings(), ...asObject(v) };
    s.timeout    = asNumber(s.timeout, 90, 10, 3600);
    s.brightness = asNumber(s.brightness, 0.45, 0, 1);
    return s;
  }
  let screensaverSettings = $state(defaultScreensaverSettings());
  let showScreensaver     = $state(false);
  // Theme music yields to the screensaver: silence while it is up, resume when it goes.
  $effect(() => { suppressTheme('screensaver', showScreensaver); });
  let screensaverTimer    = null;
  let playerPlaying       = $state(false);   // reported by the Player; true ONLY during active playback
  let trailerPlaying      = $state(false);   // a trailer in the title page's own window (Details)

  // Schedules the screensaver: show after `timeout` s of inactivity. Blocked only when it's off, not in
  // app operation, or the video is CURRENTLY PLAYING. Paused player, details, dashboard etc. → allowed
  // (important on OLED in particular: still images must not burn in). Not behind another app either (§260): back from
  // a trailer in the YouTube app, the screensaver lay over the title page and took the first key press.
  function scheduleScreensaver() {
    if (screensaverTimer) { clearTimeout(screensaverTimer); screensaverTimer = null; }
    if (!screensaverSettings.enabled || appPhase !== 'app' || playerPlaying || trailerPlaying || document.hidden) { showScreensaver = false; return; }
    screensaverTimer = setTimeout(() => { showScreensaver = true; screensaverShownAt = Date.now(); }, screensaverSettings.timeout * 1000);
  }

  // Re-schedule reactively as soon as on/off, app phase or playback status change — so the
  // screensaver also kicks in WITHOUT a keypress (e.g. when the player pauses or is halted via SyncPlay).
  $effect(() => { scheduleScreensaver(); });

  // Every input = activity: screensaver away, timer reset.
  let screensaverShownAt = 0;
  function resetActivity() {
    if (showScreensaver) {
      // Diagnostics for a rare report: after a LONG screensaver over a paused player, the next OK
      // sometimes does not resume playback. Two candidates, and this line tells them apart. Either
      // focus is parked on a HUD button that is not play/pause — then OK correctly does that
      // button's job, and the fix would be to land on play/pause when waking — or focus is on
      // <body>, in which case nothing reaches the Player's key handler at all (it sits on the
      // container, not on window) and the cause is outside this code, most likely webOS suspending
      // the app on its own inactivity timer. The duration is logged because the report says the
      // longer the screensaver ran, the more likely it is.
      const a = document.activeElement;
      dlog('[screensaver] dismissed after', Math.round((Date.now() - screensaverShownAt) / 1000), 's',
           '· view', viewState, '· playing', playerPlaying, '· focus',
           !a || a === document.body ? '<BODY — nothing focused>' : a.closest('[data-secret]') ? 'PIN key'
             : (a.getAttribute?.('aria-label') || a.textContent || a.tagName || '').trim().slice(0, 30));
      showScreensaver = false;
    }
    scheduleScreensaver();
  }

  // While the screensaver is running, use the first keypress ONLY to wake and swallow it
  // (capture phase + stopImmediatePropagation) so it doesn't also e.g. toggle the paused playback
  // or trigger something under the screensaver. A held OK's repeats are swallowed WITHOUT waking: they
  // belong to the press that started the preview (a timed screensaver never meets one — any held key
  // keeps resetting the timer).
  $effect(() => {
    if (!showScreensaver) return;
    const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); if (!isRepeatedEnter()) resetActivity(); };
    window.addEventListener('keydown', swallow, true);
    return () => window.removeEventListener('keydown', swallow, true);
  });

  // Settings → Screen saver → "Preview" (CODE-HEALTH §113): the real screensaver, now, with the current settings.
  // Started after the click has run its course — it bubbles on to the window's onclick, which would wake it in the
  // same moment. Pointer movement counts only after a moment: the Magic Remote's pointer trembles in the hand that
  // just pressed. Keys and clicks wake it at once, as always; focus is still on the button afterwards (the
  // screensaver takes none).
  let screensaverPointerQuietUntil = 0;
  function previewScreensaver() {
    setTimeout(() => {
      if (appPhase !== 'app') return;
      screensaverPointerQuietUntil = performance.now() + 1500;
      showScreensaver = true;
      screensaverShownAt = Date.now();
    }, 0);
  }
  function pointerActivity(e) {
    if (showScreensaver && performance.now() < screensaverPointerQuietUntil) return;
    if (showScreensaver && e?.type === 'pointermove') swallowPress();
    wakeCheck();
    resetActivity();
  }

  // The Magic Remote's pointer trembles in the hand that presses OK: the movement woke the screen, and the click of the
  // same press opened the card that lay unseen under the pointer (§260). A press begun within half a second of waking
  // belongs to it, up to its click.
  function swallowPress() {
    const parts = ['pointerdown', 'mousedown', 'pointerup', 'click'];
    const off = () => { for (const p of parts) window.removeEventListener(p, hold, true); };
    let timer = setTimeout(off, 500);
    const hold = (e) => {
      e.stopImmediatePropagation();
      if (e.type === 'mousedown' || e.type === 'click') e.preventDefault();   // no focus, no press
      clearTimeout(timer);
      if (e.type === 'pointerup' || e.type === 'click') timer = setTimeout(off);   // its click comes before that
    };
    for (const p of parts) window.addEventListener(p, hold, true);
  }

  function onScreensaverSettingsChange(v) {
    screensaverSettings = v;
    saveUserPrefs();
    scheduleScreensaver();
  }

  // ============================================================
  // NAVIGATION (in-app)
  // ============================================================
  let viewState          = $state('dashboard');
  // The home screen is kept under the other views and scrolls in main (§227), which every other view fills to its own
  // height: once one is up, main's offset is gone. A pre-effect runs before this component's DOM changes, so it still
  // reads the home screen's offset as it was left; the home screen puts it back when it is shown again (keptTop).
  // With it the place of the card the way back leads to (§229): a mark on the title page — watched, out of the
  // watchlist — takes that card out of its row while the home screen is hidden, and Back then lands on the card now at
  // its place, as after the card menu, instead of on the banner or the same title in a row far below.
  let homeTop = 0, homeView = 'dashboard', homeSpot = null;
  $effect.pre(() => {
    const v = viewState;
    if (homeView === 'dashboard' && v !== 'dashboard') {
      homeTop = document.querySelector('[data-focus-group="main"]')?.scrollTop ?? 0;
      homeSpot = detailsReturnEl ? { el: detailsReturnEl, spot: gridSpot(detailsReturnEl) } : null;
      if (_sugMissed) scanShared();   // now, not at the next visit: above the card Back lands on, the late row pushed it down (§260)
    } else if (v === 'dashboard') homeSpot = null;   // arrived (returnFromDetails read it before this flush) — hold no card
    homeView = v;
  });
  // Favourites, a person's page, a collection or playlist: the last one LEFT stays mounted under what was opened from it
  // (§256), put away like the library, and Back finds it standing — cards, scroll offset and all — instead of building
  // every card again (260 favourites: 150–220 ms on a CPU slowed to the B4's, now ~10). One at a time: what lies further
  // back in a chain is built from its page memory, as before.
  const LIST_VIEWS = ['favorites', 'person', 'collection'];
  let under   = $state(null);                                         // the kept one, a viewState value
  let listRun = $state({ favorites: 0, person: 0, collection: 0 });   // keys them: another page of a kind is a view of its own
  let favoritesRef = $state(), personRef = $state(), collectionRef = $state();   // bind:this → restoreView(), handleBackKey()
  function keepUnder() { if (LIST_VIEWS.includes(viewState)) under = viewState; }
  function newListView(view) { listRun[view]++; if (under === view) under = null; }
  // Back onto a list view: the card and the offset it is to land on, and the view does the rest — at once where it was
  // kept (restoreView), else at the end of its own load.
  function backOnto(view, id, scrollTop, nth = 0) {
    pendingCardFocusId = id; pendingCardScrollTop = scrollTop;
    const kept = under === view ? { favorites: favoritesRef, person: personRef, collection: collectionRef }[view] : null;
    under = null;
    viewState = view;
    kept?.restoreView(nth);
  }
  $effect(() => { if (!LIST_VIEWS.includes(viewState) && viewState !== 'details' && viewState !== 'player') under = null; });
  let currentDetailItem  = $state(null);
  let detailsRef         = $state();      // bind:this → ask its own navigation chain before leaving
  let navLibraries               = $state([]);    // real libraries for the menu (reported by the dashboard)
  let navReordering              = $state(false);  // true while a sidebar entry is "lifted"

  let activeAudioIndex    = $state(-1);
  let activeSubtitleIndex = $state(-1);
  let activeMediaSourceId = $state(null);   // chosen version (FullHD/4K), from Details
  // true: nobody chose tracks for this title, so the Player picks them by the same rule Details
  // preselects with (trackmemory.js). Only Details' own play button chooses, for the title it starts.
  let activePickTracks    = $state(false);
  let autoPlayStreak = $state(0);           // "still watching?": episodes auto-played in a row without interaction

  // Remember position: where was Details opened from (scroll/focus now live in Library.svelte)
  let detailsOrigin      = $state('dashboard');   // the view Details was opened from (a viewState value)
  // The card Details was opened from, so Back can hand focus straight back to it. Without this the
  // view returns but nothing is focused: activeElement falls to <body>, and the next D-pad press
  // then runs spatialnav's no-focus path, which picks geometrically from the screen corner and
  // lands in the sidebar — the menu flying open after every look at a title.
  let detailsReturnId    = null;
  let detailsReturnEl    = null;
  let detailsReturnNth   = 0;
  let detailsReturnScroll = 0;
  // Views that UNMOUNT cannot remember their own focus, so the card to return to is held here and
  // handed down as a prop. Favourites, Collection and Person focus at the end of their own load, so
  // an outside call would race them — they take the id and decide themselves (Details too, on the
  // way back from a person page). The dashboard has no
  // such logic of its own and is served directly by focusCardAgain().
  let pendingCardFocusId = $state(null);
  let pendingCardScrollTop = $state(0);
  // Favourites and Collection each own a scroll container that can unmount WITH the view, so unlike
  // Library (which keeps its savedScroll internally) their offset has to be remembered out here.
  // The dashboard scrolls in main, whose offset is gone once another view is up: homeTop above keeps it (§227).
  function scrollTopOf(el) {
    for (let n = el?.parentElement; n; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n.scrollTop;
    }
    return 0;
  }
  // The same for a collection/watchlist, whose Back leads somewhere else entirely.
  let collectionReturnId = null, collectionReturnEl = null, collectionReturnNth = 0, collectionReturnScroll = 0;
  // A person page is reached from the cast list, from search and from favourites — same deal.
  let personReturnId = null, personReturnEl = null, personReturnNth = 0, personReturnScroll = 0;
  let personReturnDetails = null;   // the title page a person was opened FROM, with its own way out

  // ── Watch together ─────────────────────────────────────────────────────────
  // The logged-in (shared) profile references two other profiles. Their tokens
  // live in sharedTokens (jellyfin_shared_tokens_v1); here only ID + name are remembered.
  // markWatched: what is finished here gets the members' own watched mark too (§208)
  let sharedProfile     = $state({ enabled: false, members: [], markWatched: true });  // members: [{ id, name }]
  // Set of item IDs watched by AT LEAST ONE member (a union — the loop below adds every member's
  // watched items to one Set). Library hides exactly these, which is the documented behaviour:
  // "hides movies or series that one of you has already seen", i.e. what is left is new to both.
  // The comment used to say "watched by BOTH" — the opposite; do not "fix" the union into an
  // intersection on the strength of a comment.
  let partnersPlayedIds = $state(null);
  // Not for age-restricted profiles (Ferris, 2026-09-30): the members' tokens are the members'
  // accounts, so "For you both" would list their whole catalogue past this profile's rating limit.
  // Settings hides the card; this keeps a setup made before the restriction from running on.
  let restrictedProfile = $derived(selectedUser?.Policy?.MaxParentalRating != null);
  let sharedReady = $derived(sharedProfile.enabled && !restrictedProfile
                   && sharedProfile.members.filter(m => m && m.id).length >= 1);
  // Cleanup: option on, but no profile set → turn off again when leaving the settings.
  $effect(() => { if (viewState !== 'settings' && sharedProfile.enabled
         && sharedProfile.members.filter(m => m && m.id).length === 0) {
    sharedProfile = { ...sharedProfile, enabled: false };
    saveUserPrefs();
  } });
  // A member's token: own shared store first, otherwise (if the user enabled
  // the quick switch themselves) the quick-switch store.
  function memberToken(m) {
    const sid = selectedServer?.id;
    return m && (sharedTokens[sid]?.[m.id] || savedTokens[sid]?.[m.id]);
  }
  // The profile list for setup, afresh — an age limit set or a profile added on the server since the start counts for
  // the parental PIN's card and the pickers (§260); the old list stays until the answer. ONE SHOT per settings visit:
  // fetchUsers() reassigns `users`, and a server that hides all public users returns [] —
  // without the latch the effect would re-fire on the fresh empty array (new reference,
  // same length) and hammer /Users/Public in an endless loop while Settings is open.
  let usersFetchTried = false;
  $effect(() => {
    if (viewState !== 'settings') { usersFetchTried = false; return; }
    if (session.serverUrl && !usersFetchTried) { usersFetchTried = true; fetchUsers(); }
  });

  // ── Shared suggestions (dashboard row "For you both") ──────────────────────
  let sharedSuggestions = $state([]);
  let _loadedSugKey     = null;
  let _sugMissed        = false;        // its scan failed: asked again as the home screen is left, or by Retry
  let _sugSeq           = 0;            // only the scan asked last writes
  let sharedSugDoneKey  = $state('');   // the members the row was computed for — the dashboard holds the rows below it until it matches (§106)
  let sharedSugKey = $derived((sharedReady && displaySettings.sharedSuggestions)
                    ? sharedProfile.members.filter(m => m?.id).map(m => m.id).join('|') : '');
  // Switched off: what was loaded is forgotten too, or switched on again nothing asked for the row (§260)
  $effect(() => { if (!sharedSugKey) forgetSharedSuggestions(); });
  // Not on the profile picker, where the old profile's members still stand
  $effect(() => { if (appPhase === 'app' && viewState === 'dashboard' && sharedSugKey && sharedSugKey !== _loadedSugKey) scanShared(); });
  function forgetSharedSuggestions() { sharedSuggestions = []; _loadedSugKey = null; _sugMissed = false; sharedSugDoneKey = ''; }
  // A tick later, once the view that comes up has sent its own requests: the scan is the slowest thing the app asks and
  // takes three of the six connections (§260)
  async function scanShared() {
    await tick();
    if (sharedSugKey && (_sugMissed || sharedSugKey !== _loadedSugKey)) loadSharedSuggestions();
  }

  // ── SyncPlay (group playback): groups ───────────────────────────────────────
  let showSyncPlay = $state(false);
  let syncMyGroup  = $state(null);    // { GroupId, GroupName, Participants } or null
  let syncGroups   = $state([]);      // available groups (excluding my own)
  let syncLoading  = $state(false);
  let syncPollTimer = null;
  let syncJoined   = $state(false);   // is THIS session in a group? (authoritative, not the profile name)
  let syncMyGroupId = $state(null);   // GroupId of my own group (set from the socket GroupJoined or on join)
  // Received playback commands + current group queue state (passed on to the Player)
  let syncCommand = $state(null);   // last SyncPlayCommand { ...Data, _seq }
  let syncCmdSeq  = $state(0);
  let syncQueue   = $state(null);   // { itemId, playlistItemId, positionTicks, isPlaying }

  // Admin remote control (Jellyfin dashboard): Playstate commands (+ DisplayMessage) over the same WebSocket.
  let remoteCommand = $state(null);   // { command, seekTicks?, _seq } → to the Player
  let remoteCmdSeq  = $state(0);
  let remoteMessage = $state(null);   // { header, text } – admin message as an overlay
  let remoteMessageTimer = null;
  function showRemoteMessage(header, text, timeoutMs) {
    // Jellyfin's default header ("Message from Server") or an empty header → localize.
    // Keep a custom header from the admin unchanged.
    const h = (header || '').trim();
    const localized = (!h || h.toLowerCase() === 'message from server') ? i18n.t.messageFromServer : h;
    remoteMessage = { header: localized, text: text || '' };
    if (remoteMessageTimer) clearTimeout(remoteMessageTimer);
    const ms = timeoutMs && timeoutMs > 0 ? Math.min(timeoutMs, 30000) : 7000;
    remoteMessageTimer = setTimeout(() => { remoteMessage = null; }, ms);
  }
  function dismissRemoteMessage() { if (remoteMessageTimer) clearTimeout(remoteMessageTimer); remoteMessage = null; }
  let _lastSyncQueueItem = null;   // last auto-opened group item (no re-opening after leaving)
  let openRun = 0;                 // openItemInPlayer(): the title asked for last wins, a profile switch ends one still out (§260)
  // Whether the group waits for this TV (§260). Out of the player it must not: every jump and every new start then held the
  // others up for a Ready nobody here could give. Opening a title — by hand or for the group — it counts again.
  let syncIgnored = false;         // what the server was told last
  function syncFollow(on) {
    if (!syncJoined || syncIgnored === !on) return;
    syncIgnored = !on;
    setSyncIgnoreWait(session.serverUrl, session.token, syncIgnored);
  }
  let playerWasUp = false;
  $effect(() => { const up = viewState === 'player'; if (up !== playerWasUp) { playerWasUp = up; untrack(() => syncFollow(up)); } });
  // §198: the 4 s poll asks only while no list request is out — against a slow server the interval collected one
  // every 4 s, up to the request bound — and only the request asked LAST writes, so an older answer cannot put a
  // group back that this session has just joined or left.
  let syncListAsked = 0, syncListOut = 0;
  async function syncRefresh(silent = false) {
    if (!session.serverUrl || !session.token) return;
    if (silent && syncListOut) return;
    // The 4s background poll refreshes SILENTLY (no loading flag): otherwise the empty state
    // ("no groups") would flip to a spinner and back on every poll, causing a flicker.
    if (!silent) syncLoading = true;
    const ask = ++syncListAsked;
    syncListOut++;
    const all = await listSyncGroups(session.serverUrl, session.token);
    syncListOut--;
    if (ask !== syncListAsked) return;
    syncLoading = false;
    if (!all) return;   // no answer: the last known state stays — one lost request took this TV out of its group (§260)
    // My group = the one THIS session joined (by GroupId) — NOT by profile name,
    // since the same user can be a member on multiple devices at once.
    const mine = (syncJoined && syncMyGroupId) ? all.find(g => g.GroupId === syncMyGroupId) || null : null;
    if (syncJoined && syncMyGroupId && !mine) syncGone();   // answered without it: the group ended without a word
    syncMyGroup = mine;
    syncGroups  = all.filter(g => g.GroupId !== syncMyGroupId);
  }
  // This session is in no group any more. syncCommand goes with the group: a Player mounted later must not find its last command.
  function syncGone() { syncJoined = false; syncMyGroup = null; syncMyGroupId = null; syncQueue = null; syncCommand = null; _lastSyncQueueItem = null; }
  // Focus return for the SyncPlay modal, same rule as the context menu: back onto the element that
  // opened it. Opened from the Player this is redundant (the Player restores its own controlOpener,
  // which is the very same button), but from the SIDEBAR nothing restored the focus at all: the
  // modal takes it, closing removes those nodes, and the focus fell back to document.body. The
  // next D-pad press then landed on whatever spatialnav found first instead of the sidebar entry.
  let syncReturnEl = null;
  function openSyncPlay() {
    const el = document.activeElement;
    if (el instanceof HTMLElement) syncReturnEl = el;
    syncError = '';
    showSyncPlay = true;
    syncRefresh();
    if (syncPollTimer) clearInterval(syncPollTimer);
    // keep members live-updated while open (silent) — and seen: not under the screensaver or behind another app (§190)
    syncPollTimer = setInterval(() => { if (!showScreensaver && !document.hidden) syncRefresh(true); }, 4000);
  }
  function closeSyncPlay() {
    showSyncPlay = false;
    syncError = '';
    if (syncPollTimer) { clearInterval(syncPollTimer); syncPollTimer = null; }
    const el = syncReturnEl;
    syncReturnEl = null;
    if (!el) return;
    // tick() so the modal is really gone — focusing while it still holds the focus would be undone.
    tick().then(() => {
      const held = document.activeElement;
      if (!el.isConnected && held?.closest('[role="dialog"]')) held.blur();   // still fading out
      focusAgain(el, 'SyncPlay closed');   // opened over a film that ended meanwhile, its button is gone (§260)
    });
  }

  // ── Auto-reconnect: while the server is unreachable, ping it lightly at regular intervals.
  // /System/Info/Public is unauthenticated → independent of the token state. When the server
  // comes back, the banner closes by itself (soft-clear, no reload → the spot stays).
  let reconnectTimer = null;
  function manageReconnect(lost) {
    if (lost && session.serverUrl) {
      if (reconnectTimer) return;
      // One probe at a time, each bounded: a host that silently drops packets lets a request hang
      // until the connect timeout, and a new one every 5 s piled up for the whole outage.
      let probing = false;
      reconnectTimer = setInterval(async () => {
        if (probing) return;
        probing = true;
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4500);
        try {
          const r = await fetch(`${session.serverUrl}/System/Info/Public`, { cache: 'no-store', signal: ctrl.signal });
          if (r.ok) session.connectionLost = false;
        } catch { /* keep trying */ }
        finally { clearTimeout(t); probing = false; }
      }, 5000);
    } else if (reconnectTimer) {
      clearInterval(reconnectTimer); reconnectTimer = null;
    }
  }
  // Not on the server list, here and for the dialog below (§260): it says itself that a server did not answer, and there
  // the dialog lay over the way to another server for good — with no server chosen there is nothing to ask again.
  $effect(() => { manageReconnect(session.connectionLost && appPhase !== 'servers'); });

  // Banner buttons. "Try again" checks IMMEDIATELY, without a reload → your spot stays:
  // if the server is back, the banner closes; otherwise it stays (auto-reconnect keeps running).
  let retryBtnEl = $state();
  let retrying = $state(false);   // one check at a time; the button dims while it runs
  async function retryNow() {
    if (retrying) return;
    retrying = true;
    try {
      const r = await fetch(`${session.serverUrl}/System/Info/Public`, { cache: 'no-store' });
      if (r.ok) session.connectionLost = false;
    } catch { /* still gone → banner stays */ }
    finally { retrying = false; }
  }
  // Reliably put focus on the button when the banner appears (it mounts due to a
  // background event; focusOnMount didn't catch it there — tick() after the flush wins).
  // …and give it back when the banner goes. It closes by itself once the server answers (a Wi-Fi
  // blip, the TV waking up), and its buttons took the focus with them: the next key opened the
  // sidebar instead of continuing where you were.
  // Back works under it and a page can still open there, so that place may be gone by then: what asks for focus outside
  // the dialog meanwhile — its trap takes it back at once — is the place to return to (§260).
  const lostUp = $derived(session.connectionLost && !initializing && appPhase !== 'servers');
  let lostReturn = null;
  const inLostDialog = (el) => !!retryBtnEl?.closest('[role="dialog"]')?.contains(el);
  $effect(() => {
    if (!lostUp) return;
    lostReturn = document.activeElement;
    const asks = (e) => { if (!inLostDialog(e.target)) lostReturn = e.target; };
    window.addEventListener('focusin', asks, true);
    tick().then(() => retryBtnEl?.focus());
    return () => {
      window.removeEventListener('focusin', asks, true);
      // A menu entry whose press has opened something is no place to return to — one merely stood on is: what the
      // sidebar was entered from is still on screen then
      const el = lostReturn?.closest?.('[data-focus-group="sidebar"]') && !sidebarFrom() ? null : lostReturn;
      lostReturn = null;
      tick().then(async () => {
        healHome();   // its old cards go with the flush: focus only after that
        await tick();
        if (appPhase === 'app') focusAgain(el, 'reconnected');
        else if (el?.isConnected && el !== document.body) el.focus();
        else loginRef?.takeFocus();
      });
    };
  });
  // The home screen's load went down with the server (back after an hour, the Wi-Fi a few seconds late): built anew once it
  // answers, as the note's Retry does — nothing else would, and its cards are gone, so focus goes into the content, unless
  // something open over it has just taken it back (§260). At most once a minute: a server that answers this check but drops
  // the home screen's own requests would be asked in a circle. Then the note stays, with focus on its Retry.
  let homeHealed = null;
  function healHome() {
    if (appPhase !== 'app' || viewState !== 'dashboard' || apiCache.dashboard) return;
    if (!homeHealed || ageOf(homeHealed) > 60000) { homeHealed = clockMark(); reloadHome(); }
    refocusAfterDialog();
  }
  // Create/join can be refused — SyncPlay switched off for this profile on the server is the usual
  // reason (403). The result used to be ignored: the dialog did nothing, and syncJoined claimed a group.
  let syncError = $state('');
  async function syncCreate() {
    syncError = '';
    if (!(await createSyncGroup(session.serverUrl, session.token, selectedUser?.Name || 'OcenFin'))) { syncError = i18n.t.syncPlayFailed; return; }
    syncJoined = true; syncIgnored = false; measureClockOffset(session.serverUrl, session.token); await setSyncIgnoreWait(session.serverUrl, session.token, false); await syncRefresh();
  }
  async function syncJoin(groupId) {
    syncError = '';
    if (!(await joinSyncGroup(session.serverUrl, session.token, groupId))) { syncGone(); syncError = i18n.t.syncPlayFailed; return; }
    syncJoined = true; syncIgnored = false; syncMyGroupId = groupId; measureClockOffset(session.serverUrl, session.token); await setSyncIgnoreWait(session.serverUrl, session.token, false); await syncRefresh();
  }
  // The socket was gone for a while (§260). With its last socket the server ends a session and takes it out of its group;
  // where it did not notice, what the group did meanwhile went nowhere. Join again — for a member that only brings it up to
  // date. But joining stops the others' film until this TV is ready: with none open here while they watch one, leave; and
  // behind another app, where the server drops the socket by itself, only once OcenFin is back in front (onVisibility).
  let syncOut = false;
  function syncRejoin() {
    syncOut = document.hidden;
    if (syncOut || !syncJoined || !syncMyGroupId) return;
    if (viewState === 'player' || !syncQueue) syncJoin(syncMyGroupId); else syncLeave();
  }
  async function syncLeave() { await leaveSyncGroup(session.serverUrl, session.token); syncGone(); await syncRefresh(); }

  // Auto-load: open the item the group is playing programmatically in the Player (which starts where the group is, §260).
  // `ticks`: start there instead of at the profile's own resume point ("play on this device" says where).
  // `version`: the media source chosen there. → false: not opened (the lock, no answer).
  async function openItemInPlayer(itemId, ticks = null, version = null) {
    if (!itemId) return false;
    // Not under the parental PIN's lock (§173): the player opened behind it, sound and all, with nobody known in front
    // of the TV — "play on this device" from a phone, a group's next title. Also checked after the request below.
    if (pinAsk?.lock) { dlog('[pin] held — the profile is locked:', itemId); return false; }
    const run = ++openRun;
    const norm = (s) => (s || '').replace(/-/g, '');
    if (viewState === 'player' && norm(currentDetailItem?.Id) === norm(itemId)
        && (!version || norm(version) === norm(activeMediaSourceId ?? currentDetailItem.MediaSources?.[0]?.Id ?? currentDetailItem.Id))) {   // none named = the title's own (§260)
      // already running: "play on this device" still says from where, and that it plays (§260)
      if (ticks != null) remoteCommand = { command: 'playfrom', seekTicks: ticks, _seq: ++remoteCmdSeq };
      return true;
    }
    try {
      const res = await fetch(`${session.serverUrl}/Items/${itemId}?UserId=${selectedUser.Id}`, { headers: authHeaders() });
      if (res.ok) {
        const item = await res.json();
        if (run !== openRun) return true;
        if (ticks != null) item.UserData = { ...item.UserData, PlaybackPositionTicks: ticks };
        if (pinAsk?.lock) dlog('[pin] held — the profile is locked:', itemId);
        else {
          if (showSyncPlay) { syncReturnEl = null; closeSyncPlay(); }   // it would lie over the player; focus is the player's
          if (ticks != null) playerRun++;   // a new run also of the title that plays: another version was chosen
          playFromOutside(item, item.MediaSources?.some(s => s.Id === version) ? version : null);
          dlog('[SyncPlay] auto-load →', currentDetailItem?.Name);
          return true;
        }
      }
    } catch {}
    return run !== openRun;   // a newer one is on its way instead
  }

  // A title the group (SyncPlay) or the server's "play" puts on screen. Nobody chose it on a title
  // page, so the way back is the view that was open — set up like a fresh trip. It used to leave the
  // origin alone, and Back from the title page the player ends on applied the origin of some EARLIER
  // trip: a collection left long ago, a library instead of the dashboard. On a title page it is
  // startPlayback's own case (that page is kept whole, chain included); while a title already plays,
  // only the title changes and the way back stays what it was.
  function playFromOutside(item, version) {
    if (appPhase !== 'app') return;   // the profile was left while the title was asked for — its picker may hold a PIN pad
    if (viewState === 'player') {
      currentDetailItem   = item;
      activeAudioIndex    = -1;
      activeSubtitleIndex = -1;
      activeMediaSourceId = version;
      activePickTracks    = true;
      return;
    }
    // An open card menu or its picker, the exit question, a PIN pad: they lay under or over the film and kept the keys —
    // OK marked another title watched, unseen (§260). They go, as under the PIN's lock, and the way back is the card
    // they were opened from — from the sidebar (the SyncPlay panel is opened there), the card that was entered from.
    const held = contextReturnEl ?? exitFocus.cancel() ?? pinFocus.cancel() ?? lostReturn ?? document.activeElement;
    const el = sidebarFrom() ?? held;
    contextStarting(); contextPickerMode = null; contextPickerItem = null; showExitConfirm = false; pinAsk = null;
    libraryRef?.closeFilterMenu();
    const id = el?.getAttribute?.('data-item-id');
    if (viewState !== 'details') wayBackToCard(id ? { Id: id } : null, el, cardOrdinal(el, id));
    startPlayback({ item, audioIndex: -1, subtitleIndex: -1, mediaSourceId: version, card: el, outside: true });
  }

  // ── SyncPlay WebSocket ─────────────────────────────────────────────────────
  // Real-time channel: group updates (join/leave) and playback commands
  // (Unpause/Pause/Seek/Stop). Connects after login, keeps itself
  // open via KeepAlive and reconnects automatically on drop.
  let syncSocket = null;
  let syncSocketWanted = false;
  let syncKeepAlive = null;
  let syncReconnect = null;
  function connectSyncSocket() {
    syncSocketWanted = true;
    if (!session.serverUrl || !session.token) return;
    if (syncSocket && (syncSocket.readyState === WebSocket.OPEN || syncSocket.readyState === WebSocket.CONNECTING)) return;
    let ws;
    try { ws = new WebSocket(syncSocketUrl(session.serverUrl, session.token, deviceIdFor(selectedUser?.Name))); }
    catch (e) { console.warn('[SyncPlay] socket could not be opened', e); return; }
    syncSocket = ws;
    let greeted = false;
    ws.onopen = () => {
      dlog('[SyncPlay] socket connected');
      registerSession(session.serverUrl, session.token);   // register the session as controllable (for SyncPlay)
      if (syncKeepAlive) clearInterval(syncKeepAlive);
      syncKeepAlive = setInterval(() => { try { ws.send(JSON.stringify({ MessageType: 'KeepAlive' })); } catch {} }, 30000);
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      // Only now, not in onopen: the server greets a socket once it belongs to the session, and what it sends before that
      // is lost — the group's queue, with everybody waiting for this TV.
      if (!greeted) { greeted = true; syncRejoin(); }
      handleSyncMessage(msg);
    };
    ws.onclose = () => {
      // Only the CURRENT socket may act here. The guard in connectSyncSocket() skips OPEN and
      // CONNECTING sockets, but not one already in CLOSING — that one gets replaced, and its late
      // onclose would then clear the NEW socket's KeepAlive interval and queue a pointless
      // reconnect. The new socket would run unwatched until the server drops it.
      // This also covers disconnectSyncSocket(), which nulls syncSocket before close() lands; that
      // path clears the timers itself and wants no reconnect, so returning early is correct there.
      if (ws !== syncSocket) { dlog('[SyncPlay] a superseded socket closed'); return; }
      if (syncKeepAlive) { clearInterval(syncKeepAlive); syncKeepAlive = null; }
      syncOut = false;   // the next socket sees to it
      dlog('[SyncPlay] socket disconnected');
      if (syncSocketWanted) { clearTimeout(syncReconnect); syncReconnect = setTimeout(connectSyncSocket, 5000); }
    };
    ws.onerror = () => { /* onclose follows automatically → reconnect there */ };
  }
  function disconnectSyncSocket() {
    syncSocketWanted = false;
    if (syncReconnect) { clearTimeout(syncReconnect); syncReconnect = null; }
    if (syncKeepAlive) { clearInterval(syncKeepAlive); syncKeepAlive = null; }
    if (syncSocket) { try { syncSocket.close(); } catch {} syncSocket = null; }
  }
  function handleSyncMessage(msg) {
    if (!msg || !msg.MessageType) return;
    if (msg.MessageType === 'SyncPlayGroupUpdate') {
      const type = msg.Data?.Type;
      // Anchor my own membership authoritatively on the socket (GroupId), not on the name.
      if (type === 'GroupJoined') { syncJoined = true; syncMyGroupId = msg.Data?.GroupId || syncMyGroupId; measureClockOffset(session.serverUrl, session.token); syncRefresh(); }
      else if (['GroupLeft', 'NotInGroup', 'GroupDoesNotExist'].includes(type)) { syncGone(); syncRefresh(); }
      else if (['UserJoined', 'UserLeft'].includes(type)) syncRefresh();
      else if (type === 'PlayQueue') {
        // Current group queue state (which item, which position) → passed on to the Player.
        const q = msg.Data?.Data;
        const entry = q?.Playlist?.[q?.PlayingItemIndex ?? 0];
        // `starts`: the group begins this entry, from positionTicks, and waits for everybody's Ready — the other reasons
        // only change the list around it. The last command was then for what was on before (§260).
        const starts = ['NewPlaylist', 'SetCurrentItem', 'NextItem', 'PreviousItem'].includes(q?.Reason);
        if (starts) syncCommand = null;
        syncQueue = entry
          ? { itemId: entry.ItemId, playlistItemId: entry.PlaylistItemId, positionTicks: q.StartPositionTicks || 0, isPlaying: !!q.IsPlaying, starts }
          : null;
        dlog('[SyncPlay] PlayQueue', syncQueue);
        // New group item → open automatically (only once per item; not again after manually leaving). syncJoined, not
        // syncMyGroup: this comes right behind GroupJoined, before the group list is here — joining a group that was
        // already playing opened nothing, and the group waited for this TV (§207).
        const qid = syncQueue?.itemId || null;
        if (syncJoined && qid && qid !== _lastSyncQueueItem) {
          if (pinAsk?.lock) syncFollow(false);   // under the lock: not taken (§173)
          else {
            _lastSyncQueueItem = qid;
            syncFollow(true);
            // Not opened: the group must not wait for it, and its next word on this title may try again (§260)
            openItemInPlayer(qid).then((ok) => { if (!ok) { syncFollow(false); if (_lastSyncQueueItem === qid) _lastSyncQueueItem = null; } });
          }
        }
      }
    } else if (msg.MessageType === 'SyncPlayCommand') {
      // Playback command (Unpause/Pause/Seek/Stop) → to the Player; _seq serves the Player as a dedupe marker.
      syncCommand = { ...msg.Data, _seq: ++syncCmdSeq };
      dlog('[SyncPlay] command received', syncCommand.Command, syncCommand.PositionTicks);
    } else if (msg.MessageType === 'Playstate') {
      // Admin remote control (dashboard): Pause/Unpause/Stop/Seek/Rewind/FastForward/PlayPause/
      // Next-/PreviousTrack → to the Player.
      const cmd = msg.Data?.Command;
      if (cmd) { remoteCommand = { command: cmd, seekTicks: msg.Data?.SeekPositionTicks ?? null, _seq: ++remoteCmdSeq }; }
    } else if (msg.MessageType === 'GeneralCommand') {
      const name = msg.Data?.Name;
      // Only DisplayMessage: it is the one GeneralCommand the session advertises (registerSession),
      // so the dashboard offers no other — volume in particular stays the TV's own business.
      if (name === 'DisplayMessage') {
        const a = msg.Data?.Arguments || {};
        showRemoteMessage(a.Header, a.Text, parseInt(a.TimeoutMs, 10) || 0);
      } else if (name) dlog('[remote] GeneralCommand not supported:', name);
    } else if (msg.MessageType === 'Play') {
      // "Play on this device" (another Jellyfin app, the dashboard): the chosen title, from where it says — no position
      // means from the beginning. "Add to queue" must not cut off what is playing; there is no queue to add to.
      const { ItemIds, StartIndex, StartPositionTicks, PlayCommand, MediaSourceId } = msg.Data || {};
      const itemId = ItemIds?.[StartIndex || 0];
      if (viewState === 'player' && ['PlayNext', 'PlayLast'].includes(PlayCommand)) dlog('[remote] not supported while playing:', PlayCommand);
      else if (itemId) openItemInPlayer(itemId, StartPositionTicks || 0, MediaSourceId);
    }
  }
  // Open the socket once logged in — covers regular login AND auto-recovery on reload.
  $effect(() => { if (isLoggedIn && session.token && session.serverUrl && !syncSocketWanted) {
    connectSyncSocket();                        // open the SyncPlay real-time channel
  } });

  let showExitConfirm = $state(false);   // confirmation dialog "Exit app?" (Back on the dashboard or the server list)
  // Cancel took the dialog's buttons away with nothing to land on, so the next key opened the
  // sidebar instead of returning to the tile Back was pressed on.
  const exitFocus = makeFocusReturn();
  function openExitConfirm()  { exitFocus.capture(lostReturn); showExitConfirm = true; }   // lostReturn: over the connection dialog
  function closeExitConfirm() {
    showExitConfirm = false; exitFocus.restore();
    // Asked while a slow home screen had nothing focused yet: its wait stood down for the dialog, so it starts again (§260)
    if (appPhase === 'app' && viewState === 'dashboard') refocusAfterDialog();
  }
  let librarySorts = $state({});   // remembered sort per library (saved in the profile)
  let libraryFilters = $state({}); // remembered filters per library (likewise; only libraries with one set)
  let apiCache = { dashboard: null };   // dashboard only now; the library cache lives in Library.svelte

  // ============================================================
  // STORAGE HELPERS
  // ============================================================

  function loadSavedServers() {
    // asArray, not just the try/catch: a stored object parses fine and then breaks .filter().
    try { return asArray(JSON.parse(localStorage.getItem('jellyfin_servers') || '[]')); } catch { return []; }
  }
  function persistSavedServers() {
    storeLocal('jellyfin_servers', JSON.stringify(savedServers));
  }
  function loadSavedTokens() {
    try { return asObject(JSON.parse(localStorage.getItem('jellyfin_tokens_v2') || '{}')); } catch { return {}; }
  }
  function persistSavedTokens() {
    storeLocal('jellyfin_tokens_v2', JSON.stringify(savedTokens));
  }
  // Own store for watch together — deliberately separate from the quick switch (savedTokens),
  // so that setup NEVER affects a profile's quick-switch toggle.
  function loadSharedTokens() {
    try { return asObject(JSON.parse(localStorage.getItem('jellyfin_shared_tokens_v1') || '{}')); } catch { return {}; }
  }
  // Tell the server a token is finished with. Deleting our copy only throws away the key — the
  // token stays valid, and the TV keeps sitting in Dashboard → Devices as a working entry. Someone
  // who removes a server expects the access to END, not just to be forgotten locally.
  //
  // Fire and forget: an unreachable server, or a token the server already rejected, must never
  // block or delay the local removal. The user has decided; we only try to be tidy on the far side.
  async function revokeToken(baseUrl, token) {
    if (!baseUrl || !token) return;
    try {
      await fetch(`${baseUrl}/Sessions/Logout`, { method: 'POST', headers: authHeaders(token) });
      dlog('[auth] token revoked server-side');
    } catch (e) { dlog('[auth] revoke failed (server gone?):', e?.message || e); }
  }

  // Is this token STILL held somewhere after the deletion we just did? Revoking one that another
  // store shares would break that feature: setSharedMember happily reuses an existing quick-switch
  // token, and turning "remember me" off leaves the very same token running the live session.
  function tokenStillKept(sid, token) {
    if (!token) return true;
    if (token === session.token) return true;                       // the running session uses it
    if (token === loadCurrentSession().token) return true;          // the next start signs in with it
    return Object.values(savedTokens[sid]  || {}).includes(token)
        || Object.values(sharedTokens[sid] || {}).includes(token);
  }

  function persistSharedTokens() {
    storeLocal('jellyfin_shared_tokens_v1', JSON.stringify(sharedTokens));
  }
  // The version before multi-server support kept full-access tokens in plaintext under these keys. Nothing reads them
  // any more. Removed on every start, a no-op once they are gone — kept as a safety net: four calls cost nothing, a
  // stranded token is a whole account.
  function sweepLegacyTokens() {
    for (const k of ['jellyfin_url', 'jellyfin_tokens', 'session_token', 'session_user']) localStorage.removeItem(k);
  }

  function saveCurrentSession() {
    if (selectedServer && selectedUser && session.token) {
      const old = loadCurrentSession();   // only there if the start could not check it (server away) and it was kept
      storeLocal('current_session', JSON.stringify({
        serverId: selectedServer.id,
        userId:   selectedUser.Id,
        token:    session.token
      }));
      if (!tokenStillKept(old.serverId, old.token)) revokeToken(savedServers.find(s => s.id === old.serverId)?.url, old.token);
    }
  }
  function loadCurrentSession() {
    try { return asObject(JSON.parse(localStorage.getItem('current_session') || '{}')); } catch { return {}; }
  }
  function clearCurrentSession() {
    localStorage.removeItem('current_session');
  }

  // ============================================================
  // LIFECYCLE
  // ============================================================

  // Top level on purpose: inside onMount's async callback an effect only works while no await
  // precedes it.
  // Session died server-side (see session.svelte.js): the normal profile teardown, which also clears
  // current_session, or auto-login would collect another 401 on the next start. An entry of "save
  // password" stays, as on the picker (Login's handleUserClick): it is the wish to save, and the next
  // password sign-in renews it — deleting it switched the option off without a word (§260). No banner
  // on purpose: the profile picker says it better than any message could. Token revoked → the profile
  // is still listed and you sign in again; account deleted → it is simply gone.
  let _authTeardownRunning = false;
  $effect(() => {
    if (!session.authLost) return;
    // Only while the app is actually running. During restore/login the token is deliberately tried
    // out and a 401 is an expected answer there — those flows handle it themselves (clear the
    // session, show the profile list), and running this teardown on top would just repeat it.
    if (appPhase !== 'app') { session.authLost = false; return; }
    if (_authTeardownRunning) { session.authLost = false; return; }
    _authTeardownRunning = true;
    session.authLost = false;   // consume; the confirmation probe below decides
    (async () => {
      // CONFIRM before the destructive teardown. A single sporadic 401 — a reverse proxy reloading,
      // an auth_request backend flapping, an injected 401 on a plain-HTTP setup — must not
      // end the session and force a password re-entry on the TV remote. Re-check the same token
      // once; only tear down if it is genuinely rejected again.
      const token = session.token;   // the verdict is about this one, not whoever is signed in by then (§260)
      const stillValid = await validateToken(token, session.serverUrl);
      if (session.token !== token) {
        dlog('[auth] the profile changed while its 401 was checked — nothing to do');
      } else if (stillValid === false && appPhase === 'app') {   // null = no verdict (network) → stay
        dlog('[auth] server rejected our token (confirmed) — returning to the profile selection');
        handleSwitchUser();
      } else {
        dlog('[auth] 401 not confirmed —', stillValid === null ? 'server unreachable, no verdict' : 'token still valid', '— staying put');
        // A library on screen that still answers 401 with a good token: access to it was withdrawn. The sidebar follows
        // now, the home screen at its next visit — before, both kept offering it until a restart (§260). Awaited: this
        // request may answer 401 too, and that one must not start the check over again, without end.
        if (stillValid && viewState === 'library') { apiCache.dashboard = null; await refreshLibraries(); }
      }
      _authTeardownRunning = false;
    })();
  });

  onMount(async () => {
    sweepLegacyTokens();
    savedServers        = loadSavedServers();
    savedTokens         = loadSavedTokens();
    sharedTokens        = loadSharedTokens();
    setDebug(localStorage.getItem('ocenfin_debug') === '1');   // device-wide diagnostic logging (opt-in)
    startPlatformDiagnostics();   // "[diag]" lines for the move to webOS 26 — debug only, changes nothing (§71)

    // Device language for pre-login screens (server/user selection): last chosen language →
    // otherwise device language → otherwise English. Validated against existing translations.
    // Profile-specific settings are only loaded on login via applyUserPrefs.
    setLang(detectUiLang());
    prefsReady = true;   // from now on changes are persisted

    // Global back key (webOS remote)
    window.addEventListener('keydown', handleGlobalBack);
    window.addEventListener('keydown', handlePlayKey);   // a remote's ► on a card or a title page (§209)
    // Held OK must never turn into a series of sign-in attempts (see utils.js).
    installEnterRepeatGuard();
    // D-pad navigation (group focus model) — active everywhere. The Player is its
    // own focus group; its slider handles Left/Right itself.
    createFocusManager(() => !navReordering);
    // Boot milestone: the shell is wired up (listeners, focus manager, connection guard). The
    // second milestone follows below when the splash actually goes away.
    perfMark('boot shell');
    // Long-session sampler. App-lifetime by design like the listeners above — the root never
    // unmounts — and it bails out immediately while debug is off, so it costs one timer.
    startPerfSampler();
    // Monitor network status (banner on connection loss). The offline/online events cover the
    // OS network state; the connection guard additionally catches "server unreachable while the
    // network is up" (NAS reboot etc.) by watching server fetches for network-level failures.
    installConnectionGuard();
    window.addEventListener('offline', () => session.connectionLost = true);
    window.addEventListener('online',  () => session.connectionLost = false);

    // webOS lifecycle: launching the already running app again (its icon, Recents, a launch call)
    // fires webOSRelaunch. With handlesRelaunch: true in appinfo.json the app stays in the
    // background until it calls activate() itself — LG's documented contract, not a quirk.
    // webOSSystem only: PalmSystem is its old name (webOSSystem exists since webOS 5, and LG
    // recommends it from there on), and webOS 25 is the target.
    const toForeground = () => {
      dlog('[Lifecycle] webOSRelaunch → activate', typeof window.webOSSystem?.activate === 'function' ? '(webOSSystem)' : '(NOT AVAILABLE)');
      try { window.webOSSystem?.activate?.(); } catch (e) { console.warn('[Lifecycle] activate failed:', e); }
    };
    document.addEventListener('webOSRelaunch', toForeground, true);
    // The parental PIN's pause (§152): back from the background, the first press after a long quiet. Capture phase, so
    // a press that brings the lock up reaches nothing else; the screensaver goes with it (its own swallow comes later).
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('keydown', (e) => {
      if (!wakeCheck()) return;
      e.preventDefault(); e.stopImmediatePropagation();
      resetActivity();
    }, true);

    // Actively decline the webOS system screensaver while OcenFin's own screensaver is active —
    // otherwise two screensavers would stack and you'd have to press twice. webOS asks via
    // the Luna API before showing; we answer with ack:false (= please don't show, we
    // protect the OLED ourselves). If OcenFin's screensaver is off, we allow webOS (ack:true).
    // Not in LG's public reference — the same veto Kodi and RetroArch use. The documented
    // appinfo option (screenSaverProperties) only stretches the timeout to 30 min, no veto.
    if (window.webOS?.service?.request) {
      window.webOS.service.request('luna://com.webos.service.tvpower', {
        method: 'power/registerScreenSaverRequest',
        parameters: { subscribe: true, clientName: 'ocenfin' },
        subscribe: true,
        onSuccess: (res) => {
          // The first response only confirms the registration (without state); afterwards state comes per request.
          if (res?.state !== 'Active') { dlog('[Screensaver] Luna registered, returnValue=', res?.returnValue); return; }
          // Decline only while OcenFin's saver can actually take over: outside the app phase
          // (server/user selection) scheduleScreensaver refuses to run, so declining would leave
          // the static login screen with NO screensaver at all — the opposite of OLED protection. Nor in the
          // background, where another app's picture is on screen (§260).
          const decline = screensaverSettings.enabled && appPhase === 'app' && !document.hidden;
          dlog('[Screensaver] webOS request →', decline ? 'declined (ack:false)' : 'allowed (ack:true)');
          window.webOS.service.request('luna://com.webos.service.tvpower', {
            method: 'power/responseScreenSaverRequest',
            parameters: { clientName: 'ocenfin', ack: !decline, timestamp: res.timestamp },
            onFailure: (e) => console.warn('[Screensaver] response error:', e?.errorText || e?.errorCode || e),
          });
        },
        onFailure: (err) => console.warn('[Screensaver] Luna registration failed:', err?.errorText || err?.errorCode || err),
      });
    } else {
      dlog('[Screensaver] webOS service unavailable (no webOS / browser)');
    }

    try {
      // Auto-login via a saved session
      const sessionStr = localStorage.getItem('current_session');
      dlog('[restore] current_session present:', !!sessionStr);
      if (sessionStr) {
        try {
          const saved = JSON.parse(sessionStr);
          const server  = savedServers.find(s => s.id === saved.serverId);
          dlog('[restore] server found:', !!server, '| token:', !!saved.token, '| userId:', !!saved.userId);
          if (server && saved.token && saved.userId) {
            selectedServer = server;
            session.token    = saved.token;

            // No verdict (Wi-Fi not up yet after standby, NAS still waking): ask again for a few
            // seconds under the splash. Bounded by elapsed time rather than by tries, so a host that
            // swallows packets — each attempt hanging until the connect timeout — is not waited out
            // several times over.
            const tValidate = performance.now();
            let valid = await validateToken(saved.token, server.url, 'refused');
            while (valid === null && performance.now() - tValidate < 6000) {
              await new Promise(r => setTimeout(r, 1500));
              valid = await validateToken(saved.token, server.url, 'refused');
            }
            if (valid === null || valid === 'refused') {
              // Only a REJECTED token may cost the saved session. Kept, so the next start signs in by
              // itself again; until then the profile selection of this server.
              dlog('[restore]', valid ? 'account not let in right now' : 'server unreachable', '→ user screen, saved session kept');
              appPhase = 'users';
              return;
            }
            if (valid) {
              // /Users/Me already brought the user; asking /Users/{id} for the same one cost a second round trip
              // before the app could open (§129). Only if it is somebody else (or unreadable) the old way.
              const sameId = (a, b) => String(a || '').replace(/-/g, '').toLowerCase() === String(b || '').replace(/-/g, '').toLowerCase();
              const me = valid !== true && sameId(valid.Id, saved.userId) ? valid : null;
              const res = me ? null : await fetch(`${server.url}/Users/${saved.userId}`, {
                headers: authHeaders()
              });
              if (res) dlog('[restore] /Users/{id} HTTP', res.status);
              if (me || res.ok) {
                selectedUser = me || await res.json();
                // Asked after switching on (§152)? Then the pad's chunk comes first, so it is up under the splash —
                // the profile must not show for the moment it would take to load.
                if (needsPin(selectedUser, true)) await lazyPin().catch(() => {});
                isLoggedIn   = true;
                appPhase     = 'app';
                applyUserPrefs(selectedUser.Id);   // load profile settings
                // after the prefs: the profile's language. Its limit is noted as at a sign-in — it may have been set on
                // the server since, and the picker went by the old one, without a single lock (§260).
                if (!lockProfile('switched on')) { viewerUnknown = false; noteProfileEntered(selectedUser); }
                fetchUsers(); // in the background for user switching
                scheduleScreensaver();
                dlog('[restore] auto-login successful:', selectedUser.Name);
                return;
              }
            }
            // Token expired → user screen for this server
            dlog('[restore] token invalid → back to user screen');
            clearCurrentSession();
            // selectedServer is set (above) — the Login component shows the profile selection
            // and loads the profiles itself (users effect in Login.svelte).
            appPhase = 'users';
            return;
          }
        } catch (e) { dlog('[restore] restore failed:', e?.message || e); clearCurrentSession(); }
      }

      // No auto-login → show server selection
      dlog('[restore] no auto-login → server selection');
      appPhase = 'servers';
    } finally {
      initializing = false;   // hide the splash screen (whichever path)
      perfMark('boot usable', `phase=${appPhase}`);   // splash gone → first screen is interactive
    }
  });

  // ============================================================
  // REMOVE SERVER — connect/discovery/login flow lives in
  // components/Login.svelte (lazy-loaded)
  // ============================================================

  // A removed server's profiles leave their settings, search history and track memory behind, under
  // keys nothing can reach any more — they go with the server (Ferris, 2026-09-30). Which profiles:
  // those this entry holds a token for, and those used through it. The same Jellyfin server can be
  // saved twice (LAN and remote address) with the same user IDs, so a profile that another saved entry
  // still holds a token for, or that was ever used through one (§260: not only the last), keeps its
  // data. Settings from before the tag existed count as this entry's.
  function forgetServerProfiles(id) {
    const usedThrough = (uid, sid) => serversOf(loadUserPrefs(uid)).includes(sid);
    const uids = new Set([...Object.keys(savedTokens[id] || {}), ...Object.keys(sharedTokens[id] || {})]);
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith('user_prefs_') && usedThrough(k.slice('user_prefs_'.length), id)) uids.add(k.slice('user_prefs_'.length));
      }
    } catch { /* storage unavailable — nothing to tidy */ }
    let n = 0;
    for (const uid of uids) {
      if (savedServers.some(s => s.id !== id && (usedThrough(uid, s.id) || savedTokens[s.id]?.[uid] || sharedTokens[s.id]?.[uid]))) continue;
      try {
        localStorage.removeItem(userPrefsKey(uid));
        localStorage.removeItem(`search_history_${uid}`);
        localStorage.removeItem(`ocenfin:trackmem:${uid}`);
        localStorage.removeItem(`ocenfin:herogenres:${uid}`);   // the hero's kept taste (Dashboard, §130)
        n++;
      } catch {}
    }
    dlog('[Server] removed — forgot the local data of', n, 'profile(s)');
  }

  function removeServer(id) {
    forgetServerProfiles(id);   // first: it reads the token stores this function empties
    // Capture before deleting: the URL to send the revocations to, and every token this server
    // holds in either store. Nothing else can be keeping them — the server entry itself is going.
    const baseUrl = savedServers.find(s => s.id === id)?.url;
    const kept    = loadCurrentSession();   // a sign-in the start could not check (§260)
    const doomed  = [...new Set([
      ...Object.values(savedTokens[id]  || {}),
      ...Object.values(sharedTokens[id] || {}),
      ...(kept.serverId === id ? [kept.token] : []),
    ])].filter(t => t && t !== session.token);
    if (kept.serverId === id) clearCurrentSession();
    savedServers = savedServers.filter(s => s.id !== id);
    persistSavedServers();
    // Remove tokens for this server — BOTH stores. The quick-switch tokens and the watch-together
    // member tokens (sharedTokens) are full-access credentials; leaving the shared ones behind when
    // the server is gone stranded live secrets in localStorage with no UI left to remove them.
    if (savedTokens[id]) {
      delete savedTokens[id];
      savedTokens = { ...savedTokens };
      persistSavedTokens();
    }
    if (sharedTokens[id]) {
      delete sharedTokens[id];
      sharedTokens = { ...sharedTokens };
      persistSharedTokens();
    }
    for (const t of doomed) revokeToken(baseUrl, t);   // not awaited — see revokeToken
  }

  // ============================================================
  // AUTH
  // ============================================================


  // Resolves to whether the server sent a list (Login asks again otherwise, §260) — an empty one counts.
  async function fetchUsers() {
    const url = session.serverUrl;
    try {
      const res = await fetch(`${url}/Users/Public`);
      const list = res.ok ? await res.json() : null;
      if (session.serverUrl !== url) return false;   // another server chosen meanwhile
      if (list) { users = list; return true; }
      console.warn('[Server] user list HTTP', res.status);
    } catch (e) { console.warn('[Server] could not load user list:', e); }
    return false;
  }

  // The profile picker, made ready while the way there is open — the profile menu, Settings' Profile & Account (§183):
  // the profiles' pictures, which the picker asked for only once it was on screen, so they appeared a moment after it
  // (measured: 3 of 4 tiles bare in its first frame). The Image objects stay, so the pictures stay in the browser's
  // memory cache until the picker takes them (same URL, userImageUrl()); a few per server, emptied with it.
  // Reads `users` but never fetches it: Settings calls this from an effect, and a server that hides its profiles
  // answers [] — a fresh array each time (see the latch above).
  const profilePics = new Map();   // url → Image
  function preloadProfiles() {
    // the Login chunk too: an auto-login start no longer loads it (§184); a failure shows where the picker is drawn
    lazyLogin().catch(() => {});
    for (const u of users) {
      const url = userImageUrl(u);
      if (!url || profilePics.has(url)) continue;
      const img = new Image();
      img.src = url;
      profilePics.set(url, img);
    }
  }

  // ── Watch together: members & data basis ──────────────────────────────────
  function toggleSharedEnabled() {
    sharedProfile = { ...sharedProfile, enabled: !sharedProfile.enabled };
    if (!sharedProfile.enabled) { librarySharedOn = false; partnersPlayedIds = null; partnersPlayedCache = {}; }
    saveUserPrefs();
  }

  // Set a profile as a member. Uses a valid saved token; otherwise it
  // authenticates once with pw. NO session switch — the shared profile stays active.
  // Returns: 'ok' | 'needPassword' | 'sameUser' | 'offline' | 'error'
  // presetToken: already authenticated elsewhere (Quick Connect), so no credentials are needed —
  // the token IS the proof. Everything after the acquisition is shared with the password path.
  async function setSharedMember(slot, user, pw = null, presetToken = null) {
    if (!user || !selectedServer) return 'error';
    const sid = selectedServer.id, url = selectedServer.url, mine = session.token;
    // With Quick Connect the account is only known AFTER confirmation — whoever approves the code
    // decides it — so the "not yourself, not the other slot" rule cannot be enforced by filtering
    // the list beforehand and has to be checked here.
    const other = sharedProfile.members[slot === 0 ? 1 : 0], otherId = other?.id;
    // A name typed by hand has no Id yet, so it is compared BEFORE the sign-in: one's own name would get this session's
    // DeviceId, and the server then signs this session out (§260).
    if (!user.Id && [selectedUser?.Name, other?.name].some(n => n && n.toLowerCase() === user.Name?.toLowerCase())) return 'sameUser';
    if (user.Id && (user.Id === selectedUser?.Id || user.Id === otherId)) {
      if (presetToken) {
        // A Quick Connect token for someone who cannot take this slot must not linger as a live
        // device on the server. One exception: the other slot's member, whose OWN token the server
        // may just have signed out (same watch-together device, same user) — then the new one
        // takes its place rather than leaving that slot broken.
        const held = user.Id === otherId ? sharedTokens[sid]?.[user.Id] : null;
        if (held && (await validateToken(held)) === false) {
          sharedTokens[sid][user.Id] = presetToken;
          sharedTokens = { ...sharedTokens };
          persistSharedTokens();
        } else {
          revokeToken(session.serverUrl, presetToken);
        }
      }
      return 'sameUser';
    }
    // Reuse an existing token (own store or self-enabled quick switch).
    let token = presetToken || (user.Id ? (sharedTokens[sid]?.[user.Id] || savedTokens[sid]?.[user.Id]) : null);
    // Not the preset one: the server has only just issued it, and a hiccup of this check dropped it, still valid there (§260).
    if (token && !presetToken) {
      const valid = await validateToken(token);
      if (session.token !== mine) return 'error';   // the profile was switched meanwhile: not for the next one's list (§260)
      // No verdict: neither trust a token that could not be checked nor ask for a password over it.
      if (valid === null) return 'offline';
      if (valid === false) token = null;   // expired → re-authenticate
    }
    if (!token) {
      // pw null = nobody has been asked yet → ask first. An empty password is NEVER tried unasked:
      // every failed attempt counts toward the lockout, and that DISABLES the account (policy
      // default 3). What the user confirms is tried as is, empty included — that is how a profile
      // without a password gets added. This used to read UserDto.HasPassword, which 12.x marks
      // obsolete and always sends as true: the dialog's empty submit then came back 'needPassword'
      // every time, and a passwordless profile could not be added at all.
      if (pw == null) return 'needPassword';
      try {
        const res = await fetch(`${session.serverUrl}/Users/AuthenticateByName`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': authHeaderFor(user.Name) },
          body:    JSON.stringify({ Username: user.Name, Pw: pw })
        });
        if (res.status === 401) return 'error';   // the confirmed password was refused
        if (!res.ok) return 'error';
        const data = await res.json();
        token = data.AccessToken;
        if (session.token !== mine) { revokeToken(url, token); return 'error'; }   // as above
        // A hand-typed profile (hidden ones are absent from /Users/Public) has no Id yet — take
        // the identity the server just confirmed rather than anything the user typed.
        if (!user.Id && data.User?.Id) user = { Id: data.User.Id, Name: data.User.Name };
        if (!user.Id) return 'error';
        // The server may know them under another spelling than the one on screen (an LDAP login)
        if (user.Id === selectedUser?.Id || user.Id === otherId) { revokeToken(session.serverUrl, token); return 'sameUser'; }
      } catch { return 'error'; }
    }
    // Store the token ONLY in the own shared store — NEVER in savedTokens. The quick switch
    // thus stays controllable solely via the profile switch (decided per user themselves).
    if (!sharedTokens[sid]) sharedTokens[sid] = {};
    const old = sharedTokens[sid][user.Id];   // another profile's watch together may have kept one (memberElsewhere)
    sharedTokens[sid][user.Id] = token;
    sharedTokens = { ...sharedTokens };
    persistSharedTokens();
    if (old && old !== token && !tokenStillKept(sid, old)) revokeToken(url, old);   // as in refreshSharedMemberToken
    const members = [sharedProfile.members[0] || null, sharedProfile.members[1] || null];
    members[slot] = { id: user.Id, name: user.Name };
    sharedProfile = { ...sharedProfile, members };
    membersChanged();
    return 'ok';
  }
  // A member added or taken out: what was worked out from the old pair goes (§243 — written out in both places).
  function membersChanged() {
    _loadedSugKey = null;   // recompute suggestions
    saveUserPrefs();
    partnersPlayedCache = {};   // members changed → all cached unions invalid
    _sharedWarned = new Set();  // a re-added profile must be able to warn again if it breaks later
    if (librarySharedOn) loadPartnersPlayedIds(currentLibrary?.Id);
  }
  function toggleSharedMark() {
    sharedProfile = { ...sharedProfile, markWatched: !sharedProfile.markWatched };
    saveUserPrefs();
  }

  // Played to the end on the shared profile (the Player's onFinished). The server decides "watched" — read back, the
  // Player's 90 % only says when to ask. Then the members get Jellyfin's own mark in their profiles (switch, on by
  // default): their phone and PC know it, their Next Up goes on. Only ever set, never taken away (§208).
  async function onPlayerFinished(it) {
    if (!sharedReady || !it?.Id || !['Movie', 'Episode'].includes(it.Type)) return;
    const user = activeUserId, members = sharedProfile.members.filter(m => m?.id && memberToken(m));
    try {
      const res = await fetch(`${session.serverUrl}/Items/${it.Id}?UserId=${user}`, { headers: authHeaders() });
      const ud = res.ok ? (await res.json()).UserData : null;
      if (!ud?.Played || activeUserId !== user) return;
      // The cards get the mark through onStopped (titleChanged), which keeps the focus: written into the card here, a library
      // with "watch together" on dropped it from under the focus (§260)
      if (!sharedProfile.markWatched || !members.length) return;
      const ok = await Promise.all(members.map(m => setPlayed(it, m.id, true, memberToken(m))));
      partnersPlayedCache = {};   // the members' watched lists changed
      dlog('[Shared] finished', it.Name, '→ marked for', members.filter((m, i) => ok[i]).map(m => m.name).join(', ') || 'nobody');
      // A member whose sign-in has expired is named, as by the library filter — film after film went unmarked in silence (§260)
      for (const m of members.filter((m, i) => !ok[i]))
        if ((await validateToken(memberToken(m))) === false && activeUserId === user) warnSharedMember(m);
    } catch (e) { dlog('[Shared] finished — no mark:', e?.message); }
  }

  // Is this account in another profile's watch together too? Its token is kept once per server, for all of them (§260).
  function memberElsewhere(id) {
    return Object.keys(localStorage).some(k => k.startsWith('user_prefs_') && k !== userPrefsKey(activeUserId)
      && asArray(loadUserPrefs(k.slice('user_prefs_'.length)).sharedProfile?.members).some(m => m?.id === id));
  }
  function removeSharedMember(slot) {
    const members = [sharedProfile.members[0] || null, sharedProfile.members[1] || null];
    const removed = members[slot];
    members[slot] = null;
    sharedProfile = { ...sharedProfile, members };
    // Remove only the own shared token — the quick-switch token (savedTokens) stays untouched.
    const sid = selectedServer?.id;
    if (removed?.id && sid && sharedTokens[sid]?.[removed.id] && !memberElsewhere(removed.id)) {
      const tok = sharedTokens[sid][removed.id];
      delete sharedTokens[sid][removed.id];
      sharedTokens = { ...sharedTokens };
      persistSharedTokens();
      // setSharedMember may have adopted an existing quick-switch token — revoking it here would
      // break that profile's password-free login. Only revoke once nothing holds it any more.
      if (!tokenStillKept(sid, tok)) revokeToken(session.serverUrl, tok);
    }
    membersChanged();
  }

  // Union of the top-level titles fully watched by the members in the library.
  // Each profile with its own token (no admin). The server lists only what that member watched
  // (IsPlayed=true, §197): since Jellyfin 12 the filter counts a series as watched by the same rule as
  // its UserData.Played — no episode left unwatched, missing ones not counted. (Before 12 a query over
  // films AND series filtered a series by its own row only, which is why the whole catalogue used to
  // be fetched and checked here.)
  // Cache per library (TTL 10 min) — don't ask again when switching back and forth between libraries.
  // Invalidated on member change, profile-off, session switch and "clear cache".
  // One member's token being gone degrades "watch together" SILENTLY: the union below is then
  // built from the other member alone, so the library filters with half the data and simply shows
  // more than it should. The settings page marks the profile, but nobody browsing a library looks
  // there. Say it once per member per session — repeating it on every library switch would be
  // worse than saying nothing. Reuses the admin-message overlay and two existing strings, so this
  // costs no new translations.
  let _sharedWarned = new Set();
  function warnSharedMember(m) {
    console.warn('[Shared] no valid token for', m.name, '– please re-add profile.');
    if (_sharedWarned.has(m.id)) return;
    _sharedWarned.add(m.id);
    showRemoteMessage(i18n.t.sharedWatching, `${m.name}: ${i18n.t.sharedNeedsLogin}`, 9000);
  }
  // Members' tokens the server turned away (§260): the settings' slot asks for a sign-in then instead of saying "Ready".
  // Kept by token, so a member signed in anew is not meant. A 401 alone is no verdict — see loadPartnersPlayedIds.
  let rejectedTokens = $state([]);
  async function memberTokenDied(token) {
    if ((await validateToken(token)) !== false) return false;
    if (!rejectedTokens.includes(token)) rejectedTokens.push(token);
    return true;
  }

  let partnersPlayedCache = {};   // libraryId → { ids: Set, at: timestamp }
  const PARTNERS_CACHE_TTL = 10 * 60 * 1000;
  // The suggestion scan asks every member for what they watched across all libraries, so its
  // union of watched IDs already contains every per-library one. It is parked in THIS cache under a
  // reserved key rather than in a variable of its own: every place that invalidates
  // partnersPlayedCache — sign-out, server switch, a changed member list — then invalidates it too,
  // with no second reset site to keep in step. Library IDs are GUIDs, so the key cannot collide.
  const PARTNERS_ALL_KEY = '__allLibraries';
  let _partnersSeq = 0;   // supersede guard: only the LATEST library switch may publish its result
  async function loadPartnersPlayedIds(libraryId) {
    const seq = ++_partnersSeq;
    const myCache = partnersPlayedCache;   // this session's — a profile switch replaces the object
    partnersPlayedIds = null;
    if (!librarySharedOn || !sharedReady || !libraryId) return;
    const hit = partnersPlayedCache[libraryId];
    if (hit && ageOf(hit.at) < PARTNERS_CACHE_TTL) { partnersPlayedIds = hit.ids; return; }
    // Free if the dashboard already ran the suggestion scan. Item IDs are unique server-wide, so
    // the entries belonging to other libraries can never match anything in this one — the wider set
    // filters exactly like the narrow one would.
    const all = partnersPlayedCache[PARTNERS_ALL_KEY];
    if (all && ageOf(all.at) < PARTNERS_CACHE_TTL) {
      partnersPlayedIds = all.ids;
      dlog('[Shared] library filter reused the suggestion scan — no request');
      return;
    }
    const ids = new Set();
    let missed = false;   // a member's list did not come but may the next time — not one a sign-in is refused (401, 403)
    const tAll = Date.now();
    // Side by side, not one after the other: two profiles are two independent catalogue scans, and
    // awaiting them in sequence simply doubled the wait before the library could be filtered.
    await Promise.all(sharedProfile.members.map(async (m) => {
      if (!m || !m.id) return;
      const token = memberToken(m);
      if (!token) { warnSharedMember(m); return; }
      const t0 = Date.now();
      try {
        const res = await fetch(
          `${session.serverUrl}/Items?UserId=${m.id}&ParentId=${libraryId}&Recursive=true` +
          `&IncludeItemTypes=Movie,Series&IsPlayed=true&EnableImages=false&EnableUserData=false` +
          `&Limit=100000&EnableTotalRecordCount=false`,
          { headers: authHeaders(token) }
        );
        if (!res.ok) {
          console.warn('[Shared] query failed for', m.name, '· HTTP', res.status);
          // A 401 is ALSO what a member gets for a library their account may not open — with a token
          // that is perfectly fine, and "sign in again" then asked for something that cannot help.
          // Only a token the server rejects outright needs signing in; otherwise that member simply
          // has nothing in this library to hide.
          if (res.status === 401 || res.status === 403) {
            if (await memberTokenDied(token)) warnSharedMember(m);
            else dlog('[Shared]', m.name, 'has no access to this library — nothing to hide for them');
          } else missed = true;
          return;
        }
        const list = (await res.json()).Items || [];
        for (const i of list) ids.add(i.Id);
        // How many and how long — what settles on the TV whether the filter costs anything.
        dlog('[Shared]', m.name, '→', list.length, 'titles watched ·', Date.now() - t0, 'ms');
      } catch (e) { missed = true; console.warn('[Shared] error for', m.name, e); }
    }));
    dlog('[Shared] library filter scanned in', Date.now() - tAll, 'ms (members in parallel)');
    // Cache stays valid for ITS library. A member missing: this visit filters by the other one, the next asks again (§260)
    if (!missed) myCache[libraryId] = { ids, at: clockMark() };
    if (seq !== _partnersSeq) return;   // library switched while fetching → don't publish stale IDs
    partnersPlayedIds = ids;
  }

  // Load/discard partner IDs for "watch together" as soon as the library or toggle changes.
  $effect(() => {
    const lib = currentLibrary;
    if (lib && librarySharedOn) loadPartnersPlayedIds(lib.Id);
    else { _partnersSeq++; partnersPlayedIds = null; }   // also invalidates any in-flight load
  });

  // Suggestions that match the SHARED preference and that no one has watched yet (§197).
  // Each member's WATCHED titles with their genres → genre weights (only genres ALL like) and the
  // union of watched IDs; this profile's UNWATCHED titles are the pool (§208), ranked by genre score.
  // All of it in one go, side by side: the server filters (IsPlayed), so nobody's whole catalogue
  // travels any more — before, every member's full catalogue came with pictures and user data.
  async function loadSharedSuggestions() {
    if (!sharedSugKey) { sharedSuggestions = []; return; }
    _loadedSugKey = sharedSugKey;   // claim the key in advance → no double fetch
    const seq = ++_sugSeq;
    _sugMissed = false;
    let missed = false;             // a list did not come but may the next time — not one a sign-in is refused (401, 403)
    // What comes back belongs to THIS profile and these members: after a profile switch (or a member
    // change) it is dropped, and the partner cache it fills is the one of this session —
    // applyUserPrefs gives the next one a fresh object.
    const myKey = sharedSugKey, myUser = activeUserId, myCache = partnersPlayedCache;
    const asked = sharedProfile.members.filter(m => m?.id && memberToken(m));
    // The whole address at every call, not pieced together in here: the api-audit reads only literal
    // addresses, and a parameter Jellyfin 13 drops must show up there (§197).
    const ask = async (m, what, url) => {   // m null = this profile
      const t0 = Date.now(), who = m?.name ?? selectedUser?.Name, token = m ? memberToken(m) : undefined;
      try {
        const res = await fetch(url, { headers: authHeaders(token) });
        if (!res.ok) {
          dlog('[Shared]', what, who, '· HTTP', res.status);
          const refused = res.status === 401 || res.status === 403;
          if (m && refused) memberTokenDied(token);   // not awaited: only the settings read it
          missed ||= !m || !refused;
          return null;
        }
        const items = (await res.json()).Items || [];
        dlog('[Shared]', what, who, '→', items.length, 'titles ·', Date.now() - t0, 'ms');
        return items;
      } catch { missed = true; return null; }
    };
    // The pool: THIS profile's unwatched titles, with the poster the card shows — what the two watched together here is
    // out, and only what this profile may open is in (§208; it was the first member's). Started ones stay in it on
    // purpose. No user data: the row shows no state; a mark made here writes Played in, see onResumeRefreshed.
    const [pool, ...watchedLists] = await Promise.all([
      asked.length ? ask(null, 'suggestion pool',
        `${session.serverUrl}/Items?UserId=${myUser}&Recursive=true&IncludeItemTypes=Movie,Series&IsPlayed=false` +
        `&Fields=Genres&EnableImageTypes=Primary&ImageTypeLimit=1&EnableUserData=false&Limit=100000&EnableTotalRecordCount=false`) : null,
      ...asked.map(m => ask(m, 'watched',
        `${session.serverUrl}/Items?UserId=${m.id}&Recursive=true&IncludeItemTypes=Movie,Series&IsPlayed=true` +
        `&Fields=Genres&EnableImages=false&EnableUserData=false&Limit=100000&EnableTotalRecordCount=false`)),
    ]);
    const memberData = watchedLists.filter(Boolean).map(items => {
      const genreCount = {}; const watched = new Set();
      for (const it of items) {
        watched.add(it.Id);
        for (const g of it.Genres || []) genreCount[g] = (genreCount[g] || 0) + 1;
      }
      return { genreCount, watched };
    });
    if (seq !== _sugSeq || _loadedSugKey !== myKey || activeUserId !== myUser) return;   // superseded meanwhile
    // One of them missing: no row rather than one with what that member has seen, and asked again (§260)
    _sugMissed = missed;
    if (missed || !pool || !memberData.length) { sharedSuggestions = []; sharedSugDoneKey = myKey; return; }

    // Genre weights: genres that ALL members have watched (product of the counts → "both like it").
    const allGenres = new Set();
    memberData.forEach(d => Object.keys(d.genreCount).forEach(g => allGenres.add(g)));
    const weights = {};
    for (const g of allGenres) {
      if (memberData.length >= 2) {
        if (memberData.every(d => d.genreCount[g] > 0))
          weights[g] = memberData.reduce((p, d) => p * d.genreCount[g], 1);
      } else {
        weights[g] = memberData[0].genreCount[g];
      }
    }
    // Fallback: no real intersection → sum over all, so suggestions appear at all.
    if (!Object.keys(weights).length)
      for (const g of allGenres) weights[g] = memberData.reduce((s, d) => s + (d.genreCount[g] || 0), 0);

    const exclude = new Set();
    memberData.forEach(d => d.watched.forEach(id => exclude.add(id)));
    // Exactly what the library filter needs — see PARTNERS_ALL_KEY. Handing it over here spares it
    // a request per member and per library. Only when EVERY member answered: a union missing one of
    // them would let the library show what that member watched, for the cache's ten minutes.
    if (memberData.length === asked.length) myCache[PARTNERS_ALL_KEY] = { ids: exclude, at: clockMark() };

    sharedSuggestions = pool
      .filter(it => !exclude.has(it.Id))
      .map(it => ({ it, score: (it.Genres || []).reduce((s, g) => s + (weights[g] || 0), 0) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || (b.it.CommunityRating || 0) - (a.it.CommunityRating || 0))
      .slice(0, 12)   // uniform dashboard row length (ROW_LIMIT in Dashboard.svelte)
      .map(x => ({ ...x.it, UserData: {} }));
    sharedSugDoneKey = myKey;
    dlog('[Shared] suggestions:', sharedSuggestions.length);
  }

  // baseUrl can be passed explicitly: on auto-login the reactive session.serverUrl ($:) is not yet
  // updated (Svelte flushes reactivity only after the synchronous block), so
  // `${session.serverUrl}` would point to '' there → relative fetch to the app origin instead of the server.
  // Three answers, not two: truthy = valid, false = the server REJECTED it (401/403), null = no verdict
  // (unreachable, or the server erred). Callers delete tokens and tear sessions down only on false —
  // a Wi-Fi that is not up yet after standby, or a NAS still waking, used to count as "rejected" and
  // cost the saved sign-in. Valid comes back as the token's UserDto (/Users/Me builds it the same way as
  // /Users/{id}, §129) — true only if its body could not be read; every caller tests truthiness or === false/null.
  // `on403`: what a refusal of the ACCOUNT counts as (outside its access times, no remote access) — the token itself is
  // good, and the start keeps the saved session over it (§260).
  async function validateToken(token, baseUrl = session.serverUrl, on403 = false) {
    try {
      const res = await fetch(`${baseUrl}/Users/Me`, { headers: authHeaders(token) });
      if (!res.ok) dlog('[auth] token validation failed — HTTP', res.status);
      if (res.ok) return (await res.json().catch(() => null)) || true;
      return res.status === 403 ? on403 : res.status === 401 ? false : null;
    } catch (e) { dlog('[auth] token validation — network error:', e?.message || e); return null; }
  }

  function finishLogin(user, token) {
    selectedUser = user;
    session.token  = token;
    isLoggedIn   = true;
    appPhase     = 'app';
    noteProfileEntered(user);   // the parental PIN's lock follows the profile entered last (§151)
    viewerUnknown = false;
    pinForgotten = false;
    applyUserPrefs(user.Id);   // load profile settings
    saveCurrentSession();
    scheduleScreensaver();
    serverVersion = '';   // maybe another server — the status page asks again (askServerVersion)
    refreshSharedMemberToken(user.Id, token);
  }

  // ============================================================
  // PARENTAL PIN (§151) — the PIN itself lives in parentalpin.svelte.js, the pad in PinDialog.svelte
  // ============================================================
  let pinAsk = $state(null);            // { mode, reason, user, lock, onDone, onCancel, onForgot } while the pad is open
  // Theme music yields to the lock too (§195): opaque over everything — a theme under it would tell which title is open
  $effect(() => { suppressTheme('lock', !!pinAsk?.lock); });
  const pinFocus = makeFocusReturn();
  let pinForgotten = false;             // "Forgot the PIN?" was pressed: the next password sign-in offers a new one
  function askPin(opts) { pinFocus.capture(); pinAsk = opts; }
  // Focus that goes on OUTSIDE the closing pad: let go of its button first (the start-focus effect and focusContent
  // stand down while anything holds focus), and wait for the flush that takes its trap away — while the trap is in
  // the page, spatialnav pulls focus back in (§143).
  function leavePin(then) {
    pinAsk = null; pinFocus.cancel();
    const held = document.activeElement;
    if (held?.closest('[role="dialog"]')) held.blur();
    tick().then(then);
  }
  function cancelPin() { pinAsk = null; pinFocus.restore(); }

  // Every sign-in of the profile picker ends here (Login's onDone). Out of a child's profile, a profile with a higher
  // age limit or none asks for the PIN (needsPin) — the lock sits at ENTERING, so the profile switch, signing out, a
  // rejected token and another server all lead past it. What it lets through: a typed password (the server checked
  // it — stronger than the PIN, and the way out of a forgotten one) and Quick Connect (confirmed on a device signed in
  // to that account). An empty password is no proof: Jellyfin 12 no longer says which accounts have none (HasPassword).
  function enterProfile(user, token, how) {
    if (!needsPin(user, viewerUnknown)) return finishLogin(user, token);
    if (how === 'password' || how === 'quickconnect') {
      // A new PIN is offered only to a profile without an age limit: a child's own password opens its own profile, never
      // the lock of the others (§260).
      if (!pinForgotten || ageLimit(user) != null) return finishLogin(user, token);
      pinForgotten = false;
      const go = () => leavePin(() => finishLogin(user, token));
      askPin({ mode: 'set', reason: i18n.t.pinWhyReset, onDone: go, onCancel: go });
      return;
    }
    // A saved sign-in or an empty password. Turned away, a sign-in made just now is ended again on the server — unless
    // "save password" keeps it (onTokenRefreshed stored it), as handleSwitchUser does.
    const drop = () => { if (!tokenStillKept(selectedServer?.id, token)) revokeToken(session.serverUrl, token); };
    askPin({
      mode: 'check', user,
      onDone: () => leavePin(() => finishLogin(user, token)),
      onCancel: () => { drop(); cancelPin(); },
      onForgot: () => { drop(); pinForgotten = true; leavePin(() => loginRef?.askPassword(user)); },
    });
  }

  // After switching on and after a pause nobody is known to be in front of the TV (§152). With "ask after switching on"
  // the profile on screen then asks for the PIN unless it is a child's, and so does every profile above the children's
  // on the profile picker until one is entered (needsPin's `unknown`). A pause: ten minutes with the app in the
  // background (the TV off, another app in front) or ten minutes without input while nothing plays — a film is never
  // interrupted, the time it plays counts as use.
  const PAUSE_LOCK_MS = 10 * 60 * 1000;
  const CONTENT_OLD_MS = 60 * 60 * 1000;
  let viewerUnknown = $state(true);     // until a profile is entered, or the restored one turns out to be a child's
  let quietSince = clockMark();         // marks, not Date.now(): a clock set back made a pause look short (§245)
  let hiddenSince = null;
  let lockReturn = null;                // what had focus when the lock came up
  $effect(() => { void playerPlaying; quietSince = clockMark(); });

  // The first input after a long quiet. True = the lock came up, and the press is used for nothing else (like the one
  // that wakes the screensaver) — or OK would run on into whatever was focused under it.
  function wakeCheck() {
    const long = !playerPlaying && ageOf(quietSince) >= PAUSE_LOCK_MS;
    quietSince = clockMark();
    return long && lockProfile('no input for 10 min');
  }
  function onVisibility() {
    suppressTheme('background', document.hidden);   // another app in front: the title page's theme pauses (§195)
    scheduleScreensaver();                          // … and the screensaver, whose time starts again on the way back
    if (document.hidden) { hiddenSince = clockMark(); return; }
    const away = hiddenSince ? ageOf(hiddenSince) : 0;
    if (away >= PAUSE_LOCK_MS) lockProfile('back from the background');
    // An hour or more behind another app: the home screen and the library still stood as they were left, without what was
    // added or watched elsewhere since — for days, as long as the TV kept the app (§207). On the home screen both load
    // afresh; from any other page each does at its next visit — the library when it is opened, not on Back to a card in it.
    if (away >= CONTENT_OLD_MS && appPhase === 'app') {
      dlog('[Lifecycle] back after', Math.round(away / 60000), 'min → content afresh');
      forgetSharedSuggestions();   // "For you both" too
      if (viewState === 'dashboard') { clearCache(); refocusView(); } else { apiCache.dashboard = null; libraryOld = true; }
    }
    pageAfresh();
    hiddenSince = null;
    quietSince = clockMark();
    // In a group: the server's clock afresh — syncNow()'s clock may have stood still while the TV slept (§245)
    if (syncJoined && session.serverUrl) measureClockOffset(session.serverUrl, session.token);
    if (syncOut) syncRejoin();
  }

  // The title page on screen asks the server again: watched further on the phone meanwhile, Play went on from the old place
  // and wrote it over the new one (§260). Only once the server answers, and quietly: just switched on, the TV has its
  // network a moment later, and asking at once brought up "Server not reachable".
  let afresh = 0;
  async function pageAfresh() {
    const my = ++afresh, wanted = () => my === afresh && viewState === 'details' && !document.hidden;
    for (let i = 0; i < 15 && wanted(); i++) {
      try {
        const r = await fetch(`${session.serverUrl}/System/Info/Public`, { cache: 'no-store', timeout: 5000, quiet: true });
        if (r.ok) { if (wanted()) detailsRef?.askPage(); return; }
      } catch { /* not there yet */ }
      await new Promise(done => setTimeout(done, 2000));
    }
  }

  // Over everything, opaque — what the profile shows stays hidden. Back does nothing: "Switch user" ends this profile's
  // sign-in on the TV, which must not happen by a stray press. The player is left first (its progress is saved on the
  // way out), and what listens on the window goes too: the card menu, the SyncPlay panel, the exit question.
  function lockProfile(why) {
    viewerUnknown = true;
    if (appPhase !== 'app' || !selectedUser || pinAsk?.lock) return false;
    // A child's profile itself stays open, but not its settings once opened with the PIN (§260): locked again and left
    const relocked = settingsUnlocked && parental.hasPin;
    if (relocked) { settingsUnlocked = false; backToDashboard('settings'); }
    if (!needsPin(selectedUser, true)) return relocked;
    dlog('[pin] the profile asks for the PIN —', why);
    if (viewState === 'player') returnFromPlayer();
    // The place a dialog lies over, not its own button: the menu and the question go here, the connection dialog maybe
    // while the pad is up, and the place was lost after the PIN (§260)
    const behind = contextReturnEl ?? exitFocus.cancel() ?? detailsRef?.dropTrailer() ?? lostReturn;
    contextItem = null; contextPickerMode = null; contextPickerItem = null;
    showExitConfirm = false;
    if (showSyncPlay) closeSyncPlay();
    lockReturn = pinAsk ? null : behind ?? document.activeElement;   // an open pad (the settings') goes, with its own return
    pinFocus.cancel();
    pinAsk = { lock: true, mode: 'check', user: selectedUser, reason: i18n.t.pinWhyStart,
               onDone: unlockProfile, onCancel: () => lockSwitch(false), onForgot: () => lockSwitch(true) };
    // both ways out but the PIN lead to the profile picker: its chunk (no longer loaded by the start, §184) and the
    // pictures of the profiles known by now — after switching on the background list has not come yet
    preloadProfiles();
    return true;
  }
  function unlockProfile() {
    viewerUnknown = false;
    noteProfileEntered(selectedUser);
    const el = lockReturn; lockReturn = null;
    leavePin(() => focusAgain(el, 'unlocked'));
  }
  // Focus back onto `el` once a dialog of the app's own has gone
  function focusAgain(el, why) {
    if (el?.isConnected && isShown(el)) { el.focus(); return; }
    // The skip prompt or the next episode's card went meanwhile: the player's keys come through its container
    if (viewState === 'player') { document.querySelector('[data-player-layer] [data-focus-trap]')?.focus(); return; }
    // Nothing yet (the start) or gone (the player that was left): Details' play button, else the content
    const play = viewState === 'details' ? document.querySelector('[data-primary-action]') : null;
    if (isShown(play)) { play.focus(); return; }
    const held = document.activeElement;
    if (inLostDialog(held)) held.blur();   // still fading out
    focusContent({ why, heldByOther: (a) => !!a && a !== document.body && isShown(a) });
  }
  // "Switch user" and "Forgot the PIN?": to the profile picker at once, in the same flush — a fade over the profile
  // would show it. "Forgot" opens its password form there (Login may still be loading: bounded retries).
  function lockSwitch(forgot) {
    const user = selectedUser;
    lockReturn = null;
    const held = document.activeElement;
    if (held?.closest('[role="dialog"]')) held.blur();
    handleSwitchUser();                 // closes the pad; viewerUnknown stays — the picker asks for the grown-ups
    if (!forgot) return;
    pinForgotten = true;
    let tries = 0;
    const ask = () => {
      if (appPhase !== 'users') return;
      if (loginRef) loginRef.askPassword(user);
      else if (++tries < 40) setTimeout(ask, 50);
    };
    tick().then(ask);
  }

  // A child's profile's settings: the PIN once per visit, open until Settings is left again (§151) — a pause leaves
  // them too (lockProfile).
  let settingsUnlocked = $state(false);
  $effect(() => { if (viewState !== 'settings' && settingsUnlocked) settingsUnlocked = false; });
  function openSettings() {
    if (!parental.hasPin || !isKidProfile(selectedUser) || settingsUnlocked) { viewState = 'settings'; focusMain(); return; }
    askPin({
      mode: 'check',
      reason: i18n.t.pinWhySettings,
      onDone: () => leavePin(() => { settingsUnlocked = true; viewState = 'settings'; focusMain(); }),
      onCancel: cancelPin,
    });
  }

  // Jellyfin binds sessions to the DeviceId — if a profile signs in again on the same device,
  // its previous token expires. If this profile is a member of the shared profile, we refresh
  // its stored token snapshot to the new token, otherwise watch together later runs
  // into a 401. Only refresh profiles already recorded as a member.
  function refreshSharedMemberToken(userId, token) {
    const sid = selectedServer?.id;
    if (!sid || !token) return;
    const old = sharedTokens[sid]?.[userId];
    if (old && old !== token) {
      sharedTokens[sid][userId] = token;
      sharedTokens = { ...sharedTokens };
      persistSharedTokens();
      // Still alive where the two sign-ins had different DeviceIds (Quick Connect has its own, §260)
      if (!tokenStillKept(sid, old)) revokeToken(session.serverUrl, old);
    }
  }

  // The server version, for the status page and the log. OcenFin targets Jellyfin 12.2+, so nothing
  // is switched on it any more (the VobSub gate that used to hang off it is gone, CODE-HEALTH §38).
  // Asked when Settings opens, once per sign-in (§232): it was asked at sign-in only, which the auto-login start never
  // goes through — after every start the status page said "—". An answer for a server left meanwhile writes nothing.
  let versionAsk = null;
  function askServerVersion() {
    if (serverVersion || versionAsk || !session.serverUrl) return;
    const url = session.serverUrl;
    versionAsk = fetch(`${url}/System/Info/Public`)
      .then(res => res.ok ? res.json() : null)
      .then(info => { if (session.serverUrl === url) serverVersion = info?.Version || ''; })
      .catch(() => {})
      .finally(() => { versionAsk = null; dlog('[OcenFin] server version:', serverVersion || '(unknown)'); });
  }

  function toggleCurrentUserSave() {
    if (!selectedUser || !selectedServer) return;
    const sid = selectedServer.id;
    if (!savedTokens[sid]) savedTokens[sid] = {};
    if (savedTokens[sid][selectedUser.Id]) {
      delete savedTokens[sid][selectedUser.Id];
    } else {
      savedTokens[sid][selectedUser.Id] = session.token;
    }
    savedTokens = { ...savedTokens };
    persistSavedTokens();
  }

  /** Back to the user screen (keeps the server connection) */
  function handleSwitchUser() {
    // Capture before the teardown clears them. Revoke AFTER session.token is empty, so the
    // connection guard cannot mistake the revocation's own response for our session dying.
    const _sid = selectedServer?.id, _url = session.serverUrl, _tok = session.token, _in = isLoggedIn;
    isLoggedIn       = false;
    selectedUser     = null;
    session.token      = '';
    disconnectSyncSocket();              // close the SyncPlay socket
    closeSyncPlay(); syncMyGroup = null; syncGroups = []; syncQueue = null; syncCommand = null; _lastSyncQueueItem = null; syncJoined = false; syncMyGroupId = null;   // reset group state
    remoteCommand = null; openRun++; dismissRemoteMessage();   // discard admin remote control/message
    // Overlays and watch-together results of the old profile. None of these is tied to the app
    // phase: a context menu or picker stayed open over the profile selection (its trap included,
    // its actions now without a token), and "For you both" showed the old profile's row on the next
    // one's dashboard until that one's own scan replaced it.
    contextItem = null; contextPickerMode = null; contextPickerItem = null;
    showExitConfirm = false; exitFocus.cancel();
    pinAsk = null; pinFocus.cancel(); settingsUnlocked = false;   // a PIN pad open for the settings goes with the profile
    forgetSharedSuggestions();
    _partnersSeq++; partnersPlayedIds = null;   // an in-flight library scan must not publish
    viewState = 'dashboard';
    apiCache.dashboard = null;   // clear cache (property mutation instead of reassignment → shared reference stays)
    navLibraries = [];
    // The app branch unmounts with the phase, so no view keeps the old profile's DATA — but these
    // references survive, and libraryMounted would remount Library on the next login and load the
    // previous profile's library once for nothing, hidden behind the dashboard.
    currentLibrary = null; currentCollection = null; currentPerson = null; currentDetailItem = null;
    libraryMounted = false; searchMounted = false;
    collectionStack = []; personReturnDetails = null; collectionReturnDetails = null; detailsResume = null;
    collectionTrips = []; personTrips = []; playReturnDetails = null;
    detailsReturnEl = null; collectionReturnEl = null; personReturnEl = null;
    libraryReturnId = null; libraryReturnEl = null; libraryReturnNth = 0;
    // Back from the profile picker comes through here too, with nobody signed in: a sign-in the start could not check
    // (server away) stays for the next start — only a sign-out or a rejection ends it (§260).
    if (_in) clearCurrentSession();
    // Only if nothing keeps it: with "remember me" on, the token stays in savedTokens for the
    // quick switch and must remain valid. Without it, this was the last reference — and leaving it
    // alive would strand a working key on the server for good.
    if (!tokenStillKept(_sid, _tok)) revokeToken(_url, _tok);
    // Back to the user screen, server stays connected
    appPhase = 'users';
    // The list on screen may be days old (§260): asked again behind it. Not on the way out to the servers
    // (handleLogout), and an empty one Login asks for itself.
    tick().then(() => { if (appPhase === 'users' && users.length) fetchUsers(); });
  }

  /** Fully sign out + disconnect from the server */
  function handleLogout() {
    handleSwitchUser();
    selectedServer    = null;
    users             = [];
    profilePics.clear();
    appPhase          = 'servers';
  }

  // ============================================================
  // GLOBAL BACK KEY (webOS remote)
  // ============================================================

  // Back from a top-level view to the dashboard. These four used to assign the view and nothing
  // else, which left the page with NO focus: the dashboard restores no focus of its own (CLAUDE.md;
  // it is kept under the other views since §227, its offset with it), while the view being left takes its focus with
  // it — Library and Search are hidden, Favourites and Settings unmount. The next key press then
  // opened the sidebar.
  // A library opened from a tile on the dashboard returns to that tile; the three views that can
  // only be reached from the menu have no card to return to and take the first content element.
  // After Retry on a failed view (ViewBoundary, §155): its button is gone, so into the content again — unless the
  // view, built anew, has taken focus itself (Details' play button, the Library's first card).
  const refocusView = () => focusContent({ why: 'view retry', heldByOther: (a) => !!a && a !== document.body });
  // … after a dialog: the button of the closing one still holds focus, which refocusView() would stand down for
  function refocusAfterDialog() {
    const held = document.activeElement;
    if (held?.closest('[role="dialog"]')) held.blur();
    refocusView();
  }

  function backToDashboard(from) {
    viewState = 'dashboard';
    if (from === 'library' && libraryReturnId) {
      focusCardAgain(libraryReturnId, libraryReturnEl, '(back from library)', libraryReturnNth);
    } else {
      focusContent({ why: `back from ${from}`, heldByOther: heldOutsideSidebar });
    }
  }

  function handleGlobalBack(e) {
    if (!isBackKey(e)) return;   // Escape / Backspace (except in inputs) / remote 461
    if (initializing) return;    // splash: nothing on screen to go back from yet
    // Confirmation dialog open → Back cancels it (instead of closing) — in every phase that asks
    if (showExitConfirm) { closeExitConfirm(); e.preventDefault(); return; }
    // The connection dialog is no step of its own: a dialog it lies over gets the key as it did before (§260)
    if (lostReturn?.isConnected && lostReturn !== e.target && lostReturn.closest('[data-focus-trap]')) {
      e.preventDefault();
      lostReturn.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, keyCode: e.keyCode, bubbles: true, cancelable: true }));
      return;
    }
    if (appPhase === 'servers') {
      // The first screen: Back closes what is open there (the add-server panel, a connect error),
      // otherwise asks before leaving like the dashboard does. It used to do nothing at all — with
      // disableBackHistoryAPI webOS leaves Back entirely to the app.
      e.preventDefault();
      if (!loginRef?.handleBackKey()) openExitConfirm();
      return;
    }
    if (appPhase === 'users') {
      e.preventDefault();
      // Sub-dialogs (password/manual/QC) are closed by the Login component itself;
      // otherwise back to the server selection. (Pattern like collectionRef.handleBackKey)
      if (!loginRef?.handleBackKey()) handleLogout();
      return;
    }
    if (appPhase !== 'app') return;
    // Close open overlays first (applies to remote Back too)
    if (showSyncPlay)   { closeSyncPlay();         e.preventDefault(); return; }
    if (contextItem)    { contextItem = null;     e.preventDefault(); return; }
    // Navigate within the app; preventDefault stops webOS from closing the app.
    // At the dashboard (top level) show a confirmation instead of closing the app directly.
    if      (viewState === 'player')   { returnFromPlayer();           e.preventDefault(); }
    else if (viewState === 'details')  { if (!detailsRef?.handleBackKey()) returnFromDetails(); e.preventDefault(); }
    else if (viewState === 'person')   { returnFromPerson();           e.preventDefault(); }
    else if (viewState === 'collection') { if (!collectionRef?.handleBackKey()) returnFromCollection(); e.preventDefault(); }
    else if (viewState === 'library')  { if (!libraryRef?.handleBackKey()) backToDashboard('library'); e.preventDefault(); }
    else if (viewState === 'settings') { backToDashboard('settings');  e.preventDefault(); }
    else if (viewState === 'search')   { backToDashboard('search');    e.preventDefault(); }
    else if (viewState === 'favorites') { backToDashboard('favorites'); e.preventDefault(); }
    else if (viewState === 'dashboard') { openExitConfirm();           e.preventDefault(); }
  }

  // A remote's ► outside the Player (§209) — LG's plain IR remote, a universal one, a keyboard; the Magic Remote has no
  // such key. On a title's card it starts that title as the card menu's Play does (a series its next episode), on a
  // title page with focus on none of its cards the page's Play button. The card holds only its id, so the title is
  // asked for first; nothing while a dialog is open, for a card that is no title (a library, a person, a collection),
  // or when focus moved on before the answer came.
  const PLAY_KEY_TYPES = new Set(['Movie', 'Episode', 'Series', 'Season', 'Video']);
  let playKeyBusy = false;
  async function handlePlayKey(e) {
    const media = mediaKey(e);
    if (media !== 'play' && media !== 'playpause') return;
    if (initializing || appPhase !== 'app' || viewState === 'player' || pinAsk || contextItem || showSyncPlay || showExitConfirm) return;
    if (document.querySelector('[data-focus-trap]:not([data-away] *)')) return;   // a kept page's dialog is not on screen (§260)
    e.preventDefault();
    const card = document.activeElement?.closest?.('[data-focus-group="main"] [data-item-id]');
    if (!card) {
      const play = viewState === 'details' && document.querySelector('[data-primary-action]');
      if (play && isShown(play)) play.click();
      return;
    }
    if (playKeyBusy || e.repeat) return;
    playKeyBusy = true;
    const id = card.dataset.opens || card.dataset.itemId, user = activeUserId;
    try {
      const text = await titleText(id, user);
      const item = text ? JSON.parse(text) : null;
      const still = () => document.activeElement === card && activeUserId === user && !pinAsk;
      if (item && PLAY_KEY_TYPES.has(item.Type) && still()) await playFromCard(item, card, cardOrdinal(card, id), still);
    } catch (err) { dlog('[keys] play key:', err?.message || err); }
    playKeyBusy = false;
  }

  // Closes the app — only ever after OUR exit dialog. LG's Back-button guide: an app with its own
  // exit popup uses window.close(); platformBack() shows the SYSTEM's "exit?" popup on webOS 6+
  // (on 5 and lower it opened Home), so calling it here would ask a second time.
  function exitApp() {
    dlog('[Lifecycle] exit → window.close()');
    window.close();
  }

  // ============================================================
  // EPISODE NAVIGATION
  // ============================================================

  // The Player sends { episode, resetStreak }. resetStreak=true → the user was awake (manual/interaction),
  // counter to 0; otherwise increment (for the "still watching?" sleep protection).
  // Next/previous title: its tracks are picked afresh by the rule, never carried over by number — in the next file, an
  // episode of the same series included, "track 3" can be another language (§260). What was picked by hand, here or on
  // the title page, reaches the next episode through the per-series memory.
  function handleNextEpisode(detail) {
    const episodeItem = detail?.episode;
    if (!episodeItem) return;
    autoPlayStreak = detail?.resetStreak ? 0 : autoPlayStreak + 1;
    activeMediaSourceId = null;   // new episode → its own default version, not the previous one's
    activePickTracks = true; activeAudioIndex = -1; activeSubtitleIndex = -1;
    currentDetailItem = episodeItem;
    playerRun++;
    syncQueueIndex(episodeItem, +1);
    // viewState stays 'player' — the {#key} on id + playerRun in the template forces a remount
  }

  function handlePrevEpisode(episodeItem) {
    if (!episodeItem) return;
    autoPlayStreak = 0;   // going back is a deliberate action → reset the counter
    activeMediaSourceId = null;
    activePickTracks = true; activeAudioIndex = -1; activeSubtitleIndex = -1;
    currentDetailItem = episodeItem;
    playerRun++;
    syncQueueIndex(episodeItem, -1);
  }

  // ── Person view (filmography) ───────────────────────────────
  let currentPerson      = $state(null);       // seed person for the person view (Person.svelte loads itself)
  let personReturnView   = $state('search');   // where "Back" leads

  // Collections/playlists — own view (Collection.svelte loads itself).
  let currentCollection    = $state(null);          // seed BoxSet/playlist
  let collectionReturnView = $state('dashboard');   // where "Back" leads
  // Parent chain when a collection is opened from inside one. Each entry is a whole LEVEL, not
  // just its collection: collectionReturnId/El/Nth/Scroll describe the way out of the entire
  // chain, and a nested open overwrites them — so without carrying them here the last Back aimed
  // at the nested card instead of the one that opened the chain.
  let collectionStack = [];
  // Opened from a title page ("Included in"): that page, kept whole for the way back — the entry,
  // its own way out, and what was on screen with the chain behind it (Details.snapshot()). Opening
  // a title from inside the collection overwrites currentDetailItem and detailsOrigin, the same
  // trap personReturnDetails guards against (§22).
  let collectionReturnDetails = null;
  // Collection and person pages each have ONE set of return slots. Entering the same kind again
  // inside one chain overwrote them: A → collection C → film X → "Included in" C, then Back ran
  // X ↔ C forever (the same for A → actor P → film X → P from the cast), with the menu as the only
  // way out. Reproduced by replaying App's own functions in a harness (CODE-HEALTH §37). So opening
  // either kind from a sub-view saves the slots it overwrites, and the final Back puts them back.
  // A chain that starts from a top-level view is new: what the stacks still hold was left through
  // the menu and will never be returned to. Bounded, because the app runs for days.
  let collectionTrips = [], personTrips = [];
  const TRIPS_MAX = 20;
  const isSubView = (v) => v === 'details' || v === 'collection' || v === 'person';
  function beginChainIfRoot() { if (!isSubView(viewState)) { collectionTrips = []; personTrips = []; } }
  // The way back holds a card's ELEMENT only where Back focuses that very one: on the home screen. Elsewhere its id does,
  // and one card kept its whole old page in memory with it, a page more with every step film → actor → film (§260).
  const homeCard = (el) => viewState === 'dashboard' ? el : null;
  function pushTrip(stack, slots) { stack.push(slots); if (stack.length > TRIPS_MAX) stack.shift(); }
  function restoreCollectionTrip() {
    const t = collectionTrips.pop();
    if (!t) return;
    currentCollection   = t.collection; collectionReturnView   = t.view;  collectionReturnDetails = t.details;
    collectionReturnId  = t.id;         collectionReturnEl     = t.el;    collectionReturnNth     = t.nth;
    collectionReturnScroll = t.scroll;  collectionStack        = t.stack;
  }
  function restorePersonTrip() {
    const t = personTrips.pop();
    if (!t) return;
    currentPerson    = t.person; personReturnView = t.view; personReturnDetails = t.details;
    personReturnId   = t.id;     personReturnEl   = t.el;   personReturnNth     = t.nth;
    personReturnScroll = t.scroll;
  }
  // Given to the next Details mount exactly once through takeResume, then gone — as a plain prop it
  // would still be lying around for the next, unrelated visit to a title.
  let detailsResume = null;
  const takeDetailsResume = () => { const r = detailsResume; detailsResume = null; return r; };
  // The way back onto a title page, shared by the collection and the person page: both keep it in
  // the same shape.
  // The title page as it stands, for a view that unmounts it (collection, person, player — §37); restoreDetailsFrom()
  // puts it back. `card` = the card playback starts from, for the way back to land on (§238).
  function detailsWay(card) {
    return { item: currentDetailItem, origin: detailsOrigin,
             id: detailsReturnId, el: detailsReturnEl, nth: detailsReturnNth, scroll: detailsReturnScroll,
             resume: detailsRef?.snapshot?.(card) ?? null };
  }
  function restoreDetailsFrom(d) {
    currentDetailItem = d.item;   detailsOrigin       = d.origin;
    detailsReturnId   = d.id;     detailsReturnEl     = d.el;
    detailsReturnNth  = d.nth;    detailsReturnScroll = d.scroll;
    detailsResume     = d.resume;
  }

  function openCollection(boxSet) {
    // Opened from INSIDE a collection (nested BoxSet/playlist card): push the parent so Back
    // returns there. Overwriting collectionReturnView with 'collection' made Back assign the
    // view it was already on — a no-op that trapped the user in the child collection.
    if (viewState === 'collection' && currentCollection) {
      collectionStack.push({
        collection: currentCollection,
        id: collectionReturnId, el: collectionReturnEl,
        nth: collectionReturnNth, scroll: collectionReturnScroll,
      });
    } else {
      beginChainIfRoot();
      if (isSubView(viewState)) {
        pushTrip(collectionTrips, { collection: currentCollection, view: collectionReturnView, details: collectionReturnDetails,
          id: collectionReturnId, el: collectionReturnEl, nth: collectionReturnNth, scroll: collectionReturnScroll,
          stack: collectionStack });
      }
      collectionStack = [];
      collectionReturnView = viewState;
      collectionReturnDetails = viewState === 'details' ? detailsWay() : null;
      keepUnder();
      newListView('collection');
    }
    collectionReturnId  = boxSet?.Id ?? null;
    const el = document.activeElement;
    collectionReturnEl  = homeCard(el);
    collectionReturnNth = cardOrdinal(el, collectionReturnId);
    collectionReturnScroll = scrollTopOf(el);
    pendingCardFocusId  = null;
    currentCollection    = boxSet;
    viewState            = 'collection';
  }
  // One level up in a nested chain. The parent is the SAME mounted component, so it cannot restore
  // itself on mount the way a returning view does — it takes the card we descended through as a
  // prop, exactly like a return from Details. focusChild=false is for the case where that card is
  // gone (the child was deleted): the parent then lands on its first one.
  function popCollectionLevel(focusChild = true) {
    const up = collectionStack.pop();
    if (focusChild) { pendingCardFocusId = collectionReturnId; pendingCardScrollTop = collectionReturnScroll; }
    collectionReturnId  = up.id;  collectionReturnEl     = up.el;
    collectionReturnNth = up.nth; collectionReturnScroll = up.scroll;
    currentCollection   = up.collection;
    dlog('[collection] level up →', up.collection?.Name, '· card', focusChild ? pendingCardFocusId : '(first)',
         '· offset', focusChild ? pendingCardScrollTop : 0, '·', collectionStack.length, 'level(s) below');
  }

  function returnFromCollection() {
    // Nested collection: one level up, the view itself stays on screen.
    if (collectionStack.length) { popCollectionLevel(); return; }
    const id = collectionReturnId, el = collectionReturnEl, nth = collectionReturnNth;
    const sc = collectionReturnScroll;
    collectionReturnId = null; collectionReturnEl = null; collectionReturnNth = 0; collectionReturnScroll = 0;
    // The title page as it was, BEFORE switching to it — Details mounts from currentDetailItem.
    if (collectionReturnView === 'details' && collectionReturnDetails) restoreDetailsFrom(collectionReturnDetails);
    collectionReturnDetails = null;
    // Same split as returnFromDetails: Library restores itself, the self-focusing views (Details
    // among them, back onto the "Included in" card) take the id, and the dashboard is focused directly.
    if (LIST_VIEWS.includes(collectionReturnView)) backOnto(collectionReturnView, id, sc, nth);
    else viewState = collectionReturnView;
    if (collectionReturnView === 'search') searchRef?.restoreView();
    else if (collectionReturnView === 'library') {
      libraryRef?.restoreView();
      // The collection's heart (§179), as returnFromDetails does for a title's: out of a favourites-filtered grid
      if (currentCollection && libraryRef && !markOut() && !libraryRef.matchesStatusFilters(currentCollection)) libraryRef.removeItem(currentCollection.Id);
    }
    else if (collectionReturnView === 'details') { pendingCardFocusId = id; pendingCardScrollTop = sc; }
    else if (collectionReturnView === 'dashboard') focusCardAgain(id, el, '(back from collection)', nth);
    // This trip is over: the one it was opened inside of takes the slots back (after the routing
    // above, which still needed this trip's values).
    restoreCollectionTrip();
  }

  // Cross effects from the collection view onto the library grid / sidebar:
  function onCollectionChildCount(id, count) {
    handlePlaylistItemsChanged(id);            // watchlist edited in the playlist view → re-sync
    libraryRef?.updateChildCount(id, count);
  }
  // noteListAdd: with another library open by the time the server answered, "Playlists" showed it as before (§260)
  function onCollectionRenamed(id, name) { libraryRef?.renamePlaylist(id, name); noteListAdd('playlists'); refreshLibraries(); }
  function onCollectionDeleted(id) {
    handlePlaylistDeleted(id);    // if it was the watchlist: clear its in-memory state
    noteListAdd('playlists');
    const onTile = viewState === 'library' && document.activeElement?.dataset.itemId === id;
    libraryRef?.removeItem(id);   // immediately out of the grid
    if (onTile) libraryRef.restoreView();   // Back was quicker and put the focus on its tile: the card at its place takes it (§260)
    // Reload sidebar/menu and the home screen's "My media" (playlist disappears) — behind the way back (§260): nothing was
    // focused until it had its answer.
    refreshLibraries().then(() => {
      // If it was the last playlist, Jellyfin removes the whole "Playlists" library.
      if (navLibraries.some(l => l.CollectionType === 'playlists')) return;
      if (viewState === 'dashboard') { refocusView(); return; }   // Back was quicker: its tile may have held focus
      if (viewState !== 'library' || currentLibrary?.CollectionType !== 'playlists') return;
      currentLibrary = null; viewState = 'dashboard';
      focusContent({ why: 'playlist deleted, playlists library gone', heldByOther: heldOutsideSidebar });
    });
    // Left while the server was at it, or another list opened: the user stays where they are (§260)
    if (viewState !== 'collection' || currentCollection?.Id !== id) return;
    if (collectionStack.length) { popCollectionLevel(false); }   // its card is gone → first one
    else {
      // Back onto the title page it was opened from — but its card is gone, so onto the page itself.
      if (collectionReturnView === 'details' && collectionReturnDetails) {
        restoreDetailsFrom(collectionReturnDetails);
        pendingCardFocusId = null; pendingCardScrollTop = 0;
      }
      collectionReturnDetails = null;
      if (LIST_VIEWS.includes(collectionReturnView)) backOnto(collectionReturnView, null, 0);
      else viewState = collectionReturnView;
      restoreCollectionTrip();
      // The two views that restore nothing of their own on this way back — focus was left on
      // nothing and the next key opened the sidebar. The card is gone: the Library takes the one
      // that moved into its place (restoreView keeps the position), the dashboard its first card.
      // The last playlist leaves the library without a card: its buttons then, until the answer above goes home.
      if (viewState === 'library') libraryRef?.restoreView().then(() => { if (document.activeElement === document.body) focusMain(); });
      else if (viewState === 'dashboard') focusCardAgain(id, null, '(playlist deleted)');
    }
  }

  // After creating a playlist/collection a new library view may appear server-side
  // (e.g. "Playlists") – update the sidebar/menu and the home screen immediately instead of only on restart.
  // made: 'collection' or 'playlist', when one was (AddToPicker).
  async function refreshLibraries(made) {
    const token = session.token;   // a late answer is not for the profile switched to meanwhile (§260)
    try {
      const res = await fetch(`${session.serverUrl}/UserViews?UserId=${selectedUser.Id}`, { headers: authHeaders() });
      const libs = res.ok ? (await res.json()).Items || [] : null;
      if (!libs || session.token !== token) return;
      navLibraries = libs;
      dashboardRef?.takeLibraries(navLibraries, made);
    } catch { }
  }
  // The first bookmark makes a playlist too, the watchlist (§260)
  $effect(() => { if (watchlist.made) untrack(() => refreshLibraries('playlist')); });

  // Opens a person's filmography (from search, the cast in Details, or favorites).
  // Only sets the return view + seed person; Person.svelte loads person details + filmography itself.
  function openPerson(person) {
    beginChainIfRoot();
    if (isSubView(viewState)) {   // e.g. A → actor P → film X → P again: keep P's first way back
      pushTrip(personTrips, { person: currentPerson, view: personReturnView, details: personReturnDetails,
        id: personReturnId, el: personReturnEl, nth: personReturnNth, scroll: personReturnScroll });
    }
    personReturnView   = viewState;
    // Coming from a title page, remember WHICH title and its own way out. Opening another title
    // from the person's filmography overwrites currentDetailItem AND detailsOrigin — the same
    // single-variable trap the collection stack has (§22). Without this, Back came back to that
    // other title and then bounced between it and the person page forever, with no way out but the
    // sidebar, because detailsOrigin still said 'person'.
    // `resume` is the page as it stood: the entry alone brought back the title the chain STARTED
    // at, so A → Similar → B → actor → Back landed on A with the chain gone (§37).
    personReturnDetails = viewState === 'details' ? detailsWay() : null;
    const el = document.activeElement;
    personReturnId     = el?.getAttribute?.('data-item-id') ?? null;
    personReturnEl     = homeCard(el);
    personReturnNth    = cardOrdinal(el, personReturnId);
    personReturnScroll = scrollTopOf(el);
    pendingCardFocusId = null;
    keepUnder();
    newListView('person');
    currentPerson    = person;
    viewState        = 'person';
  }

  // Back from a person page — routed exactly like returnFromDetails/returnFromCollection.
  function returnFromPerson() {
    const id = personReturnId, el = personReturnEl, nth = personReturnNth, sc = personReturnScroll;
    personReturnId = null; personReturnEl = null; personReturnNth = 0; personReturnScroll = 0;
    // Restore the title page as it was, BEFORE switching to it — Details mounts from
    // currentDetailItem, and detailsOrigin is what its own Back will read next.
    if (personReturnView === 'details' && personReturnDetails) restoreDetailsFrom(personReturnDetails);
    personReturnDetails = null;
    if (LIST_VIEWS.includes(personReturnView)) backOnto(personReturnView, id, sc, nth);
    else viewState = personReturnView;
    if (personReturnView === 'search') searchRef?.restoreView();
    else if (personReturnView === 'library') libraryRef?.restoreView();
    // Details focuses its play button on mount, so it takes the target as a prop like the other
    // self-focusing views rather than being focused into from here.
    else if (personReturnView === 'details') { pendingCardFocusId = id; pendingCardScrollTop = sc; }
    else if (personReturnView === 'dashboard') focusCardAgain(id, el, '(back from person)', nth);
    restorePersonTrip();   // this trip is over — see collectionTrips
  }

  // After a selection in the sidebar, move focus into the content. Leaving
  // the sidebar collapses it automatically again (its focusout handler).
  // So focus lands right where things continue instead of in the open bar.
  // It used to be a single querySelector one tick later, with no isShown() filter — the one focus
  // lookup in this file that had neither. Both broke: Library and Search sit HIDDEN inside the same
  // main, so a view without a button of its own reached for one of theirs and the call silently did
  // nothing; and Settings is lazy-loaded, so one tick in there is only the await spinner, which has
  // no button at all. Choosing Settings from the menu therefore never got focus, not even on the
  // second open, because import() always resolves asynchronously.
  function focusMain() {
    focusContent({ why: 'sidebar \u2192 content', heldByOther: heldOutsideSidebar, patient: true,
      // Nothing to focus there, and nothing focused at all — Back onto favourites that are empty by now (§260): the menu
      onGiveUp: () => { if (document.activeElement === document.body) document.querySelector('[data-focus-group="sidebar"] [data-group-current]')?.focus(); } });
  }

  // Reloads the user object (e.g. after a profile-picture upload) → the avatar updates everywhere.
  // The profile picker reads its own list: it kept the old picture, from the cache, for as long as the app ran (§260).
  async function refreshSelectedUser() {
    const token = session.token;   // as above
    try {
      const res = await fetch(`${session.serverUrl}/Users/${selectedUser.Id}`, { headers: authHeaders() });
      const user = res.ok ? await res.json() : null;
      if (!user || session.token !== token) return;
      selectedUser = user;
      users = users.map(u => u.Id === user.Id ? { ...u, PrimaryImageTag: user.PrimaryImageTag } : u);
    } catch { /* ignore */ }
  }

  // Where Back out of the library leads: opened from a tile on the dashboard, that tile is the
  // place to return to. From the menu there is none — the sidebar entry that was focused is NOT a
  // usable target (focusCardAgain would happily focus it again and leave the bar open), so only a
  // real card is remembered and everything else falls through to the content's first element.
  let libraryReturnId = null, libraryReturnEl = null, libraryReturnNth = 0;
  function navigateToLibrary(lib, focusFirstCard = false) {
    if (!lib) return;
    const from = document.activeElement;
    libraryReturnId  = from?.getAttribute?.('data-item-id') ?? null;
    libraryReturnEl  = libraryReturnId ? from : null;
    libraryReturnNth = cardOrdinal(libraryReturnEl, libraryReturnId);
    if (libraryOld) { libraryOld = false; libraryReloadKey++; }
    libraryMounted = true;                  // from now on Library stays mounted (scroll/items survive Details)
    libraryFocusFirst = focusFirstCard;     // Library focuses the first card itself after loading
    currentLibrary = { Id: lib.Id, Name: lib.Name, CollectionType: lib.CollectionType };
    viewState = 'library';
  }

  function showItemDetails(item) {
    // Containers (collection/playlist) show their contents instead of a detail page
    if (item?.Type === 'BoxSet' || item?.Type === 'Playlist') { openCollection(item); return; }
    beginChainIfRoot();
    pendingCardFocusId = null;   // a new trip — the previous view's card is no longer the target
    detailsResume = null;        // and a fresh page, not one handed back
    // Remember the origin so "Back" leads there again (not always the dashboard), and the card
    // itself so focus can return to it rather than to nothing. A title page is never its own origin: Back would set
    // the view to itself and do nothing for ever (§244 — a late answer in a hidden view opened a title from one).
    if (viewState === 'details') dlog('[details] opened from a title page — the way back stays', detailsOrigin);
    else {
      detailsOrigin   = viewState;
      detailsReturnId  = item?.Id ?? null;
      const el = document.activeElement;
      detailsReturnEl  = homeCard(el);
      detailsReturnNth = cardOrdinal(el, detailsReturnId);
      detailsReturnScroll = scrollTopOf(el);
    }
    keepUnder();
    currentDetailItem = item;
    viewState = 'details';
    lazyPlayer();   // preload the Player chunk in the background — playback is very likely from here
  }

  // ============================================================
  // CONTEXT MENU (long press on a card)
  // ============================================================
  let contextItem = $state(null);
  let contextReturnId = $state(null);     // item ID of the triggering card (focus return, survives reload)
  let contextReturnEl = $state(null);     // fallback: element reference if no data-item-id is present
  let contextReturnNth = 0;               // which occurrence of that id — see cardOrdinal()
  let contextReturnSpot = null;           // its grid and place in it — see gridSpot()
  let contextPickerMode = $state(null);   // null | 'playlist' | 'collection' — AddToPicker from the context menu
  let contextPickerItem = $state(null);
  let contextOpens = 0;   // counts every opening: a Play pressed in an earlier one must not start from a later one
  function openContextMenu(item) {
    contextOpens++;
    contextReturnId  = item?.Id ?? null;
    contextReturnEl  = document.activeElement;
    contextReturnNth = cardOrdinal(contextReturnEl, contextReturnId);
    contextReturnSpot = gridSpot(contextReturnEl);
    contextItem = item;
  }
  // A card's grid and its place there, taken while it still stands: the menu can take the card away for good — out of
  // the favourites, out of a library filtered by watched state, out of Continue watching — and the way back then is
  // the card now at its place (focusCardAgain). Only for a card that is its grid's direct child (data-focus-grid).
  // `beside`: the grid after it, or before it — where focus goes when its last card was taken out and the row with it (§205).
  function gridSpot(el) {
    const grid = el?.parentElement;
    if (!grid?.hasAttribute('data-focus-grid')) return null;
    const grids = [...document.querySelectorAll('[data-focus-grid]')].filter(isShown), at = grids.indexOf(grid);
    return { grid, index: [...grid.children].indexOf(el), beside: grids[at + 1] ?? grids[at - 1] };
  }
  // The same title can sit in SEVERAL rows at once — "Continue watching" and the watchlist show it
  // together, and the two card snippets are reused across eight rows. data-item-id is therefore not
  // unique, and querySelector would always hand back the topmost row. So remember WHICH occurrence
  // the card was, and go back to that one.
  function cardOrdinal(el, id) {
    if (!el || !id) return 0;
    const all = [...document.querySelectorAll(`[data-item-id="${id}"]`)].filter(isShown);
    const i = all.indexOf(el);
    return i < 0 ? 0 : i;
  }

  // Put focus back on a card that may not exist yet, because the view it belongs to can still be
  // reloading. Three routes, in order: the live element (instant where the view stayed mounted, e.g.
  // the dashboard after a context action), the item's data-item-id once its card is back, and only
  // then the first card in the view rather than losing focus altogether.
  //
  // Every attempt stands down if something else holds focus by then, so a poll running over half a
  // second can never fight a user who has already navigated on. Bounded and self-terminating — the
  // shape to copy for anything that must focus an element which does not exist yet (see CLAUDE.md).
  function focusCardAgain(id, el, why = '', nth = 0, spot = null) {
    let tries = 0;
    const attempt = () => {
      const active = document.activeElement;
      // isShown as well: an element of a hidden view can still be reported as the active element
      // until style is recomputed, and standing down for a card that cannot be focused would leave
      // the page with no focus at all.
      if (active && active !== document.body && isShown(active) && !inLostDialog(active)) {
        // Stood down — something else restored focus first. Logged with the reason, because that is
        // how we tell a needed call from a redundant one: every view but the dashboard owns this.
        dlog('[focus] card restore', why, '· stood down, already on',
             (active.textContent || active.tagName || '').trim().slice(0, 24));
        return;
      }
      if (el && document.contains(el) && isShown(el) && typeof el.focus === 'function') {
        focusInPlace(el); dlog('[focus] card restore', why, '· live element'); return;
      }
      // The card left a grid that is still on screen (§169): taken out of what that grid lists, not reloaded — so the
      // card now at its place, at once. Waiting for it to come back only ended on the page's first card, 0.6 s later
      // and nothing focused meanwhile (favourites, a library filtered by watched state).
      if (el && !el.isConnected && spot) {
        const own = spot.grid.isConnected, grid = own ? spot.grid : spot.beside;
        const cards = grid?.isConnected && isShown(grid) ? [...grid.querySelectorAll(':scope > [data-item-id]')] : [];
        const next = cards[own ? Math.min(spot.index, cards.length - 1) : 0];
        if (next) { focusInPlace(next); dlog('[focus] card restore', why, own ? '· the card now at its place' : '· the next row'); return; }
      }
      const matches = id ? [...document.querySelectorAll(`[data-item-id="${id}"]`)].filter(isShown) : [];
      if (matches.length > nth) {
        matches[nth].focus();
        dlog('[focus] card restore', why, '· by id, occurrence', nth, 'of', matches.length, 'after', tries, 'tries');
        return;
      }
      // Fewer occurrences than remembered: either rows are still coming in, or the one it sat in is
      // gone (row switched off, watchlist changed). Wait the window out before settling for another.
      // wait up to ~600 ms for the reload — for a home screen that loads afresh as long as focusContent() does (§260)
      if (++tries < 12 || (tries < 600 && document.querySelector('[data-focus-group="main"] [aria-busy="true"]'))) { setTimeout(attempt, 50); return; }
      if (matches.length) {
        matches[0].focus();
        dlog('[focus] card restore', why, '· occurrence', nth, 'gone, took the first of', matches.length);
        return;
      }
      dlog('[focus] card restore', why, '· fell back to the first card');
      const first = [...document.querySelectorAll('[data-item-id]')].find(isShown);
      // No card at all (§260): a chip, Back, the Retry of a home screen that could not be loaded, else the menu — never nothing
      if (first) first.focus(); else focusMain();
    };
    tick().then(attempt);
  }

  // Whole on screen already, a card is focused without scrolling: scrolled there with the wheel, it can stand nearer to
  // the edge than the scroll padding lets a focus go, and the page came back shifted (§260, as cardsteps' land()).
  function focusInPlace(card) {
    const at = card.getBoundingClientRect();
    let whole = true;
    for (let n = card.parentElement; n && whole; n = n.parentElement) {
      if (!/auto|scroll/.test(getComputedStyle(n).overflow)) continue;
      const box = n.getBoundingClientRect();
      whole = at.top >= box.top && at.bottom <= box.bottom && at.left >= box.left && at.right <= box.right;
    }
    card.focus({ preventScroll: whole });
  }

  // After closing both the context menu AND the picker, put focus back on the card.
  function restoreContextFocus() {
    const id = contextReturnId, el = contextReturnEl, nth = contextReturnNth, spot = contextReturnSpot;
    contextReturnId = null; contextReturnEl = null; contextReturnNth = 0; contextReturnSpot = null;
    // The menu and the picker fade out (Dialog, §142), and the fade begins only after focusCardAgain's first look: a
    // button of the closing dialog still holds focus then, which it would take for "already restored" — let go first.
    const held = document.activeElement;
    if (held?.closest('[role="dialog"]')) held.blur();
    untrack(() => { if (viewState === 'library') libraryRef?.dropStrays(); });   // a mark made in the menu: its card goes now
    focusCardAgain(id, el, '(context menu)', nth, spot);
  }
  $effect(() => { if (!contextItem && !contextPickerMode && (contextReturnId || contextReturnEl)) restoreContextFocus(); });

  function onContextChanged(changed, marked) {
    // The ContextMenu already mutated item.UserData in place → deep reactivity updates
    // badges/progress immediately, without a full reload (no reshuffle, no focus loss).
    // Library: if the changed item no longer matches the active status filter, it's removed
    // from the list specifically (the server-loaded list stays untouched otherwise → no mismatch risk) — as the menu
    // closes (restoreContextFocus), or a mark taken back in the same menu left the title missing (§260).
    // Dashboard/collection need no action (no membership-relevant status filter).
    if (viewState === 'library' && changed) libraryRef?.cardMarked(changed.Id);
    // A card of a title page (§238): the page follows — its own title's marks, the next episode Play names, the
    // earlier episodes "mark earlier" took
    if (viewState === 'details' && changed) detailsRef?.cardChanged?.(changed, marked);
  }
  // The home screen's direct start (§237) has no title page that fetches the Player chunk ahead (showItemDetails): the
  // first such card focused by a key press does. Not the start focus — a cold start fetches no Player (§186), and
  // before any key press `hasBeenActive` is false (the pointer's mere movement activates nothing either).
  const warmPlayer = () => { if (navigator.userActivation?.hasBeenActive !== false) lazyPlayer(); };
  // Play a card's title straight away — the home screen banner's Play and a card menu's Play/Resume.
  // A series or season plays its next episode (playableFor, the details page's rule). The way back
  // is the card, set up like a trip into Details from it: after the player comes the title page of
  // what played, and Back from there lands on the card (or, from a title page, on that page).
  // Resolves to false when there was nothing to start (no episode found, or the server did not answer) — the card menu
  // says so (§177); moved on meanwhile, or `wanted()` no longer, it starts nothing and says nothing. `starting` runs
  // right before playback does (the card menu closes there).
  async function playFromCard(item, el, nth = 0, wanted = () => true, starting = () => {}) {
    const from = viewState, user = activeUserId;
    const target = await playableFor(item, { serverUrl: session.serverUrl, userId: activeUserId, headers: authHeaders() });
    if (viewState !== from || activeUserId !== user || !wanted()) return true;   // moved on while it resolved
    if (!target) return false;
    starting();
    if (from !== 'details') wayBackToCard(item, el, nth);
    startPlayback({ item: target, audioIndex: -1, subtitleIndex: -1, card: el });
    return true;
  }
  // Playback that starts from a card (its title, or null) without the title page in between: the way back is set up like
  // a trip into Details from it.
  function wayBackToCard(item, el, nth) {
    beginChainIfRoot();
    detailsOrigin       = viewState;
    detailsReturnId     = item?.Id ?? null;
    detailsReturnEl     = homeCard(el);
    detailsReturnNth    = nth;
    detailsReturnScroll = scrollTopOf(el);
    if (viewState === 'library') libraryRef?.rememberSpot(item, el);
    if (viewState === 'search')  searchRef?.rememberSpot(item);    // Search restores itself, as from Details (§174)
  }
  // The card menu's Play and "Play all" keep the menu up while they look up what to play (§177) — a series' next
  // episode, a playlist's queue. It closed at once: focus was nowhere meanwhile (a key press opened the sidebar), and
  // stayed nowhere when nothing started. Now the entry dims and focus stays on it; the menu closes when playback starts,
  // says so in place when nothing can, and Back meanwhile closes it as always (focus to the card) and cancels the start.
  const contextWanted = (opens) => () => !!contextItem && opens === contextOpens;
  function contextStarting() {
    contextReturnId = null; contextReturnEl = null; contextReturnSpot = null;       // playback takes over the focus
    contextItem = null;
  }
  function contextPlay(item) {
    const el = contextReturnEl, nth = contextReturnNth;   // the card, not the menu's button
    return playFromCard(item, el, nth, contextWanted(contextOpens), contextStarting);
  }

  function contextOpenDetails(item, card = item) {
    // The card the menu was opened on is the way back — not the menu's own button, which
    // showItemDetails() would find focused (occurrence 0: Back landed on the FIRST copy of the title,
    // in Continue watching rather than the watchlist row it came from). The Library keeps its own
    // memory and has to be told as well, or it restored the card of an earlier visit.
    const el = contextReturnEl, nth = contextReturnNth;
    // A card of a title page (§238): a step of the page's own chain. showItemDetails() from here made the page its own
    // origin, and Back went round in a circle. The title already on screen: the menu just closes, focus back on the card.
    if (viewState === 'details' && detailsRef && item?.Type !== 'BoxSet' && item?.Type !== 'Playlist') {
      if (detailsRef.openFromMenu(item, el)) { contextReturnId = null; contextReturnEl = null; contextReturnSpot = null; }
      contextItem = null;
      return;
    }
    contextReturnId = null; contextReturnEl = null; contextReturnSpot = null;   // Details takes over the focus
    contextItem = null;
    if (viewState === 'library') libraryRef?.rememberSpot(card, el);
    if (viewState === 'search')  searchRef?.rememberSpot(card);
    const home = homeCard(el);
    showItemDetails(item);   // a playlist or collection opens as one instead — same correction there
    if (el && viewState === 'details')    { detailsReturnEl = home; detailsReturnNth = nth; detailsReturnScroll = scrollTopOf(el); }
    if (el && viewState === 'collection') { collectionReturnEl = home; collectionReturnNth = nth; collectionReturnScroll = scrollTopOf(el); }
  }
  // "Go to the show" on an episode's or a season's card (§179): the series' page, the way back still the CARD — its id,
  // not the series': on the home screen the series can stand in another row too, and Back landed there. The title page
  // loads the series from its id; with the Type its seasons go out together with it (Details' cardOf).
  function contextOpenShow(item) {
    if (!item?.SeriesId) return;
    const inPage = viewState === 'details';   // a title page's card: a step inside it — App's way back stays (§238)
    contextOpenDetails({ Id: item.SeriesId, Type: 'Series', Name: item.SeriesName || '' }, item);
    if (!inPage && viewState === 'details') detailsReturnId = item.Id;
  }
  // "Add to playlist" from the context menu → open AddToPicker (the focus-return ID stays
  // and only takes effect once the picker is also closed).
  function contextAddToList(item) { contextPickerItem = item; contextPickerMode = 'playlist'; }
  function contextAddToCollection(item) { contextPickerItem = item; contextPickerMode = 'collection'; }

  // "Play all" from a playlist's context menu → fetch its items, build the queue, play (returns to the
  // current view afterwards). Series/Season entries are expanded to episodes via buildPlayQueue.
  // Resolves to false when nothing could start because the list or a series of it did not come (null, §176), to 'empty'
  // when it came with nothing to play.
  async function contextPlayPlaylist(item) {
    if (!item?.Id) return false;
    const from = viewState, user = activeUserId, wanted = contextWanted(contextOpens);
    let queue = null;
    try {
      const res = await fetch(`${session.serverUrl}/Playlists/${item.Id}/Items?UserId=${activeUserId}&ImageTypeLimit=1&Limit=${LIST_MAX}`, { headers: authHeaders() });
      if (res.ok) queue = await buildPlayQueue((await res.json()).Items || [], { serverUrl: session.serverUrl, userId: activeUserId, headers: authHeaders() });
      else console.warn('play playlist: HTTP', res.status);
    } catch (e) { console.error('play playlist:', e); }
    // Moved on while the queue was built (another view, another profile, the menu closed) → do not start
    if (viewState !== from || activeUserId !== user || !wanted()) return true;
    if (!queue) return false;
    if (!queue.length) return 'empty';
    const el = contextReturnEl, nth = contextReturnNth;   // the playlist's card is the way back, as in playFromCard
    contextStarting();
    if (from !== 'details') wayBackToCard(item, el, nth);
    playQueue = { items: queue, index: 0 };
    startPlayback({ item: queue[0], audioIndex: -1, subtitleIndex: -1, card: el });
    return true;
  }

  // "Play all" and Shuffle on a collection's or playlist's page: the way back is the page, not a card — the slots still
  // held an earlier trip's, and Back put the list to that one's scroll offset (§260)
  function fromListButton() {
    detailsOrigin = 'collection';
    detailsReturnId = null; detailsReturnEl = null; detailsReturnNth = 0; detailsReturnScroll = 0;
  }

  // "Play all" (collection/playlist): an ordered playback queue. Lives only while the
  // Player is open — it's cleared on leaving so later normal playbacks
  // don't accidentally advance.
  let playQueue = $state(null);   // { items: [...], index }
  holdsTitles(() => playQueue ? [playQueue.items] : []);   // where a title was left: "previous" goes on there (marks.js, §260)
  let queueNext = $derived(playQueue && playQueue.index < playQueue.items.length - 1 ? playQueue.items[playQueue.index + 1] : null);
  let queuePrev = $derived(playQueue && playQueue.index > 0 ? playQueue.items[playQueue.index - 1] : null);
  $effect(() => { if (viewState !== 'player' && playQueue) playQueue = null; });

  // Carry the queue pointer along on title change in the Player (covers both next AND prev). The
  // neighbour in the direction of travel first: a playlist may hold a title twice, and findIndex
  // jumped back to its FIRST occurrence — [X, Y, X] then looped Y → X → Y for good.
  function syncQueueIndex(playedItem, step = 0) {
    if (!playQueue || !playedItem) return;
    const near = playQueue.index + step;
    const qi = step && playQueue.items[near]?.Id === playedItem.Id
      ? near : playQueue.items.findIndex(x => x.Id === playedItem.Id);
    if (qi >= 0) playQueue = { ...playQueue, index: qi };
  }
  // Counts every next/previous inside the Player, so the SAME title twice in a row (a playlist can
  // hold one twice) still remounts it: keyed on the id alone nothing changed, and the Player stayed
  // in its handing-off state with every key but Back dead.
  let playerRun = $state(0);
  const nothingOver = () => !showExitConfirm && !contextItem && !contextPickerMode && !showSyncPlay && !pinAsk;
  function startPlayback(p) {
    // Already playing: a second press of a series' Play (its Next Up request was still running) came
    // here again — and on the way through set playReturnDetails to null, since the view was no longer
    // the title page. Back from the player then lost the page it was started from.
    if (viewState === 'player') return;
    // A series' next episode still being looked up when the profile was switched: the answer came on the profile picker,
    // and the next profile opened straight into the player with it (§260). The same for a title page's or a playlist's
    // Play while a card menu was opened over the page: the film ran under the menu, which kept the keys.
    if (appPhase !== 'app' || !nothingOver()) return;
    // The group's Stop from before this press is not meant for it (§260); one that comes while a title of its own loads is
    if (!p.outside && syncCommand?.Command === 'Stop') syncCommand.over = true;
    // Starting playback by hand is a deliberate action → the "still watching?" counter starts over.
    // Without this a stale streak from an earlier series session would carry into the new one and
    // could trigger the prompt far too early. Auto-advance never comes through here (it goes via
    // handleNextEpisode), so the sleep protection stays intact.
    autoPlayStreak = 0;
    // A new trip, exactly as in showItemDetails(): a card still pending from an earlier return —
    // the cast member a person page came back to, say — would otherwise be restored when Details
    // remounts after playback, holding its play button back and landing on that actor instead.
    pendingCardFocusId = null;
    // Started from a title page: keep that page whole for the way back, as openCollection and
    // openPerson do — the player unmounts it, and with it the chain A → Similar B → Play.
    playReturnDetails = viewState === 'details' ? { ...detailsWay(p.card), started: p.item ?? null } : null;
    if (p.item) currentDetailItem = p.item;
    activeAudioIndex    = p.audioIndex    ?? -1;
    activeSubtitleIndex = p.subtitleIndex ?? -1;
    activeMediaSourceId = p.mediaSourceId ?? null;
    // only Details' play button hands over chosen tracks; 'card' (playFromCard): the position is the card's, maybe an old one (§260)
    activePickTracks    = p.tracksChosen ? false : 'card' in p ? 'card' : true;
    // Every start is a new run: Back then OK within the player's 150 ms fade-out reversed the fade, and the
    // same {#key} (same title) kept the OLD Player — still playing, focus on <body>, deaf to every key but
    // Back (its keys come through its own container). A new key mounts a fresh one (§244).
    playerRun++;
    keepUnder();
    viewState = 'player';
  }

  // Out of the player — always onto a title page. Back onto the one playback started from, chain and
  // all. What played can be another title: a series page starts its next episode, episodes advance
  // on their own, an extra is a title of its own. That one is shown, with the starting page one
  // Back-step behind it — before, Back from there skipped the starting page and its chain entirely.
  // Except when an EPISODE page simply played on through its series (6 → 7 → Back): the last episode
  // replaces the first one rather than stacking on it — Back from 7 goes where 6 would have gone,
  // not back to 6 (Ferris, 2026-09-25). A series page stays a step: that is where you started.
  // currentDetailItem is reassigned here while the Player still fades: leaving() keeps the title it reports (§260). Only a
  // teardown in this very flush — the next-episode handoff — still reads the old one (old_values in Svelte's runtime.js).
  let playReturnDetails = null;
  let playerRef = $state();   // bind:this → leftAt(), leaving()
  function returnFromPlayer() {
    const left = playerRef?.leftAt?.();
    playerRef?.leaving?.();
    // The player fades out (150 ms) and still holds focus meanwhile: the title page's restoreSpot() takes that for "focus
    // moved on" and stands down — nothing focused, the next key opened the sidebar (§249). Let go first, as
    // restoreContextFocus() does for a dialog; only the player's own focus (SyncPlay's panel over it keeps its).
    const held = document.activeElement;
    if (held?.closest('[data-player-layer]')) held.blur();
    const d = playReturnDetails;
    playReturnDetails = null;
    const played = currentDetailItem;
    if (d?.resume) {
      restoreDetailsFrom(d);
      // The starting page's step remembers the card playback came from (a card menu's Play, the ► key on a card — §238),
      // as a step inside the page does; started from the page's own buttons there is none, and Back lands on Play.
      const { id, card, focusId = null, scrollTop = 0 } = d.resume;
      if (played?.Id && played.Id !== id) {
        const playedOn = d.started?.Id === id && d.started?.Type === 'Episode'
                      && !!played.SeriesId && played.SeriesId === d.started.SeriesId;
        // A series page started from its own Play opens again where it goes on, not on the season it showed (§239)
        const step = focusId || !card?.season ? card : { ...card, season: undefined };
        detailsResume = { id: played.Id, stack: playedOn ? [...d.resume.stack]
                          : [...d.resume.stack, { id, card: step, focusId, scrollTop }] };
      } else if (focusId) { pendingCardFocusId = focusId; pendingCardScrollTop = scrollTop; }   // the page's own title, from its card
    }
    if (detailsResume) detailsResume.played = true;   // its marks are asked again once the player has reported (onStopped)
    if (left) detailsResume = { ...detailsResume, left };   // until then: where it was left (§260) — alone where no page is handed back
    dlog('[player] → details', { played: played?.Id, startedOn: d?.resume?.id ?? '(no page)',
         shows: detailsResume?.id ?? currentDetailItem?.Id, backSteps: detailsResume?.stack?.length ?? 0 });
    viewState = 'details';
    resumeStale++;
  }

  // A mark still on its way takes nothing out of a filtered library yet (§260): refused, the title was gone all the same.
  // Taken, its card goes with the answer (Library's holdsTitles).
  const markOut = () => markedSince(marksAt());
  function returnFromDetails() {
    const backId = detailsReturnId, backEl = detailsReturnEl, backNth = detailsReturnNth;
    const backScroll = detailsReturnScroll;
    detailsReturnId = null; detailsReturnEl = null; detailsReturnNth = 0; detailsReturnScroll = 0;
    // Favourites, Collection and Person: kept under the title page (§256) or built anew from their page memory, they land
    // on the card themselves — and ask the server again behind it, so a favourite taken out in Details is gone there.
    if (LIST_VIEWS.includes(detailsOrigin)) { backOnto(detailsOrigin, backId, backScroll, backNth); return; }
    // A child's settings, open with the PIN as the title was started from outside: left since, so locked again (§260)
    if (detailsOrigin === 'settings' && parental.hasPin && isKidProfile(selectedUser)) { backToDashboard('settings'); return; }
    viewState = detailsOrigin;
    if (detailsOrigin === 'library') {
      libraryRef?.restoreView();
      // Same mechanism as onContextChanged: Details carried item.UserData along in place
      // (favorite/watched toggles). If the item no longer matches the active status filter
      // (e.g. favorites filter on + favorite removed in Details), it's removed specifically from
      // the loaded list — instead of a full reload, so scroll position and focus are preserved.
      // Only when the page was the card's own title — "go to the show" (§179) opened another one.
      if (currentDetailItem && (!backId || currentDetailItem.Id === backId) && libraryRef && !markOut()
          && !libraryRef.matchesStatusFilters(currentDetailItem)) {
        libraryRef.removeItem(currentDetailItem.Id);
      }
    }
    // Each origin gets back its card in its own way (see CLAUDE.md): Library and Search restore
    // themselves (restoreView), and the dashboard — the only view with no focus logic of its own —
    // is focused directly.
    // The dashboard is kept under Details (§227) and puts back main's offset as it was left before this runs, so the
    // card is on screen where it was; on a home screen built anew the browser scrolls the focused card into view.
    if (detailsOrigin === 'search') searchRef?.restoreView();
    else if (detailsOrigin === 'settings') focusMain();   // a title started from outside while they were open (playFromOutside)
    else if (detailsOrigin === 'dashboard') {
      const spot = homeSpot?.el === backEl ? homeSpot.spot : null;   // its row and place as the home screen was left (§229)
      homeSpot = null;
      focusCardAgain(backId, backEl, '(back from details → dashboard)', backNth, spot);
    }
  }

</script>

<svelte:window
  onkeydown={resetActivity}
  onpointermove={pointerActivity}
  onwheel={pointerActivity}
  onclick={resetActivity}
/>

<style>
  /* ── UI/VTT fonts (Settings → Appearance / → Subtitles) ───────────────────────
     Arimo and Noto Sans for the interface, plus Tinos (serif) for text subtitles; files in
     src/fonts/ (Latin woff2, 4 styles each), bundled by Vite, without hinting and glyph names (a new file goes
     through .claude/size/strip.py, CODE-HEALTH §266). ASS subtitles do not use them:
     libass takes the fonts inside the file, else its own Liberation Sans (CODE-HEALTH §57).
     They used to be registered a second time under Windows names (Arial, Times New Roman, …)
     for assjs, which read browser fonts — gone with assjs, and Cousine (Courier New) with them. */
  @font-face { font-family: 'Arimo'; font-style: normal; font-weight: 400; font-display: swap; src: url('./fonts/arimo-regular.woff2') format('woff2'); }
  @font-face { font-family: 'Arimo'; font-style: normal; font-weight: 700; font-display: swap; src: url('./fonts/arimo-bold.woff2') format('woff2'); }
  @font-face { font-family: 'Arimo'; font-style: italic; font-weight: 400; font-display: swap; src: url('./fonts/arimo-italic.woff2') format('woff2'); }
  @font-face { font-family: 'Arimo'; font-style: italic; font-weight: 700; font-display: swap; src: url('./fonts/arimo-bolditalic.woff2') format('woff2'); }
  @font-face { font-family: 'Noto Sans'; font-style: normal; font-weight: 400; font-display: swap; src: url('./fonts/notosans-regular.woff2') format('woff2'); }
  @font-face { font-family: 'Noto Sans'; font-style: normal; font-weight: 700; font-display: swap; src: url('./fonts/notosans-bold.woff2') format('woff2'); }
  @font-face { font-family: 'Noto Sans'; font-style: italic; font-weight: 400; font-display: swap; src: url('./fonts/notosans-italic.woff2') format('woff2'); }
  @font-face { font-family: 'Noto Sans'; font-style: italic; font-weight: 700; font-display: swap; src: url('./fonts/notosans-bolditalic.woff2') format('woff2'); }
  @font-face { font-family: 'Tinos'; font-style: normal; font-weight: 400; font-display: swap; src: url('./fonts/tinos-regular.woff2') format('woff2'); }
  @font-face { font-family: 'Tinos'; font-style: normal; font-weight: 700; font-display: swap; src: url('./fonts/tinos-bold.woff2') format('woff2'); }
  @font-face { font-family: 'Tinos'; font-style: italic; font-weight: 400; font-display: swap; src: url('./fonts/tinos-italic.woff2') format('woff2'); }
  @font-face { font-family: 'Tinos'; font-style: italic; font-weight: 700; font-display: swap; src: url('./fonts/tinos-bolditalic.woff2') format('woff2'); }
  /* Cyrillic (Russian, Ukrainian — UI and VTT subtitles): Google's own "cyrillic" subsets, same versions
     as the Latin files (Arimo 1.341, Noto Sans 2.015, Tinos 1.340). unicode-range = Google's for that
     subset, so the browser fetches a file only when such a letter is on screen — nothing for anyone else.
     Arimo and Noto Sans exist on Google only as variable fonts now, one file per style — registered
     ONCE PER WEIGHT (400 and 700, same file, fetched once), exactly as Google's CSS does. Never one rule
     with `font-weight: 400 700`: Chromium only merges faces whose weight range is identical, picks the
     range face alone, and every Latin letter fell back to the generic font — Cyrillic text or not.
     Tinos is static. Punctuation (’ « » — „) comes from the Latin files (CODE-HEALTH §81). */
  @font-face { font-family: 'Arimo'; font-style: normal; font-weight: 400; font-display: swap; src: url('./fonts/arimo-cyrillic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Arimo'; font-style: normal; font-weight: 700; font-display: swap; src: url('./fonts/arimo-cyrillic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Arimo'; font-style: italic; font-weight: 400; font-display: swap; src: url('./fonts/arimo-cyrillic-italic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Arimo'; font-style: italic; font-weight: 700; font-display: swap; src: url('./fonts/arimo-cyrillic-italic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Noto Sans'; font-style: normal; font-weight: 400; font-display: swap; src: url('./fonts/notosans-cyrillic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Noto Sans'; font-style: normal; font-weight: 700; font-display: swap; src: url('./fonts/notosans-cyrillic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Noto Sans'; font-style: italic; font-weight: 400; font-display: swap; src: url('./fonts/notosans-cyrillic-italic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Noto Sans'; font-style: italic; font-weight: 700; font-display: swap; src: url('./fonts/notosans-cyrillic-italic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Tinos'; font-style: normal; font-weight: 400; font-display: swap; src: url('./fonts/tinos-cyrillic-regular.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Tinos'; font-style: normal; font-weight: 700; font-display: swap; src: url('./fonts/tinos-cyrillic-bold.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Tinos'; font-style: italic; font-weight: 400; font-display: swap; src: url('./fonts/tinos-cyrillic-italic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: 'Tinos'; font-style: italic; font-weight: 700; font-display: swap; src: url('./fonts/tinos-cyrillic-bolditalic.woff2') format('woff2'); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }

  /* TV scaling (10-foot UI): raises the rem-based base size so text and
     spacing look larger from couch distance. Standard browsers are 16px; 20px = +25%.
     The baseline before the appearance effect applies uiSize (80–120 %) inline. */
  :global(html) { font-size: 20px; }

  /* Accent color themes: in Tailwind v4 all blue utilities use CSS variables.
     We override only these → the whole accent color switches without touching 100+
     classes. Red (favorite) and green (watched) stay untouched. The tones are
     chosen to be OLED-friendly (vivid, slightly desaturated, good on deep black).
     600 carries white text (buttons, labels, selected states), so it must reach 4.5:1 against white:
     emerald, amber, sky, teal and orange therefore use the lightest tone between their 600 and 700 that
     reaches 4.6:1 (OKLab mix, CODE-HEALTH §96) — darker would dull them for nothing. */
  :global(html[data-theme="emerald"]) {
    --color-blue-300:#6ee7b7; --color-blue-400:#34d399; --color-blue-500:#10b981; --color-blue-600:#04855f; --color-blue-900:#064e3b;
  }
  :global(html[data-theme="violet"]) {
    --color-blue-300:#c4b5fd; --color-blue-400:#a78bfa; --color-blue-500:#8b5cf6; --color-blue-600:#7c3aed; --color-blue-900:#4c1d95;
  }
  :global(html[data-theme="amber"]) {
    --color-blue-300:#fcd34d; --color-blue-400:#fbbf24; --color-blue-500:#f59e0b; --color-blue-600:#bb5909; --color-blue-900:#78350f;
  }
  :global(html[data-theme="rose"]) {
    --color-blue-300:#fda4af; --color-blue-400:#fb7185; --color-blue-500:#f43f5e; --color-blue-600:#e11d48; --color-blue-900:#881337;
  }
  :global(html[data-theme="sky"]) {
    --color-blue-300:#7dd3fc; --color-blue-400:#38bdf8; --color-blue-500:#0ea5e9; --color-blue-600:#027bbb; --color-blue-900:#0c4a6e;
  }
  :global(html[data-theme="teal"]) {
    --color-blue-300:#5eead4; --color-blue-400:#2dd4bf; --color-blue-500:#14b8a6; --color-blue-600:#0f837a; --color-blue-900:#134e4a;
  }
  :global(html[data-theme="indigo"]) {
    --color-blue-300:#a5b4fc; --color-blue-400:#818cf8; --color-blue-500:#6366f1; --color-blue-600:#4f46e5; --color-blue-900:#312e81;
  }
  :global(html[data-theme="fuchsia"]) {
    --color-blue-300:#f0abfc; --color-blue-400:#e879f9; --color-blue-500:#d946ef; --color-blue-600:#c026d3; --color-blue-900:#701a75;
  }
  :global(html[data-theme="orange"]) {
    --color-blue-300:#fdba74; --color-blue-400:#fb923c; --color-blue-500:#f97316; --color-blue-600:#ce480c; --color-blue-900:#7c2d12;
  }
  /* Graphite: no colour at all, the UI's own gray family one step lighter than its surfaces — 600 = gray-500
     (white text 4.83:1), 500 = gray-400, clearly above a switched-off toggle's gray-600 (CODE-HEALTH §96). Read
     from the grey itself, so it stays the UI's own (§215). */
  :global(html[data-theme="graphite"]) {
    --color-blue-300:var(--color-gray-200); --color-blue-400:var(--color-gray-300); --color-blue-500:var(--color-gray-400);
    --color-blue-600:var(--color-gray-500); --color-blue-900:var(--color-gray-700);
  }

  /* Splash screen: logo pulses gently, overlay fades out */
  .splash-logo { animation: splashPulse 1.6s ease-in-out infinite; }
  @keyframes splashPulse {
    0%, 100% { transform: scale(1);    opacity: 0.9; }
    50%      { transform: scale(1.07); opacity: 1; }
  }

  /* Reduce animations — controlled via data-reduce-motion on body */
  :global([data-reduce-motion="1"] *) {
    transition-duration: 0ms !important;
    animation-duration:  0ms !important;
  }
  /* backdrop-blur is the most expensive GPU effect — disable it under "reduce
     animations" so the TV stays smooth. The library's letter overlay is its one user. */
  :global([data-reduce-motion="1"] .backdrop-blur-md) {
    backdrop-filter: none !important;
  }
</style>

<main class="h-screen w-full bg-gray-900 text-white overflow-hidden relative">

  <!-- ============================================================
       SPLASH SCREEN — until auto-login/startup is done
  ============================================================ -->
  {#if initializing}
    <div class="fixed inset-0 z-[600] bg-gray-900 flex flex-col items-center justify-center" out:fade={{ duration: 400 }}>
      <div class="splash-logo">
        <svg viewBox="0 0 512 512" class="w-28 h-28 drop-shadow-2xl">
          <defs>
            <linearGradient id="splashG" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#3B82F6"/>
              <stop offset="1" stop-color="#1D4ED8"/>
            </linearGradient>
          </defs>
          <rect x="0" y="0" width="512" height="512" rx="118" ry="118" fill="url(#splashG)"/>
          <circle cx="256" cy="256" r="118" fill="none" stroke="#ffffff" stroke-width="64"/>
        </svg>
      </div>
      <!-- Capitals written out: CSS `uppercase` follows <html lang>, and Turkish makes the i an İ (OCENFİN). -->
      <p class="mt-6 text-2xl font-bold tracking-widest text-gray-300">OCENFIN</p>
      <div class="mt-8 w-10 h-10 border-4 border-gray-700 border-t-blue-500 rounded-full animate-spin"></div>
    </div>
  {/if}

  <!-- ============================================================
       PHASE: LOGIN — server selection + profile selection.
       Lazy-loaded, and only once the start has decided (!initializing, §184): appPhase starts as 'servers', so behind
       the splash this branch used to fetch and run the Login chunk on every start, auto-login included.
       Flow state/logic live entirely in components/Login.svelte;
       App keeps session/selectedServer/users/savedServers/savedTokens.
  ============================================================ -->
  {#if !initializing && (appPhase === 'servers' || appPhase === 'users')}
    {#await lazyLogin()}
      <div class="h-full flex items-center justify-center"><div class="w-14 h-14 border-4 border-white/25 border-t-white rounded-full animate-spin"></div></div>
    {:then Login}
      <Login
        bind:this={loginRef}
        bind:phase={appPhase}
        server={selectedServer}
        {users}
        {savedServers}
        clientAuthHeader={CLIENT_AUTH_HEADER}
        {authHeaderFor}
        getStoredToken={(sid, uid) => {
          // …or the sign-in the start could not check, the server being away (§260)
          const kept = loadCurrentSession();
          return savedTokens[sid]?.[uid] ?? (kept.serverId === sid && kept.userId === uid ? kept.token : undefined);
        }}
        onValidateToken={(t) => validateToken(t)}
        onServerConnected={(s) => { selectedServer = s; users = []; }}
        onFetchUsers={fetchUsers}
        onSaveServer={(s) => { savedServers = [...savedServers, s]; persistSavedServers(); }}
        onRemoveServer={removeServer}
        onRenameServer={(id, name) => {
          savedServers = savedServers.map(x => x.id === id ? { ...x, name } : x);
          if (selectedServer?.id === id) selectedServer = { ...selectedServer, name };
          persistSavedServers();
        }}
        onTokenRefreshed={(sid, uid, token) => {
          // Only refresh if the user has enabled saving (entry exists)
          if (savedTokens[sid]?.[uid]) { savedTokens[sid][uid] = token; persistSavedTokens(); }
        }}
        onSignInLeft={(srv, token) => { if (!tokenStillKept(srv?.id, token)) revokeToken(srv?.url, token); }}
        onSwitchServer={handleLogout}
        pinAsks={(u) => needsPin(u, viewerUnknown)}
        onDone={enterProfile}
      />
    {/await}

  <!-- ============================================================
       PHASE: MAIN APP
  ============================================================ -->
  {:else if appPhase === 'app'}
    <div class="flex h-full w-full relative">

      <Sidebar
        {selectedUser}
        {viewState}
        showLogo={displaySettings.showLogo}
        libraries={navLibraries}
        navOrder={displaySettings.navOrder}
        navHidden={displaySettings.navHidden}
        navIcons={displaySettings.navIcons}
        activeLibraryId={currentLibrary?.Id}
        onNavigate={(target) => {
          if (target === 'syncplay') { openSyncPlay(); return; }
          pendingCardFocusId = null;
          // Search from the menu is always a FRESH search — mount it on first use, then clear it.
          if (target === 'search') { searchMounted = true; viewState = target; tick().then(() => searchRef?.reset()); return; }
          if (target === 'settings') { openSettings(); return; }
          // A fresh one, never the kept one — nor the one on screen: it takes the focus only where it loads. One still
          // loading does that by itself; anew for every repeat of a held OK, it asked the server each time (§260)
          if (target === 'favorites') {
            if (viewState === target && favoritesRef?.busy()) return;
            under = null; newListView('favorites');
          }
          viewState = target;
          if (target !== 'favorites') focusMain();
        }}
        onNavigateLibrary={(lib) => navigateToLibrary(lib, true)}
        onSwitchUser={handleSwitchUser}
        onLogOutServer={handleLogout}
        onProfileMenu={preloadProfiles}
      />

      <!-- lookahead(): the views' lazy pictures a screen ahead — webOS 25 starts one inside a scrolling box only once it is
           on screen (§185). The content area starts at the screen's edge, UNDER the sidebar's rail (§217); pl-24 keeps the
           views where they were. A view whose picture or ground should run under the rail reaches into that padding itself
           (-ml-24 / -left-24) — the banner, the title page, the backdrop previews, the ambient pages.
           askOnRest(): the title of a card the focus rests on, asked for before OK (§259). -->
      <div data-focus-group="main" data-enter-first-fresh {@attach lookahead()} {@attach askOnRest(() => activeUserId)} class="flex-1 h-full overflow-y-auto hide-scrollbar bg-gray-900 relative pl-24 [scroll-padding-top:5rem]">

        <!-- Every view sits in a ViewBoundary (§155): one that throws while it builds gives way to a message with
             Retry/Back instead of a half-drawn screen. Inside each branch, so the next view starts with a fresh one. -->
        <!-- The HOME SCREEN stays mounted from the start, hidden under every other view (§227): Back to it finds it
             standing instead of building it anew from the cache. It scrolls in main, so App keeps main's offset as it
             is left (homeTop) and the home screen puts it back. A cache that went old meanwhile builds it anew there. -->
        {#key dashboardReloadKey}
          <div class={{ hidden: viewState !== 'dashboard' }}>
          <ViewBoundary name="dashboard" onRetry={reloadHome} onRetried={refocusView} shown={viewState === 'dashboard'}>
          <Dashboard bind:this={dashboardRef}
            shown={viewState === 'dashboard'} keptTop={() => homeTop} onStale={reloadHome}
            {selectedUser} {apiCache} {reduceAnimations}
            {resumeStale}
            onResumeRefreshed={(upTo) => {
              if (resumeStale === upTo) resumeStale = 0;   // more came meanwhile: asked again (§260)
              // A title of "For you both" marked as watched (card menu, title page, played to the end) leaves the row
              // HERE, in the home screen's own refresh, which hands focus to the neighbour (§208). Taken out at once,
              // Back from its page found no card and fell to the banner.
              if (sharedSuggestions.some(s => s.UserData?.Played)) sharedSuggestions = sharedSuggestions.filter(s => !s.UserData?.Played);
            }}
            showHero={displaySettings.hero}
            paused={showScreensaver || !!pinAsk?.lock}
            dashboardBackdrop={displaySettings.dashboardBackdrop}
            showLibraries={displaySettings.libraries}
            showHistory={displaySettings.history}
            showNextUp={displaySettings.nextUp}
            nextUpRewatch={displaySettings.nextUpRewatch}
            playDirect={displaySettings.homePlayDirect}
            onWarmPlayer={warmPlayer}
            showWatchlist={displaySettings.watchlist}
            showRecommendations={displaySettings.recommendations}
            recommendationRows={displaySettings.recommendationRows}
            showLatest={displaySettings.latest}
            showCollections={displaySettings.collections}
            homeOrder={displaySettings.homeOrder}
            {sharedSuggestions}
            showSharedSuggestions={sharedReady && displaySettings.sharedSuggestions}
            sharedSuggestionsReady={sharedSugDoneKey === sharedSugKey}
            onOpenLibrary={(lib) => navigateToLibrary(lib, true)}
            onLibrariesLoaded={(libs) => navLibraries = libs}
            onOpenDetails={(item) => showItemDetails(item)}
            onOpenCollection={(col) => openCollection(col)}
            onOpenContext={(item) => openContextMenu(item)}
            onPlay={(item, el) => playFromCard(item, el, cardOrdinal(el, item.Id), nothingOver)}
            navIcons={displaySettings.navIcons}
            onRetry={() => { reloadHome(); refocusView(); }}
          />
          </ViewBoundary>
          </div>
        {/key}

        {#if viewState === 'settings'}
          <ViewBoundary name="settings" onBack={() => backToDashboard('settings')} onRetried={refocusView}>
          {#await lazySettings()}
            <div class="h-full flex items-center justify-center"><div class="w-14 h-14 border-4 border-white/25 border-t-white rounded-full animate-spin"></div></div>
          {:then Settings}
          <Settings
            {selectedUser} {selectedServer} {savedTokens} {settingsUnlocked}
            {screensaverSettings} {reduceAnimations} {displaySettings} {playbackPrefs}
            {serverVersion} onAskServerVersion={askServerVersion}
            libraries={navLibraries}
            publicUsers={users} {sharedProfile} {sharedTokens} {rejectedTokens}
            clientAuthHeader={SHARED_QC_AUTH_HEADER}
            onSharedToggle={toggleSharedEnabled}
            onSharedMarkToggle={toggleSharedMark}
            onSharedSetMember={setSharedMember}
            onSharedRemoveMember={removeSharedMember}
            onToggleSave={toggleCurrentUserSave}
            onSwitchUser={handleSwitchUser}
            onLogout={handleLogout}
            onPreloadProfiles={preloadProfiles}
            onScreensaverChange={onScreensaverSettingsChange}
            onPreviewScreensaver={previewScreensaver}
            onReduceAnimationsChange={onReduceAnimationsChange}
            onDisplayChange={onDisplayChange}
            onReorderingChange={(v) => navReordering = v}
            onProfileImageChanged={refreshSelectedUser}
            onPlaybackPrefsChange={onPlaybackPrefsChange}
            onClearCache={() => { clearCache(); refocusView(); }}
            onResetPrefs={resetUserPrefs}
          />
          {/await}
          </ViewBoundary>
        {:else if viewState === 'details' && currentDetailItem}
          <ViewBoundary name="details" onBack={returnFromDetails} onRetried={refocusView}>
          <Details bind:this={detailsRef}
            focusItemId={pendingCardFocusId} focusScrollTop={pendingCardScrollTop}
            item={currentDetailItem}
            {selectedUser} {playbackPrefs} {use24h}
            spoilerProtection={displaySettings.spoilerProtection}
            detailsBackdrop={displaySettings.detailsBackdrop}
            detailsLogo={displaySettings.detailsLogo}
            takeResume={takeDetailsResume}
            onClose={returnFromDetails}
            onOpenPerson={(person) => openPerson(person)}
            onOpenCollection={(col) => openCollection(col)}
            onLibChanged={refreshLibraries}
            onProgressChanged={() => resumeStale++}
            onPlayVideo={startPlayback}
            onContextMenu={openContextMenu}
            onTrailerPlaying={(p) => trailerPlaying = p}
          />
          </ViewBoundary>

        {/if}

        <!-- PERSON, FAVOURITES and a COLLECTION stay mounted under what was opened from them, one at a time (`under`,
             §256), put away like the library below: in its box, with data-away. The key makes another person, another
             collection or a fresh visit from the menu a view of its own. -->
        {#if viewState === 'person' || under === 'person'}
          {#key listRun.person}
          <div class="absolute inset-y-0 right-0 left-24" data-away={viewState !== 'person' ? '' : undefined}>
          <ViewBoundary name="person" onBack={returnFromPerson} onRetried={refocusView} shown={viewState === 'person'}>
          <Person bind:this={personRef} person={currentPerson} {selectedUser}
            focusItemId={pendingCardFocusId} focusScrollTop={pendingCardScrollTop}
            onBack={returnFromPerson}
            onOpenDetails={showItemDetails} onContextMenu={openContextMenu} />
          </ViewBoundary>
          </div>
          {/key}
        {/if}
        {#if viewState === 'favorites' || under === 'favorites'}
          {#key listRun.favorites}
          <div class="absolute inset-y-0 right-0 left-24" data-away={viewState !== 'favorites' ? '' : undefined}>
          <ViewBoundary name="favorites" onBack={() => backToDashboard('favorites')} onRetried={refocusView} shown={viewState === 'favorites'}>
          <Favorites bind:this={favoritesRef} {selectedUser} focusItemId={pendingCardFocusId}
            focusScrollTop={pendingCardScrollTop}
            onOpenDetails={showItemDetails} onContextMenu={openContextMenu}
            onOpenPerson={openPerson} onFocusFallback={focusMain} />
          </ViewBoundary>
          </div>
          {/key}
        {/if}
        {#if viewState === 'collection' || under === 'collection'}
          {#key listRun.collection}
          <div class="absolute inset-y-0 right-0 left-24" data-away={viewState !== 'collection' ? '' : undefined}>
          <ViewBoundary name="collection" onBack={returnFromCollection} onRetried={refocusView} shown={viewState === 'collection'}>
          <Collection bind:this={collectionRef} collection={currentCollection} {selectedUser}
            focusItemId={pendingCardFocusId} focusScrollTop={pendingCardScrollTop}
            onBack={returnFromCollection}
            onOpenDetails={showItemDetails} onContextMenu={openContextMenu}
            onChildCountChanged={onCollectionChildCount}
            onPlayVideo={(p) => { fromListButton(); startPlayback(p); }}
            onPlayQueue={(qItems) => { playQueue = { items: qItems, index: 0 }; fromListButton(); startPlayback({ item: qItems[0], audioIndex: -1, subtitleIndex: -1 }); }}
            onPlaylistRenamed={onCollectionRenamed}
            onPlaylistDeleted={onCollectionDeleted} />
          </ViewBoundary>
          </div>
          {/key}
        {/if}

        <!-- SEARCH stays mounted for the same reason as LIBRARY below: a trip into Details or a
             person page would otherwise discard the query, up to 48 results, the 10 people AND the
             per-person count cache the component keeps — so coming back meant retyping and paying
             three requests plus a count probe per person again. Opened FRESH from the menu it is
             reset instead, because a search screen showing a two-day-old query reads as stale. -->
        {#if searchMounted}
          <div class={['h-full w-full', { hidden: viewState !== 'search' }]}>
            <ViewBoundary name="search" onBack={() => backToDashboard('search')} onRetried={refocusView} shown={viewState === 'search'}>
            <Search bind:this={searchRef} {selectedUser}
              onOpenDetails={(item) => showItemDetails(item)}
              onOpenPerson={(person) => openPerson(person)}
              onContextMenu={(item) => openContextMenu(item)} />
            </ViewBoundary>
          </div>
        {/if}

        <!-- LIBRARY stays permanently mounted (hidden when inactive) so scroll/items/the
             loaded window are preserved when opening Details — as before, when the state lived in App. -->
        <!-- Put away with data-away (app.css) instead of display:none (§253): the browser keeps its layout, and Back from
             a title deep in the library does not lay out every card again. Absolute, over exactly the content box, shown
             or not — so nothing in it moves or resizes with the switch. -->
        {#if libraryMounted}
          <div class="absolute inset-y-0 right-0 left-24" data-away={viewState !== 'library' ? '' : undefined}>
            <ViewBoundary name="library" onBack={() => backToDashboard('library')} onRetried={refocusView} shown={viewState === 'library'}>
            <Library bind:this={libraryRef}
              {selectedUser} library={currentLibrary} reloadKey={libraryReloadKey}
              focusFirstOnLoad={libraryFocusFirst}
              sharedReady={sharedReady} partnerPlayedIds={partnersPlayedIds}
              {librarySorts} {libraryFilters} {displaySettings} cardMenuOpen={!!contextItem} paused={showScreensaver}
              onOpenDetails={(item) => showItemDetails(item)}
              onContextMenu={(item) => openContextMenu(item)}
              onSortPersist={(libId, sort) => { librarySorts[libId] = sort; saveUserPrefs(); }}
              onFiltersPersist={(libId, f) => { if (f) libraryFilters[libId] = f; else delete libraryFilters[libId]; saveUserPrefs(); }}
              onSharedWatchToggle={(on) => librarySharedOn = on} />
            </ViewBoundary>
          </div>
        {/if}

      </div>
    </div>
  {/if}

  <!-- ============================================================
       PLAYER — absolute overlay (always on top of everything)
  ============================================================ -->
  {#if appPhase === 'app' && viewState === 'player' && currentDetailItem}
    <!-- Fade OUT only: leaving the player reveals the details underneath (softens the hard cut at
         the end of a video / on back). Entering stays instant so playback isn't delayed.
         uiFade honours "reduce animations" (duration 0). -->
    <div out:uiFade={{ duration: 150 }} class="absolute inset-0 z-[100] bg-black w-full h-full" data-player-layer>
      {#key `${currentDetailItem.Id}:${playerRun}`}
        <ViewBoundary name="player" onBack={returnFromPlayer} trap>
        {#await lazyPlayer() then Player}
        <Player bind:this={playerRef}
          item={currentDetailItem}
          {selectedUser} {playbackPrefs} {use24h}
          showClock={displaySettings.clock}
          showChapters={displaySettings.showChapters}
          seekBack={displaySettings.seekBack}
          seekForward={displaySettings.seekForward}
          selectedAudioIndex={activeAudioIndex}
          selectedSubtitleIndex={activeSubtitleIndex}
          mediaSourceId={activeMediaSourceId}
          pickTracks={activePickTracks}
          {autoPlayStreak}
          syncPlayOpen={showSyncPlay}
          inSyncGroup={syncJoined}
          {syncCommand}
          {remoteCommand}
          {syncQueue}
          queueActive={!!playQueue}
          {queueNext}
          {queuePrev}
          onExit={returnFromPlayer}
          onPlayState={(p) => playerPlaying = p}
          onLibChanged={refreshLibraries}
          onNext={(payload) => handleNextEpisode(payload)}
          onPrev={(episode) => handlePrevEpisode(episode)}
          onSyncplay={openSyncPlay}
          onStopped={(it) => { titleChanged(it, selectedUser?.Id); detailsRef?.refresh?.(); resumeStale++; }}
          onFinished={onPlayerFinished}
          spoilerProtection={displaySettings.spoilerProtection}
        />
        {/await}
        </ViewBoundary>
      {/key}
    </div>
  {/if}

  <!-- SYNCPLAY — group modal (on top of everything except the screensaver) -->
  {#if showSyncPlay}
    {#await lazySyncPlay() then SyncPlayModal}
    <SyncPlayModal
      group={syncMyGroup}
      groups={syncGroups}
      loading={syncLoading}
      error={syncError}
      onCreate={syncCreate}
      onJoin={(groupId) => syncJoin(groupId)}
      onLeave={syncLeave}
      onRefresh={() => syncRefresh()}
      onClose={closeSyncPlay}
    />
    {/await}
  {/if}

  <!-- CONTEXT MENU — on top of everything except the screensaver -->
  {#if contextItem}
    <ContextMenu
      item={contextItem}
      userId={activeUserId}
      onClose={() => contextItem = null}
      onChanged={onContextChanged}
      onProgressChanged={() => resumeStale++}
      onOpenDetails={contextOpenDetails}
      onOpenShow={contextOpenShow}
      onPlay={contextPlay}
      onAddToList={contextAddToList}
      onAddToCollection={contextAddToCollection}
      onPlayAll={contextPlayPlaylist}
      {selectedUser}
    />
  {/if}

  <!-- AddToPicker for the context menu (focus returns to the card after closing) -->
  <AddToPicker mode={contextPickerMode} item={contextPickerItem} {selectedUser}
    onCreated={refreshLibraries} onClose={() => contextPickerMode = null} />

  <!-- The connection dialog and the exit question lie over everything above, so they stand after it: spatialnav confines
       focus to the last trap in document order. Before the views, focus stayed in the card menu or the Player beneath,
       and the arrows and OK worked in there unseen (§260). -->
  {#if lostUp}
    <!-- Server not reachable (§220): a dialog like the others, no longer a red strip across the top. It goes by itself
         once the server answers (asked every 5 s, manageReconnect) and says so; Back is App's, as before. -->
    <Dialog z="z-[500]">
      <div class="{DIALOG.panel} p-8 w-full max-w-xl mx-6 flex flex-col gap-7">
        <div class="flex items-start gap-5">
          <svg class="w-12 h-12 shrink-0 text-red-400" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M18.364 5.636a9 9 0 010 12.728m-3.536-3.536a4 4 0 010-5.656M12 12h.01M5.636 5.636a9 9 0 000 12.728M3 3l18 18"/></svg>
          <div class="min-w-0">
            <h2 class={DIALOG.title}>{i18n.t.connectionLostMsg}</h2>
            {#if selectedServer?.name}<p class="text-lg text-gray-400 mt-1 truncate">{selectedServer.name}</p>{/if}
            <p class="text-lg text-gray-300 mt-3">{i18n.t.connectionRetrying}</p>
          </div>
        </div>
        <div class="flex gap-3">
          <button onclick={retryNow} bind:this={retryBtnEl}
            class="{DIALOG.primary} flex-1 text-lg py-3.5 {retrying ? 'opacity-60' : ''}">
            {i18n.t.retry}
          </button>
          <button onclick={() => { lostReturn = null; session.connectionLost = false; handleLogout(); }}
            class="flex-1 bg-gray-700 text-white text-lg font-bold py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
            {i18n.t.switchServer}
          </button>
        </div>
      </div>
    </Dialog>
  {/if}

  <!-- Exit-app confirmation (Back at the dashboard) -->
  {#if showExitConfirm}
    <Dialog z="z-[600]" onBackdrop={closeExitConfirm}>
      <div class="{DIALOG.panel} p-8 w-full max-w-lg mx-6 flex flex-col gap-7">
        <div>
          <h2 class={DIALOG.title}>{i18n.t.exitTitle}</h2>
          <p class="text-gray-400 text-lg mt-2">{i18n.t.exitMessage}</p>
        </div>
        <div class="flex gap-3">
          <button onclick={closeExitConfirm} {@attach focusOnMount()}
            class="flex-1 bg-gray-700 text-white text-lg font-bold py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
            {i18n.t.cancel}
          </button>
          <button onclick={exitApp}
            class="flex-1 bg-red-600 text-white text-lg font-bold py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-red-500">
            {i18n.t.exitConfirm}
          </button>
        </div>
      </div>
    </Dialog>
  {/if}

  <!-- CLOCK — top right in the app views. In the Player NOT this overlay: the Player brings
       its OWN clock in the HUD (only when the controls are shown, saves OLED), so it's excluded
       here via viewState !== 'player'. -->
  {#if appPhase === 'app' && viewState !== 'player' && displaySettings.clock}
    <Clock {viewState} {use24h} />
  {/if}

  <!-- ADMIN MESSAGE — sent from the Jellyfin dashboard (DisplayMessage). Fades itself out. Over the screensaver too (§260):
       under it the message was gone before anybody woke the TV. -->
  {#if remoteMessage}
    <div role="status" class="fixed top-8 left-1/2 -translate-x-1/2 z-[750] w-[90%] max-w-xl pointer-events-none">
      <div class="bg-gray-900/95 border border-gray-600 rounded-2xl shadow-2xl px-6 py-5 flex items-start gap-4">
        <svg class="w-7 h-7 text-blue-400 shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4-.8L3 20l1.3-3.9A7.96 7.96 0 013 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/>
        </svg>
        <div class="min-w-0">
          {#if remoteMessage.header}
            <p class="text-lg font-bold text-white mb-1 break-words">{remoteMessage.header}</p>
          {/if}
          <p class="text-base text-gray-200 break-words whitespace-pre-wrap">{remoteMessage.text}</p>
        </div>
      </div>
    </div>
  {/if}

  <!-- ============================================================
       SCREENSAVER — topmost layer
  ============================================================ -->
  {#if showScreensaver}
    <!-- Over the lock only the clock: the gallery is the locked profile's own titles (§260) -->
    <Screensaver {use24h} userId={activeUserId}
      mode={pinAsk?.lock ? 'clock' : screensaverSettings.mode} artSource={screensaverSettings.artSource} brightness={screensaverSettings.brightness}
      onDismiss={pointerActivity} />
  {/if}

  <!-- The parental PIN (§151, §152): before a profile above a child's, before a child's settings, and as the lock
       after switching on or a pause. Over both phases, and LAST in the page: spatialnav confines focus to the last
       trap in document order, and the lock may come up over a view's own dialog. -->
  {#if pinAsk}
    {#await lazyPin() then PinDialog}
      <PinDialog mode={pinAsk.mode} reason={pinAsk.reason} user={pinAsk.user}
        cancelLabel={pinAsk.lock ? i18n.t.switchUser : undefined} backCancels={!pinAsk.lock} solid={!!pinAsk.lock}
        onDone={pinAsk.onDone} onCancel={pinAsk.onCancel} onForgot={pinAsk.onForgot} />
    {/await}
  {/if}

</main>

