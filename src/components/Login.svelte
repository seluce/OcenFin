<script>
  // ============================================================
  // LOGIN / ONBOARDING — server selection, discovery, profile choice,
  // password / manual / Quick Connect sign-in.
  //
  // Deliberately lazy-loaded (App: lazyLogin) — the auto-login path
  // never mounts this component. All flow state lives here and
  // dies with the unmount; a profile/server switch mounts fresh.
  //
  // App keeps the long-lived truths: session, selectedServer,
  // users (Settings needs the list), savedServers/savedTokens
  // (startup / quick switch / shared profile) and finishLogin.
  // This component reports results via narrow callbacks.
  // ============================================================
  import { onDestroy, tick, untrack } from 'svelte';
  import { startQuickConnect as startQC } from '../quickconnect.js';
  import QuickConnectPanel from './QuickConnectPanel.svelte';
  import { i18n } from '../i18n.svelte.js';
  import { session } from '../session.svelte.js';
  import { focusOnMount, hint, tvKeyboard, dlog, isRepeatedEnter, initialColor, userImageUrl, makeFocusReturn, uiFade, DIALOG } from '../utils.js';
  import AppMark from './AppMark.svelte';
  import Dialog from './Dialog.svelte';
  import PageNote from './PageNote.svelte';

  let {
    phase = $bindable('servers'), // 'servers' | 'users' — App controls the entry point (startup/profile switch/logout)
    server = null,                // currently connected server (App-owned; feeds session.serverUrl there)
    users = [],                   // public profiles (App-owned — Settings needs the list later)
    savedServers = [],            // saved servers (App-owned — startup reads them for auto-login)
    clientAuthHeader = '',        // auth header without a user reference (Quick Connect Initiate)
    authHeaderFor,                // (name) => auth header with a user-specific DeviceId
    getStoredToken,               // (serverId, userId) => token | undefined (quick switch)
    onValidateToken,              // (token) => Promise<UserDto | true | false | null> — truthy: valid, null: no verdict (unreachable)
    onServerConnected,            // (server) => void — App sets selectedServer and drops the list of the one before
    onFetchUsers,                 // () => Promise<bool> — fills users (App state); false: no list came
    onSaveServer,                 // (server) => void — append + persist
    onRemoveServer,               // (id) => void — remove + delete this server's tokens
    onRenameServer,               // (id, name) => void — server name adopted from the server
    onTokenRefreshed,             // (serverId, userId, token) => void — App updates only when saving is active
    onSignInLeft,                 // (server, token) => void — signed in, but the page was left meanwhile: App ends the token
    onSwitchServer,               // () => void — back to the server selection (App: handleLogout)
    pinAsks,                      // (user) => bool — entering this profile asks for the parental PIN right now (§151, §152)
    onDone,                       // (user, token, how) => void — App: enterProfile; how = 'token' | 'password' | 'empty' | 'quickconnect'
  } = $props();

  // ── Flow state: lives only here and ends with the unmount ──
  let serverConnectError = $state('');
  let isConnecting       = $state(false);
  let showAddServer      = $state(false); // "Add new server" panel
  let isDiscovering      = $state(false);
  let discoveredServers  = $state([]);
  let newServerUrl       = $state('');
  let pendingServer      = $state(null);  // entry currently connecting (spinner / retry / error back)
  let connectingUrl      = $state('');    // …and the address it was typed or found under: the found row's spinner
  let pendingUser        = $state(null);  // profile the password is being requested for
  let showPasswordForm   = $state(false);
  let showManualLogin    = $state(false);
  let manualUsername     = $state('');
  let manualPassword     = $state('');
  let loginError         = $state('');
  let password           = $state('');
  let qcCode    = $state(null);
  let qcQrSvg   = $state(null);
  let qcSession = null;   // { promise, cancel } from quickconnect.js — the flow itself lives there

  // Only what was pressed LAST counts (§260): every connection and every sign-in takes a number, and an answer whose
  // number is no longer the newest does nothing. Answered late, a sign-in opened the app over the server list — with
  // another server chosen meanwhile, that one got the first one's token — and a server left behind threw the profile
  // signed in on the next one back out to the picker.
  let attempt   = 0;
  let signingIn = $state(false);   // one sign-in at a time — a held OK clicks a tile or button repeatedly
  function dropAttempt() { attempt++; isConnecting = false; signingIn = false; }

  // Entry directly on the profile choice (profile switch or expired auto-login token):
  // users can be empty then → load ONCE per visit. A server that hides every profile answers []
  // — a new array each time, which re-ran this effect and hammered /Users/Public for as long as the
  // screen stood (the latch App's Settings effect already had for the same reason). The latch is
  // re-armed while the server is unreachable, so the list loads once it answers again — the start
  // lands here when the saved session could not be checked (App: restore).
  let usersFetchTried = false;
  $effect(() => {
    if (phase !== 'users' || !server || session.connectionLost) { usersFetchTried = false; forgetUsersAsk(); return; }
    if (users.length === 0 && !usersFetchTried) { usersFetchTried = true; askUsers(); }
  });
  // A server that answers, but without the list — starting up, being updated, a proxy's 502 (§260): that is no lost
  // connection, so nothing said why the page was empty and nothing asked again. Now it says so and asks until the list
  // comes, the next time only once the last answer is in. An empty list is an answer.
  let usersFailed   = $state(false);
  let usersListed   = $state(false);   // the list has come — an empty one: the server hides every profile
  let usersRetrying = $state(false);   // "Try again" pressed: the button dims, a held OK asks once
  let usersAsk = 0, usersTimer = 0;
  async function askUsers() {
    clearTimeout(usersTimer);
    const mine = ++usersAsk;
    const ok = await onFetchUsers?.();
    if (mine !== usersAsk) return;
    usersFailed = !ok; usersListed = !!ok;
    if (!ok) usersTimer = setTimeout(askUsers, 5000);
  }
  async function retryUsers() {
    if (usersRetrying) return;
    usersRetrying = true;
    await askUsers();
    usersRetrying = false;
  }
  function forgetUsersAsk() { usersAsk++; clearTimeout(usersTimer); usersFailed = usersListed = false; }
  onDestroy(forgetUsersAsk);

  // QC polling never outlives the view (login success or switch unmounts the component)
  onDestroy(() => qcSession?.cancel());
  // …nor the server it was started on. Login stays MOUNTED from the profiles back to the server
  // list (Back, "choose another server", a logout from App), so an attempt still waiting for its
  // code kept running there and showed that code on the NEXT server's profile screen.
  $effect(() => { if (phase === 'servers') untrack(() => { cancelQuickConnect(); dropAttempt(); }); });

  // There is no sidebar in this phase to catch a lost focus, so both places where an element
  // disappears under the focus hand it on explicitly.
  // $state because all three sit inside conditional blocks: the binding is written twice, the
  // element on mount and null on destroy, and the compiler requires a rune for that (§23).
  let serverListEl = $state();   // the saved-server rows, for the refocus after removing one
  let addServerBtn = $state();   // where focus lands once the last saved server is gone
  let usersGridEl  = $state();   // the profile tiles, for the return from the password form
  let usersRetryBtn = $state();  // "Try again" where the profiles should be: nothing else there takes focus
  let qcBtn         = $state();  // "Quick Connect", for the way back from its code
  let manualBtn     = $state();  // "Sign in manually", the first thing there when the server hides every profile (§260)
  $effect(() => {
    const btn = usersRetryBtn || (usersListed && !users.length && manualBtn);
    // Not only from nowhere: the "server not reachable" dialog may still be fading, with focus on its button
    if (btn && !document.activeElement?.closest('[data-focus-group="users"], [data-focus-trap]')) btn.focus();
  });
  // App: that dialog has gone and what had focus before it as well (§260) — the list answered under it, and what it brought
  // stood back for the dialog's trap. Still on its way, it takes focus itself.
  export function takeFocus() {
    const take = () => { if (usersListed || usersRetryBtn) document.querySelector('[data-focus-group="users"] button')?.focus(); };
    take();
    // An answer in the moment before that dialog's trap goes stood back for it too: once more when it has faded
    setTimeout(() => { if (document.activeElement === document.body) take(); }, 250);
  }

  // Removing a server takes the button that was pressed down with its row (measured: activeElement
  // falls to <body>). Only for the FIRST row did that repair itself, and by accident: the index in
  // {@attach focusOnMount(i === 0)} is a reactive expression, so the row moving up to 0 REBUILDS the
  // attachment — and building one runs it (§19). Any other row left focus nowhere.
  function removeServer(id) {
    const gap = savedServers.findIndex(sv => sv.id === id);
    onRemoveServer?.(id);
    tick().then(() => {
      const rows = serverListEl?.querySelectorAll('[data-remove-server]') || [];
      (rows[Math.min(gap, rows.length - 1)] || addServerBtn)?.focus();
    });
  }

  // …and asks first (§260): it takes the sign-ins, settings and history of every profile of that server with it, and ✕ is
  // one ► beside the row that connects. A connection still being made ends here, or its profiles opened under the
  // question — for a server that is gone a moment later.
  let removing = $state(null);   // the saved server the question is about
  const removeFocus = makeFocusReturn();
  function askRemove(srv) { dropAttempt(); removeFocus.capture(); removing = srv; }
  function keepServer() { removing = null; removeFocus.restore(); }
  function confirmRemove() {
    const id = removing.id;
    removing = null;
    removeFocus.cancel();
    // Its "Connection failed" goes too: "Try Again" would sign in on a server the list no longer holds
    if (pendingServer?.id === id) { serverConnectError = ''; pendingServer = null; }
    removeServer(id);
  }

  // Leaving the password form re-mounts the profile grid, whose first tile focuses itself — so you
  // came back on profile 1 no matter which one you had chosen. pendingUser still knows which, and
  // this runs after the mount attachments (tick resolves after the flush), so it wins.
  function closePasswordForm() {
    dropAttempt();
    const back = pendingUser?.Id;
    showPasswordForm = false;
    pendingUser = null;
    tick().then(() => usersGridEl?.querySelector(`[data-user-id="${back}"]`)?.focus());
  }

  function openManualLogin() { dropAttempt(); cancelQuickConnect(); showManualLogin = true; loginError = ''; }
  function closeManualLogin() {
    dropAttempt();
    if (showManualLogin) tick().then(() => manualBtn?.focus());   // onto the button it was opened with, as Quick Connect
    showManualLogin = false;
  }

  /** Back key, called by App.handleGlobalBack (pattern like Collection.handleBackKey):
   *  true = consumed here (sub-dialog closed), false = App goes to the server selection — or, on
   *  the server list itself, asks whether to leave the app. */
  export function handleBackKey() {
    if (phase === 'servers') {
      // Still connecting: Back takes that back. It asked whether to leave the app, and the profiles opened under the
      // question. Focus only where the pressed button is gone ("Try Again").
      if (isConnecting) {
        dropAttempt();
        if (document.activeElement === document.body) backToServerList();
        return true;
      }
      if (serverConnectError) { backToServerList(); return true; }
      if (showAddServer) { showAddServer = false; tick().then(() => addServerBtn?.focus()); return true; }
      return false;
    }
    // qcSession as well as qcCode: while Initiate is still in flight there is no code on screen yet,
    // and Back has to end that attempt too, not leave it running behind the server list.
    if (showPasswordForm || showManualLogin || qcCode || qcSession) {
      if (showPasswordForm) closePasswordForm();   // back onto the profile it belonged to
      closeManualLogin();
      if (qcCode || qcSession) closeQuickConnect();
      return true;
    }
    return false;
  }

  // The connect error's "back to the servers" took its own button away and left focus nowhere —
  // there is no sidebar in this phase to catch it. Land on the server that failed.
  function backToServerList() {
    const id = pendingServer?.id;
    serverConnectError = '';
    pendingServer = null;
    tick().then(() => (serverListEl?.querySelector(`[data-server-id="${id}"]`) || addServerBtn)?.focus());
  }

  // The list is asked again behind the picker (App, §260): a profile new at its front takes no focus from what is stood on.
  function focusFirstProfile(node) { if (!node.closest('[data-focus-group]').contains(document.activeElement)) node.focus(); }
  // …and one gone from the list hands it on: to the tile now at its place, or to the first button under the grid.
  $effect.pre(() => {
    void users;
    const at = untrack(() => [...(usersGridEl?.children || [])].indexOf(document.activeElement));
    if (at >= 0) tick().then(() => {
      if (document.activeElement !== document.body) return;
      const tiles = usersGridEl?.children || [];
      (tiles[Math.min(at, tiles.length - 1)] || document.querySelector('[data-focus-group="users"] button'))?.focus();
    });
  });

  // ============================================================
  // SERVER DISCOVERY
  // ============================================================

  async function getLocalIpViaWebRTC() {
    return new Promise((resolve) => {
      try {
        const pc = new RTCPeerConnection({ iceServers: [] });
        pc.createDataChannel('');
        pc.createOffer().then(o => pc.setLocalDescription(o));
        pc.onicecandidate = (e) => {
          if (!e?.candidate) { pc.close(); resolve(null); return; }
          const m = /([0-9]{1,3}(\.[0-9]{1,3}){3})/.exec(e.candidate.candidate);
          if (m && !m[1].startsWith('127.')) { pc.close(); resolve(m[1]); }
        };
      } catch { resolve(null); }
      setTimeout(() => resolve(null), 3000);
    });
  }

  async function tryJellyfinServer(url) {
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    try {
      const res = await fetch(`${url}/System/Info/Public`, { signal: ctrl.signal });
      if (res.ok) {
        const data = await res.json();
        return { url, name: data.ServerName || 'Jellyfin Server' };
      }
    } catch { } finally { clearTimeout(timer); }
    return null;
  }

  async function discoverJellyfinServers() {
    if (isDiscovering) return;   // the panel closed and opened again: the search still running fills it (§260)
    isDiscovering     = true;
    discoveredServers = [];

    const candidates = new Set([
      'http://jellyfin.local:8096',
      'https://jellyfin.local:8920',
      'http://localhost:8096',
    ]);

    const localIp = await getLocalIpViaWebRTC();
    if (localIp) {
      const subnet = localIp.split('.').slice(0, 3).join('.');
      for (const h of [1, 2, 3, 10, 50, 100, 101, 150, 200, 201, 250]) {
        if (!localIp.endsWith(`.${h}`)) candidates.add(`http://${subnet}.${h}:8096`);
      }
    } else {
      for (const s of ['192.168.0','192.168.1','192.168.2','10.0.0','10.0.1']) {
        for (const h of [1, 2, 100, 101]) candidates.add(`http://${s}.${h}:8096`);
      }
    }

    const results = await Promise.allSettled([...candidates].map(tryJellyfinServer));
    discoveredServers = results
      .filter(r => r.status === 'fulfilled' && r.value)
      .map(r => r.value)
      .filter(d => !savedServers.find(s => s.url === d.url)); // filter out already saved ones

    isDiscovering = false;
  }

  // ============================================================
  // CONNECT / ADD SERVER
  // ============================================================

  // Pressed again while it connects, or OK held on it: the attempt that is running goes on (§260). Here and below.
  async function connectToServer(srv, url = '') {
    if (isConnecting && pendingServer?.id === srv.id) return;
    const run = ++attempt;
    pendingServer      = srv;
    connectingUrl      = url;
    onServerConnected?.(srv);   // App: selectedServer = srv → $effect.pre feeds session.serverUrl
    serverConnectError = '';
    isConnecting       = true;
    loginError         = '';
    showPasswordForm   = false;
    showManualLogin    = false;

    try {
      const ctrl  = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      const res   = await fetch(`${srv.url}/System/Info/Public`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (run !== attempt) return;

      if (res.ok) {
        // It has just answered: a loss noted while the server list was up (nothing shows it there) is over
        session.connectionLost = false;
        const data = await res.json();
        if (run !== attempt) return;
        // Update the server name if it changed
        if (data.ServerName && data.ServerName !== srv.name) {
          onRenameServer?.(srv.id, data.ServerName);
        }
        const listed = await onFetchUsers?.();
        if (run !== attempt) return;
        usersListed   = !!listed;
        phase         = 'users';
        showAddServer = false;
      } else {
        serverConnectError = i18n.t.errInvalid;
      }
    } catch (e) {
      if (run !== attempt) return;
      console.warn('[Server] connection failed:', e);
      serverConnectError = i18n.t.errOffline;
    } finally {
      if (run === attempt) isConnecting = false;
    }
  }

  // Probe /System/Info/Public with a short timeout; returns Jellyfin's answer, read — null for anything else. Another
  // service on 443 (a router's page, a NAS) may answer 200 with a page of its own (§260).
  async function probeServer(url, ms = 4000) {
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const r = await fetch(`${url}/System/Info/Public`, { signal: ctrl.signal });
      const info = r.ok ? await r.json() : null;
      return info?.Id ? info : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }

  // An http:// URL that was DISCOVERED (or typed with the scheme by habit) may well have an https
  // counterpart. Ask the server once, at the moment one is actually chosen — the LAN scan itself
  // stays fast and http-only, and this costs a single round trip for the one server being kept.
  // Two candidates, probed in parallel so the wait is one timeout and not two: the same port
  // (Jellyfin behind a proxy that serves both; typed without one, 443) and 8920 (Jellyfin's own https
  // port). The same port wins if both answer, since that is what was actually found. Returns the original
  // URL unchanged when nothing answers — an http server stays http, it simply gets the badge.
  async function upgradeToHttps(url) {
    const m = url.match(/^http:\/\/([^/]+)$/i);
    if (!m) return url;
    const host = m[1].replace(/:\d+$/, '');
    const port = m[1].match(/:(\d+)$/)?.[1];
    const candidates = [port ? `https://${host}:${port}` : `https://${host}`];
    if (port !== '8920') candidates.push(`https://${host}:8920`);
    const hits = await Promise.all(candidates.map(c => probeServer(c, 2500).then(r => r ? c : null)));
    return hits.find(Boolean) || url;
  }

  // Turn what the user typed into a concrete server URL. A bare host (no scheme) is tried over
  // HTTPS FIRST and only falls back to HTTP if that does not answer — so the encrypted default no
  // longer depends on the user knowing to type "https://". An explicit scheme is always honoured:
  // someone who deliberately typed http:// (a server with no cert) is not overridden.
  // What to try for an input without a scheme, in order of preference. Jellyfin almost never sits
  // on 443/80, so appending a scheme alone would probe the two ports it is least likely to answer
  // on. Whatever the user DID supply always wins: an explicit port is used verbatim.
  //   host:port  → exactly that, https first
  //   1.2.3.4    → 8920 (Jellyfin https) then 8096 (Jellyfin http); an IP rarely has a proxy
  //   my.domain  → 443 first (a reverse proxy on a real domain is the common case), then 8920,
  //                then the plain ports — a domain is the one case where 443/80 are plausible
  //   …/path     → a base path stays behind the port (§260); an IP with one is tried like a domain
  function schemeCandidates(input) {
    const [, host, path] = input.match(/^([^/]*)(.*)$/);
    if (/:\d+$/.test(host))                                 return { https: [`https://${input}`], http: [`http://${input}`] };
    if (!path && /^\d{1,3}(\.\d{1,3}){3}$/.test(host))     return { https: [`https://${host}:8920`], http: [`http://${host}:8096`] };
    return { https: [`https://${input}`, `https://${host}:8920${path}`],
             http:  [`http://${host}:8096${path}`, `http://${input}`] };
  }

  // First reachable candidate from a list, probed in PARALLEL so the wait is one timeout rather
  // than one per candidate; list order decides which wins when several answer.
  async function firstReachable(urls) {
    const hits = await Promise.all(urls.map(u => probeServer(u, 3000).then(info => info ? { url: u, info } : null)));
    return hits.find(Boolean) || null;
  }

  async function resolveServer(cleanUrl) {
    if (/^https?:\/\//i.test(cleanUrl)) {
      // Explicit http:// — from the discovery list or typed out of habit. Offer the encrypted
      // counterpart before committing; if there is none, keep exactly what was asked for.
      const target = cleanUrl.startsWith('http://') ? await upgradeToHttps(cleanUrl) : cleanUrl;
      const info = await probeServer(target);
      if (info) return { url: target, info };
      if (target === cleanUrl) return null;
      const orig = await probeServer(cleanUrl);          // upgrade probe raced us — fall back
      return orig ? { url: cleanUrl, info: orig } : null;
    }
    const { https, http } = schemeCandidates(cleanUrl);
    return (await firstReachable(https)) || (await firstReachable(http));
  }

  let lastTried = '';   // the address typed or found last: "Try Again" asks it again when no saved server is pending
  async function addAndConnectServer(url) {
    if (!url.trim()) return;
    const cleanUrl = url.trim().replace(/\/$/, '');
    if (isConnecting && connectingUrl === cleanUrl) return;

    // Fast path: the exact input, or it with a scheme, is already a saved server.
    const known = (u) => savedServers.find(s => s.url === u);
    const existing = known(cleanUrl) || known('https://' + cleanUrl) || known('http://' + cleanUrl);
    if (existing) { await connectToServer(existing); return; }

    const run = ++attempt;
    pendingServer      = null;
    connectingUrl      = cleanUrl;
    lastTried          = url;
    serverConnectError = '';
    isConnecting       = true;
    try {
      const hit = await resolveServer(cleanUrl);
      if (run !== attempt) return;
      if (hit) {
        // Resolution may have filled in a port or upgraded the scheme — check again before saving,
        // otherwise typing "192.168.1.5" would add a second entry for a server already stored as
        // https://192.168.1.5:8920.
        const already = known(hit.url);
        // The field is emptied first: afterwards it could be the next address, typed after a Back
        if (already) { newServerUrl = ''; await connectToServer(already, cleanUrl); return; }
        const srv  = { id: 'srv_' + Date.now(), url: hit.url, name: hit.info.ServerName || 'Jellyfin Server' };
        onSaveServer?.(srv);
        newServerUrl = '';
        await connectToServer(srv, cleanUrl);
      } else {
        serverConnectError = i18n.t.errOffline;
      }
    } catch (e) {
      if (run !== attempt) return;
      console.warn('[Server] connection failed:', e);
      serverConnectError = i18n.t.errOffline;
    } finally {
      if (run === attempt) isConnecting = false;
    }
  }

  // ============================================================
  // SIGN-IN
  // ============================================================

  /** Profile clicked — quick sign-in via a saved token if available, otherwise the password form.
   *  Jellyfin 12 no longer says which profiles have a password (UserDto.HasPassword is obsolete and
   *  always true), so a profile without one confirms the form empty — never tried unasked, since a
   *  failed attempt counts toward the lockout. */
  async function handleUserClick(user) {
    if (signingIn) return;
    cancelQuickConnect();   // one still waiting for its code would put it over the form (§260)
    loginError      = '';
    password        = '';
    pendingUser     = user;
    showManualLogin = false;

    const storedToken = getStoredToken?.(server?.id, user.Id);
    if (storedToken) {
      const run = ++attempt;
      signingIn = true;
      const valid = await onValidateToken?.(storedToken);
      if (run !== attempt) return;
      signingIn = false;
      if (valid) {
        // The profile as the server knows it NOW — the tile may be days old, and the parental PIN goes by its age limit (§260)
        onDone?.(valid.Id === user.Id ? valid : user, storedToken, 'token');
        return;
      } else if (valid === null) {
        // No verdict — the server did not answer. A password form now would only invite an attempt
        // that cannot succeed; the saved sign-in is tried again on the next press.
        loginError = i18n.t.errOffline;
        return;
      } else {
        // Token rejected: do NOT delete the entry — it represents the user's wish to save.
        // After a successful password sign-in, App refreshes it via onTokenRefreshed.
        dlog('[auth] stored token rejected for', user.Name, '— save preference kept, refreshed after password login');
      }
    }

    // Show the password entry
    showPasswordForm = true;
  }

  /** The parental PIN's "Forgot the PIN?" (App, §151): this profile's password form — a typed password, checked by
   *  the server, lets the profile in without the PIN and offers a new one. */
  export function askPassword(user) {
    loginError = ''; password = ''; showManualLogin = false;
    pendingUser = user;
    showPasswordForm = true;
  }

  async function authenticateUser(username, pw) {
    // Every failed attempt counts toward the lockout that DISABLES the account: one request at a
    // time, and only on the first Enter of a press — never on the auto-repeat of a held OK, which
    // otherwise also runs on from a profile tile into this form's field as an empty attempt.
    if (signingIn || isRepeatedEnter()) return;
    const run = ++attempt, srv = server;
    signingIn = true;
    loginError = '';
    try {
      const res = await fetch(`${session.serverUrl}/Users/AuthenticateByName`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': authHeaderFor(username) },
        body:    JSON.stringify({ Username: username, Pw: pw })
      });
      if (res.ok) {
        const data = await res.json();
        // Refresh the saved token — whether saving is active is checked by App
        onTokenRefreshed?.(srv?.id, data.User.Id, data.AccessToken);
        if (run !== attempt) { onSignInLeft?.(srv, data.AccessToken); return; }
        // Whether a password was TYPED: only that one counts as proof for the parental PIN (App's enterProfile).
        onDone?.(data.User, data.AccessToken, pw ? 'password' : 'empty');
      } else if (run === attempt) {
        loginError = i18n.t.errLogin;
      }
    } catch { if (run === attempt) loginError = i18n.t.errOffline; }
    finally { if (run === attempt) signingIn = false; }
  }

  // A space after the name is easily typed on the TV's keyboard and not seen in the field: it read as a wrong password
  // (§260). Without a name there is nothing to try.
  function manualSignIn() {
    const name = manualUsername.trim();
    if (name) authenticateUser(name, manualPassword);
    else document.querySelector('[data-manual-name]')?.focus();
  }

  // Quick Connect — code on the TV, confirmed on a phone that is already signed in. The flow
  // (initiate, poll, exchange, clean up) lives in quickconnect.js; the watch-together picker runs
  // the very same one.
  async function startQuickConnect() {
    dropAttempt();
    qcSession?.cancel();        // a double press must not leave the previous attempt polling
    loginError = '';
    qcFrom = showPasswordForm ? pendingUser?.Id : null;
    showPasswordForm = false;
    showManualLogin  = false;
    const mine = qcSession = startQC(session.serverUrl, clientAuthHeader, ({ code, qrSvg }) => { qcCode = code; qcQrSvg = qrSvg; });
    try {
      const { user, token } = await mine.promise;
      qcCode = qcQrSvg = null;
      // Like the password path: a profile whose saved sign-in had expired gets the fresh token, or
      // the password form would come back on every switch while "save password" stays on.
      onTokenRefreshed?.(server?.id, user.Id, token);
      onDone?.(user, token, 'quickconnect');
    } catch (err) {
      if (err === 'cancelled') return;          // the user backed out — not an error to report
      qcCode = qcQrSvg = null;
      loginError = err === 'networkError' ? i18n.t.networkError : err === 'qcOff' ? i18n.t.qcOff : i18n.t.qcError;
    } finally {
      // Over: forget it, or Back would take one more press to "cancel" a finished attempt. Only if
      // it is still ours — a second press has already put a new one in its place.
      if (qcSession === mine) qcSession = null;
    }
  }

  function cancelQuickConnect() {
    qcSession?.cancel();
    qcSession = null;
    qcCode = qcQrSvg = null;
  }

  // Cancelled by hand: back onto the button it was opened with, from a profile's password form onto that profile. It was
  // always the first profile (§260) — somebody else's, opened at once by a second OK where its sign-in is saved.
  let qcFrom = null;
  function closeQuickConnect() {
    cancelQuickConnect();
    tick().then(() => (usersGridEl?.querySelector(`[data-user-id="${qcFrom}"]`) || qcBtn)?.focus());
  }

  // The sign-in pages' two shapes besides the main button (§218): a field as the search's (grey, white edge on focus),
  // a quiet button (no ground until focused, then grey with the white ring — the settings' categories, the open sidebar).
  // Padding, size and colour stay out of the shared part, so a caller adds its own without two of one kind meeting.
  const FIELD = 'w-full bg-gray-800 text-white rounded-xl border-2 border-transparent focus:border-white focus:outline-none placeholder-gray-500';
  const QUIET = 'flex items-center justify-center gap-3 px-6 rounded-xl text-lg font-bold hover:bg-gray-800 focus:bg-gray-800 '
    + 'focus:outline-none focus:ring-4 focus:ring-white';
  const QUIET_BTN = `${QUIET} py-3.5 text-gray-400 hover:text-white focus:text-white`;
</script>

<!-- A profile's picture, round, or its initial on its own colour -->
{#snippet avatar(user, cls, letter)}
  <div class="{cls} rounded-full overflow-hidden">
    {#if user.PrimaryImageTag}
      <img src={userImageUrl(user)} alt={user.Name} class="w-full h-full object-cover"/>
    {:else}
      <!-- No picture: the initial on a colour of its own per name (the avatar palette),
           so several such profiles are told apart at a glance from the sofa. -->
      <div class="w-full h-full flex items-center justify-center" style="background-color: {initialColor(user.Name)}">
        <span class="{letter} font-bold text-white">{(user.Name || '').charAt(0)}</span>
      </div>
    {/if}
  </div>
{/snippet}

<!-- ============================================================
     PHASE: SERVER SELECTION
============================================================ -->
{#if phase === 'servers'}
  <!-- items-center-SAFE and a scroller: what is taller than the screen (the add panel open, many profiles, a UI size of
       120 %) starts at the top and scrolls, where plain centring cut off its top out of reach (§218). -->
  <div class="h-full overflow-y-auto hide-scrollbar flex items-center-safe justify-center p-8">
    <div class="w-full max-w-2xl flex flex-col gap-6">

      <!-- The app's mark rather than a blue word: the first screen of a fresh install is where the
           logo belongs most. -->
      <div class="text-center mb-2 flex flex-col items-center">
        <AppMark class="w-20 h-20 mb-4 drop-shadow-xl" />
        <h1 class="text-4xl font-bold text-white mb-2">{i18n.t.title}</h1>
        <p class="text-gray-400 text-lg">{i18n.t.serverSelectPrompt}</p>
      </div>

      <!-- Saved servers + error message: own focus group -->
      <div data-focus-group="servers" class="flex flex-col gap-6">

      <!-- Saved servers -->
      {#if savedServers.length > 0}
        <div bind:this={serverListEl} class="flex flex-col gap-3">
          <p class="text-sm text-gray-400 uppercase tracking-wider font-bold ml-1">{i18n.t.savedServers}</p>
          {#each savedServers as server, i (server.id)}
            <div class="flex items-center gap-3">
              <button
                onclick={() => connectToServer(server)}
                data-server-id={server.id}
                {@attach focusOnMount(i === 0)}
                class="flex-1 min-w-0 flex items-center justify-between p-5 bg-gray-800 hover:bg-gray-700 focus:bg-gray-700
                       rounded-xl text-left focus:outline-none focus:ring-4 focus:ring-white"
              >
                <div class="overflow-hidden">
                  <span class="text-xl font-bold text-white block truncate">{server.name}</span>
                  <span class="text-sm text-gray-400 block mt-0.5 truncate">{server.url}{#if server.url.startsWith('http://')}<span title={i18n.t.insecureHttpHint} class="ml-2 inline-block px-1.5 py-0.5 rounded bg-yellow-900/70 text-yellow-300 text-[0.65rem] font-bold align-middle">HTTP</span>{/if}</span>
                </div>
                {#if isConnecting && pendingServer?.id === server.id}
                  <div class="w-6 h-6 border-2 border-blue-400 border-t-transparent rounded-full animate-spin shrink-0 ml-4"></div>
                {:else}
                  <svg class="w-6 h-6 text-blue-400 shrink-0 ml-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
                  </svg>
                {/if}
              </button>
              <!-- Remove server -->
              <button
                onclick={() => askRemove(server)}
                data-remove-server={server.id}
                aria-label={i18n.t.remove} {@attach hint()}
                class="p-3 text-gray-500 hover:text-red-400 hover:bg-gray-800 focus:text-red-400 focus:bg-gray-800 focus:outline-none focus:ring-4 focus:ring-white rounded-xl"
              >
                <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
                </svg>
              </button>
            </div>
          {/each}
        </div>
      {/if}

      <!-- Error message + retry -->
      {#if serverConnectError}
        <div class="bg-red-900/40 border border-red-700 rounded-xl p-5 flex flex-col gap-4">
          <div class="flex items-center gap-3">
            <svg class="w-6 h-6 text-red-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
            </svg>
            <p class="text-red-300 font-semibold text-lg">{serverConnectError}</p>
          </div>
          <div class="flex gap-3">
            <button
              onclick={() => pendingServer ? connectToServer(pendingServer) : addAndConnectServer(lastTried)}
              {@attach focusOnMount()}
              class="flex-1 bg-gray-700 hover:bg-gray-600 focus:bg-gray-600 text-white font-bold py-3 rounded-lg
                     focus:outline-none focus:ring-2 focus:ring-white"
            >
              {i18n.t.serverRetry}
            </button>
            <button
              onclick={backToServerList}
              class="flex-1 bg-transparent border border-gray-600 hover:bg-gray-800 focus:bg-gray-800 text-gray-300 font-bold py-3 rounded-lg
                     focus:outline-none focus:ring-2 focus:ring-white"
            >
              {i18n.t.backToServers}
            </button>
          </div>
        </div>
      {/if}

      </div><!-- end focus group "servers" -->

      <!-- "Add server" flow (toggle + panel): own group; entry always on the toggle,
           so Up/Down cleanly runs toggle → discovery → manual (rather than pitting the full-width
           toggle against the indented panel). -->
      <div data-focus-group="addserver" data-enter-first class="flex flex-col gap-6">

      <!-- Add new server (toggle panel) -->
      <!-- focusOnMount when the list is empty: on a first ever start there are no saved servers, so
           the list's own focusOnMount(i === 0) never runs and this is the only thing on screen worth
           standing on — without it the first press of the remote went nowhere. The expression is
           reactive, but both directions are harmless here: emptying the list rebuilds it ENABLED and
           focuses this button, which is exactly where removeServer() sends focus anyway, and adding
           a server connects and leaves this phase altogether. -->
      <button
        bind:this={addServerBtn}
        {@attach focusOnMount(savedServers.length === 0)}
        onclick={() => { showAddServer = !showAddServer; if (showAddServer) discoverJellyfinServers(); }}
        class="{QUIET} w-full py-4 {showAddServer ? 'text-white' : 'text-gray-400 hover:text-white focus:text-white'}"
      >
        <!-- `transform`, not rotate-45: Chromium turns an SVG by the `rotate` property on the main thread only (§223) -->
        <svg class="w-6 h-6 transition-transform {showAddServer ? '[transform:rotate(45deg)]' : ''}" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/>
        </svg>
        {showAddServer ? i18n.t.cancel : i18n.t.addServer}
      </button>

      {#if showAddServer}
        <!-- On the page itself, not in a framed box (§218) -->
        <div class="flex flex-col gap-5">

          <!-- Discovery. Dimmed while it searches, never disabled: that took focus off the button just pressed (§260) -->
          <button
            onclick={discoverJellyfinServers}
            class="w-full flex items-center justify-center gap-3 {isDiscovering ? 'bg-blue-900' : 'bg-blue-600'}
                   text-white font-bold text-lg py-4 rounded-xl focus:outline-none focus:ring-4 focus:ring-blue-300"
          >
            {#if isDiscovering}
              <div class="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
              {i18n.t.discovering}
            {:else}
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0"/>
              </svg>
              {i18n.t.discoverServers}
            {/if}
          </button>

          <!-- Discovered (new) servers -->
          {#if discoveredServers.length > 0}
            <div class="flex flex-col gap-2">
              <p class="text-xs text-gray-400 uppercase tracking-wider font-bold">{i18n.t.serverFound}</p>
              {#each discoveredServers as d (d.url)}
                <button
                  onclick={() => addAndConnectServer(d.url)}
                  class="flex items-center justify-between p-4 bg-gray-800 hover:bg-gray-700 focus:bg-gray-700
                         rounded-xl focus:outline-none focus:ring-4 focus:ring-white text-left"
                >
                  <div>
                    <span class="text-lg font-bold text-white block">{d.name}</span>
                    <span class="text-sm text-gray-400">{d.url}</span>
                  </div>
                  {#if isConnecting && connectingUrl === d.url}
                    <div class="w-5 h-5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin shrink-0"></div>
                  {:else}
                    <svg class="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/>
                    </svg>
                  {/if}
                </button>
              {/each}
            </div>
          {/if}

          <!-- Divider -->
          <div class="flex items-center gap-3">
            <div class="flex-1 h-px bg-gray-700"></div>
            <span class="text-gray-400 text-sm">{i18n.t.serverManualEntry}</span>
            <div class="flex-1 h-px bg-gray-700"></div>
          </div>

          <!-- Manual URL -->
          <div class="flex gap-3">
            <!-- tvKeyboard here and nowhere else in this view: on the way to the OK button you pass
                 THROUGH this field, and a bare input opens the on-screen keyboard the moment focus
                 touches it. The password fields keep the direct behaviour — you land on those to
                 type, so the keyboard coming straight up is the point. -->
            <input
              type="text"
              bind:value={newServerUrl}
              {@attach tvKeyboard}
              onkeydown={(e) => e.key === 'Enter' && addAndConnectServer(newServerUrl)}
              placeholder={i18n.t.serverAddressPlaceholder}
              class="{FIELD} flex-1 text-lg p-4"
            />
            <!-- Dimmed, never disabled, as the search above (§260); without an address it does nothing -->
            <button
              onclick={() => addAndConnectServer(newServerUrl)}
              class="bg-gray-700 hover:bg-gray-600 {!newServerUrl.trim() || isConnecting ? 'opacity-40' : ''} text-white font-bold px-6 rounded-xl
                     focus:outline-none focus:ring-4 focus:ring-white"
            >
              {isConnecting ? '…' : 'OK'}
            </button>
          </div>

        </div>
      {/if}
      </div><!-- end focus group "addserver" -->

    </div>
  </div>

  {#if removing}
    <Dialog onBack={keepServer} onBackdrop={keepServer}>
      <div class="{DIALOG.panel} p-8 w-full max-w-xl mx-6 flex flex-col gap-7">
        <div>
          <h2 class={DIALOG.title}>{i18n.t.removeServerTitle}</h2>
          <p class="text-lg text-gray-400 mt-1 truncate">{removing.name}</p>
          <p class="text-lg text-gray-300 mt-3">{i18n.t.removeServerText}</p>
        </div>
        <div class="flex gap-3">
          <button onclick={keepServer} {@attach focusOnMount()}
            class="flex-1 bg-gray-700 text-white text-lg font-bold py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
            {i18n.t.cancel}
          </button>
          <button onclick={confirmRemove}
            class="flex-1 bg-red-600 text-white text-lg font-bold py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-red-500">
            {i18n.t.remove}
          </button>
        </div>
      </div>
    </Dialog>
  {/if}

<!-- ============================================================
     PHASE: USER SELECTION
============================================================ -->
{:else if phase === 'users'}
  <div class="h-full overflow-y-auto hide-scrollbar flex items-center-safe justify-center p-8">
    <div data-focus-group="users" class="w-full flex flex-col items-center gap-10">

      <!-- Server name as context -->
      {#if server}
        <p class="text-gray-400 text-xl font-medium tracking-wide">
          {server.name} · <span class="text-gray-500">{server.url}</span>
        </p>
      {/if}

      <!-- The sign-in steps stand on the page itself, not in a framed card (§218); buttons as everywhere: the main one
           filled, the others quiet until focused (grey with the white ring). -->
      <!-- QC login: show the code -->
      {#if qcCode}
        <div class="w-full {qcQrSvg ? 'max-w-3xl' : 'max-w-xl'} flex flex-col items-center text-center">
          <h2 class="text-4xl font-bold text-white mb-10">{i18n.t.quickConnect}</h2>
          <QuickConnectPanel code={qcCode} qrSvg={qcQrSvg} class="w-full mb-10" />
          <button onclick={closeQuickConnect} {@attach focusOnMount()} class={QUIET_BTN}>
            {i18n.t.cancel}
          </button>
        </div>

      <!-- Password entry for the selected profile -->
      {:else if showPasswordForm && pendingUser}
        <div class="max-w-xl w-full flex flex-col items-center text-center">
          {@render avatar(pendingUser, 'w-32 h-32 mb-6', 'text-5xl')}
          <h2 class="text-3xl font-bold text-white mb-8">{i18n.t.passwordPrompt} {pendingUser.Name}</h2>
          <input
            type="password"
            bind:value={password}
            aria-label={i18n.t.password}
            class="{FIELD} p-5 text-2xl text-center mb-6"
            onkeydown={(e) => e.key === 'Enter' && authenticateUser(pendingUser.Name, password)}
            {@attach focusOnMount()}
          />
          <button onclick={() => authenticateUser(pendingUser.Name, password)}
            class="w-full flex items-center justify-center gap-3 bg-blue-600 text-white font-bold text-xl py-4 rounded-xl mb-6
                   focus:outline-none focus:ring-4 focus:ring-white">
            {#if signingIn}<div class="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>{/if}
            {i18n.t.loginText}
          </button>
          <div class="flex flex-wrap justify-center gap-4">
            <!-- Alternative: Quick Connect (if the password shouldn't be saved/typed) -->
            <button onclick={startQuickConnect} class={QUIET_BTN}>
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
              {i18n.t.quickConnect}
            </button>
            <button onclick={closePasswordForm} class={QUIET_BTN}>
              {i18n.t.back}
            </button>
          </div>
          {#if loginError}<p class="text-red-400 mt-4 font-semibold">{loginError}</p>{/if}
        </div>

      <!-- Manual sign-in -->
      {:else if showManualLogin}
        <div class="max-w-xl w-full flex flex-col items-center text-center">
          <h2 class="text-4xl font-bold text-white mb-10">{i18n.t.manualLogin}</h2>
          <!-- Enter in the name moves on to the password. It used to sign in straight away, i.e. try
               the still empty password — an attempt toward the lockout that nobody asked for. -->
          <input
            type="text"
            bind:value={manualUsername}
            placeholder={i18n.t.username}
            data-manual-name
            onkeydown={(e) => e.key === 'Enter' && e.currentTarget.parentElement?.querySelector('[data-manual-pw]')?.focus()}
            class="{FIELD} p-5 text-xl mb-4"
            {@attach focusOnMount()}
          />
          <input
            type="password"
            bind:value={manualPassword}
            placeholder={i18n.t.password}
            data-manual-pw
            onkeydown={(e) => e.key === 'Enter' && manualSignIn()}
            class="{FIELD} p-5 text-xl mb-6"
          />
          <button onclick={manualSignIn}
            class="w-full flex items-center justify-center gap-3 bg-blue-600 text-white font-bold text-xl py-4 rounded-xl mb-6
                   focus:outline-none focus:ring-4 focus:ring-white">
            {#if signingIn}<div class="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>{/if}
            {i18n.t.loginText}
          </button>
          <button onclick={closeManualLogin} class={QUIET_BTN}>
            {i18n.t.back}
          </button>
          {#if loginError}<p class="text-red-400 mt-4 font-semibold">{loginError}</p>{/if}
        </div>

      <!-- Profile selection -->
      {:else}
        <h1 class="text-5xl font-bold text-white">{i18n.t.selectUser}</h1>

        <!-- Profiles: round, as everywhere else a profile shows (sidebar, menu, settings), and grown on focus like a
             card — the scale on a wrapper, so the lock beside the picture grows with it. -->
        {#if users.length > 0}
          <div bind:this={usersGridEl} class="flex flex-wrap justify-center gap-10">
            {#each users as user, i (user.Id)}
              <button onclick={() => handleUserClick(user)} data-user-id={user.Id}
                {@attach i === 0 && focusFirstProfile} class="flex flex-col items-center group isolate focus:outline-none">
                <div class="relative scale-100 group-focus:scale-105 transition-transform duration-200">
                  {@render avatar(user, 'w-44 h-44 border-4 border-transparent group-focus:border-white group-focus:focus-glow shadow-xl', 'text-6xl')}
                  <!-- The parental PIN's lock on the profiles that ask for it right now (§151), so the request comes as no
                       surprise. On the picture's edge, so the names stay centred under it. -->
                  {#if pinAsks?.(user)}
                    <div class="absolute bottom-1 right-1 w-11 h-11 rounded-full bg-gray-800 ring-4 ring-gray-900 flex items-center justify-center" role="img" aria-label={i18n.t.pinLockedProfile}>
                      <svg class="w-6 h-6 text-white" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/>
                      </svg>
                    </div>
                  {/if}
                  <!-- The saved sign-in is being checked: a slow server (disks waking up) takes seconds, and without a
                       sign the press seemed not to have been heard (§260) -->
                  {#if signingIn && pendingUser?.Id === user.Id}
                    <div class="absolute inset-1 rounded-full bg-black/50 flex items-center justify-center">
                      <div class="w-28 h-28 border-4 border-white/25 border-t-white rounded-full animate-spin"></div>
                    </div>
                  {/if}
                </div>
                <span class="mt-4 text-2xl font-semibold text-gray-400 group-focus:text-white">{user.Name}</span>
              </button>
            {/each}
          </div>
        {:else if usersFailed}
          <PageNote text={i18n.t.errInvalid} detail={i18n.t.connectionRetrying} onRetry={retryUsers} busy={usersRetrying} bind:retryBtn={usersRetryBtn} />
        {:else if !usersListed && !session.connectionLost}
          <!-- Still asked for: a server waking up takes seconds, and the page said nothing (§260) — under the connection
               dialog nothing is asked. As tall as a row of profiles; late enough not to flash where the answer comes at
               once. It takes no focus, the first profile does. -->
          <div in:uiFade|global={{ delay: 300 }} class="h-56 flex items-center">
            <div class="w-16 h-16 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          </div>
        {/if}

        <!-- The other ways in, and the way back to the servers: one row of quiet buttons -->
        <div class="flex flex-wrap justify-center gap-4 mt-6">
          <button bind:this={manualBtn} onclick={openManualLogin} class={QUIET_BTN}>
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>
            </svg>
            {i18n.t.manualLogin}
          </button>
          <button bind:this={qcBtn} onclick={startQuickConnect} class={QUIET_BTN}>
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z"/>
            </svg>
            {i18n.t.quickConnect}
          </button>
          <button onclick={onSwitchServer} class={QUIET_BTN}>
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01"/>
            </svg>
            {i18n.t.switchServer}
          </button>
        </div>

        {#if loginError}<p class="text-red-400 font-semibold">{loginError}</p>{/if}
      {/if}

    </div>
  </div>
{/if}
