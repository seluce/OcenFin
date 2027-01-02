<script>
  import { i18n, plural, baseLang } from '../i18n.svelte.js';
  import { isBackKey, isRepeatedEnter, mediaKey, focusOnMount, authHeaders, dlog, episodeCode, itemLength, frameRateLabel, bitrateLabel, endsAtLabel, timeOfDay, popIcon, perfEnabled, uiFade, dropTrapOnOutro, trapOnReopen, getItemImageUrl, hint, hideHints, isSpoiler, PGS_CODECS, VOBSUB_CODECS, CLIENT_SUB_CODECS, GRAPHIC_SUB_CODECS, asSubSize, asSubPosition, SUB_STEPS, subtitleTextStyle, loadSubtitleFont, asHdrDim, DIALOG, LIST_MAX } from '../utils.js';
  import { setFavorite, holdsTitles, sending } from '../marks.js';
  import { rememberChoice, matchRememberedAudioIndex, matchRememberedSubtitleIndex, pickDefaultTracks, pickReplaySubtitle, tracksAsIn, orderTracks } from '../trackmemory.js';
  import { trackLabels, soundLabel, videoCodecLabel, languageName, isForcedTrack } from '../tracklabel.js';
  import { session } from '../session.svelte.js';
  import { titleText } from '../ahead.js';
  import { filmParts, asFile, fileNow, noteFile } from '../parts.js';
  import { getPlaybackInfoFast, refusalText, prefetchPlaybackInfo, peekPlaybackInfo, startParams, resolveStream, externalSubtitleUrl, graphicSubtitleUrl, assSubtitleUrl, playbackPlan, subtitleBurns, audioTranscodes, tvSwitchesAudio, fileAudioStreams, hdrPicture, transcodeTargets, defaultAudioIndex, PLAY_METHODS } from '../playback.js';
  import { sendSyncCommand, setSyncQueue, sendSyncBuffering, sendSyncReady, syncNow } from '../syncplay.js';
  import { PgsRenderer, VobSubRenderer, initWasm, warmup } from 'libbitsub';
  import assRegular from 'jassub/dist/default.woff2?url';           // Liberation Sans, JASSUB's own …
  import assBold from '../fonts/liberationsans-bold.woff2?url';     // … and its bold sister, see startLibass()
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import AddToPicker from './AddToPicker.svelte';
  import EpisodeCard from './EpisodeCard.svelte';
  import SeasonChips from './SeasonChips.svelte';
  import Ring from './Ring.svelte';
  import { cardSteps } from '../cardsteps.svelte.js';
  import { lookahead } from '../lookahead.js';
  import { diagVideoFrames } from '../diag.js';

  let {
    item,
    selectedAudioIndex,
    selectedSubtitleIndex,
    mediaSourceId = null,   // chosen version (FullHD/4K); null = server default
    pickTracks = false,     // App: nobody chose tracks for this title → pick them by the shared rule; 'card': started from a card (sourceForPick)
    selectedUser,
    playbackPrefs = { autoSkipIntro: false, autoSkipRecap: false, autoSkipCredits: false },
    use24h = true,   // time format (from the setting) for the clock in the Player
    showClock = true, // show the clock in the Player (follows the display setting)
    showChapters = false, // chapter markers on the bar (opt-in)
    seekBack = 10,        // jump of ◄ and the rewind button in seconds (per profile, CODE-HEALTH §97)
    seekForward = 30,     // jump of ► and the forward button
    autoPlayStreak = 0,   // "still watching?": episodes auto-started without interaction (from App)
    syncPlayOpen = false, // SyncPlay modal open (from App) → pause playback meanwhile …
    inSyncGroup  = false, // … except in an active group: then do NOT pause locally
    syncCommand = null,   // last received SyncPlayCommand (from App)
    syncQueue   = null,   // current group queue state (from App)
    queueActive = false,  // "play all" queue active (from App) → next/prev follow the queue
    queueNext = null,     // next queue element (null = end of queue → normal end of playback)
    queuePrev = null,     // previous queue element
    remoteCommand = null, // admin remote control (dashboard) (from App)
    spoilerProtection = false, // the episode list blurs what was not started yet, as the title page does
    onExit, onPrev, onNext, onSyncplay, onLibChanged,   // callback props (instead of events)
    onPlayState,          // reports the playback status to App (for the screensaver: paused → allowed)
    onStopped,            // (item) — the Stopped report has its answer: the server knows where the title was left (§256)
    onFinished,           // (item) — watched to the end, after the Stopped report (a shared profile's members, §208)
  } = $props();

  // May this profile manage collections? (Policy.EnableCollectionManagement comes with the login user.
  //  Only hide on an explicit false → a missing field stays visible, with the 403 fallback.)
  const canManageCollections = $derived(selectedUser?.Policy?.EnableCollectionManagement !== false);

  let videoElement;
  let playerContainer;
  let settingsPanel = $state();       // bind for auto-focus on webOS
  let playPauseBtn;        // bind: so ▼ from the bar jumps directly here
  let seekBarEl;           // bind: so Left/Right jumps directly here when the HUD is hidden
  let isPlaying  = $state(false);
  // Report the playback status outward (App suppresses the screensaver only during ACTIVE playback);
  // on unmount/leaving the Player report false reliably, no matter which way you exit.
  $effect(() => {
    onPlayState?.(isPlaying);
    return () => onPlayState?.(false);
  });
  let currentTime = $state(0);
  let duration    = $state(0);

  // Scrubbing
  let isSeeking  = $state(false);
  let seekTime   = $state(0);
  let seekCommitTimer = null;   // batched seeking: jump ONCE only after a short pause
  let displayTime = $derived(isSeeking ? seekTime : currentTime);
  // What the HUD shows of the time (§190). The HUD is only opacity-hidden (it fades), so its readouts stayed live for
  // the whole film: the time, the bar's value and gradient, "remaining" — a style pass per timeupdate (~4/s) and a
  // layout per second behind a HUD nobody saw. While it is hidden they stand still; the moment it shows (or a seek
  // starts) they take the time again. Only the HUD reads this — subtitles, skip prompts and the countdown keep
  // following currentTime.
  let hudLive = $derived(showControls || isSeeking);
  let hudTime = $derived(hudLive ? displayTime : untrack(() => displayTime));
  let seekPct = $derived(duration > 0 ? (hudTime / duration) * 100 : 0);

  // Right time display: tappable, cycles total duration → remaining → end time (subtle, no new element)
  let timeMode = $state('total');
  function cycleTimeMode() {
    timeMode = timeMode === 'total' ? 'remaining' : timeMode === 'remaining' ? 'end' : 'total';
    resetControlsTimeout();
  }
  // 'end' mode: the label only changes when the remaining MINUTES change, so derive from a
  // minute bucket instead of full-resolution currentTime — the HUD is only opacity-hidden, so
  // this derived stays live for the whole film and used to rebuild a Date plus a fresh
  // Intl.DateTimeFormat (toLocaleTimeString with options) ~4×/s. timeOfDay() keeps the formatter per
  // language/format; the ≤59 s bucketing error is well inside an estimate that drifts anyway.
  let remainingMin = $derived(duration ? Math.floor(Math.max(0, duration - currentTime) / 60) : 0);
  let rightTimeLabel = $derived.by(() => {
    if (!duration) return formatTime(0);
    if (timeMode === 'remaining') return '-' + formatTime(Math.max(0, duration - hudTime));
    if (timeMode === 'end') { clockNow; return timeOfDay(new Date(Date.now() + (remainingMin + filesToComeMin) * 60000), use24h); }   // clockNow: paused, only the clock moves on (§260)
    return formatTime(duration);
  });

  // Clock (top right, only visible when the controls are shown — saves OLED)
  let clockNow = $state('');
  let clockTimer;
  function updateClock() {
    if (showControls) clockNow = timeOfDay(new Date(), use24h);   // hidden HUD: stands still (§190), set again on show
  }
  $effect(() => { i18n.lang; use24h; showControls; updateClock(); });

  // Loading animation + error state
  let isBuffering = $state(true);
  let playbackError = $state(false);     // shows an error message instead of an endless spinner
  let playbackRefusal = $state(null);    // the server's ErrorCode when it refused outright (setupPlayback)
  let bufferWatchdog = null;

  // If playback REALLY hangs (a stall without an 'error' event), show an error.
  // Important: only if the time has NOT progressed since the watchdog started —
  // otherwise a brief buffering moment in the middle of running playback would falsely
  // trigger an error after 30 s.
  let watchdogAnchor = 0;
  function armBufferWatchdog() {
    clearTimeout(bufferWatchdog);
    watchdogAnchor = videoElement?.currentTime ?? 0;
    bufferWatchdog = setTimeout(() => {
      const progressed = (videoElement?.currentTime ?? 0) > watchdogAnchor + 0.5;
      if (videoElement?.paused) {
        isBuffering = false;          // paused is NOT an error (e.g. user pause at the start / group pause)
      } else if (progressed) {
        isBuffering = false;          // it's playing after all → no error
      } else if (isBuffering) {
        playbackError = true; isBuffering = false;
      }
      bufferWatchdog = null;
    }, 30000);
  }
  function clearBufferWatchdog() { clearTimeout(bufferWatchdog); bufferWatchdog = null; }

  // Micro-dropouts (< ~300 ms) shouldn't flash the spinner → show it delayed.
  let spinnerTimer = null;
  function clearSpinner() { if (spinnerTimer) { clearTimeout(spinnerTimer); spinnerTimer = null; } }

  function onPlayable() {            // canplay / playing
    clearSpinner();
    isBuffering = false;
    playbackError = false;
    clearBufferWatchdog();
  }
  function onWaiting() {             // waiting / stalled
    if (videoElement?.paused) return;   // paused is NOT buffering → no spinner
    armBufferWatchdog();
    if (isBuffering || spinnerTimer) return;
    spinnerTimer = setTimeout(() => {
      spinnerTimer = null;
      if (!videoElement?.paused) isBuffering = true;
    }, 300);
  }
  // Diagnostic logger for <video> lifecycle events
  function vlog(ev, extra) {
    dlog(`[OcenFin] video:${ev}`, { method: playMethod, t: Math.round(videoElement?.currentTime || 0), ...(extra || {}) });
  }
  // If the time is running, playback is running → clear the buffering state reliably.
  function onProgressTick() {
    clearSpinner();
    if (isBuffering) { isBuffering = false; clearBufferWatchdog(); }
  }
  function onVideoError() {
    // The MediaError code helps with diagnosis: 3 = DECODE (codec/decoder),
    // 4 = SRC_NOT_SUPPORTED (format/container), 2 = NETWORK.
    const err = videoElement?.error;
    console.error('[OcenFin] <video> error:', { code: err?.code, message: err?.message, playMethod });
    // The connection broke off: that says nothing about the file, and the transcode below stayed for the rest of the film
    // (§260). So the same stream once more — once per spot, as a file the TV cannot read may report the same code.
    if (err?.code === 2 && playMethod !== 'Transcode' && Math.abs(livePosition() - netRetryAt) > 30) {
      netRetryAt = livePosition();
      console.warn('[OcenFin] connection broke off → the same stream again');
      retryPlayback();
      return;
    }
    // Direct Play failed on the device (e.g. MKV demux/audio not playable) →
    // fall back to transcode ONCE instead of showing the error page immediately.
    // This "try Direct Play first, then transcode" fallback is the standard, robust approach.
    // Not while the server cannot be reached: then this error is no more about the file than the one above.
    if (playMethod !== 'Transcode' && !triedTranscodeFallback && !session.connectionLost) {
      triedTranscodeFallback = true;
      console.warn('[OcenFin] Direct Play failed → forcing transcode fallback');
      clearBufferWatchdog();
      isBuffering = true; playbackError = false;
      resumeFromHere();   // a failure at 1:10:00 restarted the transcode at 0:00
      setupPlayback(selectedAudioIndex, selectedSubtitleIndex, true);
      return;
    }
    // That transcode may only have converted the sound: the picture is passed on as it is, and where the TV cannot
    // decode it (4:2:2, 4K on a Full-HD set) the same picture failed again. Once more with it made anew — for the rest
    // of this Player, Retry included (§260). Not where that picture has already played here (the TV can decode it then),
    // not for a network error, nor with hls.js (the PC's path).
    if (playMethod === 'Transcode' && !sendTargets.video && !pictureAnew && ownPicture < 5 && !hls && err?.code !== 2) {
      pictureAnew = true;
      console.warn('[OcenFin] copied picture failed → the server re-encodes it');
      clearBufferWatchdog();
      isBuffering = true; playbackError = false;
      resumeFromHere();
      setupPlayback(selectedAudioIndex, selectedSubtitleIndex, true);
      return;
    }
    clearBufferWatchdog();
    isBuffering = false;
    playbackError = true;
    flushProgress();          // also save the position on a playback error
  }
  // The rebuilt stream continues where playback stood, not at the resume point the Player opened with. Where nothing has
  // played yet the start's own place stands — in a group that is the group's (§260).
  function resumeFromHere() {
    if (shown) startTicks = Math.round(livePosition() * 10000000);
    resumeApplied = false;
  }
  // Retry builds the stream anew, exactly like a track switch. It used to call load() on the element,
  // which cannot revive a stopped hls.js — and the error page nearly always shows on a transcode,
  // because a Direct Play failure goes to the fallback first — so Retry spun until the watchdog
  // fired again. A stream already on the fallback stays a transcode — one that never got its answer is none.
  function retryPlayback() {
    playbackError = false;
    playbackRefusal = null;
    isBuffering = true;
    resumeFromHere();
    // What the start asked for beside the stream and never got, the server being away: the title played without its track
    // rule, track lists, chapters and next episode (§260). The rule runs again only while nothing has played.
    if (!mediaStreams.length) { if (!shown) _trackMemApplied = false; fetchMediaSources(); }
    if (!introData) { segmentsChecked = false; fetchIntroTimestamps(); }
    if (!seriesEpisodes.length) sending(fetchSeriesEpisodes);
    if (item.PartCount > 1 && !files.length) loadFiles();
    setupPlayback(selectedAudioIndex, selectedSubtitleIndex, triedTranscodeFallback && playMethod === 'Transcode');
    armBufferWatchdog();
  }

  // UI
  let showControls  = $state(true);
  let showSettings  = $state(false);
  let controlOpener = null;        // button that opened the panel/picker → focus returns there
  let pickerMode    = $state(null);        // null | 'collection' | 'playlist' – controls <AddToPicker>
  let wasPlayingBeforePicker = false;
  // Pause when opening the "add" dialog (otherwise it keeps playing in the background) — not in a group, where it paused
  // the film for everybody (§260): there the bar goes meanwhile, and closing brings it back, or OK pressed a hidden button.
  function openPicker(mode) {
    const el = document.activeElement;
    if (el instanceof HTMLElement) controlOpener = el;   // focus back there later
    wasPlayingBeforePicker = isPlaying && !inSyncGroup;
    if (!inSyncGroup) videoElement?.pause();
    pickerMode = mode;
  }
  // SyncPlay modal open → pause like with the picker — but NOT during an active group sync
  // (there a local pause would disturb the synchronization). Resume on close.
  let wasPlayingBeforeSync = false;
  let _prevSyncOpen = false;
  $effect(() => { if (syncPlayOpen !== _prevSyncOpen) { onSyncPlayToggle(syncPlayOpen); _prevSyncOpen = syncPlayOpen; } });
  function onSyncPlayToggle(open) {
    if (open) {
      if (inSyncGroup) return;
      wasPlayingBeforeSync = isPlaying;
      videoElement?.pause();
    } else {
      // Joined while this film was on: with another title in the group, that one is on its way here, and this one going on
      // would become the group's (§260).
      const goesOn = !inSyncGroup || !syncQueue || syncQueue.itemId === item.Id;
      if (wasPlayingBeforeSync && goesOn) videoElement?.play().catch(() => {});
      // Out of one group and into another in here: the film ran on, so no 'play' brings the new one its queue
      else if (inSyncGroup && goesOn && isPlaying && !syncQueueSet) onLocalPlay();
      wasPlayingBeforeSync = false;
      // Focus back into the Player + show the HUD. Without this the focus stays stuck on the
      // closed SyncPlay dialog and the Player no longer accepts inputs. Return it to the button
      // that opened the modal (same rule as the settings panel and the playlist picker), NOT to
      // the container: the container has no focus ring, so with the HUD now visible nothing would
      // look focused.
      resetControlsTimeout();
      tick().then(() => { restoreControlFocus(); controlOpener = null; });
    }
  }

  // ── SyncPlay engine: send local actions + apply received commands ──
  let syncReady        = false;   // send only after a real playback start (prevents sending on the resume seek/autostart)
  let syncQueueSet     = false;   // SetNewQueue for this item already sent/confirmed?
  $effect(() => { if (!inSyncGroup) syncQueueSet = syncReady = false; });   // … to this group: the next one has not heard of it (§260)
  let syncSuppressUntil = 0;      // briefly suppress outgoing sends while a received command takes effect
  // Last applied command (dedupe). App keeps the group's LAST command around, and starting from 0 this
  // Player applied it again on mount — an Unpause at 31:00 from the previous episode started the next
  // one at 31:00 (and, through SetNewQueue's position, the whole group with it), also long after the
  // group was left. A command emitted only moments ago — it arrived while this Player was still
  // loading — is still applied.
  const SYNC_CMD_FRESH_MS = 5000;
  let _appliedSyncSeq  = untrack(() => {
    const c = syncCommand;
    if (!c) return 0;
    // Joining a group that plays nothing is answered with a Stop: a title started right after stood still (§260)
    if (c.Command === 'Stop' && (c.over || syncQueue?.itemId !== item.Id || c.PlaylistItemId !== syncQueue.playlistItemId)) return c._seq;
    const at = new Date(c.EmittedAt || c.When || 0).getTime();
    return Number.isFinite(at) && syncNow() - at < SYNC_CMD_FRESH_MS ? 0 : c._seq;
  });
  let _expectSeekEcho  = false;   // the next 'seeked' comes from a received command or the start's jump → don't send it back (robust even on a slow seek)
  let _lastSyncSeek    = '';      // the Seek applied last
  let syncPlayTimer    = null;    // an Unpause's start still to come
  let syncWaitTimer    = null;    // a stop of the picture that may last
  let _groupWantsPaused = false;  // the group last commanded pause → undo unwanted auto-play (transcode restart)
  let _userPlayIntent  = -Infinity;   // performance.now() of a real user play action (backstop)
  function posTicks() { return Math.round((videoElement?.currentTime || 0) * 10000000); }
  // Where the group is in its title, in ticks: by its last command (an Unpause has run on since), else where it began.
  function groupTicks() {
    const c = syncCommand;
    if (!c || c.PlaylistItemId !== syncQueue.playlistItemId) return syncQueue.positionTicks;
    const since = c.Command === 'Unpause' ? syncNow() - new Date(c.When).getTime() : 0;
    return (c.PositionTicks || 0) + (since > 0 ? since * 10000 : 0);
  }
  // The group has this title on: not stopped since, not long over.
  function groupHasThis() {
    return inSyncGroup && syncQueue?.itemId === item.Id && syncCommand?.Command !== 'Stop'
        && !(item.RunTimeTicks > 0 && groupTicks() >= item.RunTimeTicks);
  }

  // Send a local control event to the group (unless it currently originates from a received command).
  function syncEmit(action) {
    if (!inSyncGroup || !syncReady) return false;
    if (performance.now() < syncSuppressUntil) return false;
    dlog('[SyncPlay] →', action, posTicks());
    sendSyncCommand(session.serverUrl, session.token, action, posTicks());
    return true;
  }
  // To the group's place, never sent back. Before a source is up the start goes there instead (seekToResume).
  function syncJump(pos) {
    if (!sourceLive) { startTicks = Math.round(pos * 10000000); return; }
    _expectSeekEcho = true; videoElement.currentTime = pos; currentTime = pos;
  }
  // The first start in a group sets the queue (the server plays for everyone); later plays = Unpause.
  async function onLocalPlay() {
    if (!inSyncGroup) return;
    // Transcode streams start automatically (and unwanted) after (re)loading. If the group is paused
    // and there's no real user play → pause again, don't report to the group.
    if (_groupWantsPaused && (performance.now() - _userPlayIntent) > 1500) {
      dlog('[SyncPlay] auto-play suppressed (group paused)');
      syncSuppressUntil = performance.now() + 600;
      videoElement?.pause();
      return;
    }
    _groupWantsPaused = false;
    if (syncQueueSet) { syncEmit('Unpause'); return; }
    syncQueueSet = true;
    if (groupHasThis()) { syncReady = true; return; }  // the group already plays this item
    // 'play' comes before the metadata: the element still says 0:00, whatever the start is (§260)
    const from = sourceLive ? posTicks() : startTicks;
    dlog('[SyncPlay] → SetNewQueue', item.Id, from);
    await setSyncQueue(session.serverUrl, session.token, item.Id, from);
    syncReady = true;
  }
  function onLocalPause() { syncEmit('Pause'); }
  // This TV's own jump goes to the group as it begins (§260). Told only once the picture stood there, a paused group had
  // answered the Buffering before it with a Pause at the OLD place, and the jump was taken back.
  function onLocalSeeking() {
    if (_expectSeekEcho) return;
    if (_syncShown && syncEmit('Seek')) _syncReadySent = false;   // its Ready comes with the picture
    else syncReportBuffering();
  }
  function onLocalSeeked() {
    // echo of a received seek → don't send it back; nor what a new stream does before its first Ready (its jump to the start)
    if (!_expectSeekEcho && _syncReadySent) syncEmit('Seek');
    _expectSeekEcho = false;
    syncPictureReady();
  }

  // Buffer handshake: tell the server whether we're ready. Buffering → the group waits; Ready → release.
  let _syncBuffering = false;
  let _syncReadySent = false;
  let _syncShown     = false;   // this stream had its first Ready: a jump from here on is somebody's, not the start's
  // Only for the title the group has on: until the queue names this one, a report would speak for the one before (§260).
  function syncReportBuffering() {
    if (!inSyncGroup || !syncQueue?.playlistItemId || syncQueue.itemId !== item.Id || _syncBuffering) return;
    _syncBuffering = true;
    dlog('[SyncPlay] → Buffering', posTicks());
    sendSyncBuffering(session.serverUrl, session.token, posTicks(), !videoElement?.paused, syncQueue.playlistItemId);
  }
  // `at`: said instead of the element's own position (see the repeated Seek below)
  function syncReportReady(at = posTicks()) {
    clearTimeout(syncWaitTimer);
    if (!inSyncGroup || !syncQueue?.playlistItemId || syncQueue.itemId !== item.Id) return;
    if (!_syncBuffering && _syncReadySent) return;   // nothing new since the last Ready
    _syncBuffering = false; _syncReadySent = _syncShown = true;
    dlog('[SyncPlay] → Ready', at, videoElement?.paused ? 'paused' : 'playing');
    sendSyncReady(session.serverUrl, session.token, at, !videoElement?.paused, syncQueue.playlistItemId);
  }
  // The picture is there — also while paused, when 'playing' never comes: the group then waited for this TV until somebody
  // pressed play a second time (§260).
  function syncPictureReady(at) { if (videoElement?.readyState >= 3 && !videoElement.seeking) syncReportReady(at); }
  // The picture stops while it plays. A new stream or a jump of the group's says so at once; after that the group waits
  // only for a stop that lasts, as with Jellyfin's web client: a start that stutters must not set off the next wait.
  function syncPictureWaits() {
    if (!_syncReadySent) { syncReportBuffering(); return; }
    clearTimeout(syncWaitTimer);
    syncWaitTimer = setTimeout(() => { if (videoElement?.readyState < 3 && !videoElement.paused) syncReportBuffering(); }, 1000);
  }

  // The group begins this title while it is open here: a member started it again, play after a stop, or the answer to this
  // TV's own SetNewQueue (it stands there already). Go to that start and report Ready for the new entry (§260).
  let _syncEntry = untrack(() => syncQueue);
  $effect(() => { if (syncQueue !== _syncEntry) { _syncEntry = syncQueue; untrack(onSyncQueue); } });
  function onSyncQueue() {
    if (!syncQueue?.starts || syncQueue.itemId !== item.Id || !videoElement) return;
    clearTimeout(syncPlayTimer);
    _syncReadySent = false;
    const at = syncQueue.positionTicks / 10000000;
    if (Math.abs((sourceLive ? videoElement.currentTime : startTicks / 10000000) - at) > 0.5) syncJump(at);   // its 'seeked' reports
    else syncPictureReady();
  }

  // The group jumped INTO an intro or recap: someone chose to watch it. This TV's auto-skip must not
  // jump out again — the skip's own seek fell inside the echo window and was never sent on, so this
  // TV sat at the segment's end while everyone else played it.
  function groupSeekedTo(pos) {
    const i = introData?.Introduction;
    if (i?.Valid && pos >= (i.ShowSkipPromptAt ?? 0) && pos <= (i.HideSkipPromptAt ?? 0)) introAutoSkipped = true;
    if (recapSegment && pos >= recapSegment.start && pos < recapSegment.end) recapAutoSkipped = true;
  }

  // Apply a received group command at its "When" time (server clock, see syncNow below).
  function applySyncCommand(cmd) {
    if (!cmd || cmd._seq === _appliedSyncSeq || !videoElement) return;
    _appliedSyncSeq = cmd._seq;
    const command = cmd.Command;
    // Meant for another title: the one before, while this one is still on its way to the group (§260)
    if (command !== 'Stop' && (syncQueue?.itemId !== item.Id || (cmd.PlaylistItemId && cmd.PlaylistItemId !== syncQueue.playlistItemId))) return;
    const pos   = (cmd.PositionTicks || 0) / 10000000;
    // A malformed/absent When from the server yields NaN, which would poison delay AND
    // syncSuppressUntil (performance.now() < NaN is always false → the echo-suppression window silently
    // turns off, and the group can enter a play/pause echo loop). Fall back to "now".
    //
    // syncNow() rather than Date.now(): When is a SERVER timestamp, so it has to be compared
    // against the server's clock. Measuring against the TV's own clock meant a set running a few
    // seconds fast or slow acted that much early or late on every command — the group drifting by
    // exactly the offset. syncNow() is the TV's clock (one that never jumps, §245) plus the measured offset, and that
    // offset stays 0 when it could not be measured, so this reduces to the previous behaviour.
    const whenRaw = cmd.When ? new Date(cmd.When).getTime() : syncNow();
    const when  = Number.isFinite(whenRaw) ? whenRaw : syncNow();
    const delay = Math.max(0, when - syncNow());
    syncSuppressUntil = performance.now() + delay + 600;   // a local window: performance.now(), which no clock change moves (§245)
    dlog('[SyncPlay] ← apply', command, 'pos', Math.round(pos), 'in', delay, 'ms');
    clearTimeout(syncPlayTimer);   // a start still to come gives way to the newer command
    const here = sourceLive ? videoElement.currentTime : startTicks / 10000000;
    if (command === 'Seek') {
      // Everybody owes a Ready now. The very same Seek again means "not close enough" (the server allows 0.5 s): where the
      // file lets the player get no closer, say the group's place, or the two would go on correcting each other.
      const seek = `${cmd.When} ${cmd.PositionTicks}`, again = seek === _lastSyncSeek;
      _lastSyncSeek = seek; _syncReadySent = false;
      if (Math.abs(here - pos) > (again ? 3 : 0.3)) { groupSeekedTo(pos); syncJump(pos); }   // its 'seeked' reports
      else syncPictureReady(again ? cmd.PositionTicks : undefined);
    } else if (command === 'Pause') {
      _groupWantsPaused = true;
      if (Math.abs(here - pos) > 1) { groupSeekedTo(pos); syncJump(pos); }
      videoElement.pause();
    } else if (command === 'Unpause') {
      _groupWantsPaused = false;
      // Everybody plays from `pos` at When (§260); one that comes late: from where the group is by now. Up to a second off,
      // this TV stands until the group passes its place, or starts that much sooner — a jump would cost it the start.
      const to = pos + Math.max(0, syncNow() - when) / 1000;
      let wait = delay;
      if (Math.abs(here - to) > 1) { groupSeekedTo(to); syncJump(to); }
      else wait = Math.max(0, delay + (here - to) * 1000);
      if (wait > 200) videoElement.pause();
      syncSuppressUntil = performance.now() + wait + 600;
      syncPlayTimer = setTimeout(() => videoElement?.play().catch(() => {}), wait);
    } else if (command === 'Stop') {
      _groupWantsPaused = true;
      videoElement.pause();
    }
  }
  $effect(() => { if (syncCommand && syncCommand._seq !== _appliedSyncSeq) applySyncCommand(syncCommand); });

  // ---- Admin remote control (Jellyfin dashboard) ------------------------------------------
  // Initialize to the current state → don't retroactively apply commands sent before opening.
  let _appliedRemoteSeq = untrack(() => remoteCommand?._seq ?? 0);
  $effect(() => { if (remoteCommand && remoteCommand._seq !== _appliedRemoteSeq) applyRemoteCommand(remoteCommand); });
  function applyRemoteCommand(c) {
    if (!c || c._seq === _appliedRemoteSeq) return;
    _appliedRemoteSeq = c._seq;
    const cmd = (c.command || '').toString().toLowerCase();
    dlog('[OcenFin] admin remote:', cmd);
    if (cmd === 'pause') videoElement?.pause();
    else if (cmd === 'unpause') videoElement?.play().catch(() => {});
    else if (cmd === 'playpause') togglePlay();
    else if (cmd === 'stop') { videoElement?.pause(); onExit?.(); }
    else if ((cmd === 'seek' || cmd === 'playfrom') && videoElement) {   // playfrom = "play on this device" for this very title (App, §260)
      const t = Math.max(0, (c.seekTicks || 0) / 10000000);
      if (!sourceLive) startTicks = Math.max(1, c.seekTicks || 0);   // still loading: it starts there (seekToResume; at 0 that does nothing)
      else { videoElement.currentTime = t; currentTime = t; if (cmd === 'playfrom' && !isPlaying) togglePlay(); }
    }
    // Same path as the HUD's own jump buttons: the profile's step, the preview, presses in quick
    // succession adding up to one jump.
    else if (cmd === 'rewind')      skip(-seekBack);
    else if (cmd === 'fastforward') skip(seekForward);
    else if (cmd === 'nexttrack') { if (nextEpisode) goToNextEpisode(true); }
    else if (cmd === 'previoustrack') { goToPrevEpisode(); }
  }
  let settingsTab   = $state('audio');     // 'audio' | 'subtitle' | 'chapters' — which section is shown in the panel
  let controlsTimeout;
  const film = $derived(item.PartOf ?? item);   // what the title is for everybody else: of a film in several files the film (§297)
  let isFavorite = $state(untrack(() => film.UserData?.IsFavorite || false));

  // Playback
  let progressTimer;
  // A started title begins 10 s before the point where it was left (setting, §205)
  // — but a title the group has on begins where the group is (§260): this profile's own point pulled everybody there.
  const resumeTicks = (it) => Math.max(0, (it.UserData?.PlaybackPositionTicks || 0) - (playbackPrefs.resumeRewind ? 10 * 10000000 : 0));
  let startTicks    = untrack(() => (groupHasThis() ? groupTicks() : resumeTicks(item)));

  // The media element is NOT a reliable source of the position once its source has been detached.
  // hls.destroy() runs `media.removeAttribute('src')` followed by `media.load()` (verified in the
  // installed library), and the load algorithm resets currentTime to 0 — measured in Chromium:
  // 3.5 s before, 0 after. Every report taken from the element after that carries position 0, and
  // the Stopped report in onDestroy is exactly such a case: the server reads "stopped at the very
  // beginning", clears the progress and the episode stays UNWATCHED. That is what happened when an
  // episode auto-advanced to the next one — for transcoded titles only, since Direct Play has no
  // hls instance to destroy, which is why it looked as if it depended on how playback was started.
  //
  // So: remember the last position seen while a source was attached, and let positionTicks() decide
  // which of the two to trust. sourceLive is false from just before every teardown until the next
  // source has announced its metadata.
  // Seeded with the resume point, not 0: until the first loadedmetadata there is no live position,
  // and the 'play' event (attachSource calls play() before the metadata) flushed a Progress report
  // right then. With 0 that report wiped the server's resume point on every resumed start, and Back
  // during the spinner sent Stopped at 0 — the title lost its place and left Continue watching (`shown` below
  // holds both back now, §260).
  // The point that was LEFT, not startTicks: that one starts 10 s earlier, and every start given up during the spinner
  // moved the resume point back by them (§207).
  let lastPosition = untrack(() => item.UserData?.PlaybackPositionTicks || 0) / 10000000;   // seconds
  let sourceLive   = false;
  // A start says nothing to the server before its film is there, i.e. before the first metadata (§260): "from the beginning",
  // a phone's start or an old card given up in the spinner put the resume point back with not a second seen, and a film the
  // server refused stood there as playing. Until then no Playing and no Progress, and a Stopped says Failed: the server ends
  // the session and its transcode and leaves the title's marks alone.
  let shown = false;
  const starting = () => !shown;   // the loading ring: late at a start, at once after a pause for data (300 ms late already, onWaiting)

  // Moving on FROM the outro means the episode is finished — even though the player deliberately
  // leaves before the picture ends: the countdown switches about 20 s after the credits start, and
  // "skip credits" jumps there outright. The server derives "watched" from the stopped position and
  // wants 90 % of the runtime by default, which a short episode with a long outro misses, so it
  // would stay unwatched although it was watched through. The final report of this instance
  // therefore carries the END of the runtime.
  //
  // Deliberately NOT an extra "mark played" call: that would race the Stopped report, and a Stopped
  // report arriving afterwards with a lower position leaves the episode watched AND carrying a
  // resume position. One report, and the server's own rule does the rest.
  //
  // Only ever set from the outro. The channel rocker, the colour key, the admin command and the
  // HUD's next-episode button jump from anywhere in the title and must never mark anything.
  let finishedAtOutro = false;
  function runtimeSeconds() {
    const d = videoElement?.duration;
    if (Number.isFinite(d) && d > 0) return d;
    const ticks = (gone ?? item)?.RunTimeTicks || 0;          // the element may already be emptied
    return ticks > 0 ? ticks / 10000000 : 0;
  }
  // Where playback stands, in seconds: the element while a source is live, otherwise the last
  // position seen (the resume point before the first metadata). Everything that rebuilds the stream
  // starts from here — a track switch, the transcode fallback, Retry.
  function livePosition() {
    return sourceLive ? (videoElement?.currentTime ?? lastPosition) : lastPosition;
  }
  function positionTicks() {
    if (finishedAtOutro) {
      const runtime = runtimeSeconds();
      if (runtime > 0) return Math.round(runtime * 10000000);
    }
    return Math.round(livePosition() * 10000000);
  }
  // The film's length, whenever the element has learnt it: a recording still growing or a linked stream says nothing or
  // "endless" at first, and the bar stood without an end ("Infinity:NaN") for the whole film (§286).
  // Not before loadedmetadata: with a length but the position still at 0:00 a recap was "now" for a moment.
  function readDuration() { if (sourceLive && videoElement?.duration > 0) duration = runtimeSeconds(); }
  let resumeApplied = false;   // execute the resume jump only once
  let playSessionId = crypto.randomUUID();  // replaced by PlaybackInfo
  let playMethod    = $state('DirectPlay');         // DirectPlay | DirectStream | Transcode
  let sendTargets   = $state({ video: null, audio: null });   // what a transcode sends instead (info overlay, §192)
  let triedTranscodeFallback = false;       // one-time auto fallback when Direct Play fails on the device
  let pictureAnew   = false;                // the TV cannot decode the file's picture: no Direct Play, no copy of it
  let ownPicture    = 0;                    // seconds the file's own picture has played in this Player, direct or copied
  let netRetryAt    = -Infinity;            // where the connection last broke off (s), see onVideoError
  let hls           = null;                 // hls.js instance (only for transcode/HLS)

  // After 'loadedmetadata', jump to the resume position (the file is seekable then). A transcode already STARTS there
  // (attachSource, §191) — then the element stands at it, or hls.js puts it there itself: no second jump.
  function seekToResume() {
    readDuration();
    if (!resumeApplied && startTicks > 0 && videoElement) {
      resumeApplied = true;
      const at = startTicks / 10000000;
      currentTime = at;   // as seekTo(): until the jump is done a recap from 0:00 was still "now", and OK on its prompt lost the place (§260)
      if (Math.abs(videoElement.currentTime - at) > 0.5) { _expectSeekEcho = true; videoElement.currentTime = at; }
    }
  }

  // ---- Another audio track, switched by the TV (§191) ----
  // On Direct Play the file plays as it is, and the chosen audio track is switched on in the element's own list
  // (audioTracks: the file's tracks in its order — the n-th audio stream of the source is entry n; or the n-th of those
  // the profile plays, as Jellyfin's web client maps, should the list leave the others out). Asked at loadedmetadata and
  // playing, since the list may fill late, and done once it answers; still not matching 3 s after playing → given up.
  // A list that matches neither count, or none at all, cannot be read: then the old way for the rest of this Player — a
  // transcode with that track (tvAudioFailed).
  let tvAudioWant   = -1;      // the audio stream the TV should play out of the file; -1 = nothing to do
  let tvAudioFailed = false;
  let tvAudioTimer  = null;
  let tvAudioNudge  = null;
  // The source's audio streams in the order of the TV's list — all of the file's, or the playable ones; null = neither fits
  function tvAudioOrder(ms, list) {
    const { all, playable } = fileAudioStreams(ms);
    return !list ? null : list.length === all.length ? all : list.length === playable.length ? playable : null;
  }
  // Switch the TV's list to `slot`: the others off first, then the one — the order tried on the B4. A switch while
  // playing may hold the picture: on the B4 the sound drops out for under a second, desktop Chromium 120 (its list is
  // experimental there) stands still for good from the second switch on. So: no progress 2.5 s later, neither paused
  // nor seeking → a seek to the same spot, which restarts it at once. Where the switch runs, it does nothing.
  function enableTvAudio(list, slot) {
    for (let i = 0; i < list.length; i++) if (i !== slot && list[i].enabled) list[i].enabled = false;
    if (!list[slot].enabled) list[slot].enabled = true;
    const v = videoElement;
    if (tvAudioNudge) { clearTimeout(tvAudioNudge); tvAudioNudge = null; }
    if (!v || v.paused || v.readyState < 3) return;
    const t0 = v.currentTime;
    tvAudioNudge = setTimeout(() => {
      tvAudioNudge = null;
      if (v !== videoElement || v.paused || v.seeking || Math.abs(v.currentTime - t0) > 0.3) return;
      dlog('[audio] picture held after the switch → seek to the same spot');
      v.currentTime = v.currentTime;
    }, 2500);
  }
  const tvAudioState = (list) => [...list].map(t => `${t.id}:${t.language || '?'}${t.enabled ? '*' : ''}`).join(' ');
  function applyTvAudio(last = false) {
    if (tvAudioWant === -1 || !videoElement) return;
    const list = videoElement.audioTracks;
    const all = fileAudioStreams(currentMediaSource).all, count = all.length;
    const want = tvAudioWant;
    const settle = () => { tvAudioWant = -1; if (tvAudioTimer) { clearTimeout(tvAudioTimer); tvAudioTimer = null; } };
    if (count < 2 || !all.some(s => s.Index === want)) { settle(); return; }   // nothing to choose from, or not in the file
    const order = tvAudioOrder(currentMediaSource, list);
    const slot = order ? order.findIndex(s => s.Index === want) : -1;
    if (slot !== -1) {
      const was = [...list].findIndex(t => t.enabled);
      if (was !== slot) enableTvAudio(list, slot);
      dlog('[audio] TV list', tvAudioState(list), '→ stream', want, was === slot ? '(already on)' : `(entry ${was} → ${slot})`);
      settle();
      return;
    }
    if (list && !last) {                                               // not (fully) there yet — playing, or 3 s after it
      if (!tvAudioTimer && isPlaying) tvAudioTimer = setTimeout(() => { tvAudioTimer = null; applyTvAudio(true); }, 3000);
      return;
    }
    settle();
    // The file's default needs no switch (the TV starts with it) — only another track falls back
    if (!audioTranscodes(currentMediaSource?.MediaStreams || [], want, currentMediaSource?.Container, false)) return;
    console.warn('[OcenFin] TV audio list unusable', list ? `(${list.length} entries, file ${count})` : '(none)', '→ transcode for audio', want);
    tvAudioFailed = true;
    resumeFromHere();
    setupPlayback(selectedAudioIndex, selectedSubtitleIndex);
  }
  // A switch in the Player's menu: on Direct Play, to a track the TV can take (the rule of playbackPlan), straight in
  // its list — no new stream. false = the caller rebuilds the stream as before.
  function switchTvAudio(index) {
    const ms = currentMediaSource, list = videoElement?.audioTracks;
    if (playMethod === 'Transcode' || !sourceLive || !ms || !list || tvAudioFailed) return false;
    if (audioTranscodes(ms.MediaStreams || [], index, ms.Container)) return false;
    const slot = tvAudioOrder(ms, list)?.findIndex(s => s.Index === index) ?? -1;
    if (slot === -1) return false;
    enableTvAudio(list, slot);
    tvAudioWant = -1;   // a start's switch still waiting must not undo this one
    if (tvAudioTimer) { clearTimeout(tvAudioTimer); tvAudioTimer = null; }
    dlog('[audio] switched on the TV → stream', index, '·', tvAudioState(list));
    return true;
  }

  // Streams
  let mediaStreams   = $state([]);
  let _trackMemApplied = false;   // guard: apply remembered per-series track language only once per mount
  let currentMediaSource = null;   // currently running source – for the instant switch of text subtitles
  let hdrOn = $state(false);        // the TV gets an HDR picture → subtitles at the profile's HDR brightness (§189)
  // The track list of the version that PLAYS. The item-level MediaStreams are the item's own
  // version's (the server fills them from the source whose id is the item's own; 12.x also sorts
  // that one first in MediaSources) — so with a second version chosen in Details, the menu, the
  // default track, the "explicit audio" transcode decision, the subtitle codec and the per-series
  // memory all read the other file, whose stream indexes mean something else. null when no version
  // was chosen or it is not in the list; callers then fall back to the item's own list, which for a
  // single version is the same one.
  function chosenVersionStreams(sources) {
    return (mediaSourceId && sources?.find(s => s.Id === mediaSourceId)?.MediaStreams) || null;
  }
  // The media source a picked start chooses from: the chosen version, else the FIRST — exactly what
  // getPlaybackInfo() then plays, and what Details preselects. List items carry no MediaSources →
  // fetched once.
  async function sourceForPick() {
    let sources = item?.MediaSources;
    if (!sources?.length && item?.Id) {
      const full = await fetchFullItem();
      sources = full?.MediaSources;
      // A card is as old as its list: watched further on the phone since, the title started at the card's place and this
      // player's reports put the server back to it. The answer just came with the place it knows now (§260).
      if (pickTracks === 'card' && full?.UserData) {
        lastPosition = (full.UserData.PlaybackPositionTicks || 0) / 10000000;
        if (!groupHasThis()) startTicks = resumeTicks(full);   // a group's title begins where the group is, set at the start
      }
    }
    if (!sources?.length) return null;
    return (mediaSourceId && sources.find(s => s.Id === mediaSourceId)) || sources[0];
  }
  // The track menu, in the order Details' lists use — the profile's languages first (trackmemory.js, §134)
  let audioMenu    = $derived(orderTracks(mediaStreams, 'Audio', playbackPrefs, baseLang(i18n.lang)));
  let subtitleMenu = $derived(orderTracks(mediaStreams, 'Subtitle', playbackPrefs, baseLang(i18n.lang)));
  let trackNames   = $derived(trackLabels(mediaStreams));   // tracklabel.js, as in Details

  // --- Playback info overlay (opt-in via playbackPrefs.showPlaybackInfo) ----------------------
  let showInfoOverlay = $state(false);
  // ── The plot while paused (2026-12-17) ──
  // Paused for PLOT_AFTER, the picture darkens a little and the title's plot stands under the HUD's title — what the
  // episode was about, for whoever comes back to the sofa. From the Player's one /Items/{id} answer (fetchFullItem), no
  // request of its own. Gone as playback goes on, and never beside something else that speaks: an error, "still
  // watching?", a panel, the playback info (its place), a picker, the SyncPlay dialog, a seek or a spinner. A key press
  // that changes none of that leaves it standing. No setting.
  const PLOT_AFTER = 4000;
  let plotText  = $state('');
  let plotShown = $state(false);
  let plotWanted = $derived(!!plotText && !isPlaying && !isBuffering && !isSeeking && !playbackError && !showStillWatching
    && !showEpisodes && !showSettings && !showInfoOverlay && !pickerMode && !syncPlayOpen && !trackNote?.text && duration > 0 && currentTime < duration - 1);
  $effect(() => {
    if (!plotWanted) { plotShown = false; return; }
    const t = setTimeout(() => { plotShown = true; }, PLOT_AFTER);
    return () => clearTimeout(t);
  });
  let hudTopH         = $state(0);   // the HUD's title row — the info overlay stands below it
  let infoInterval    = null;
  let liveStats       = $state({ bufferAhead: 0, dropped: 0, total: 0, width: 0, height: 0 });
  let infoVideoStream = $derived(mediaStreams.find(s => s.Type === 'Video'));
  let infoAudioStream = $derived((selectedAudioIndex >= 0)
        ? mediaStreams.find(s => s.Index === selectedAudioIndex)
        : (mediaStreams.find(s => s.Type === 'Audio' && s.IsDefault) || mediaStreams.find(s => s.Type === 'Audio')));
  function updateLiveStats() {
    if (!videoElement) return;
    let ahead = 0;
    try {
      const b = videoElement.buffered, t = videoElement.currentTime;
      for (let i = 0; i < b.length; i++) { if (t >= b.start(i) && t <= b.end(i)) { ahead = b.end(i) - t; break; } }
    } catch {}
    let dropped = 0, total = 0;
    try { const q = videoElement.getVideoPlaybackQuality?.(); if (q) { dropped = q.droppedVideoFrames; total = q.totalVideoFrames; } } catch {}
    liveStats = { bufferAhead: Math.round(ahead), dropped, total, width: videoElement.videoWidth || 0, height: videoElement.videoHeight || 0 };
  }
  function toggleInfoOverlay() {
    showInfoOverlay = !showInfoOverlay;
    if (showInfoOverlay) { updateLiveStats(); infoInterval = setInterval(updateLiveStats, 1000); }
    else if (infoInterval) { clearInterval(infoInterval); infoInterval = null; }
  }

  // --- Trickplay: preview thumbnails while seeking (Jellyfin 10.9+) -------------------------
  // Jellyfin delivers tile sheets (e.g. 10×10 thumbnails/image). Per time we compute the
  // correct sheet + the position within it and crop it via background-position. Sheets
  // stay in the browser cache → smooth scrubbing, only reloaded at sheet boundaries.
  let trickplayInfo = $state(null);   // { width, Width, Height, TileWidth, TileHeight, ThumbnailCount, Interval }
  let trickplayMsId = null;
  function parseTrickplay(data) {
    trickplayInfo = null; trickplayMsId = null;
    const tp = data?.Trickplay;
    if (!tp) return;
    // Keyed by media source: take the version that is playing — the one chosen in Details, or with
    // none chosen the server's first, which is what it plays then. Reading MediaSources[0] alone
    // scrubbed a second version (another cut, 4K) with the first one's thumbnails. A version
    // without its own trickplay still falls back to whatever entry exists.
    const srcId = mediaSourceId || data.MediaSources?.[0]?.Id;
    const msId  = (srcId && tp[srcId]) ? srcId : Object.keys(tp)[0];
    const byWidth = msId && tp[msId];
    if (!byWidth) return;
    // The largest up to a fifth of the screen, else the smallest there is: they are drawn at their own size, and a
    // server may keep a second set of 960 px beside Jellyfin's 320 (§260).
    const widths = Object.keys(byWidth).map(Number).filter(n => !isNaN(n)).sort((a, b) => a - b);
    const w = widths.findLast(n => n <= 384) ?? widths[0];
    if (!w || !byWidth[String(w)]) return;
    trickplayInfo = { width: w, ...byWidth[String(w)] };
    trickplayMsId = msId;
  }
  let trickplayTile = $derived((isSeeking && playbackPrefs.trickplay !== false && trickplayInfo && duration > 0) ? computeTrickplayTile(seekTime) : null);
  const trickplayUsable = (tp) => !!(tp?.Interval && tp.TileWidth && tp.TileHeight && tp.Width && tp.Height);
  const thumbAt = (t) => Math.min(Math.max(0, Math.floor((t * 1000) / trickplayInfo.Interval)), (trickplayInfo.ThumbnailCount || 1) - 1);
  const sheetUrl = (sheet) => `${session.serverUrl}/Videos/${item.Id}/Trickplay/${trickplayInfo.width}/${sheet}.jpg?ApiKey=${session.token}&MediaSourceId=${trickplayMsId}`;
  function computeTrickplayTile(t) {
    if (!trickplayUsable(trickplayInfo)) return null;
    const { TileWidth, TileHeight, Width, Height } = trickplayInfo;
    const idx     = thumbAt(t);
    const perTile = TileWidth * TileHeight;
    const local   = idx % perTile;
    return {
      url: sheetUrl(Math.floor(idx / perTile)),
      x: (local % TileWidth) * Width,
      y: Math.floor(local / TileWidth) * Height,
      w: Width, h: Height,
    };
  }
  // The sheets are asked for before the preview needs them (§185): the first press of ◄► showed an empty frame until the
  // sheet of that spot had come, and so did every new sheet a held key reached (one per ~17 min of film at Jellyfin's
  // defaults, every second or two at full scrub speed). While playing the sheet of the spot, while seeking the preview's
  // and the ones either side of it. Kept (url → Image, the last four) so the browser's memory cache holds them.
  const sheetImgs = new Map();
  function preloadSheet(sheet) {
    const last = Math.floor(((trickplayInfo.ThumbnailCount || 1) - 1) / (trickplayInfo.TileWidth * trickplayInfo.TileHeight));
    if (sheet < 0 || sheet > last) return;
    const url = sheetUrl(sheet);
    if (sheetImgs.has(url)) return;
    const img = new Image();
    img.src = url;
    sheetImgs.set(url, img);
    if (sheetImgs.size > 4) sheetImgs.delete(sheetImgs.keys().next().value);
  }
  $effect(() => {
    if (playbackPrefs.trickplay === false || !trickplayUsable(trickplayInfo) || !(duration > 0)) return;
    if (!isSeeking && (!isPlaying || isBuffering)) return;   // not while the start or a jump is still loading video
    const sheet = Math.floor(thumbAt(isSeeking ? seekTime : currentTime) / (trickplayInfo.TileWidth * trickplayInfo.TileHeight));
    const around = isSeeking;
    untrack(() => { preloadSheet(sheet); if (around) { preloadSheet(sheet + 1); preloadSheet(sheet - 1); } });
  });

  // ============================================================
  // PLAYBACK SETUP — PlaybackInfo decides Direct Play vs. transcode
  // ============================================================

  // Fetches the server's decision and attaches the matching source to the <video>.
  // PlaybackInfo failed without a reason → try the file as a static stream.
  // Supersede guard, same idea as subtitleFetchToken: setupPlayback awaits two round trips, and
  // it can be re-entered before the first finishes — the transcode fallback, a hard audio or
  // subtitle switch, a SyncPlay or admin command. Without this the older call could finish last
  // and attach a stale stream over the newer one. Exactly the shape of the library paging race.
  let setupToken = 0;
  async function setupPlayback(audioIndex, subtitleIndex, forceTranscode = false) {
    const mySetup = ++setupToken;
    sourceLive = false;   // the destroy below empties the element — see positionTicks()
    tvAudioWant = -1;
    if (tvAudioTimer) { clearTimeout(tvAudioTimer); tvAudioTimer = null; }
    if (tvAudioNudge) { clearTimeout(tvAudioNudge); tvAudioNudge = null; }
    if (hls) { try { hls.destroy(); } catch {} hls = null; }
    if (!forceTranscode) triedTranscodeFallback = false;   // fresh attempt → allow the fallback again
    try {
      // For the Direct Play decision we need the title's audio tracks. When jumping via
      // "next episode" the episode object (from the lightweight episode list) carries NO MediaStreams →
      // load them once, otherwise the default-audio detection fails and it falsely
      // transcodes (while a direct start from the details plays fine).
      let titleStreams = chosenVersionStreams(item?.MediaSources)
                      || (item?.MediaStreams?.length ? item.MediaStreams : mediaStreams) || [];
      // Its container, for the codec check of an audio track the TV switches itself (§191); unknown → Matroska's list
      let titleContainer = (mediaSourceId && item?.MediaSources?.find(s => s.Id === mediaSourceId)?.Container)
                        || item?.MediaSources?.[0]?.Container || item?.Container;
      if (mediaSourceId && item?.MediaSources?.length > 1) {
        dlog('[tracks] version', mediaSourceId, chosenVersionStreams(item.MediaSources) ? '(its own list)' : '(NOT found → item list)',
             '· audio', titleStreams.filter(s => s.Type === 'Audio').map(s => `${s.Index}:${s.Language || '?'}${s.IsDefault ? '*' : ''}`).join(' '));
      }
      // Started without a choice (a series' play button, play-all, shuffle, SyncPlay): pick the tracks
      // by the rule Details preselects with, once per mount. It needs the item's media source — that
      // carries the server's per-user defaults, which is where the Jellyfin profile's language lands.
      // The per-series memory is part of the rule, so the block further down stands down.
      let picked = false;
      if (pickTracks && !_trackMemApplied) {
        const src = await sourceForPick();
        if (mySetup !== setupToken) return;   // a newer setup started while we fetched
        if (src) {
          const t = startTracks(src, item);
          audioIndex    = t.audio;    selectedAudioIndex    = t.audio;
          subtitleIndex = t.subtitle; selectedSubtitleIndex = t.subtitle;
          if (src.MediaStreams?.length) { titleStreams = src.MediaStreams; titleContainer = src.Container || titleContainer; }
          // Named from here on, as a start from the title page does: the server reads the track indexes only for the
          // version the request names, and decided by its own default track (§260).
          mediaSourceId = src.Id;
          picked = true;
          dlog('[tracks] picked', { audio: t.audio, subtitle: t.subtitle, audioPref: playbackPrefs.audioLanguage,
               subtitlePref: playbackPrefs.subtitleLanguage, smart: !!playbackPrefs.subtitleSmart, serverDefault: src.DefaultAudioStreamIndex });
        }
      }
      if (!titleStreams.length && item?.Id) {
        const full = await fetchFullItem();
        if (full?.MediaStreams?.length) { titleStreams = full.MediaStreams; titleContainer = full.MediaSources?.[0]?.Container || full.Container; }
      }
      // Apply the per-series remembered track language ONCE, on the first setup (mount). Matched by
      // language so it's robust across episodes (track order/index may differ). A later manual switch
      // keeps _trackMemApplied set, so it never overrides the user's own choice.
      if (!_trackMemApplied) {
        _trackMemApplied = true;
        if (pickTracks && !picked && item?.SeriesId && titleStreams.length) {   // the title page's choice stands (§260)
          if (playbackPrefs.rememberAudioTrack) {
            const a = matchRememberedAudioIndex(titleStreams, item.SeriesId);
            if (a != null) { audioIndex = a; selectedAudioIndex = a; }
          }
          if (playbackPrefs.rememberSubtitleTrack) {
            const st = matchRememberedSubtitleIndex(titleStreams, item.SeriesId);
            if (st != null) { subtitleIndex = st; selectedSubtitleIndex = st; }
          }
        }
      }
      // What to ask the server for — the rule Details' media info shows in advance (playback.js): a track
      // other than the file's default that the TV cannot switch itself, or a burned-in subtitle, turns Direct Play
      // off. External text subtitles (VTT overlay) and PGS/VobSub drawn by libbitsub keep it, and switch softly.
      const plan = playbackPlan(titleStreams, audioIndex, subtitleIndex, playbackPrefs, forceTranscode || pictureAnew,
                                { container: titleContainer, tv: tvSwitchesAudio && !tvAudioFailed, copyPicture: !pictureAnew });
      const { enableDirectPlay, enableDirectStream, allowAudioStreamCopy } = plan;   // for the log
      dlog('[OcenFin] setupPlayback →', { item: item?.Name, audioIndex, subtitleIndex, enableDirectPlay, enableDirectStream, allowAudioStreamCopy, tvAudio: plan.tvAudio, forceTranscode });
      if (mySetup !== setupToken) return;   // a newer setup started while we fetched the streams
      const info = await getPlaybackInfoFast(startParams({ userId: selectedUser.Id, itemId: item.Id, audio: audioIndex, subtitle: subtitleIndex, mediaSourceId, plan }));
      if (mySetup !== setupToken) return;   // superseded while PlaybackInfo was in flight
      if (info.playSessionId) playSessionId = info.playSessionId;
      const ms = info.mediaSource;
      currentMediaSource = ms;   // remember for the on-the-fly subtitle switch
      const resolved = resolveStream({ serverUrl: session.serverUrl, token: session.token, itemId: item.Id, mediaSource: ms, audioStreamIndex: audioIndex, subtitleStreamIndex: subtitleIndex });
      playMethod = resolved.method;
      // What the server sends instead of the file's picture and sound — the rule Details' media info reads too
      const sent = ms?.MediaStreams?.length ? ms.MediaStreams : titleStreams;
      const sentAudio = audioIndex !== -1 ? audioIndex : defaultAudioIndex(sent);
      sendTargets = transcodeTargets(ms, sent.find(s => s.Type === 'Video'), sent.find(s => s.Type === 'Audio' && s.Index === sentAudio), plan);
      // The file as it is → the TV switches to the chosen audio track once its list is there (applyTvAudio)
      tvAudioWant = resolved.method !== 'Transcode' && tvSwitchesAudio ? audioIndex : -1;
      hdrOn = hdrPicture(ms, resolved.method, sendTargets);
      if (hdrOn) dlog('[OcenFin] HDR picture → subtitles at', asHdrDim(playbackPrefs.subtitleHdrDim) + ' %');
      dlog('[OcenFin] resolveStream →', { method: resolved.method, isHls: resolved.isHls, url: resolved.url });
      // Why does the server transcode? TranscodeReasons names it directly (VideoCodecNotSupported,
      // AudioCodecNotSupported, ContainerBitrateExceedsLimit, SubtitleCodecNotSupported …).
      // As warn → always lands in the log buffer, even without debug mode.
      if (resolved.method === 'Transcode') {
        const reasons = ms?.TranscodeReasons;
        console.warn('[OcenFin] Transcode —', (Array.isArray(reasons) && reasons.length) ? reasons.join(', ') : 'reason not reported');
      }
      await attachSource(resolved.url, resolved.isHls);
      if (mySetup !== setupToken) return;
      applySubtitleOverlay(selectedSubtitleIndex, ms);   // not the one asked with: another may have been chosen since (§260)
    } catch (e) {
      if (mySetup !== setupToken) return;
      // After a track switch the old stream still plays, and went on with its sound behind the error page (§260). The
      // pause is this TV's alone, not the group's.
      if (e?.name === 'TimeoutError' || e?.code) { syncSuppressUntil = performance.now() + 600; videoElement?.pause(); }
      // No answer at all (utils.js' time bound, §157): the stream would wait on the same silent server, and a <video>
      // has no bound of its own — the spinner stayed for good. Say so, with Retry.
      if (e?.name === 'TimeoutError') { isBuffering = false; playbackError = true; return; }
      // A refusal with a reason (getPlaybackInfo): the server said no — a direct-play attempt would be
      // refused just the same. Show why.
      if (e?.code) {
        console.warn('[OcenFin] PlaybackInfo refused:', e.code);
        playbackRefusal = e.code;
        isBuffering = false; playbackError = true;
        return;
      }
      console.error('PlaybackInfo failed, falling back to Direct Play:', e);
      playMethod = 'DirectPlay'; sendTargets = { video: null, audio: null };
      hdrOn = hdrPicture({ MediaStreams: chosenVersionStreams(item?.MediaSources) || item?.MediaStreams }, 'DirectPlay');
      const url = `${session.serverUrl}/Videos/${item.Id}/stream?static=true&ApiKey=${session.token}` +
                  (mediaSourceId ? `&mediaSourceId=${mediaSourceId}` : '') +   // the version chosen, not the item's own (§260)
                  (audioIndex !== -1 ? `&AudioStreamIndex=${audioIndex}` : '');
      await attachSource(url, false);
      // The chosen subtitle too, from the title's own list — a PGS or VobSub one stays away, its address comes with the
      // answer that failed. currentMediaSource stays unset: choosing a track then asks the server again (§260).
      const of = (list) => list?.find(s => s.Id === mediaSourceId) || list?.[0];
      const source = of(item?.MediaSources) || of((await fetchFullItem())?.MediaSources);
      if (mySetup === setupToken) applySubtitleOverlay(selectedSubtitleIndex, source);
    }
  }

  // Attaches a source to the video. HLS via hls.js, if the browser can't do HLS natively.
  async function attachSource(url, isHls) {
    if (!videoElement) return;
    isBuffering = true;
    playbackError = false;
    _syncReadySent = _syncShown = _expectSeekEcho = false;   // a new stream: the group hears of it once its picture is there

    const nativeHls = videoElement.canPlayType('application/vnd.apple.mpegurl');
    // A transcode STARTS where playback resumes (§191). From 0 the player asked for the first segment, and the jump at
    // loadedmetadata then made the server stop that transcode and start a second one there. hls.js takes the position
    // as startPosition, the TV's own HLS player as a media fragment (#t=, as Jellyfin's web client hands it over on
    // webOS); seekToResume() finds the element there and does not jump again — or jumps, should a player ignore it.
    // The B4 answers "maybe" here and plays HLS itself (tried 2026-12-01): hls.js is the PC's path. Chromium's own
    // player asks the first segment despite #t= — so on the TV this probably saves only the second seek.
    const startAt = isHls && !resumeApplied && startTicks > 0 ? startTicks / 10000000 : -1;
    if (isHls) dlog('[OcenFin] HLS via', nativeHls ? 'the TV\'s player' : 'hls.js', startAt > 0 ? `from ${Math.round(startAt)} s` : 'from the start');
    if (isHls && !nativeHls) {
      const mySetup = setupToken;
      try {
        const Hls = (await import('hls.js/light')).default;
        if (mySetup !== setupToken) return;   // left, or set up anew, while the file loaded (§260)
        if (Hls.isSupported()) {
          // More look-ahead buffer (60 s, up to 120 s on a free network) → more robust against dropouts on
          // a slow network/server. Keep backBufferLength small.
          hls = new Hls({ maxBufferLength: 60, maxMaxBufferLength: 120, enableWorker: true, backBufferLength: 30, startPosition: startAt });
          hls.loadSource(url);
          hls.attachMedia(videoElement);
          hls.on(Hls.Events.ERROR, (_e, data) => {
            // Detailed diagnostics: type, detail, codec hint, HTTP status
            console.error('[OcenFin] hls.js error:', {
              type: data?.type, details: data?.details, fatal: data?.fatal,
              reason: data?.reason || data?.err?.message,
              httpStatus: data?.response?.code, url: data?.url,
            });
            if (data?.fatal) onVideoError();
          });
        } else {
          videoElement.src = url;   // last attempt native
        }
      } catch (err) {
        console.error('hls.js could not be loaded:', err);
        videoElement.src = url;
      }
    } else {
      videoElement.removeAttribute('src');
      videoElement.src = startAt > 0 ? `${url}#t=${startAt.toFixed(3)}` : url;   // Direct Play or native HLS player
      videoElement.load();
    }
    armBufferWatchdog();
    videoElement.play().catch(() => {});
  }

  // Render external text subtitles ourselves: fetch the VTT (Jellyfin allows CORS) and
  // parse it instead of setting a <track>. A cross-origin <track> is blocked by the browser,
  // and webOS renders native cues unreliably anyway. This way we have full control.
  let subtitleCues = $state.raw([]);       // [{ start, end, text }] in seconds
  // Subtitle offset: applies to ALL THREE render paths — our own text overlay (VTT/SRT/ASS-to-VTT),
  // ASS via libass (JASSUB), and graphic tracks (PGS/VobSub) via libbitsub. Each shifts natively, so
  // no overlay is ever rebuilt: JASSUB and libbitsub read their timeOffset on every frame.
  // + = subtitles later (delayed), − = earlier. Reset per track/title; deliberately NOT saved
  // (it's content-specific).
  let subtitleOffset = $state(0);
  function adjustSubtitleOffset(delta) {
    subtitleOffset = Math.round(Math.max(-10, Math.min(10, subtitleOffset + delta)) * 10) / 10;
    // libass draws at mediaTime + timeOffset → the sign is inverted against ours, as with libbitsub
    // below. Paused, desktop's native rVFC asks for no frame, so repaint once (webOS's stand-in keeps asking).
    if (assRenderer) {
      assRenderer.timeOffset = -subtitleOffset;
      if (videoElement?.paused) assRenderer.resize(true).catch(() => {});
    }
    // libbitsub looks its cues up at mediaTime + timeOffset, so the SIGN IS INVERTED against our
    // convention. Its setter draws again at once, so an adjustment lands while paused too:
    // currentTime stays put, the cue moves (or goes, since 2.0.1).
    if (graphicRenderer) graphicRenderer.timeOffset = -subtitleOffset;
  }
  // In the app's language: "+0,5 s" in German, "+0.5 s" in English (it used to force the comma).
  function formatOffset(s) {
    return i18n.t.secs.replace('{n}', s.toLocaleString(i18n.lang || 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' }));
  }
  let subtitleFetchToken = 0;      // ignores responses from a superseded switch
  let subFetch = null;             // the request for the track's file (AbortController): given up with the next switch and on leaving (§282)
  let graphicRenderer = $state(null);      // libbitsub instance for the currently visible graphic-subtitle overlay
  let graphicObjectUrl = null;             // blob: URL of the prefetched track → revoked on dispose
  // Render graphic subtitles client-side? Only if enabled AND not everything is burned in anyway.
  let clientGraphicRender = $derived(playbackPrefs.pgsRendering && !playbackPrefs.burnSubtitles);
  // Render ASS/SSA in their original look (libass)? Off → plain text overlay, both Direct Play.
  let assRenderer = null;           // JASSUB instance — see applyAssSubtitle
  let assSourceId = null;           // the media source it was built for: its attachments are the fonts
  let assTrack    = -1;             // the track it draws
  let assActive   = $state(false);  // ASS overlay live → the offset control applies
  let clientAssRender = $derived(playbackPrefs.assRendering && !playbackPrefs.burnSubtitles);

  // Text subtitle styling (ONLY for the .subtitle-box overlay = WebVTT/SRT): subtitleTextStyle() in utils.js, the one
  // rule the Settings preview uses too (CODE-HEALTH §109). PGS/VobSub take only the size, as a libbitsub scale.
  let subStep = $derived(SUB_STEPS[asSubSize(playbackPrefs.subtitleSize)]);
  // Height (asSubPosition, CODE-HEALTH §100): the box's bottom edge in % of the screen. With the control bar
  // up it never sits lower than above the bar (11rem), so a higher setting stays where it is.
  let subBottom = $derived(asSubPosition(playbackPrefs.subtitlePosition));
  // HDR (§189): the text line takes the step as its colour, PGS/VobSub and ASS as brightness() on their canvases — both
  // children of the root, next to the <video> (data-sub-dim + --sub-dim, the rule at the bottom). One factor, one look
  // for all three.
  let subDim = $derived(hdrOn ? asHdrDim(playbackPrefs.subtitleHdrDim) / 100 : 1);
  let subStyle = $derived(subtitleTextStyle(playbackPrefs, subDim));

  // Subtitle size → libbitsub scaling (applies to PGS AND VobSub, not just VTT).
  function graphicSubScale() { return subStep[1]; }

  // ── Waiting for a subtitle (§271) ──
  // The server takes a subtitle out of the file when it is asked for the first time, and reads the whole file for it: minutes
  // for a big one on a slow disk. The film plays meanwhile, and nothing said where the subtitle was, or that it had failed.
  // Every way a track goes on screen ends in subtitleSettled(), unless a newer one has taken over.
  // Said once per track, not again after every pause for data — and never for a forced one: nobody waits for text there, most
  // films have none for minutes. Its ring in the track menu and a failure still show.
  // Failed behind another app, or while the TV slept: nobody saw it said, so it is asked for once more on coming back.
  let subWaiting = $state(false), subWaitSaid = false, subFailedAway = false;
  function subtitleSettled(ok = true) {
    subWaiting = false; subFailedAway = !ok && document.hidden;
    if (trackNote?.text) trackNote = null;
    if (!ok && !subFailedAway) showNote({ text: 'failed' }, 6000);
  }
  $effect(() => {
    if (!subWaiting || subWaitSaid || isBuffering || playbackError) return;   // while the film loads too, its ring says enough
    const timer = setTimeout(() => { subWaitSaid = true; showNote({ text: 'waiting' }, 6000); }, 3000);
    return () => clearTimeout(timer);
  });

  // Apply subtitle – routes by codec: PGS/VobSub → libbitsub overlay, text → VTT overlay.
  // The offset belongs to the TRACK: reset when another one is chosen, kept when the same track is
  // set up again — an audio switch or the transcode fallback rebuilds the overlay too, and used to
  // throw away a sync the user had just dialled in. The renderers take it over on creation.
  let offsetTrack = null;
  function applySubtitleOverlay(index, ms) {
    replay = null;          // whatever goes on now takes the place of a track shown for a moment (§296)
    subtitleFetchToken++;   // invalidate in-flight VTT fetches (otherwise a text overlay next to graphic/ASS)
    subFetch?.abort(); subFetch = new AbortController();
    const bytes = takeAhead(index);
    if (index !== offsetTrack) { subtitleOffset = 0; offsetTrack = index; }
    subtitleSettled();
    if (index === -1 || !ms) { disposeGraphic(); disposeAss(); subtitleCues = []; return; }
    const stream = (ms.MediaStreams || []).find(s => s.Index === index && s.Type === 'Subtitle');
    subWaiting = true; subWaitSaid = isForcedTrack(stream);
    const codec  = (stream?.Codec || '').toLowerCase();
    const isPgs = PGS_CODECS.includes(codec);
    const isVob = VOBSUB_CODECS.includes(codec);
    const isAss = ['ass', 'ssa'].includes(codec);
    if (stream && clientGraphicRender && (isPgs || isVob)) {
      disposeAss();
      subtitleCues = [];                    // no VTT overlay alongside
      applyGraphicSubtitle(stream, bytes);  // the old renderer out first, then the new one
    } else if (stream && isAss && clientAssRender && (stream.DeliveryMethod || '').toLowerCase() !== 'encode') {
      disposeGraphic();
      subtitleCues = [];                    // libass renders itself → no VTT overlay alongside
      applyAssSubtitle(stream, ms, bytes);  // original layout (positions, fonts, typesetting)
    } else {
      disposeGraphic();                     // leaving graphic/ASS → remove the overlay immediately
      disposeAss();
      applyExternalSubtitleIfNeeded(index, ms);   // text → VTT (burned-in graphic → nothing to do)
    }
  }
  // ASS/SSA in their original look via libass: JASSUB, libass compiled to WASM, running in a worker
  // and drawing into its own canvas right after the <video> (CODE-HEALTH §56/§57). It replaced
  // assjs (DOM/CSS) on 2026-10-10 — libass is the reference renderer, so karaoke, \blur, clips and
  // drawings come out as authored, and the main thread only hands frames over. What it needs here:
  //  - a requestVideoFrameCallback that fires: JASSUB renders ONLY from it, and webOS's never calls
  //    back → ensureVideoFrameCallback() first. That, not the "tainted VideoFrame" warning it may log
  //    while probing the colour space, is why it stayed blank when it was first tried.
  //  - fonts: libass matches the name INSIDE a font file. It gets the file's own fonts (MKV
  //    attachments, the ones the subtitle was made with), otherwise Liberation Sans, which has
  //    Arial's metrics, regular and bold (startLibass).
  //  - one instance per media source: switching between its ASS tracks swaps the track in the running
  //    worker. A fresh start measured ~300 ms on the B4 (the first, with the WASM download, ~1 s).
  // If libass cannot start at all, the track still shows — as the plain text overlay.
  async function applyAssSubtitle(stream, ms, bytes) {
    if (!videoElement) return;
    const myToken = ++subtitleFetchToken;   // same guard as the VTT path — see the checks below
    // Not fetched: the track before it went on drawing under this one's name (§260). The same track, set up again after
    // an audio switch, stays.
    const notFetched = () => {
      if (myToken !== subtitleFetchToken) return;
      const stays = !!assRenderer && assTrack === stream.Index;
      if (!stays) disposeAss();
      subtitleSettled(stays);
    };
    let content;
    try {
      if (bytes) content = await bytes.text();   // asked for ahead in the menu
      else {
        const url = assSubtitleUrl({ serverUrl: session.serverUrl, itemId: item.Id, mediaSourceId: ms.Id, stream, token: session.token });
        // The ApiKey is in the URL → a simple GET, no preflight. A signal of its own, so no time bound: the server may
        // extract the track from a large file first (utils.js, §157).
        const res = await fetch(url, { signal: subFetch.signal });
        if (!res.ok) { console.warn('[OcenFin] ASS fetch failed:', res.status); notFetched(); return; }
        content = await res.text();
      }
    } catch (e) { if (myToken === subtitleFetchToken) console.warn('[OcenFin] ASS fetch error:', e?.message); notFetched(); return; }
    // Superseded by a newer switch while we were awaiting? Then stop here. Without this a slow
    // response would set its track AFTER the newer one and win: switching ASS → PGS would end up
    // showing both renderers at once, and ASS → off would bring the subtitle back.
    if (myToken !== subtitleFetchToken) return;
    const fonts = assFontUrls(ms);
    if (!fonts.length && assNeedsSystemFonts(content)) {
      // libass has only its Liberation Sans here, and that has no glyphs for this script — it would
      // draw boxes. The text overlay goes through the TV's own fonts, which cover it.
      dlog('[OcenFin] ASS in a script without a font in the file → text overlay:', stream.Index);
      disposeAss();
      applyExternalSubtitleIfNeeded(stream.Index, ms);
      return;
    }
    ensureVideoFrameCallback();               // webOS: a rVFC that fires, BEFORE JASSUB reads it
    try {
      if (assRenderer && assSourceId === ms.Id) {
        // Another track of the same file: swap it in the running worker. Waits for a start still
        // in flight; the newest call sets its track last, so it wins.
        const t0 = performance.now();
        const inst = assRenderer;
        await inst.ready;
        await inst.renderer.setTrack(content);
        if (assRenderer === inst) assTrack = stream.Index;
        if (assRenderer !== inst || myToken !== subtitleFetchToken) return;
        inst.timeOffset = -subtitleOffset;   // the offset belongs to the track: applySubtitleOverlay reset it
        if (videoElement.paused) inst.resize(true).catch(() => {});
        assActive = true;
        subtitleSettled();
        dlog('[OcenFin] ASS track swapped in libass:', stream.Index, Math.round(performance.now() - t0) + ' ms');
        return;
      }
      disposeAss();
      if (await startLibass(content, stream, ms, fonts, myToken)) return;
    } catch (e) {
      // A damaged track, and another one picked meanwhile: that one is waiting for this very renderer.
      if (myToken !== subtitleFetchToken) return;
      console.warn('[OcenFin] libass error:', e?.message || e);
      disposeAss();
    }
    if (myToken === subtitleFetchToken) applyExternalSubtitleIfNeeded(stream.Index, ms);
  }
  const FONT_TYPES = ['font/ttf', 'font/otf', 'font/sfnt', 'font/woff', 'font/woff2', 'application/x-truetype-font',
    'application/vnd.ms-opentype', 'application/x-font-ttf', 'application/x-font-otf', 'application/font-sfnt'];
  // The file's fonts, as URLs: MKV attachments with a font type or extension.
  function assFontUrls(ms) {
    return (ms.MediaAttachments || [])
      .filter(a => FONT_TYPES.includes((a.MimeType || '').toLowerCase()) || /\.(ttf|otf|ttc|woff2?)$/i.test(a.FileName || ''))
      .map(a => {
        const u = a.DeliveryUrl || `/Videos/${item.Id}/${ms.Id}/Attachments/${a.Index}`;
        return /^https?:/i.test(u) ? u : `${session.serverUrl}${u}${u.includes('?') ? '&' : '?'}ApiKey=${session.token}`;
      });
  }
  // Does the dialogue use a script JASSUB's Liberation Sans cannot draw? Measured (CODE-HEALTH §58):
  // Latin, Greek, Cyrillic and Hebrew come out right; Arabic, Indic, Thai, CJK and Hangul as boxes.
  // Only the text of Dialogue lines counts — a Japanese title in [Script Info] or a speaker name
  // must not push an English track off libass.
  const SCRIPTS_WITHOUT_FONT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0900-\u0DFF\u0E00-\u0EFF\u1000-\u109F\u1100-\u11FF\u1780-\u17FF\u3040-\u30FF\u3100-\u312F\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
  function assNeedsSystemFonts(content) {
    const dialogue = /^Dialogue:(?:[^,]*,){9}(.*)$/gm;
    for (let m; (m = dialogue.exec(content));) {
      if (SCRIPTS_WITHOUT_FONT.test(m[1].replace(/\{[^}]*\}/g, ''))) return true;
    }
    return false;
  }
  // Starts JASSUB for this media source. true = started or superseded (nothing more to do),
  // false = it could not start → the caller falls back to the text overlay.
  async function startLibass(content, stream, ms, fonts, myToken) {
    const t0 = performance.now();
    let inst = null;
    try {
      const { default: JASSUB } = await import('jassub');   // ~2 MB WASM, fetched with the first ASS track
      if (myToken !== subtitleFetchToken) return true;
      const debug = perfEnabled();
      // No font in the file: Liberation Sans, both weights at once (§268). JASSUB alone brings the regular one, and libass'
      // made-up bold is hard to tell from it; with only the bold one named here, normal lines came bold for a moment.
      // `defaultFont` keeps JASSUB from fetching its own copy again. A file WITH fonts goes on as JASSUB does it: where
      // it brings all it asks for, the two would only slow its start down.
      const own = fonts.length ? { fonts } : { fonts: [assRegular, assBold], defaultFont: 'liberation sans' };
      inst = assRenderer = new JASSUB({
        video: videoElement, subContent: content, ...own,
        queryFonts: false,          // no Local Font Access on webOS
        libassMemoryLimit: 64,      // MB of libass' bitmap cache — the default is far more than a TV needs
        timeOffset: -subtitleOffset,
        debug,                      // frame numbers for the log line below, only with the debug switch on
      });
      assSourceId = ms.Id;
      assTrack = stream.Index;
      if (debug) {
        // One line per 5 s: how long after the request a frame is ready (worker time + round trip).
        let windowStart = performance.now(), n = 0, sum = 0, max = 0, droppedAt = 0;
        inst.debug.onsubtitleFrameCallback = (now, m) => {
          n++; sum += m.frameDelay; if (m.frameDelay > max) max = m.frameDelay;
          if (now - windowStart < 5000) return;
          dlog('[OcenFin] libass:', n + ' frames,', 'ready after ' + (sum / n).toFixed(1) + ' ms avg / ' + max.toFixed(1) + ' ms max,',
               'skipped ' + (m.droppedFrames - droppedAt));
          windowStart = now; n = 0; sum = 0; max = 0; droppedAt = m.droppedFrames;
        };
      }
      await inst.ready;
      // Disposed while starting (destroyed there), or a newer call owns it now — either way done.
      if (assRenderer !== inst || myToken !== subtitleFetchToken) return true;
      assActive = true;
      subtitleSettled();
      dlog('[OcenFin] ASS subtitle via libass:', stream.Index, stream.Codec, fonts.length + ' font(s) from the file,',
           Math.round(performance.now() - t0) + ' ms to ready');
      return true;
    } catch (e) {
      console.warn('[OcenFin] libass failed, showing the text version:', e?.message || e);
      if (inst && assRenderer === inst) disposeAss();
      return false;
    }
  }
  // Remove the ASS overlay (switch to PGS/text/off, player teardown).
  function disposeAss() {
    if (assRenderer) {
      const r = assRenderer;
      assRenderer = null;
      assSourceId = null;
      r.destroy().catch(() => {});   // removes its canvas at once, then ends the worker
    }
    assActive = false;
  }
  // webOS reports requestVideoFrameCallback as present (feature detection true) but NEVER calls the
  // callback. The bug is in LG's media integration, not in Chromium → version-independent (on desktop it
  // doesn't occur). JASSUB renders only from it → ASS subtitles run on desktop but never appear on
  // the TV. So on webOS replace rVFC on the <video> with a rAF stand-in that really calls back, with
  // the metadata JASSUB reads (mediaTime, width, height); 60 fps is plenty for subtitles. Idempotent.
  //
  // The check is DELIBERATELY broad (webOSSystem OR the webOS global) and therefore also matches
  // `npm run dev`, because index.html loads public/webOSTV.js there too and it defines
  // window.webOS. So the polyfill is active in browser dev as well — not "webOS only", as this
  // comment used to claim. Left that way on purpose: the failure modes are asymmetric. Patching
  // where it is not needed costs a little timing precision for ASS cues that stay on screen for
  // seconds; NOT patching on a TV whose runtime we failed to detect freezes the subtitles on the
  // first frame — the exact bug this exists for. Narrow it only alongside one shared isWebOS()
  // helper for the whole project (buildDeviceProfile uses webOSSystem + user agent, i.e. a
  // different pair — see CODE-HEALTH §10's deferred list).
  let rvfcPatched = false;
  function ensureVideoFrameCallback() {
    if (rvfcPatched || !videoElement) return;
    if (!window.webOSSystem && !window.webOS) { rvfcPatched = true; return; }  // no webOS → keep native rVFC
    videoElement.requestVideoFrameCallback = function (cb) {
      return requestAnimationFrame((now) => cb(now, {
        presentationTime: now, expectedDisplayTime: now,
        width: videoElement?.videoWidth || 0, height: videoElement?.videoHeight || 0,
        mediaTime: videoElement?.currentTime || 0, presentedFrames: 0, processingDuration: 0,
      }));
    };
    videoElement.cancelVideoFrameCallback = function (id) { cancelAnimationFrame(id); };
    rvfcPatched = true;
    dlog('[OcenFin] requestVideoFrameCallback replaced by rAF polyfill (webOS)');
  }
  function applyGraphicSubtitle(stream, bytes) {
    if (!videoElement) return;
    const url = graphicSubtitleUrl({ serverUrl: session.serverUrl, stream, token: session.token });
    if (!url) {   // the server burns it in (an .idx/.sub pair), or its answer never came
      disposeGraphic(); subtitleSettled((stream.DeliveryMethod || '').toLowerCase() === 'encode');
      dlog('[OcenFin] image subtitle not available (no DeliveryUrl from the server):', stream.Index); return;
    }
    // TV-friendly: STRICTLY SEQUENTIAL. Fully destroy the old renderer before creating the new one,
    // so only one decoder is ever alive. A short gap on a manual switch is acceptable.
    disposeGraphic();
    const codec = (stream?.Codec || '').toLowerCase();
    const t0 = performance.now();   // measure how long fetch+parse takes until the track is usable
    // Asked for ahead in the menu → hand the bytes over directly (a blob: URL is local and instant), otherwise
    // libbitsub loads it itself, and gives up with dispose().
    let mine = null;               // this switch's renderer — see onError
    if (bytes) graphicObjectUrl = URL.createObjectURL(bytes);
    const opts = {
      video: videoElement, subUrl: graphicObjectUrl || url,
      displaySettings: { scale: graphicSubScale(), aspectMode: 'contain' },
      // webOS 26 / KNOWN LIMIT — revisit once the rVFC bug below is gone.
      // 1.12.0 added frameAwareSync (default TRUE): the render loop then runs on
      // requestVideoFrameCallback and picks cues by the presented frame's mediaTime instead of
      // video.currentTime. On webOS that is fatal — see ensureVideoFrameCallback() above: rVFC is
      // reported as present but never fires. libbitsub only feature-detects it (a typeof check in
      // supportsFrameAwareSync); up to 1.12 the loop then stalled after the first frame and the
      // subtitle froze on screen. 1.13.0 added a watchdog that falls back to requestAnimationFrame,
      // but only after ~1 s of advancing playback WITHOUT a callback, and per renderer — i.e. on
      // every track switch and every episode. Measured with a dead rVFC (CODE-HEALTH §52): the first
      // cue came 0.7 s late, then on time. Forcing it off keeps the 1.11 behaviour exactly
      // (requestAnimationFrame + currentTime). No loss either: PGS cues last seconds, so frame-exact
      // selection buys nothing.
      // NOTE: our rVFC polyfill would also satisfy the check, but it is installed in the ASS path
      // only — relying on that call order to keep graphic subtitles alive would be fragile.
      frameAwareSync: false,
      // REQUIRES libbitsub >= 2.0.1: 2.0.0 flashed lines from the film's beginning while a PGS track was still loading and
      // left a VobSub line standing after a paused jump into a gap (CODE-HEALTH §262).
      // And never below 1.11.0: up to 1.10.2 the worker never came up: its inline glue
      // instantiated the WASM with a single `__wbindgen_placeholder__` import while the shipped module
      // needs 10 from './libbitsub_bg.js', the resulting LinkError was swallowed, and the first parse
      // then failed with "reading 'PgsParser'" of null — so every cue was decoded on the main thread,
      // which is what stuttered on the TV. Fixed via altqx/libbitsub#4; 1.11.0 imports the real glue
      // and takes the glue URL from the main thread (bundled builds hash the asset names, so deriving
      // it from the wasm URL doesn't work). Don't downgrade below 1.11.0 — the fallback is silent.
      onWarning: (w) => dlog('[OcenFin] libbitsub notice:', w?.code || w?.message || w, w?.details),
      // Only ITS renderer: a superseded one whose streaming load failed late used to dispose whichever
      // renderer was current — the track just switched to. Since 1.13.0 dispose() aborts that
      // download and a disposed renderer reports nothing; the check stays as the cheap backstop.
      onError: (e) => { console.warn('[OcenFin] libbitsub error:', e?.code || '', e?.message || e); if (!mine || graphicRenderer === mine) { disposeGraphic(); subtitleSettled(false); } },
      onEvent: (ev) => {
        // renderer-change → GRAPHICS backend, only ever 'webgpu' | 'webgl2' | 'canvas2d' (webgl2 on the
        // B4, WebGPU is unavailable there). worker-state.fallback → decoding moved to the main thread.
        if (ev?.type === 'renderer-change') dlog('[OcenFin] libbitsub graphics backend:', ev.renderer);
        else if (ev?.type === 'worker-state') dlog('[OcenFin] libbitsub worker:',
          ev.fallback ? 'main-thread fallback' : (ev.ready ? 'off-main-thread' : 'starting'));
        // 'loaded' comes once per track, with its first piece: PGS shows while the rest is still loading.
        else if (ev?.type === 'loaded') {
          if (!mine || graphicRenderer === mine) subtitleSettled();
          dlog('[OcenFin] libbitsub first cues:', ev.format, 'in ' + Math.round(performance.now() - t0) + ' ms');
        }
        else if (ev?.type === 'indexed' && !ev.partial)
          dlog('[OcenFin] libbitsub complete:', ev.format, 'cues=' + (ev.metadata?.cueCount ?? 0), 'in ' + Math.round(performance.now() - t0) + ' ms');
      },
    };
    try {
      // The codec is known → pick the explicit renderer (no format auto-detection needed).
      mine = graphicRenderer = PGS_CODECS.includes(codec)
        ? new PgsRenderer(opts)
        // VobSub is ALWAYS the server's extracted .mks (the profile's Container sees to that). Loading
        // from a URL, libbitsub tells .mks from an .idx/.sub pair by this name alone — and the
        // DeliveryUrl ends in ".dvdsub", which once sent it looking for an .idx ("MISSING_INPUT").
        : new VobSubRenderer({ ...opts, fileName: 'track.mks' });
      if (subtitleOffset) graphicRenderer.timeOffset = -subtitleOffset;   // kept across a rebuild, sign as in adjustSubtitleOffset
      dlog('[OcenFin] image subtitle via libbitsub:', stream.Index, stream.Codec);
    } catch (e) { dlog('[OcenFin] libbitsub renderer error:', e?.message); disposeGraphic(); subtitleSettled(false); }
  }
  function disposeGraphic() {
    if (graphicRenderer) { try { graphicRenderer.dispose(); } catch {} graphicRenderer = null; }
    if (graphicObjectUrl) { URL.revokeObjectURL(graphicObjectUrl); graphicObjectUrl = null; }
  }
  // ── A track asked for ahead, in the menu ──
  // While the focus stands on its entry, so that OK finds it here: a switch took a second on the B4, most of it the server's
  // (it took the track out of the file for every request then; 12.2 keeps it, CODE-HEALTH §39, item 2 — the time logged below
  // is the gauge). Only tracks drawn here from their own file: ASS, PGS, VobSub.
  // Where the focus RESTS, one at a time, never the track already on screen (§282). Every entry passed used to be loaded, whole
  // and kept: 240 MB on the way past twelve Blu-ray tracks, beside the running film. And while the server was still at the file,
  // the waiting requests held all six connections of plain HTTP — nothing else got through, the film's reports included.
  // Giving one up costs nothing: the first request has the server take ALL tracks out, and it goes on without us.
  let subAhead = null, aheadTimer = null;   // { index, ctrl, blob }, blob once it is in
  let pointed = null;   // the entry a really moving pointer came onto: walking the list with ▼ scrolls entries under a resting one
  function askSubtitleAhead({ Index }) {
    pointed = null; leaveSubtitle();
    if (Index !== selectedSubtitleIndex && Index !== subAhead?.index) aheadTimer = setTimeout(() => loadAhead(Index), 250);
  }
  function pointAtSubtitle(e, stream) {
    if (pointed === stream.Index || !(e.movementX || e.movementY)) return;
    askSubtitleAhead(stream); pointed = stream.Index;
  }
  // The focus goes on. What is in stays, for an OK that comes back to it.
  function leaveSubtitle() {
    clearTimeout(aheadTimer);
    if (subAhead && !subAhead.blob) { subAhead.ctrl.abort(); subAhead = null; }
  }
  function takeAhead(index) {
    leaveSubtitle();
    const blob = subAhead?.index === index ? subAhead.blob : null;
    subAhead = null;
    return blob;
  }
  function loadAhead(index) {
    // From currentMediaSource, as in applySubtitleOverlay: only THOSE objects carry the server's DeliveryUrl, the menu's lack it.
    const ms = currentMediaSource, stream = ms?.MediaStreams?.find(x => x.Index === index && x.Type === 'Subtitle');
    const codec = (stream?.Codec || '').toLowerCase(), graphic = CLIENT_SUB_CODECS.includes(codec);   // what libbitsub can render
    const url = graphic && clientGraphicRender ? graphicSubtitleUrl({ serverUrl: session.serverUrl, stream, token: session.token })
      : ['ass', 'ssa'].includes(codec) && clientAssRender ? assSubtitleUrl({ serverUrl: session.serverUrl, itemId: item.Id, mediaSourceId: ms.Id, stream, token: session.token })
      : null;
    if (!url) return;
    // libbitsub's worker and its WASM meanwhile: once per app session (a singleton, never ended), the promise its renderer
    // asks for itself. ready() passes a failed start through, hence the catch.
    if (graphic) warmup().catch(() => {});
    const mine = subAhead = { index, ctrl: new AbortController(), blob: null }, t0 = performance.now();
    fetch(url, { signal: mine.ctrl.signal, quiet: true })   // no time bound, as for the ASS file; nobody has picked it yet
      .then(r => r.ok ? r.blob() : Promise.reject(new Error('HTTP ' + r.status)))
      .then(b => { mine.blob = b; dlog('[OcenFin] subtitle prefetch:', index, codec, Math.round(b.size / 1024) + ' kB in ' + Math.round(performance.now() - t0) + ' ms'); })
      .catch((e) => { if (subAhead === mine) { subAhead = null; dlog('[OcenFin] subtitle prefetch failed:', index, codec, e?.message); } });   // asked again with the next focus
  }
  // Apply a size change at runtime live to the running renderer.
  $effect(() => { const sc = subStep[1]; if (graphicRenderer) {
    try { graphicRenderer.setDisplaySettings({ scale: sc }); } catch {}
  } });

  // VTT timestamp "HH:MM:SS.mmm" or "MM:SS.mmm" → seconds
  function parseVttTime(t) {
    const p = t.split(':');
    if (p.length === 3) return (+p[0]) * 3600 + (+p[1]) * 60 + parseFloat(p[2]);
    if (p.length === 2) return (+p[0]) * 60 + parseFloat(p[1]);
    return parseFloat(t);
  }
  // "Tom &amp; Jerry": the server escapes the text when it writes the VTT, tags it does not know (<font face=…>) included —
  // so decoded first, tags out after. A <textarea> decodes and reads no tags itself.
  const entityBox = document.createElement('textarea');
  const unescapeText = (s) => s.includes('&') ? (entityBox.innerHTML = s, entityBox.value) : s;
  function parseVtt(text) {
    const cues = [];
    const blocks = text.replace(/\r/g, '').split('\n\n');
    for (const block of blocks) {
      const lines = block.split('\n').filter(l => l.length);
      const tlIdx = lines.findIndex(l => l.includes('-->'));
      if (tlIdx === -1) continue;
      const times = lines[tlIdx].split('-->');
      const start = parseVttTime(times[0].trim().split(/\s+/)[0]);
      const end   = parseVttTime(times[1].trim().split(/\s+/)[0]);
      const txt = unescapeText(lines.slice(tlIdx + 1).join('\n')).replace(/<[^<>]+>/g, '').trim();
      if (txt && !isNaN(start) && !isNaN(end)) cues.push({ start, end, text: txt });
    }
    return cues;
  }

  // What is on screen at the current time: cues may overlap — a translated sign under a line of dialogue —, so all that
  // run, each text once, the last three at most (karaoke turned into plain text runs dozens). Sorted by start.
  let currentSubtitleText = $derived.by(() => {
    const t = currentTime - subtitleOffset, on = new Set();
    for (const c of subtitleCues) {
      if (c.start > t) break;
      if (t < c.end) on.add(c.text);
    }
    return [...on].slice(-3).join('\n');
  });

  async function applyExternalSubtitleIfNeeded(index, ms) {
    subtitleCues = [];
    const myToken = ++subtitleFetchToken;
    if (!videoElement) return;
    const stream = index === -1 ? null : (ms?.MediaStreams || []).find(s => s.Index === index && s.Type === 'Subtitle');
    const method = (stream?.DeliveryMethod || '').toLowerCase();
    const graphic = GRAPHIC_SUB_CODECS.includes((stream?.Codec || '').toLowerCase());
    if (!stream || method === 'encode' || graphic) { subtitleSettled(); return; }   // burned in or graphic subtitle → no VTT overlay

    const url = externalSubtitleUrl({ serverUrl: session.serverUrl, itemId: item.Id, mediaSourceId: ms.Id, stream, token: session.token });
    try {
      const res = await fetch(url, { signal: subFetch.signal });   // no time bound, as for the ASS file
      if (myToken !== subtitleFetchToken) return;   // superseded
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      if (myToken !== subtitleFetchToken) return;
      // Start-sorted: parseVtt keeps file order, and the lookup relies on it. A cue that reaches a moment into the next
      // is careless timing, not two lines at once — it ends there.
      const cues = parseVtt(text).sort((a, b) => a.start - b.start);
      cues.forEach((c, i) => {
        const next = cues[i + 1];
        if (next && next.start > c.start && c.end - next.start < 0.3) c.end = Math.min(c.end, next.start);
      });
      await loadSubtitleFont(playbackPrefs, cues.map(c => c.text).join(''));   // or the first line jumps into its font (§268)
      if (myToken !== subtitleFetchToken) return;
      subtitleCues = cues;
      subtitleSettled();
      dlog('[OcenFin] subtitles loaded:', subtitleCues.length, 'cues');
    } catch (e) {
      if (myToken !== subtitleFetchToken) return;
      dlog('[OcenFin] subtitle fetch error:', e?.message);
      subtitleSettled(false);
    }
  }

  // Intro Skipper / Media Segments
  let introData = $state(null);
  // "Previously on …": a Recap media segment, { start, end } in seconds. Kept apart from introData on
  // purpose — introData being set is what switches the chapter fallback for intro/credits off, and a
  // server that marks only recaps must not take that fallback away.
  let recapSegment = $state(null);
  let segmentsChecked = $state(false);     // media segments queried → chapter fallback may kick in
  let chapterFallbackDone = false;
  // Neither before the length is known (as nearEnd below): until then the position is 0, and a title resumed at 1:00 asked
  // to skip a recap from 0:00 over its spinner (§260).
  let showSkipIntro = $derived(duration > 0 && introData?.Introduction?.Valid
    && currentTime >= (introData.Introduction.ShowSkipPromptAt ?? 0)
    && currentTime <= (introData.Introduction.HideSkipPromptAt ?? 0));

  // `<` rather than `<=`: after the skip the position sits exactly on the end, and the button must go.
  let showSkipRecap = $derived(duration > 0 && !!recapSegment && currentTime >= recapSegment.start && currentTime < recapSegment.end);
  // ONE skip button for both: a recap usually runs straight into the intro, and one button that just
  // changes its label keeps the focus where it is instead of dropping and re-grabbing it.
  let skipSegment = $derived(showSkipRecap ? 'recap' : showSkipIntro ? 'intro' : null);
  // The prompt asks for SKIP_PROMPT_FOR seconds of playback from where its round began — entering the segment, the
  // recap handing over to the intro, a jump back inside it — then goes, and comes back only with the HUD (unfocused,
  // reachable with ▲ from the bar) for the rest of the segment (§230, as Jellyfin's web and Android TV apps do). Up for
  // the whole intro, focused and white, it was the brightest thing on an HDR screen (issue #44). Counted in film time:
  // a pause holds it, and there is no timer to clear. A pre-effect, so the template reads the new round in the same
  // flush — a recap skipped into the intro keeps its button mounted and focused.
  const SKIP_PROMPT_FOR = 8;
  let skipFrom = $state(0);
  let skipRound = null;
  $effect.pre(() => {
    const seg = skipSegment, t = currentTime;
    if (!seg) { skipRound = null; return; }
    if (seg !== skipRound || t < untrack(() => skipFrom)) { skipRound = seg; skipFrom = t; }
  });
  let skipPrompting = $derived(!!skipSegment && currentTime < skipFrom + SKIP_PROMPT_FOR);
  let activeSkip = $derived(!showEpisodes && !showSettings && (skipPrompting || showControls) ? skipSegment : null);
  // Focus only when it ASKS — brought back by the HUD it waits to be chosen. Read untracked: an attachment re-runs on
  // what it reads, and re-running it would focus again (CLAUDE.md, {@attach}).
  function focusSkipPrompt(node) { if (untrack(() => skipPrompting)) node.focus(); }

  // Outro/credits (media-segments/plugin data) — trigger for auto-skip & auto-play countdown
  let showSkipCredits = $derived(introData?.Credits?.Valid
    && currentTime >= (introData.Credits.ShowSkipPromptAt ?? Infinity));

  // Auto-play the next episode with a countdown overlay.
  // Starts near the end; "auto-skip credits" takes precedence (immediate jump).
  let chapters          = $state([]);
  let nextCountdown     = $state(null);   // remaining seconds (integer, for the text), null = inactive
  // The bar is ONE compositor animation, not a value stepped per tick. Driving a width from a 100 ms
  // interval put it on the main thread twice over: width is a layout property, and the interval
  // competes with video decoding exactly when the player is busiest — buffering the next episode.
  // Starved ticks were what made it move in visible steps. transform:scaleX is composited on this
  // device (proven the hard way in CODE-HEALTH §17, where a transform-driven edge ran AHEAD of a
  // clip-path on the main thread), so the animation keeps its frames even while the main thread is
  // blocked. These three drive it; countdownRun re-issues it, see restartBar().
  let countdownRun     = $state(0);
  let barFrom          = $state(1);                 // scaleX this run starts at
  let barSeconds       = $state(20);                // how long this run lasts (wall clock)
  let countdownTimer    = null;
  let countdownEndTime  = 0;   // countdown target in VIDEO seconds (not wall clock — must pause with the video)
  let lastRemaining     = 0;   // previous tick's remaining, to tell normal decay from a seek
  let countdownDismissed = false; // per episode: don't restart after a cancel, of the countdown or of the earlier card (§260)
  let outroDismissed = $state(false); // manual outro prompt for THIS episode dismissed → stay put
  const COUNTDOWN_FROM  = 20;
  const OUTRO_FALLBACK  = 45;     // without chapter/segment data: show the "next episode" card in the last X s
  const STILL_WATCHING_TIMEOUT = 120;  // "still watching?": closes the Player after X s without a reaction (relieve the NAS)

  // Chapter fallback for intro/credits: kicks in reactively once the media segments returned nothing
  // AND the chapters are loaded (only clearly named chapters, otherwise no prompt).
  $effect(() => { if (segmentsChecked && !chapterFallbackDone && introData === null && chapters.length) {
    chapterFallbackDone = true;
    introData = chaptersToIntroData(chapters);
  } });

  let nearEnd = $derived(duration > 0 && currentTime > 0 && (
    showSkipCredits || (duration - currentTime) <= COUNTDOWN_FROM
  ));
  // Show the "next episode" card (manual): with real credits data from credits start, otherwise
  // as a reliable fallback in the last OUTRO_FALLBACK seconds (even without chapters/segments).
  // The auto-play countdown (nearEnd, 20 s) stays unaffected so content is never cut off.
  let outroPromptActive = $derived(duration > 0 && currentTime > 0 && (
    showSkipCredits || (duration - currentTime) <= OUTRO_FALLBACK
  ));
  // Exactly then ONE outro decision prompt is visible (timer OR manual) → trap focus there.
  // Not over an open panel: the prompts, the countdown and an automatic next title wait until it closes — over the track
  // panel too (§260): the card took the focus out of it, and the OK meant for a track played the next episode.
  let outroPromptShowing = $derived(!showStillWatching && !showEpisodes && !showSettings && !!upNext && (nextCountdown !== null || (outroPromptActive && !outroDismissed)));
  // An interactive overlay is open → OK should trigger its focused button, not pause. A dismissed prompt is none: the
  // credits kept OK, ▲ and ▼ dead until their end (§207). Nor is the skip prompt the HUD brought back (§230): it is one
  // of the HUD's buttons then, and keys keep the HUD up as on any other.
  let overlayActive = $derived(skipPrompting || showStillWatching || outroPromptShowing);
  // Focus on a prompt's button — not on the bar, a panel in it, or the Player itself.
  function onPrompt() {
    const a = document.activeElement;
    return a !== playerContainer && !!playerContainer?.contains(a) && !a.closest('.hud-shade');
  }
  // OK is the prompt's only while it holds the focus: a jump back inside an intro makes it ask again beside the bar's
  // focused button, and with the bar gone OK pressed that button unseen instead of pausing (§260).
  const overlayHasOk = () => overlayActive && onPrompt();
  // !showStillWatching is essential: when the countdown expires it sets nextCountdown back to null,
  // which would re-trigger this effect and restart the countdown behind the open prompt.
  $effect(() => { if (playbackPrefs.autoPlayNext && !stopAfterThis && nextTitle && !playbackPrefs.autoSkipCredits
         && nearEnd && nextCountdown === null && !countdownDismissed && !showStillWatching && !showEpisodes && !showSettings) {
    startCountdown();
  } });
  // Seeking out of the end region has to cancel a running countdown. The countdown is imperative
  // state, unlike the manual prompt which is derived and disappears on its own — without this it
  // keeps counting toward a target that is now far away ("next episode in 596 seconds").
  $effect(() => { if (nextCountdown !== null && !nearEnd) stopCountdown(); });

  // Lightly prefetch the next episode (only PlaybackInfo/stream URL, no video pre-buffering)
  // so the switch saves the round-trip. Applies only when the parameters match at switch time.
  // Shared helper for BOTH switch paths: countdown AND auto-skip credits.
  // Asked with what the next start will ask with (§193): the shared rule over the next title's own tracks, once warmNext() has
  // them; until then over THIS episode's, as a series' episodes are built alike. One built otherwise just misses the key and
  // asks, as before. `tv` as a fresh Player starts: the fallback of this one (tvAudioFailed) is not carried over.
  function nextStart() {
    const own = nextSource?.id === nextEpisode.Id ? nextSource.source : null;
    const { audio, subtitle } = own ? startTracks(own, nextEpisode === nextPart ? goOnWith(nextPart) : nextEpisode)
                                    : { audio: selectedAudioIndex, subtitle: selectedSubtitleIndex };
    const plan = playbackPlan(own?.MediaStreams || currentMediaSource?.MediaStreams || mediaStreams, audio, subtitle,
                              playbackPrefs, false, { container: (own || currentMediaSource)?.Container });
    // The next start names its version (§260): the first one, which is the episode's own and has its id
    return startParams({ userId: selectedUser.Id, itemId: nextEpisode.Id, audio, subtitle, mediaSourceId: own?.Id || nextEpisode.Id, plan });
  }
  function prefetchNextEpisode() { if (nextEpisode?.Id) prefetchPlaybackInfo(nextStart()); }

  // The next title's subtitle is asked for minutes before its start (§271): the server has it out of the file by then (see
  // subtitleSettled()) and answers at once. Only the asking counts, the answer is dropped as it begins. Once per title, not
  // with "only this episode" on, and nothing where the server has nothing to take out: a file beside the film, one burned in.
  const WARM_NEXT = 300;
  let nextFetch = null;    // AbortController: given up on leaving, the server goes on
  let nextSource = null;   // { id, source } — the next title's own version, for nextStart()
  let nearNext = $derived(duration > 0 && duration - currentTime <= WARM_NEXT);
  $effect(() => {
    if (nearNext && isPlaying && nextEpisode?.Id && !stopAfterThis && nextSource?.id !== nextEpisode.Id) untrack(warmNext);
  });
  async function warmNext() {
    const mine = nextSource = { id: nextEpisode.Id, source: null };
    const stale = () => destroyed || handingOff || nextEpisode?.Id !== mine.id;
    try {
      mine.source = JSON.parse(await titleText(mine.id, selectedUser.Id) || 'null')?.MediaSources?.[0] || null;
      if (!mine.source || stale()) return;
      const params = nextStart(), at = { serverUrl: session.serverUrl, token: session.token, itemId: mine.id, mediaSourceId: mine.source.Id };
      const track = (source) => source?.MediaStreams?.find(s => s.Type === 'Subtitle' && s.Index === params.subtitleStreamIndex);
      const stream = track(mine.source), codec = (stream?.Codec || '').toLowerCase();
      if (!stream || stream.IsExternal || subtitleBurns(stream, playbackPrefs)) return;
      const url = CLIENT_SUB_CODECS.includes(codec) ? graphicSubtitleUrl({ ...at, stream: track((await peekPlaybackInfo(params)).mediaSource) })
        : ['ass', 'ssa'].includes(codec) && clientAssRender ? assSubtitleUrl({ ...at, stream }) : externalSubtitleUrl({ ...at, stream });
      if (!url || stale()) return;
      nextFetch = new AbortController();
      const t0 = performance.now(), res = await fetch(url, { signal: nextFetch.signal, quiet: true });   // no time bound, as for this title's own
      res.body?.cancel().catch(() => {});
      dlog('[OcenFin] next title, subtitle', stream.Index, codec, res.status, 'after', Math.round(performance.now() - t0), 'ms');
    } catch (e) { dlog('[OcenFin] next title, subtitle:', e?.message); }
  }

  function startCountdown() {
    prefetchNextEpisode();
    // Cap the countdown at the video time actually left. After seeking close to the end there can be
    // fewer seconds remaining than COUNTDOWN_FROM — a fixed span would then still claim time left
    // while the video has already ended. Floor + min 1 s so it never outlasts the picture.
    const left = duration > 0 ? Math.max(0, duration - currentTime) : COUNTDOWN_FROM;
    const span = Math.max(1, Math.min(COUNTDOWN_FROM, Math.floor(left)));
    nextCountdown = span;             // immediately visible → the card appears
    lastRemaining = span;
    restartBar(span, span);
    // Count in VIDEO time, not wall clock: pausing has to hold the countdown, and seeking has to
    // shorten it. Note the span can be shorter than the remaining video — with real credits data the
    // countdown deliberately expires before the picture ends, which is what skips the credits.
    countdownEndTime = livePosition() + span;
    // 250 ms is enough now: the text only changes once a second, and the bar is no longer stepped
    // here at all. Four wakeups a second instead of ten, in the busiest moment the player has.
    countdownTimer = setInterval(() => {
      const cur = livePosition();   // not the element's own: 0 while a track switch rebuilds the stream, and back at its place the count was over (§260)
      let remaining = countdownEndTime - cur;
      // Seeking backwards but staying inside the end region: re-anchor instead of counting up.
      if (remaining > span) { countdownEndTime = cur + span; remaining = span; }
      if (remaining <= 0) { stopCountdown(); goToNextEpisode(); return; }
      // A JUMP rather than normal decay means video time and wall clock have parted company — a
      // seek, in either direction. Normal ticking needs NO restart: the compositor is already
      // drawing exactly this ramp, and re-issuing it every tick would bring the stutter back.
      if (Math.abs(remaining - lastRemaining) > 1) restartBar(remaining, span);
      lastRemaining = remaining;
      nextCountdown = Math.ceil(remaining);
    }, 250);
  }

  // (Re)issue the bar animation: start at the fraction that is actually left and run out over the
  // seconds that are actually left. Both the first start and every correction go through here, so
  // there is one rule rather than two. Pausing and buffering are NOT corrections — they stop video
  // time, and animation-play-state stops the bar with it, keeping the two in step for free.
  function restartBar(remaining, span) {
    barFrom    = Math.max(0, Math.min(1, remaining / span));
    barSeconds = Math.max(0.1, remaining);
    countdownRun++;                  // {#key} → a fresh element, the only reliable way to restart
  }
  function stopCountdown() {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = null;
    nextCountdown = null;
  }
  function cancelCountdown() {
    stopCountdown();
    countdownDismissed = true;   // don't show again for this episode
    resetControlsTimeout();
  }
  function onVideoEnded() {
    if (gone) return;   // left already: the film ends inside the player's fade
    // The episode list or the track panel is open: stay on the last frame — closing it comes back here (restoreControlFocus).
    if (showEpisodes || showSettings) return;
    if (nextPart) { goToNextEpisode(); return; }   // the film goes on, whatever is set for what comes after it (§297)
    // "Only this episode": at the end do NOT advance, but close the Player
    // (back to the just-watched episode) — the actual sleep behavior.
    if (stopAfterThis) { onExit?.(); return; }
    // Otherwise advance automatically at the end, if enabled and not cancelled
    if (playbackPrefs.autoPlayNext && nextEpisode && !countdownDismissed) {
      stopCountdown();
      goToNextEpisode();
      return;
    }
    // Only leave when nothing follows at all (movie, last episode, end of queue) — otherwise the
    // player would sit paused on the last frame forever. If a next item DOES exist we stay put:
    // auto-play being off, or a dismissed countdown, is an explicit "don't move on by yourself", so
    // the credits keep running and the user decides via the manual next / skip-outro button.
    // "Only this episode" is handled above and exits regardless — that's its whole purpose.
    // Not while the "still watching?" prompt is up: it waits for an answer and must stay.
    if (!nextEpisode && !showStillWatching) onExit?.();
  }

  // The chapters in order of time, as the marks, the jumps, the list and the preview all read them. `index` is the server's
  // number, which its picture goes by. Meaningless auto-names (timestamps, "Chapter N", plain numbers) become a clean
  // "Chapter N" in the app's language; "Chapter 5: The Arrival" says something and stays.
  let chapterList = $derived(chapters
    .map((c, index) => ({ index, start: c.StartPositionTicks / 10000000, name: (c.Name || '').trim(), tag: c.ImageTag }))
    .sort((a, b) => a.start - b.start)
    .map((c, n) => (!c.name
      || /^\(?\d+\)?[\s:.]*\d{1,2}[:.]\d{2}([:.]\d{2})?([:.]\d{1,3})?$/.test(c.name)   // (01)00:00:00:000 etc.
      || /^(chapter|kapitel|chapitre|capitolo|cap[ií]tulo)\b[\s.:#-]*\d*$/i.test(c.name)
      || /^\d{1,3}$/.test(c.name) ? { ...c, name: `${i18n.t.chapter} ${n + 1}` } : c)));
  // The chapter the shown time lies in, -1 before the first. With half a second to spare: a jump to its start may land just before it
  let chapterNow = $derived(chapterList.findLastIndex(c => c.start <= displayTime + 0.5));

  // Auto-skip (depends on the setting + intro/outro data: media segments, else named chapters).
  // Flags prevent repeated jumping; reset on episode change via the {#key} remount.
  let introAutoSkipped   = false;
  let recapAutoSkipped   = false;
  let creditsAutoSkipped = false;
  $effect(() => { if (playbackPrefs.autoSkipIntro && showSkipIntro && !introAutoSkipped && videoElement) {
    introAutoSkipped = true;
    skipIntro();
  } });
  $effect(() => { if (playbackPrefs.autoSkipRecap && showSkipRecap && !recapAutoSkipped && videoElement) {
    recapAutoSkipped = true;
    skipRecap();
  } });
  $effect(() => { if (playbackPrefs.autoSkipCredits && !stopAfterThis && showSkipCredits && !creditsAutoSkipped && !countdownDismissed && nextTitle && !showStillWatching && !showEpisodes && !showSettings) {
    creditsAutoSkipped = true;
    prefetchNextEpisode();   // this path bypasses the countdown → the fetch runs parallel to the Player remount
    goToNextEpisode();
  } });

  // Series episodes (all seasons) for reliable next/prev navigation across season boundaries
  let seriesEpisodes = $state([]);
  let episodeIndex   = $state(-1);
  holdsTitles(() => [seriesEpisodes]);   // where a title was left: "previous" goes on there (marks.js, §260)
  // "Play all" queue (from App): when active it replaces the series sequence as the source for
  // next/prev. The ENTIRE advancing machinery (outro prompt, countdown, auto-play,
  // onVideoEnded, nexttrack remote, buttons) hangs on these two derivations and
  // thus follows the queue automatically. queueNext === null at the end of the queue → ends normally.
  let prevEpisode = $derived(prevPart ?? (queueActive ? queuePrev : (episodeIndex > 0 ? seriesEpisodes[episodeIndex - 1] : null)));
  let nextByIndex = $derived(queueActive ? queueNext : (episodeIndex >= 0 && episodeIndex < seriesEpisodes.length - 1
                   ? seriesEpisodes[episodeIndex + 1] : null));
  // What ►| and the end lead to: the film's next file first. nextTitle is for what asks or counts down before another title
  // — countdown, outro card, auto-skip, "only this film": a file is none, the film goes on (§297).
  let nextEpisode = $derived(nextPart ?? nextByIndex);
  let nextTitle   = $derived(nextPart ? null : nextByIndex);

  // ── A film in several files (parts.js, §297) ──
  // Each one is played as a title of its own and reported as such. Which one a start goes on in is decided here, before
  // anything is asked of the server for playing — the one place every start passes: title page, card, queue.
  let passedOn = false;        // this file was never started: no report of it
  let files    = $state.raw([]);   // the film's, as titles to play; [] for a title in one file
  let partAt   = untrack(() => item.PartIndex ?? 0);
  let nextPart = $derived(files[partAt + 1] ?? null);
  let prevPart = $derived(files[partAt - 1] ?? null);
  const filesToComeMin = $derived(files.slice(partAt + 1).reduce((n, f) => n + (f.RunTimeTicks || 0), 0) / 600000000);   // for "ends at"
  const partName = (i) => i18n.t.filmPart.replace('{n}', i + 1).replace('{total}', files.length);
  // → false: another file is where the film goes on, and the player is on its way there
  async function loadFiles() {
    const whole = item.PartOf ?? (await fetchFullItem()) ?? item;
    const parts = await filmParts(whole, selectedUser.Id);
    if (destroyed || gone) return false;
    if (!parts.length) return true;
    files = [whole, ...parts].map((f, i) => asFile(whole, f, i));
    if (item.PartOf) noteFile(item);
    if (item.PartIndex != null || inSyncGroup || shown) return true;   // chosen, the group's, or playing already (Retry)
    const now = fileNow(files);
    if (!now) return true;
    handingOff = passedOn = true;
    onNext?.({ episode: pickTracks ? files[now] : goOnWith(files[now], files[now].UserData), resetStreak: true });
    return false;
  }
  // The next file from its beginning, with the tracks of this one
  function goOnWith(file, marks = { ...file.UserData, PlaybackPositionTicks: 0 }) {
    const streams = mediaStreams.length ? mediaStreams : chosenVersionStreams(item.MediaSources) || item.MediaSources?.[0]?.MediaStreams || [];
    return { ...file, UserData: marks, From: { streams, audio: selectedAudioIndex, subtitle: selectedSubtitleIndex } };
  }
  function startTracks(source, title) {
    const rule = pickDefaultTracks(source, { seriesId: title?.SeriesId, prefs: playbackPrefs });
    return title?.From ? tracksAsIn(title.From, source, rule) : rule;
  }
  $effect(() => { if (nextPart && nearEnd) untrack(prefetchNextEpisode); });   // no countdown to do it

  // A film started on its own that belongs to a collection: the collection's next film, offered ONLY
  // by the outro card (CODE-HEALTH §93). Never by the countdown, the end of the video, auto-skip
  // credits, the HUD button, the channel rocker or a colour key — all of those keep reading
  // nextEpisode: a film is a choice, not a continuation, and no one asleep should be handed a
  // three-hour sequel. Asked for once, when the outro begins, so a film start costs nothing.
  // Several collections (a trilogy and a "Marvel" one): the SMALLEST one holding the film decides —
  // it is the actual series. Last film there → no card. Watched or not does not matter: whoever
  // watches part 1 again wants part 2 next. The order is the collection's own (§92), so no SortBy.
  let nextFilm = $state(null);
  let nextFilmAsked = false;
  $effect(() => { if (outroPromptActive && !nextFilmAsked && item.Type === 'Movie' && !nextPart && !queueActive && !inSyncGroup) {
    nextFilmAsked = true;
    fetchNextFilm();
  } });
  async function fetchNextFilm() {
    const t0 = performance.now();
    try {
      const r = await fetch(`${session.serverUrl}/Items/${film.Id}/Collections?UserId=${selectedUser.Id}`, { headers: authHeaders() });
      if (!r.ok || destroyed) return;
      const cols = ((await r.json()).Items || []).filter(c => c.Type === 'BoxSet').slice(0, 4);
      const lists = await Promise.all(cols.map(c =>
        fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${c.Id}&ImageTypeLimit=1&Limit=${LIST_MAX}&EnableTotalRecordCount=false`,
              { headers: authHeaders() })
          .then(res => res.ok ? res.json() : null).then(d => d?.Items || []).catch(() => [])));
      if (destroyed) return;
      const list = lists.filter(l => l.some(x => x.Id === film.Id)).sort((a, b) => a.length - b.length)[0];
      const after = list ? list.slice(list.findIndex(x => x.Id === film.Id) + 1) : [];
      nextFilm = after.find(x => x.Type === 'Movie') || null;   // a series inside a collection is skipped
      dlog('[player] next film', nextFilm?.Id ?? '(none)', 'from', cols.length, 'collections in', Math.round(performance.now() - t0), 'ms');
    } catch { /* optional card */ }
  }
  // What the outro card offers: the next episode/queue title, else the collection's next film.
  let upNext = $derived(nextPart ? null : nextByIndex ?? nextFilm);
  // A film is never called an episode: countdown, card, the ◄|/►| tooltips and the "only this one"
  // switch say "film" whenever the title they name is one — a play-all queue of films included.
  // ◄|/►| name their neighbour, or the title on screen when there is none (disabled button).
  const isFilm = (x) => x?.Type === 'Movie';
  let nextEpisodeImage = $derived(upNext ? getItemImageUrl(upNext, 'landscape') : null);   // still for the compact "up next" thumbnail
  // ...asked for once the next title is known (§185): the card fades in at the end, and its still came only then.
  let nextStill = null;
  $effect(() => {
    const url = nextEpisodeImage;
    if (url && isPlaying) untrack(() => { if (nextStill?.src !== url) { nextStill = new Image(); nextStill.src = url; } });
  });

  // "Only this episode" — one-shot sleep switch (opt-in via playbackPrefs.sleepButton).
  // Blocks ONLY the automatic transitions (outro countdown, video end, auto-skip credits);
  // manual advancing (button/remote) stays allowed. The {#key} remount per episode
  // resets the flag by itself → real one-shot behavior without cleanup.
  let stopAfterThis = $state(false);
  // Only show the button if it can do something: there is a next element AND
  // some auto-advance is active (auto-play OR auto-skip credits, which switch independently).
  let autoAdvanceOn = $derived(!!nextTitle && (playbackPrefs.autoPlayNext || playbackPrefs.autoSkipCredits));
  function toggleStopAfter() {
    stopAfterThis = !stopAfterThis;
    if (stopAfterThis) stopCountdown();   // immediately stop a running auto-play countdown
    resetControlsTimeout();
  }
  // Position in the season for the top-left display: "Episode X of Y". X is the episode's NUMBER, so Y is the season's
  // highest number among the episodes on the server, never their count: with E2 missing, 1, 3 and 4 read "Episode 4
  // of 3" (§159). A double episode counts by its last number and shows both ("Episode 3–4 of 8", as episodeCode()).
  let seasonTotal = $derived.by(() => {
    if (item?.Type !== 'Episode' || item.ParentIndexNumber == null || item.IndexNumber == null) return 0;
    const season = seriesEpisodes.filter(e => e.ParentIndexNumber === item.ParentIndexNumber);
    return season.length ? Math.max(item.IndexNumberEnd ?? item.IndexNumber, ...season.map(e => e.IndexNumberEnd ?? e.IndexNumber ?? 0)) : 0;
  });
  let episodePosition = $derived(seasonTotal > 0
                   ? `${i18n.t.episode} ${item.IndexNumber}${item.IndexNumberEnd > item.IndexNumber ? '–' + item.IndexNumberEnd : ''} ${i18n.t.of} ${seasonTotal}` : '');

  // Info line for the next title: "S2:E1 · 52 min · ends at 11:59" — number, running time and end as the cards and the
  // title page write them (utils.js, §141; it said "S2 · E1"). The end counts from the resume point, where it starts.
  let nextEpisodeMeta = $derived.by(() => {
    if (!upNext) return '';
    const parts = [upNext.Type === 'Episode' ? episodeCode(upNext)
                   : upNext.Type === 'Movie' && upNext.ProductionYear ? String(upNext.ProductionYear) : ''];
    if (itemLength(upNext)) parts.push(itemLength(upNext), endsAtLabel(upNext, use24h));
    return parts.filter(Boolean).join(' · ');
  });

  // ============================================================
  // LIFECYCLE
  // ============================================================

  // "Still watching?" – best practice: NOT time-based, but after
  // several auto-played episodes in a row without interaction. So it only applies to
  // series auto-play (sleep protection) and never interrupts a movie or an actively watched episode.
  // The counter (autoPlayStreak) lives in App.svelte, because the Player resets per episode.
  let showStillWatching = $state(false);
  let interacted = false;   // did the user do anything in THIS episode? (keypress/click/pointer move)
                            // Pointer movement counts on purpose: the Magic Remote has a pointer, so
                            // moving it — e.g. to glance at the clock — means the user is awake. The
                            // prompt is meant for someone who fell asleep, i.e. stopped moving entirely.
  function markInteraction() { interacted = true; }
  function resumeFromStillWatching() {
    showStillWatching = false;
    // The user is awake → advance to the next episode; reset the counter in App.
    // The prompt only ever appears at the outro, and the video is paused there, so this episode is
    // finished for the same reason as in goToNextEpisode.
    if (nextEpisode) {
      if (outroPromptActive) finishedAtOutro = true;
      handingOff = true;
      onNext?.({ episode: nextEpisode, resetStreak: true });
    }
  }

  // If no one reacts to "still watching?", the user has most likely
  // fallen asleep (the prompt only comes after several episodes without interaction). Then
  // close the Player instead of leaving it open all night — this reports stop and disconnects the
  // session so the NAS doesn't stay active permanently. The effect cleanup clears the timer
  // on "continue" (showStillWatching → false), episode change or unmount automatically.
  $effect(() => {
    if (!showStillWatching) return;
    const t = setTimeout(() => onExit?.(), STILL_WATCHING_TIMEOUT * 1000);
    return () => clearTimeout(t);
  });

  onMount(async () => {
    resetControlsTimeout();
    if (playerContainer) playerContainer.focus();

    // Compile the libbitsub WASM early (deduplicated, non-blocking) → the first PGS/VobSub sub doesn't
    // have to wait for the WASM compile. If it fails, libbitsub falls back cleanly later anyway.
    initWasm().then(() => dlog('[OcenFin] libbitsub WASM ready')).catch((e) => dlog('[OcenFin] libbitsub WASM init failed:', e?.message));

    fetchMediaSources();
    fetchIntroTimestamps();
    // next/prev + auto-play + position display (across all seasons). sending(): the marks of the title just left are asked
    // for once this list is there — the server may have read it before it stored where that title was left (§260).
    sending(fetchSeriesEpisodes);

    // Interaction tracking for "still watching?": every deliberate input marks the user as awake.
    window.addEventListener('keydown', markInteraction);
    window.addEventListener('pointermove', markInteraction);
    window.addEventListener('click', markInteraction);
    // Also save the position on app suspend (webOS Home) / close / reload.
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    // PlaybackInfo decides Direct Play vs. transcode; sets the source + HLS if needed.
    // Resume (startTicks) happens client-side after 'loadedmetadata' (seekToResume).
    if (item.PartCount > 1) {
      const here = loadFiles();
      if (item.PartIndex == null && !(await here)) return;
    }
    await setupPlayback(selectedAudioIndex, selectedSubtitleIndex);
    // Gone meanwhile (Back during the spinner, zapping to the next episode): onDestroy has already
    // run, so going on would start two intervals nothing ever clears, each holding this dead instance for days.
    if (destroyed || left) return;
    progressTimer = setInterval(() => { if (isPlaying) { pausedTicks = 0; reportPlaybackProgress(); } else keepTranscode(); }, 10000);
    updateClock();
    clockTimer = setInterval(updateClock, 15000);
  });

  // Where the title is being left, for the title page App brings up now: what the Stopped report is about to tell the server, read
  // by its default rule — watched from 90 % of the runtime on, no place to resume at below 5 % (§260).
  export function leftAt() {
    if (!shown) return null;   // no place reached: the server keeps the one it has
    const ticks = positionTicks(), runtime = item.RunTimeTicks || runtimeSeconds() * 10000000;
    const part = runtime > 0 ? ticks / runtime : 0.5;
    // which file was played last says where the film goes on (fileNow)
    const last = item.PartCount > 1 ? { LastPlayedDate: new Date().toISOString() } : null;
    return { id: item.Id, marks: { ...last, ...(part >= 0.9 ? { Played: true, PlaybackPositionTicks: 0 } : { PlaybackPositionTicks: part < 0.05 ? 0 : ticks }) } };
  }
  // App, as the player starts to fade out: the report goes out NOW, not with the teardown 150 ms later — the title page is
  // up already and shows the state the server has (§256). Direct Play only: a transcode is ended by this report, and
  // the player would still be asking for its segments while it fades. Nothing is reported after it.
  let left = false;
  // The title it leaves with: while the player fades App puts the title page's own title into `item`, and a transcode's
  // report, sent with the teardown after the fade, named that one (§260).
  let gone = null;
  export function leaving() {
    gone ??= item;
    if (left || destroyed || hls || playMethod !== 'DirectPlay') return;
    left = true;
    setupToken++;   // a PlaybackInfo still out attaches nothing any more — its transcode would have had no Stopped (§260)
    if (progressTimer) clearInterval(progressTimer);
    reportPlaybackStopped(true);
  }
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
    setupToken++;   // a setupPlayback still waiting on PlaybackInfo stands down instead of attaching
    window.removeEventListener('keydown', markInteraction);
    window.removeEventListener('pointermove', markInteraction);
    window.removeEventListener('click', markInteraction);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    if (controlsTimeout) clearTimeout(controlsTimeout);
    if (progressTimer)   clearInterval(progressTimer);
    if (countdownTimer)  clearInterval(countdownTimer);
    if (seekCommitTimer) clearTimeout(seekCommitTimer);
    if (clockTimer)      clearInterval(clockTimer);
    if (infoInterval)    clearInterval(infoInterval);
    if (tvAudioTimer)    clearTimeout(tvAudioTimer);
    if (tvAudioNudge)    clearTimeout(tvAudioNudge);
    clearTimeout(syncPlayTimer); clearTimeout(syncWaitTimer);
    if (trackNoteTimer)  clearTimeout(trackNoteTimer);
    clearSpinner();
    clearBufferWatchdog();
    sourceLive = false;   // the destroy below empties the element — see positionTicks()
    if (hls) { try { hls.destroy(); } catch {} hls = null; }
    subtitleFetchToken++;   // a subtitle still loading (JASSUB's first start takes ~1 s) stands down
    subFetch?.abort(); takeAhead(-1); nextFetch?.abort();   // or each title left early keeps a connection for minutes (§282)
    disposeGraphic();
    disposeAss();
    if (!left) reportPlaybackStopped(true);
    // Out of the page a transcode in the browser's own HLS player asked for one segment more after the report, and kept
    // its buffer (§260). Last: the report reads the element's duration.
    try { videoElement?.removeAttribute('src'); videoElement?.load(); } catch { /* webOS can throw on an empty load */ }
  });

  // ============================================================
  // API
  // ============================================================


  // ONE /Items/{id} request per Player: fetchMediaSources (chapters, track lists, trickplay), the
  // picked start's source (sourceForPick) and the title-streams fallback read the same answer — a
  // start from a card used to fetch it twice, up to three times. The Player is remounted per title
  // ({#key} in App), so the answer stays valid for this instance; a failed request is not kept, so a
  // later caller tries again.
  let _fullItemP = null;
  function fetchFullItem() {
    _fullItemP ??= titleText(item.Id, selectedUser.Id)   // asked ahead by the card's focus, mostly (§259)
      .then(text => (text ? JSON.parse(text) : null)).catch(() => null)
      .then(d => { if (!d) _fullItemP = null; return d; });
    return _fullItemP;
  }

  async function fetchMediaSources() {
    try {
      const data = await fetchFullItem();
      plotText = data?.Overview || item.Overview || '';
      if (data) {
        chapters = data.Chapters || [];
        // Track list only for the selection UI (audio/subtitle). The actual
        // delivery (track vs. burned in) is decided by PlaybackInfo in setupPlayback.
        const streams = chosenVersionStreams(data.MediaSources) || data.MediaSources?.[0]?.MediaStreams;
        if (streams) mediaStreams = streams;
        parseTrickplay(data);
      }
    } catch (e) { console.error('fetchMediaSources:', e); }
  }

  async function fetchIntroTimestamps() {
    if (item.Type !== 'Episode') return;
    // 1) Media Segments API (the Intro Skipper plugin and the server's own detection deliver via this).
    //    Query without a type filter and filter ourselves — the Recap segment is read from the same answer.
    try {
      const res = await fetch(`${session.serverUrl}/MediaSegments/${item.Id}`, { headers: authHeaders() });
      if (res.ok) {
        const segs = (await res.json()).Items || [];
        dlog('[OcenFin] media segments:', segs.map(s => s.Type));
        const recap = segs.find(s => s.Type === 'Recap');
        if (recap && recap.EndTicks > recap.StartTicks) {
          recapSegment = { start: recap.StartTicks / 10000000, end: recap.EndTicks / 10000000 };
          dlog('[OcenFin] media segments → recap', Math.round(recapSegment.start), '–', Math.round(recapSegment.end), 's');
        }
        const d = segs.length ? segmentsToIntroData(segs) : null;
        if (d) {
          dlog('[OcenFin] media segments → intro', d.Introduction.Valid, '| outro', d.Credits.Valid);
          introData = d; return;
        }
      } else {
        dlog('[OcenFin] media segments HTTP', res.status);   // e.g. 404 = item not found, 401 = auth
      }
    } catch (e) { dlog('[OcenFin] media segments error:', e?.message); }
    // 2) No segments → chapter fallback (kicks in reactively once chapters are loaded). The old
    //    ConfusedPolarBear plugin endpoint (/Episode/{id}/IntroTimestamps/v1) is no longer asked: not
    //    part of Jellyfin 12's API, and the Intro Skipper plugin delivers through media segments.
    dlog('[OcenFin] no media segments → chapter fallback');
    segmentsChecked = true;
  }

  // Converts media segments (ticks) into the introData structure (seconds). Null if neither intro nor outro.
  function segmentsToIntroData(segs) {
    const T = 10000000;
    const intro = segs.find(s => s.Type === 'Intro');
    const outro = segs.find(s => s.Type === 'Outro');
    if (!intro && !outro) return null;
    const mk = (s) => s ? {
      Valid: true,
      IntroEnd: s.EndTicks / T,
      ShowSkipPromptAt: s.StartTicks / T, HideSkipPromptAt: s.EndTicks / T,
    } : { Valid: false };
    return { Introduction: mk(intro), Credits: mk(outro) };
  }

  // Fallback from named chapters — only unambiguous hits, otherwise null (no false prompt).
  // Whole words, and each in its part of the runtime. The credits match used to be a bare substring,
  // first hit after chapter 0: "Opening Credits" after a cold open, or a scene called "Sending…",
  // counted as the credits — the outro prompt then stood from there to the end, the countdown moved
  // on to the next episode and marked this one watched. The credits are the LAST matching chapter
  // in the second half, never one that names the opening; the intro is the first match in the
  // first third. Without a runtime the position checks stand aside.
  const INTRO_CHAPTER   = /\b(intro(duction)?|opening|vorspann|main titles?|titelsequenz)\b/;
  const CREDITS_CHAPTER = /\b(credits|end ?credits|abspann|ending|outro)\b/;
  function chaptersToIntroData(chs) {
    const T = 10000000;
    const list = chs.map(c => ({ name: (c.Name || '').toLowerCase(), start: c.StartPositionTicks / T }));
    const runtime = (item?.RunTimeTicks || 0) / T;
    const introIdx = list.findIndex(c => INTRO_CHAPTER.test(c.name) && (!runtime || c.start <= runtime / 3));
    const creditsIdx = list.findLastIndex((c, i) => i > 0 && CREDITS_CHAPTER.test(c.name)
      && !INTRO_CHAPTER.test(c.name) && (!runtime || c.start >= runtime / 2));
    const intro = introIdx >= 0 ? {
      Valid: true,
      IntroEnd: list[introIdx + 1]?.start ?? list[introIdx].start + 90,
      ShowSkipPromptAt: list[introIdx].start,
      HideSkipPromptAt: list[introIdx + 1]?.start ?? list[introIdx].start + 90,
    } : { Valid: false };
    const credits = creditsIdx >= 0 ? {
      Valid: true, IntroEnd: list[creditsIdx].start + 60,
      ShowSkipPromptAt: list[creditsIdx].start, HideSkipPromptAt: Infinity,
    } : { Valid: false };
    return (intro.Valid || credits.Valid) ? { Introduction: intro, Credits: credits } : null;
  }

  // All episodes of the series (across seasons, in order) – for next/prev, auto-play and position display
  async function fetchSeriesEpisodes() {
    if (item.Type !== 'Episode' || !item.SeriesId) return;
    try {
      const res = await fetch(
        // IsMissing=false: with "display missing episodes" on in the Jellyfin profile the list holds
        // placeholders without a file, and Next / auto-play landed on the error page. ImageTypeLimit=1: without it
        // EVERY episode carries the tag and BlurHash of every backdrop of the series (§160) — this list is the whole
        // series, asked at every episode start; only the next title's first picture is ever shown.
        `${session.serverUrl}/Shows/${item.SeriesId}/Episodes?UserId=${selectedUser.Id}&IsMissing=false&ImageTypeLimit=1`,
        { headers: authHeaders() }
      );
      if (res.ok) {
        const data     = await res.json();
        seriesEpisodes = data.Items || [];
        episodeIndex   = seriesEpisodes.findIndex(ep => ep.Id === film.Id);
      }
    } catch { }
  }

  // The body of the server's playback session reports — start, progress, stop (§243: written out four times). Each
  // fetch keeps its address and method, which the request audit reads (.claude/api-audit).
  // CanSeek in the first two: left out it counts as false, and an app controlling this TV reads it (§260).
  const sessionBody = (fields) => JSON.stringify({ ItemId: (gone ?? item).Id, ...fields, PlaySessionId: playSessionId });

  async function reportPlaybackStart() {
    try {
      await fetch(`${session.serverUrl}/Sessions/Playing`, { method: 'POST', headers: authHeaders(),
        body: sessionBody({ CanSeek: true, PositionTicks: startTicks, IsPaused: !isPlaying, PlayMethod: playMethod }) });
    } catch { }
  }

  // One report at a time (§198): a server slow to answer would otherwise collect one every 10 s, each holding one of
  // HTTP/1.1's six connections — the ones the stream's segments and the subtitles need.
  let progressOut = false;
  async function reportPlaybackProgress() {
    if (!isPlaying || !videoElement || progressOut || left || !shown) return;
    progressOut = true;
    try {
      await fetch(`${session.serverUrl}/Sessions/Playing/Progress`, { method: 'POST', headers: authHeaders(),
        body: sessionBody({ CanSeek: true, PositionTicks: positionTicks(), IsPaused: false, PlayMethod: playMethod }) });
    } catch { }
    finally { progressOut = false; }
  }

  // Paused, nothing is reported — and a transcode nobody asks for is ended by the server after 60 s, its files deleted, so
  // going on started it anew (§276). Its own call for that, every 30 s; not Progress, which writes the position: a TV left
  // paused would put its old place over the phone's. Not behind another app, and no longer than an hour.
  let pausedTicks = 0;   // of 10 s
  function keepTranscode() {
    if (playMethod !== 'Transcode' || !playSessionId || left || !shown || document.hidden) return;
    if (++pausedTicks % 3 || pausedTicks > 360) return;
    fetch(`${session.serverUrl}/Sessions/Playing/Ping?playSessionId=${encodeURIComponent(playSessionId)}`,
      { method: 'POST', headers: authHeaders(), timeout: 10000, quiet: true }).catch(() => {});
  }

  // Gated on the SESSION, not on the element: by the time this runs in onDestroy the element has
  // been emptied, and bailing out on it would mean never telling the server where we stopped.
  async function reportPlaybackStopped(keepalive = false) {
    if (!playSessionId || passedOn) return;
    const it = gone ?? item;   // read now: the player is on its way out, and `item` can be the next title once the report is answered
    const ticks = positionTicks(), runtime = runtimeSeconds(), goesOn = !!nextPart;   // a file to come: the film is not seen yet (§297)
    try {
      await fetch(`${session.serverUrl}/Sessions/Playing/Stopped`, { method: 'POST', headers: authHeaders(), keepalive,
        body: sessionBody({ PositionTicks: ticks, Failed: !shown }) });
    } catch { }
    onStopped?.(it);
    // The server's own rule for "watched" (90 % by default; the outro reports the end) — App asks the server whether it
    // agreed before it acts on it
    if (!goesOn && runtime > 0 && ticks >= runtime * 9000000) onFinished?.(it.PartOf ?? it);
  }

  // Save the current position immediately (even paused) — `keepalive` lets the request survive the app suspend/
  // teardown and keeps the auth header. For visibilitychange→hidden and playback errors,
  // so the position is never lost (without ending the session — hence Progress, not Stopped).
  function flushProgress() {
    if (!playSessionId || left || !shown) return;
    try {
      fetch(`${session.serverUrl}/Sessions/Playing/Progress`, { method: 'POST', headers: authHeaders(), keepalive: true,
        body: sessionBody({ CanSeek: true, PositionTicks: positionTicks(), IsPaused: !isPlaying, PlayMethod: playMethod }) }).catch(() => {});
    } catch { }
  }

  // The app is backgrounded/suspended (webOS Home, tab switch): flush the position.
  // pagehide = final close/reload → clean Stopped (keepalive survives the teardown).
  // A page closed while on screen is reported hidden AFTER that: the Progress it flushed opened the ended session again (§260).
  let closing = false;
  function onVisibilityChange() {
    if (document.hidden && !closing) flushProgress();
    closing = false;
    if (!document.hidden && subFailedAway) applySubtitleOverlay(selectedSubtitleIndex, currentMediaSource);
  }
  function onPageHide() { if (left) return; closing = document.visibilityState === 'visible'; reportPlaybackStopped(true); }

  // ============================================================
  // TRACK SWITCHING
  // ============================================================

  // A soft switch is possible when the subtitle doesn't need to be burned in: "Off", or
  // a text subtitle (whether delivered externally or embedded → we fetch it as VTT).
  // Delivery (track vs. burned in) is decided by PlaybackInfo, so it lives on
  // currentMediaSource.MediaStreams — the item's track list (mediaStreams) NEVER carries
  // DeliveryMethod (see fetchMediaSources). Check the real source, not the UI copy.
  function isSoftSub(index) {
    if (index === -1) return true;
    const own = (list) => list?.find(s => s.Index === index && s.Type === 'Subtitle');
    const stream = own(mediaStreams);
    if (!stream) return false;
    if ((own(currentMediaSource?.MediaStreams)?.DeliveryMethod || '').toLowerCase() === 'encode') return false;   // burned in → reload
    const codec = (stream.Codec || '').toLowerCase();
    if (CLIENT_SUB_CODECS.includes(codec)) return clientGraphicRender;          // PGS/VobSub: client-side → soft, otherwise burned in
    if (GRAPHIC_SUB_CODECS.includes(codec)) return false;                       // DVB bitmap → burned in, never soft
    // Text target: with burn-in enabled the profile marks every text subtitle Encode, so
    // switching TO one always needs the reload — the delivery check above only knows about
    // the track the current source was set up with.
    return !playbackPrefs.burnSubtitles;
  }

  async function changeTrack(type, index) {
    // Release the panel trap IMMEDIATELY, before state mutates and focus returns. Otherwise the spatial
    // nav's onFocusIn pulls focus back into the still-fading panel (transition:uiFade → gone only after the
    // outro), which unmounts right after → focus lands nowhere. On close this doesn't happen, because
    // there no panel-internal state mutates anymore and dropTrapOnOutro removes the trap in time.
    settingsPanel?.removeAttribute('data-focus-trap');
    showSettings = false;
    resetControlsTimeout();

    // Remember the chosen track language per series (matched by language across episodes). Applied
    // on the next episode's first setup in setupPlayback.
    rememberChoice(item?.SeriesId, type, index, mediaStreams, playbackPrefs);

    if (type === 'subtitle') {
      const oldIsExternal = isSoftSub(selectedSubtitleIndex);
      const newIsExternal = isSoftSub(index);
      // A subtitle that reached the server after the running answer was asked for (it can be five minutes older than the
      // menu, §259) is not in it, and nothing would show: the reload below asks again (§260).
      const answered = index === -1 || (currentMediaSource?.MediaStreams?.some(x => x.Index === index && x.Type === 'Subtitle') ?? true);

      selectedSubtitleIndex = index;

      // Instant switch: if neither the old nor the new subtitle needs burning into the picture
      // (text, PGS client-side or "Off"), we just swap the overlay – without reloading.
      if (oldIsExternal && newIsExternal && answered && currentMediaSource) {
        applySubtitleOverlay(index, currentMediaSource);
        // Return focus ONLY AFTER all reactive changes (selectedSubtitleIndex, subtitleCues, panel outro)
        // — otherwise the subsequent re-render throws it away again. Exactly like the close path,
        // which mutates nothing after restoreControlFocus().
        await tick();
        restoreControlFocus();
        return;
      }
    } else {
      selectedAudioIndex = index;
      // On Direct Play the TV switches itself (§191): no new stream, the position stays
      if (switchTvAudio(index)) {
        await tick();
        restoreControlFocus();
        return;
      }
    }

    // Hard reload (fallback): an audio switch the TV cannot make or burned-in subtitles require a new
    // server stream. Save the position → seekToResume restores it after the rebuild.
    // Not the element's currentTime alone: while a source is still loading it reads 0, and a switch
    // made during the spinner restarted the title at 0:00. Same rule as positionTicks().
    lastPosition = livePosition();   // a jump still on its way had not reached lastPosition (§260)
    resumeFromHere();
    // The focus goes back at once: the panel is gone before the server has answered, and on <body> no key reached the player.
    const ready = setupPlayback(selectedAudioIndex, selectedSubtitleIndex);
    await tick();
    restoreControlFocus();
    await ready;
    await tick();
    if (!playerContainer?.contains(document.activeElement)) restoreControlFocus();
  }

  // ── "What did they say?" (§296) ──
  // A colour key: 15 s back, and a subtitle for just that stretch. The track the user HAS (selectedSubtitleIndex) stays as it
  // is — off, or a forced one: the menu, the reports, the series' memory and the next episode hear nothing of it, and every
  // other way a track goes on screen ends it (applySubtitleOverlay). Nothing waits for the track: what was missed lies at
  // the end of the stretch, so a second of loading is over before it. One the server still has to take out of the file is
  // given up with the stretch, and the note says why; the server goes on, so the next press finds it.
  const REPLAY_BACK = 15, REPLAY_AFTER = 3;   // s
  let replay = $state.raw(null);              // { from, until, offset } while it runs
  function replayWithSubtitles() {
    if (!videoElement || !(duration > 0)) return false;
    if (nextCountdown !== null) cancelCountdown();   // as every jump back
    const at = isSeeking ? seekTime : videoElement.currentTime;
    const from = Math.max(0, at - REPLAY_BACK), until = Math.max(replay?.until ?? 0, at + REPLAY_AFTER);
    seekTo(from);
    if (!isPlaying) togglePlay();
    if (replay) { replay = { ...replay, from, until }; return true; }   // pressed again: further back, its track is on
    const sub = (i) => mediaStreams.find(s => s.Index === i && s.Type === 'Subtitle');
    const full = (i) => i !== -1 && !isForcedTrack(sub(i));
    if (full(selectedSubtitleIndex) || !isSoftSub(selectedSubtitleIndex)) return true;   // there is text already
    const can = (currentMediaSource?.MediaStreams ?? []).filter(s => s.Type !== 'Subtitle' || (full(s.Index) && isSoftSub(s.Index)));
    const index = can.some(s => s.Index === lastOnSubtitleIndex && s.Type === 'Subtitle') ? lastOnSubtitleIndex
                : pickReplaySubtitle(can, selectedAudioIndex, playbackPrefs, baseLang(i18n.lang));
    if (index !== -1) {
      const offset = subtitleOffset;
      applySubtitleOverlay(index, currentMediaSource);
      replay = { from, until, offset };
    }
    showNote({ type: 'subtitle', index }, 2500);
    return true;
  }
  // Over when the place it was pressed at has passed, or a jump has left the stretch for good
  $effect(() => { if (replay && (currentTime > replay.until || currentTime < replay.from - 30)) untrack(endReplay); });
  function endReplay() {
    const late = subWaiting;
    subtitleOffset = replay.offset; offsetTrack = selectedSubtitleIndex;   // a forced track gets back the offset it had
    applySubtitleOverlay(selectedSubtitleIndex, currentMediaSource);
    if (late) showNote({ text: 'waiting' }, 5000);
  }

  // ============================================================
  // ACTIONS
  // ============================================================

  function skipIntro() {
    if (!videoElement || !introData?.Introduction?.IntroEnd) return;
    videoElement.currentTime = introData.Introduction.IntroEnd;
    // On skip do NOT show the controls — you want to keep watching directly. Put focus on the
    // Player, since the skip button vanishes shortly → keypresses keep working. Not out of an open panel (auto-skip).
    if (!showSettings && !showEpisodes) playerContainer?.focus();
  }
  // Same as skipIntro, for the recap — except when the intro follows right away. Then the button
  // stays mounted and only changes its label, and it must KEEP the focus: handed to the container,
  // "Skip intro" stood there unfocused, and OK paused instead of skipping. The test is
  // showSkipIntro's own condition, at the position the skip lands on.
  function skipRecap() {
    if (!videoElement || !recapSegment) return;
    const to = recapSegment.end;
    videoElement.currentTime = to;
    const intro = introData?.Introduction;
    if (intro?.Valid && to >= (intro.ShowSkipPromptAt ?? 0) && to <= (intro.HideSkipPromptAt ?? 0)) return;
    if (!showSettings && !showEpisodes) playerContainer?.focus();
  }

  // manual=true → triggered by the user (button/prompt); manual=false → auto-play (countdown/end/credits).
  // next: only the outro card passes upNext (which may be a collection's next film); every other
  // caller moves along the series/queue.
  function goToNextEpisode(manual = false, next = nextEpisode) {
    if (gone) return;   // the countdown running out inside the fade turned the title page into the next episode's (§260)
    // Already handing off (prev zap / colour key / admin previoustrack): this instance is being
    // replaced — its still-ticking countdown interval must not fire a SECOND navigation that
    // would override the first one (pressing "previous" and landing on the next episode).
    if (handingOff) return;
    stopCountdown();
    // While the "still watching?" prompt is up nothing may advance on its own — not even if a key
    // press has meanwhile marked the user as awake. Only the prompt's button moves on (it calls
    // onNext directly); no answer at all lets the timeout close the player.
    if (showStillWatching) return;
    if (!next) return;
    const awake = manual || interacted;
    // Sleep protection: only for series auto-play, when the user hasn't done anything for a while.
    // autoPlayStreak counts episodes already auto-started; this call would start the next one, so
    // compare with +1 → asking after exactly N auto-played episodes as configured.
    // Never in a SyncPlay group: the prompt pauses locally, which sends Pause to the whole group —
    // one inactive member would stop everyone else's session. The others are demonstrably awake, so
    // there is nothing to protect against here.
    if (!awake && !inSyncGroup && playbackPrefs.stillWatching && next !== nextPart && item.Type === 'Episode'
        && autoPlayStreak + 1 >= (playbackPrefs.stillWatchingEpisodes || 3)) {
      videoElement?.pause();
      showStillWatching = true;
      return;
    }
    // resetStreak: awake → counter in App to 0; otherwise increment.
    if (outroPromptActive) finishedAtOutro = true;   // came from the outro → this one is watched
    handingOff = true;
    onNext?.({ episode: next === nextPart ? goOnWith(next) : next, resetStreak: awake });
  }

  // Mirror of goToNextEpisode for the four "previous" callers (HUD button, channel rocker, colour
  // key, admin previoustrack) — each carried its own copy of the handoff, which is how a guard
  // added to one path historically missed the others. Returns false when there is nothing to go
  // back to, so the colour-key dispatch can let the key fall through untouched.
  function goToPrevEpisode() {
    if (handingOff || !prevEpisode) return false;
    handingOff = true;
    onPrev?.(prevEpisode === prevPart ? goOnWith(prevPart) : prevEpisode);
    return true;
  }

  async function toggleFavorite(e) {
    const next = !isFavorite;
    isFavorite = next;
    if (next) popIcon(e?.currentTarget);
    resetControlsTimeout();
    // Rolled back when the server refuses or cannot be reached — the heart used to stay as set.
    if (!(await setFavorite(film, selectedUser.Id, next))) isFavorite = !next;
  }

  // ============================================================
  // SCRUBBING
  // ============================================================

  // Every jump applies the new position to the reactive state right away instead of waiting for the
  // video element's 'timeupdate'. While paused that event only arrives once the seek has actually
  // completed (on a network stream that can take a moment), and until then everything derived from
  // currentTime still describes the OLD position: the outro prompt stays up and the auto-play
  // countdown re-anchors its bar to full before it is finally cancelled.
  // It also takes the place of a preview still waiting to be applied (skip): a chapter jump right after ◄► was undone by it (§260).
  function seekTo(t) {
    if (!videoElement) return;
    if (seekCommitTimer) { clearTimeout(seekCommitTimer); seekCommitTimer = null; }
    isSeeking = false;
    videoElement.currentTime = t;
    currentTime = t;
  }

  function onSeekStart() {
    isSeeking = true;
    seekTime  = currentTime;
    if (controlsTimeout) clearTimeout(controlsTimeout); // controls stay visible
  }

  function onSeekInput(e) {
    seekTime = +e.target.value;
    // Back on the bar as with ◄◄ (skip()): the countdown ran out in the middle of a held drag (§260)
    if (nextCountdown !== null && seekTime < currentTime) cancelCountdown();
  }

  function onSeekEnd(e) {
    if (seekCommitTimer) { clearTimeout(seekCommitTimer); seekCommitTimer = null; }
    const t = +e.target.value;
    seekTo(t);
    seekTime  = t;
    isSeeking = false;
    resetControlsTimeout();
  }

  // ============================================================
  // CONTROLS / UI
  // ============================================================

  function resetControlsTimeout() {
    showControls = true;
    if (controlsTimeout) clearTimeout(controlsTimeout);
    controlsTimeout = setTimeout(() => {
      if (isPlaying && !isSeeking && !showSettings && !showEpisodes) showControls = false;   // not under a held drag
    }, 3500);
  }

  // The timeout above fires ONCE and deliberately does nothing while paused — paused shows the
  // controls. So a pause CONSUMES it, and nothing re-arms it when playback comes back: the HUD then
  // stays up for good until some key press happens to re-arm it by hand. Normally invisible, because
  // you resume with a key press anyway. It shows when playback is paused and resumed WITHOUT one —
  // minimising the app to the home screen and returning is exactly that case, which is why it looked
  // random and rare. Re-arm whenever playback is running with the controls up.
  //
  // Cannot loop: showControls is already true here, so writing it again is not a change, and the
  // timeout's own showControls = false makes this condition false rather than re-entering.
  $effect(() => { if (isPlaying && showControls) resetControlsTimeout(); });
  // The icon buttons name themselves on focus (hint). The HUD fades out with focus still on one of
  // them, which would leave its label floating over the picture — take it down with the HUD.
  $effect(() => { if (!showControls) hideHints(); });

  function togglePlay() {
    // A press is no echo, and the start it finds still to come is over (§260): OK soon after a start did not reach the group
    syncSuppressUntil = 0; clearTimeout(syncPlayTimer);
    if (isPlaying) { _groupWantsPaused = inSyncGroup; videoElement.pause(); }
    else           { _groupWantsPaused = false; _userPlayIntent = performance.now(); videoElement.play().catch(() => {}); }
    resetControlsTimeout();
  }

  // Seeking: several fast presses only move the PREVIEW
  // and jump to the spot ONCE only after a short pause — no reload on every press.
  function skip(seconds) {
    if (!videoElement || !duration) return;
    // Going back means "I'm not done with this episode", as a digit or a chapter jump does: the video plays on under the
    // preview, and the countdown ran out while ◄◄ was still held (§260). Forward keeps it (§34).
    if (seconds < 0 && nextCountdown !== null) cancelCountdown();
    previewSeek(Math.max(0, Math.min(duration, (isSeeking ? seekTime : currentTime) + seconds)));
  }
  function previewSeek(t) {
    isSeeking = true;
    seekTime = t;
    resetControlsTimeout();
    if (seekCommitTimer) clearTimeout(seekCommitTimer);
    seekCommitTimer = setTimeout(commitSeek, 700);
  }
  function commitSeek() {
    if (seekCommitTimer) { clearTimeout(seekCommitTimer); seekCommitTimer = null; }
    if (!isSeeking) return;
    seekTo(seekTime);
    isSeeking = false;
  }

  // Chapter jumps — only useful/visible when the video has real chapter markers. Several presses in a row move the preview
  // and jump ONCE, as skip() does (issue #53): with a stream the server converts, every jump starts its work afresh.
  let hasChapterNav = $derived(showChapters && chapters.length > 1);
  function chapterPrev() {
    if (!videoElement) return;
    // An explicit chapter jump during the outro countdown means "I'm not done with this episode"
    // — same intent as the digit jump, which cancels too. Without this a backward jump landing
    // inside the credits segment keeps nearEnd true, the interval re-anchors and auto-advances
    // mid-rewatch (the !nearEnd cancel effect never fires there).
    if (nextCountdown !== null) cancelCountdown();
    const t = isSeeking ? seekTime : videoElement.currentTime;   // from the place on screen
    // 3 s tolerance: shortly after a chapter start you jump to the previous chapter
    previewSeek(chapterList.findLast(c => c.start < t - 3)?.start ?? 0);
  }
  function chapterNext() {
    if (!videoElement) return;
    if (nextCountdown !== null) cancelCountdown();   // same rule as chapterPrev
    const t = isSeeking ? seekTime : videoElement.currentTime;
    const next = chapterList.find(c => c.start > t + 0.5);
    if (next) previewSeek(next.start);
    else resetControlsTimeout();
  }
  let chapterPics = $derived(chapters.some(c => c.ImageTag));
  const chapterImageUrl = (c) => `${session.serverUrl}/Items/${item.Id}/Images/Chapter/${c.index}?tag=${c.tag}&maxWidth=320&quality=80&format=webp`;
  // OK in the chapter list: one jump, and the list closes. The film had run to its end under it → it plays on from there.
  function pickChapter(c) {
    if (!videoElement) return;
    if (videoElement.ended) videoElement.addEventListener('seeked', () => videoElement?.play().catch(() => {}), { once: true });
    seekTo(c.start);
    toggleSettings();
  }

  // Focus after closing the panel/switching tracks back onto the triggering button (subtitle/audio),
  // so a VISIBLE control is focused — not the invisible container. With no usable opener (e.g.
  // a colour key opened the panel while the HUD was hidden) land on play/pause while the HUD is
  // up — focusing the invisible container would leave no focus ring. Last resort stays the container (first start, hard reload).
  function restoreControlFocus() {
    // What waited for the panel: an end of the video goes on now, and a prompt has taken the focus itself (focusOnMount).
    // Not while a jump out of the end is under way (pickChapter): `ended` may still say so.
    if (videoElement?.ended && !videoElement.seeking) { onVideoEnded(); if (handingOff || gone) return; }
    if (onPrompt()) return;
    if (controlOpener && document.contains(controlOpener)) { controlOpener.focus(); return; }
    if (showControls && playPauseBtn) { playPauseBtn.focus(); return; }
    playerContainer?.focus();
  }

  // Every overlay that can vanish ON ITS OWN has to hand the focus back. Its button carries
  // focusOnMount, so the overlay OWNS the focus while it is up; once it disappears untouched
  // (intro window elapsed, countdown cancelled, prompt dismissed) the focused node is removed and
  // the focus falls to document.body. handleKeyDown sits on the Player container, not on window, so
  // from that moment nothing bubbles to it: OK and the arrows are dead while Back — a window handler
  // in App.svelte — still works. That was the "OK stops working mid-episode" bug.
  // Also drops the trap in the fading subtree: during the ~150 ms fade it still counts as visible
  // (isVisible checks pointer-events, not opacity), so onFocusIn would drag the focus back in.
  // True from the moment we ask App for another episode until this instance is gone. App's {#key}
  // (per title and start) replaces the whole Player, and the NEW instance focuses its own container on mount — pulling
  // the focus into THIS dying one would recreate the very bug, so only the trap is dropped then.
  let handingOff = false;

  function releaseOverlay(e) {
    dropTrapOnOutro(e);
    if (handingOff || showEpisodes || showSettings) return;   // a panel opened over it places focus itself (§260)
    const root = e?.currentTarget;
    if (root && root.contains(document.activeElement)) playerContainer?.focus();
  }

  let panelTitle = $derived(settingsTab === 'audio' ? i18n.t.audio : settingsTab === 'chapters' ? i18n.t.chapters : i18n.t.subtitles);
  // Opens/closes the track panel: focus goes to its first entry, and back to the opener on close.
  async function toggleSettings() {
    if (!showSettings) {
      // Remember the opening button (if it's outside the panel)
      const el = document.activeElement;
      if (el instanceof HTMLElement && !settingsPanel?.contains(el)
        && el !== playerContainer && el !== document.body) controlOpener = el;
    }
    showSettings = !showSettings;
    if (showSettings) {
      showEpisodes = false;   // one panel at a time (a pointer can click the HUD's audio button past the list)
      if (nextCountdown !== null) cancelCountdown();   // as openEpisodes()
      if (controlsTimeout) clearTimeout(controlsTimeout);
      await tick();
      focusPanelTrack();
    } else {
      resetControlsTimeout();
      await tick();
      // Focus back onto the triggering button (audio/subtitle), otherwise onto the Player
      restoreControlFocus();
      controlOpener = null;
    }
  }

  // Opens the panel directly on the audio, subtitle or chapter section (dedicated buttons instead of the gear).
  // Same key with the same tab open → close.
  async function openSettings(tab) {
    if (showSettings && settingsTab === tab) { toggleSettings(); return; }
    // Remember the active button on a tab switch too (e.g. from audio to subtitle)
    const el = document.activeElement;
    if (el instanceof HTMLElement && !settingsPanel?.contains(el)
        && el !== playerContainer && el !== document.body) controlOpener = el;
    settingsTab = tab;
    if (!showSettings) { await toggleSettings(); }
    else { await tick(); focusPanelTrack(); }
  }
  // The panel opens on the track or chapter that plays (§220: no ✕ above it any more — Back closes), else its first entry, else
  // itself: a file whose data lists no audio track (a silent clip, one the server has not probed yet) opened an empty
  // panel and left focus on the HUD's button OUTSIDE its trap (§246)
  function focusPanelTrack() {
    const el = settingsPanel?.querySelector('[data-selected]') || settingsPanel?.querySelector('button');
    (el || settingsPanel)?.focus({ preventScroll: true });
    // In the middle of the list, so what comes before and after it shows; by hand, as in focusListCard()
    const box = el?.parentElement;
    if (box) box.scrollTop = el.offsetTop - box.offsetTop - (box.clientHeight - el.offsetHeight) / 2;
  }

  // ── Episode list (2026-12-17) ─────────────────────────────────────────────────────────
  // Another episode of the series without leaving the film: a panel over the bar with the seasons as chips and the
  // season's episodes as the title page's cards. It reads seriesEpisodes, which every episode start asks for anyway
  // (next/previous, "Episode X of Y") — no request of its own, and no plot (the list carries none, on purpose: it is
  // the whole series). Opens on the running episode; OK on another hands over as ►| does (goToNextEpisode, with all its
  // guards), OK on the running one closes. While it is open nothing moves on by itself and no prompt takes the focus:
  // countdown, outro card, credits auto-skip and the skip prompt wait (their conditions read showEpisodes), and an end
  // of the episode meanwhile is handled when it closes (onVideoEnded). Not with a "play all" queue (its order counts)
  // or a film. Back, the colour key that opened it and the HUD's button close it; focus goes back where it came from.
  let showEpisodes = $state(false);
  let episodesPanel = $state();
  let episodesRow   = $state();
  let listSeason    = $state(null);   // the season the list shows (its key in listSeasons)
  let hudBottomH    = $state(0);      // the HUD's bar and time line — the list stands above them
  const listSteps = cardSteps();      // a long season goes up in steps, as the person page's grid
  let canListEpisodes = $derived(item?.Type === 'Episode' && !queueActive && seriesEpisodes.length > 1);
  // The series' seasons in the server's order, each with its episodes. An episode without a season (a series kept
  // without season folders) makes one group; a missing season name — Jellyfin sends one — falls back to its number.
  let listSeasons = $derived.by(() => {
    const out = [], byKey = new Map();
    for (const ep of seriesEpisodes) {
      const key = ep.SeasonId || `n${ep.ParentIndexNumber ?? ''}`;
      let s = byKey.get(key);
      if (!s) {
        s = { Id: key, Name: ep.SeasonName || (ep.ParentIndexNumber != null ? `S${ep.ParentIndexNumber}` : i18n.t.episodes), items: [] };
        byKey.set(key, s); out.push(s);
      }
      s.items.push(ep);
    }
    for (const s of out) s.watched = s.items.every(e => e.UserData?.Played);
    return out;
  });
  let listItems = $derived(listSeasons.find(s => s.Id === listSeason)?.items || []);
  $effect(() => { if (showEpisodes) listSteps.grow(() => listItems.length); });
  const seasonKeyOf = (ep) => ep?.SeasonId || `n${ep?.ParentIndexNumber ?? ''}`;

  async function openEpisodes() {
    if (!canListEpisodes || showEpisodes) return;
    if (showSettings) { showSettings = false; }   // one panel at a time; its opener becomes the list's
    else {
      const el = document.activeElement;
      controlOpener = el instanceof HTMLElement && el !== playerContainer && el !== document.body ? el : null;
    }
    if (nextCountdown !== null) cancelCountdown();   // taking the list is taking over, as Back on the countdown
    const own = seriesEpisodes.find(e => e.Id === film.Id);
    listSeason = seasonKeyOf(own || seriesEpisodes[0]);
    listSteps.reset();
    resetControlsTimeout();
    if (controlsTimeout) clearTimeout(controlsTimeout);
    showEpisodes = true;
    await tick();
    focusListCard(film.Id);
  }
  async function closeEpisodes() {
    if (!showEpisodes) return;
    showEpisodes = false;
    resetControlsTimeout();
    await tick();
    restoreControlFocus();
    controlOpener = null;
  }
  // The card of `id` in the list — built first if the season is long — scrolled to the middle of the row by hand:
  // scrollIntoView could move the Player's own box (overflow-hidden, but scrollable by script). Else the first card.
  function focusListCard(id) {
    const i = listItems.findIndex(e => e.Id === id);
    listSteps.reach(i);
    tick().then(() => {
      const card = (i >= 0 && episodesRow?.querySelector(`[data-item-id="${CSS.escape(id)}"]`))
        || episodesRow?.querySelector('[data-item-id]');
      if (!card) return;
      card.focus({ preventScroll: true });
      episodesRow.scrollLeft = Math.max(0, card.offsetLeft - (episodesRow.clientWidth - card.offsetWidth) / 2);
    });
  }
  function pickListSeason(key) {
    listSeason = key;
    listSteps.reset();
    if (episodesRow) episodesRow.scrollLeft = 0;
  }
  function pickEpisode(ep) {
    if (ep.Id === film.Id) { closeEpisodes(); return; }
    goToNextEpisode(true, ep);
  }
  // ▲▼ inside the list: from the episodes to the chip of the season shown, from a chip to the running episode (else
  // the first one). Geometry would pick the chip nearest the card — another season, picked a moment later.
  function episodesArrow(key) {
    const a = document.activeElement;
    if (key === 'ArrowUp' && a?.closest('[data-item-id]') && episodesRow?.contains(a)) {
      episodesPanel?.querySelector('[data-season-id][aria-pressed="true"]')?.focus();
    } else if (key === 'ArrowDown' && a?.hasAttribute('data-season-id')) {
      if (a.dataset.seasonId !== listSeason) pickListSeason(a.dataset.seasonId);   // ▼ before the chip's moment was over (§240)
      focusListCard(film.Id);
    }
  }
  // An error ends the list and the track panel, and its button takes the focus again: the panel's trap had pulled it back
  // when the error came up, and took it along when it closed (§260).
  let retryBtn = $state();
  $effect(() => {
    if (!playbackError || !(showEpisodes || showSettings)) return;
    showEpisodes = showSettings = false;
    tick().then(() => retryBtn?.focus());
  });

  // ── Colour buttons ────────────────────────────────────────────────────────────────────
  // webOS delivers the four colour keys as the CEA-2014 codes (VK_RED … VK_BLUE). They are the
  // ONLY freely assignable keys in the app: it stays at these four keys — no free remapping of
  // arbitrary keys, ever. A remapping UI for the whole remote would collide with the D-pad, the
  // number keys and the channel rocker, all of which already carry fixed meanings here.
  // Both spellings are matched, exactly like the number keys in handleKeyDown: webOS reports the colour keys
  // as keyCode 403–406 AND as e.key "ColorF0Red" … "ColorF3Blue", and which one arrives has varied
  // between firmware levels. Reading both means a firmware that only sends one of them still works.
  const REMOTE_COLOR_KEYCODES = { 403: 'remoteColorRed', 404: 'remoteColorGreen', 405: 'remoteColorYellow', 406: 'remoteColorBlue' };
  const REMOTE_COLOR_NAMES = { ColorF0Red: 'remoteColorRed', ColorF1Green: 'remoteColorGreen', ColorF2Yellow: 'remoteColorYellow', ColorF3Blue: 'remoteColorBlue' };
  // The actions that open the settings panel, and which tab each one wants — no chapter list where there are no chapters.
  const REMOTE_MENU_TABS = { subtitleMenu: 'subtitle', audioMenu: 'audio', chapterList: 'chapters' };
  const menuTab = (action) => (action === 'chapterList' && !hasChapterNav ? null : REMOTE_MENU_TABS[action]);
  // Which colour pref (if any) a key event addresses — used by the normal dispatch below AND by
  // the early-return branch that runs while the settings panel is already open.
  const remoteColorPref = (e) => REMOTE_COLOR_KEYCODES[e.keyCode] || REMOTE_COLOR_NAMES[e.key];

  // Last subtitle track that was actually ON in THIS playback — lets the toggle action restore
  // exactly the track the user had, instead of guessing a "first" one. A plain let, not $state:
  // only the key handler reads it and it must not cause a re-render. The instance is replaced via
  // {#key} on an episode change, so it resets per playback by construction. The effect catches
  // every path that turns a subtitle on: the panel, the colour-key toggle and the remembered
  // per-series track applied during setup.
  let lastOnSubtitleIndex = -1;
  $effect(() => { if (selectedSubtitleIndex !== -1) lastOnSubtitleIndex = selectedSubtitleIndex; });

  // Runs the action configured for a colour button. Returns false when nothing was done, so the
  // caller can let the key fall through untouched instead of swallowing it; 'quiet' leaves the bar as it is.
  function runRemoteAction(action) {
    switch (action) {
      // Chapter jumps only where the HUD offers them too — without markers chapterPrev() would
      // seek to 0, which is a nasty surprise for a button press.
      case 'chapterPrev':    if (!hasChapterNav) return false; chapterPrev(); return true;
      case 'chapterNext':    if (!hasChapterNav) return false; chapterNext(); return true;
      case 'subtitleToggle':
        if (selectedSubtitleIndex !== -1)    changeTrack('subtitle', -1);
        else if (lastOnSubtitleIndex !== -1) changeTrack('subtitle', lastOnSubtitleIndex);
        else                                 openSettings('subtitle');   // nothing to restore yet → let them pick
        return true;
      case 'subtitleMenu':
      case 'audioMenu':
      case 'chapterList':    if (!menuTab(action)) return false; openSettings(menuTab(action)); return true;
      case 'episodeList':    if (!canListEpisodes) return false; openEpisodes(); return true;
      case 'audioNext':      return nextTrack('audio');
      case 'subtitleNext':   return nextTrack('subtitle');
      case 'subtitleReplay': return replayWithSubtitles() && 'quiet';
      // Identical to the channel rocker, including the handingOff flag the prev path needs.
      case 'episodeNext':    if (!nextEpisode) return false; goToNextEpisode(true); return true;
      case 'episodePrev':    return goToPrevEpisode();
      case 'playPause':      togglePlay(); return true;
      default:               return false;   // 'off' and anything unknown
    }
  }

  // The next track in the panel's order (orderTracks), subtitles through "off" after the last one (§209) — one press
  // instead of the panel. A note names the track it switched to: the sound alone does not say which language it is.
  // false when there is nothing to switch to, so the key falls through like every unavailable action.
  let trackNote = $state(null), trackNoteTimer = null;   // { type, index } for 2.5 s, or { text }: subtitleSettled()'s 'waiting' and 'failed'
  function showNote(note, ms) {
    trackNote = note;
    clearTimeout(trackNoteTimer);
    trackNoteTimer = setTimeout(() => { trackNote = null; }, ms);
  }
  function nextTrack(type) {
    const list = (type === 'audio' ? audioMenu : subtitleMenu).map(s => s.Index);
    if (type === 'subtitle') list.unshift(-1);
    if (list.length < 2) return false;
    // -1 for audio is "the server's default" — the one the info overlay names as playing
    const cur = type === 'audio' ? (selectedAudioIndex >= 0 ? selectedAudioIndex : infoAudioStream?.Index) : selectedSubtitleIndex;
    const index = list[(list.indexOf(cur) + 1) % list.length];
    changeTrack(type, index);
    showNote({ type, index }, 2500);
    return true;
  }

  // ◄► seek by the profile's steps (seekBack / seekForward); held down they scrub faster the longer they
  // are held (CODE-HEALTH §97). "Held" = a keydown with no keyup since the previous one, as for OK in
  // installEnterRepeatGuard — e.repeat alone is not trusted on webOS; the 1 s cut-off only guards against
  // a keyup that went missing. Each repeat adds speed × time since the previous event, so the scrub does
  // not depend on the TV's key-repeat rate. Everything lands in skip(), i.e. ONE seek on release.
  const SCRUB_SPEEDS = [[1.5, 120], [4, 480], [Infinity, 1200]];   // [held up to s, video s per s held]
  // A remote's ◄◄ ►► do the same (§209): `key` names the key for the hold, `dir` the direction.
  let holdKey = null, holdSince = 0, holdLast = 0;
  function arrowSeek(key, dir = key === 'ArrowLeft' ? -1 : 1) {
    const now = performance.now();
    if (holdKey === key && now - holdLast < 1000) {
      const held = (now - holdSince) / 1000;
      const dt = Math.min(0.25, (now - holdLast) / 1000);
      const speed = SCRUB_SPEEDS.find(([upTo]) => held <= upTo)[1];
      skip(dir * Math.max(1, speed * dt));
    } else {
      holdKey = key; holdSince = now;
      skip(dir < 0 ? -seekBack : seekForward);
    }
    holdLast = now;
  }
  function onSeekKeyUp(e) { if ((remoteColorPref(e) || mediaKey(e) || e.key) === holdKey) holdKey = null; }

  // Slider: Left/Right seek, Up/Down leaves the bar
  // (the native value change on Up/Down is suppressed; the group navigation
  // takes over the jump to the control buttons).
  function onSeekKey(e) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); arrowSeek(e.key); resetControlsTimeout(); }
    // OK on the bar: apply the pending jump immediately, then toggle play/pause.
    else if (e.key === 'Enter' || e.keyCode === 13) {
      e.preventDefault(); e.stopPropagation();
      if (isRepeatedEnter()) return;   // one press, one toggle — as on play/pause (handleKeyDown)
      if (isSeeking) commitSeek();
      togglePlay();
    }
    // ▼ jumps directly to play/pause (the most common case) instead of the left rewind button.
    else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); if (isSeeking) commitSeek(); playPauseBtn?.focus(); resetControlsTimeout(); }
    else if (e.key === 'ArrowUp')   { e.preventDefault(); /* upward via the FocusManager */ }
  }

  // ► plays, ❚❚ pauses, a combined key toggles — a pending jump of ◄► lands first, as OK on the bar does (§209)
  function playKey(media) {
    if (isSeeking) commitSeek();
    if (media === 'playpause' || (media === 'play' && !isPlaying) || (media === 'pause' && isPlaying)) togglePlay();
    else resetControlsTimeout();
  }

  function handleKeyDown(e) {
    // Handed off to the next/previous episode: this instance is about to be replaced by {#key}, so
    // it must not process input any more. Otherwise hammering the channel keys fires
    // goToNextEpisode/onPrev repeatedly from the DYING instance — mostly absorbed upstream, but
    // there is no reason to let a corpse steer the app. Back stays global in App.svelte.
    if (handingOff) return;
    // A held OK repeats its keydown: on play/pause (or with the HUD hidden, where OK toggles and lands there) it
    // flipped playback at the repeat rate. One press, one toggle (§244) — isRepeatedEnter(), e.repeat is not trusted on webOS.
    if ((e.key === 'Enter' || e.keyCode === 13) && isRepeatedEnter() && (!showControls || document.activeElement === playPauseBtn)) { e.preventDefault(); return; }
    // Error overlay open: arrows/OK control only the two buttons (spatial nav + button click), Back exits.
    const media = mediaKey(e);
    if (playbackError) {
      if (isBackKey(e) || media === 'stop') { e.preventDefault(); e.stopPropagation(); onExit?.(); }
      return;
    }
    // One press, one step: held, a colour key or a combined ►❚❚ toggled playback, or asked for the next track, at the
    // key's repeat rate (§260). "Held" as in arrowSeek().
    const once = remoteColorPref(e) || (media === 'playpause' && media);
    if (once) {
      const now = performance.now(), held = e.repeat || (holdKey === once && now - holdLast < 1000);
      holdKey = once; holdLast = now;
      if (held) { e.preventDefault(); e.stopPropagation(); return; }
    }
    if (showSettings) {
      if (isBackKey(e)) { e.preventDefault(); e.stopPropagation(); toggleSettings(); return; }
      // The colour key that OPENED the panel has to be able to close it again — openSettings()
      // already implements exactly that ("same key with the same tab open → close", and a switch
      // when the other tab is requested). Only the two menu actions are handled here; every other
      // colour action stays inert while the panel is up, because the panel owns the remaining keys
      // (arrows navigate its list, OK activates an entry, Back closes).
      const tab = menuTab(playbackPrefs[remoteColorPref(e)]);
      if (tab) { e.preventDefault(); e.stopPropagation(); openSettings(tab); }
      else if (playbackPrefs[remoteColorPref(e)] === 'episodeList' && canListEpisodes) { e.preventDefault(); e.stopPropagation(); openEpisodes(); }
      // "Subtitles on/off" opens the panel too while there is none to bring back (§260)
      else if (playbackPrefs[remoteColorPref(e)] === 'subtitleToggle' && settingsTab === 'subtitle') { e.preventDefault(); e.stopPropagation(); toggleSettings(); }
      // ► and ❚❚ act as the HUD's button would; the panel keeps the rest
      else if (media === 'play' || media === 'pause' || media === 'playpause') { e.preventDefault(); e.stopPropagation(); playKey(media); }
      return;
    }
    // The episode list owns the keys as the track panel does: Back and its colour key close it, a menu key switches to
    // the track panel, ▲▼ go between chips and cards (episodesArrow), ► and ❚❚ act; ◄► and OK are the cards'.
    if (showEpisodes) {
      const action = playbackPrefs[remoteColorPref(e)];
      if (isBackKey(e) || action === 'episodeList') { e.preventDefault(); e.stopPropagation(); closeEpisodes(); return; }
      if (menuTab(action)) {
        e.preventDefault(); e.stopPropagation();
        const opener = controlOpener;   // the track panel closes onto the button that opened the list, not onto a card
        showEpisodes = false;
        openSettings(menuTab(action));
        controlOpener = opener;
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); episodesArrow(e.key); return; }
      if (media === 'play' || media === 'pause' || media === 'playpause') { e.preventDefault(); e.stopPropagation(); playKey(media); }
      return;
    }
    // If the auto-play countdown is running, Back cancels it first (instead of leaving the Player)
    if (nextCountdown !== null && isBackKey(e)) {
      e.preventDefault(); e.stopPropagation();
      cancelCountdown();
      return;
    }
    if (isBackKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      onExit?.();
      return;
    }
    // Outro decision prompt open: arrows move ONLY between its buttons (spatial nav in the
    // prompt's data-focus-trap) — not to the playback bar, and without showing the HUD.
    if (outroPromptShowing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'
                            || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      return;
    }
    // ── Playback keys (§209) ──────────────────────────────────────────────────────────────
    // A conventional remote's ► ❚❚ ■ ◄◄ ►► and a keyboard's ⏮ ⏭: what the HUD's own buttons do. ◄◄ ►► seek like ◄►
    // (held, faster), ■ leaves like Back, ⏮ ⏭ go through the same guards as the channel rocker. While "still watching?"
    // is up only ► answers it — the prompt's button is a ►.
    if (media) {
      e.preventDefault(); e.stopPropagation();
      if (showStillWatching) { if (media === 'play' || media === 'playpause') resumeFromStillWatching(); return; }
      const hidden = !showControls;
      if (media === 'stop') onExit?.();
      else if (media === 'ff' || media === 'rew') {
        resetControlsTimeout();
        if (hidden) seekBarEl?.focus();   // as ◄► with the HUD hidden: OK then applies the jump
        arrowSeek(media, media === 'ff' ? 1 : -1);
      }
      else if (media === 'next') { if (nextEpisode) goToNextEpisode(true); }
      else if (media === 'prev') goToPrevEpisode();
      else {
        playKey(media);
        if (hidden && !overlayHasOk()) playPauseBtn?.focus();   // as OK with the HUD hidden: another OK resumes
      }
      return;
    }
    // ── Remote shortcuts ──────────────────────────────────────────────────────────────────
    // Number keys jump straight to n×10 % of the runtime — the YouTube convention. Works with the
    // HUD hidden or visible, and from the seek bar too (digits bubble up to this container).
    // Deliberately NOT while the still-watching prompt is up: that one wants an explicit answer,
    // and the video is paused for a reason. A running auto-play countdown is cancelled first —
    // jumping around means "I'm not done with this episode", same as Back. The jump overrides any
    // pending preview seek (fast arrow presses) and goes through seekTo(), so the reactive state,
    // the outro derivations and the trickplay preview all follow. Both e.key and keyCode are read:
    // the Magic Remote's 123 overlay reports plain keyCodes.
    const digit = (e.key?.length === 1 && e.key >= '0' && e.key <= '9') ? e.key.charCodeAt(0) - 48
                : (e.keyCode >= 48 && e.keyCode <= 57 ? e.keyCode - 48 : null);
    if (digit !== null && duration > 0 && !showStillWatching && playbackPrefs.remoteDigitSeek) {
      e.preventDefault(); e.stopPropagation();
      if (nextCountdown !== null) cancelCountdown();
      if (seekCommitTimer) { clearTimeout(seekCommitTimer); seekCommitTimer = null; }
      isSeeking = false;
      seekTo(duration * digit / 10);
      resetControlsTimeout();          // reveal the bar so the landing spot is visible
      return;
    }
    // Channel up/down (webOS reports them as PageUp/PageDown, keyCodes 33/34) zap through the
    // series or the queue like TV channels: up = next episode, down = previous one. This mirrors
    // the two transport buttons exactly — goToNextEpisode(true) keeps all its own guards
    // (still-watching, sleep protection, countdown), and the prev path hands off precisely like
    // the ⏮ button, including the handingOff flag for the focus handling.
    if ((e.keyCode === 33 || e.keyCode === 34) && !showStillWatching && playbackPrefs.remoteChannelZap) {
      e.preventDefault(); e.stopPropagation();
      if (e.keyCode === 33) { goToNextEpisode(true); }
      else goToPrevEpisode();
      return;
    }
    // Colour buttons: opt-in, unassigned by default. Same lock as the shortcuts above — the
    // still-watching prompt wants an explicit answer first. Anything the user left on 'off', and
    // any action that isn't available right now (no chapters, no previous episode), falls THROUGH
    // untouched rather than being swallowed. resetControlsTimeout() is redundant for most actions
    // (they call it themselves) but is what reveals the HUD for the two menu actions, so a colour
    // button behaves exactly like pressing the HUD's own audio/subtitle button. It cannot fight
    // the open panel: the timeout callback bails out on showSettings.
    const colorPref = remoteColorPref(e);
    if (colorPref && !showStillWatching) {
      const done = runRemoteAction(playbackPrefs[colorPref]);
      if (done) {
        e.preventDefault(); e.stopPropagation();
        if (done !== 'quiet') resetControlsTimeout();
        return;
      }
    }
    // HUD hidden (you're watching) → OK pauses/plays directly and focuses play/pause,
    // so another OK resumes immediately. With an overlay open do NOT intervene — there
    // OK should trigger the focused button (skip intro/outro, keep watching).
    // The same with the HUD up and nothing in it focused — the first seconds of a start, a click on the picture, a pause
    // from the group: OK did nothing there but keep the bar up (§260). Not while a start still loads: an impatient second
    // OK would pause the film before its first picture (`played` is empty until it runs).
    if ((e.key === 'Enter' || e.keyCode === 13) && !overlayHasOk()
        && (!showControls || (document.activeElement === playerContainer && duration > 0 && (!isPlaying || videoElement.played.length)))) {
      e.preventDefault();
      togglePlay();
      resetControlsTimeout();
      playPauseBtn?.focus();
      return;
    }
    // HUD hidden + Left/Right → focus the playback bar and seek.
    if (!showControls && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault(); e.stopPropagation();
      resetControlsTimeout();
      seekBarEl?.focus();
      arrowSeek(e.key);
      return;
    }
    // HUD hidden + Up/Down → just reveal the HUD and land on play/pause. Without this, spatial
    // navigation starts out from the full-screen container, whose centre sits ABOVE the transport
    // row, so Up went straight to the SyncPlay button in the top corner — a rare action, and from
    // there you had to walk all the way back down for anything useful. Merely revealing the HUD
    // without moving focus is no alternative: focus would stay on the container, and nothing would
    // look focused. Checking how much is left now costs one press and doesn't pause anything; the HUD
    // hides itself again after a few seconds. SyncPlay stays reachable further up (play/pause → seek bar → SyncPlay).
    if (!showControls && !overlayActive && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault(); e.stopPropagation();
      resetControlsTimeout();
      playPauseBtn?.focus();
      return;
    }
    // Arrow keys/Enter are otherwise handled by group navigation or the focused buttons. With an
    // overlay open (skip intro / outro prompt / still-watching) do NOT reveal the HUD — pressing OK
    // there acts on the overlay button (e.g. skip intro → seamless playback), so the controls
    // shouldn't pop up. Otherwise, show the controls again.
    if (!overlayActive) resetControlsTimeout();
  }

  function formatTime(seconds) {
    if (isNaN(seconds) || seconds < 0) return "00:00";
    const h    = Math.floor(seconds / 3600);
    const m    = Math.floor((seconds % 3600) / 60);
    const s    = Math.floor(seconds % 60);
    return h > 0
      ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
      : `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }
</script>

<!-- Player container: a full-screen focus trap with a bespoke D-pad/keyboard model. tabindex="0" is
     required so it receives keys; the key handler drives all playback controls. An interactive role
     (e.g. application) would override the app's own spatial navigation. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- data-pointer-no-focus: the pointer does not move focus in here (spatialnav, §70) — Left/Right seek
     only while focus sits on the container. The cursor hides with the bar: it was hidden for good, so
     with the Magic Remote the buttons had to be hit blind (§69). -->
<div
  bind:this={playerContainer}
  data-focus-trap
  data-pointer-no-focus
  tabindex="0"
  aria-label={[item?.Name, item?.SeriesName].filter(Boolean).join(', ')}
  class="w-full h-screen bg-black relative overflow-hidden flex items-center justify-center focus:outline-none {showControls ? '' : 'cursor-none'}"
  data-sub-dim={subDim < 1 ? subDim : undefined}
  style:--sub-dim={subDim < 1 ? subDim : undefined}
  onpointermove={resetControlsTimeout}
  onkeydown={handleKeyDown}
  onkeyup={onSeekKeyUp}
>

  <video
    bind:this={videoElement}
    preload="auto"
    class="w-full h-full object-contain"
    onplay={() => { vlog('play'); isPlaying = true; onPlayable(); onLocalPlay(); flushProgress(); }}
    onplaying={() => { vlog('playing'); onPlayable(); syncReportReady(); diagVideoFrames(videoElement); applyTvAudio(); }}
    onpause={() => { isPlaying = false; clearSpinner(); isBuffering = false; clearBufferWatchdog(); onLocalPause(); flushProgress(); }}
    onseeked={onLocalSeeked}
    onseeking={onLocalSeeking}
    onwaiting={() => { vlog('waiting'); onWaiting(); syncPictureWaits(); }}
    onstalled={() => { vlog('stalled'); onWaiting(); if (videoElement?.readyState < 3) syncPictureWaits(); }}
    oncanplay={() => { onPlayable(); if (videoElement?.paused) syncPictureReady(); }}
    onloadstart={() => vlog('loadstart')}
    onsuspend={() => vlog('suspend')}
    onerror={onVideoError}
    ontimeupdate={() => {
      // An element emptied for a rebuild (hls.js) reports 0: no place in the film (§260)
      if (!isSeeking && (sourceLive || videoElement?.currentTime)) currentTime = videoElement?.currentTime ?? 0;
      if (sourceLive && videoElement) {
        const t = videoElement.currentTime;
        if (!sendTargets.video && t > lastPosition && t < lastPosition + 2) ownPicture += t - lastPosition;   // played, not jumped
        lastPosition = t;   // survives the teardown
      }
      onProgressTick();
    }}
    ondurationchange={readDuration}
    onloadedmetadata={() => {
      vlog('loadedmetadata', { dur: Math.round(videoElement?.duration || 0), w: videoElement?.videoWidth, h: videoElement?.videoHeight });
      sourceLive = true;        // from here the element's own currentTime is the truth again
      seekToResume();
      if (!shown && !gone) { shown = true; reportPlaybackStart(); }
      applyTvAudio();
    }}
    onended={onVideoEnded}
    onclick={togglePlay}
  ></video>


  <!-- LOADING ANIMATION — visible while the video buffers or the NAS wakes up -->
  {#if isBuffering && !playbackError}
    <div class="absolute inset-0 flex items-center justify-center z-[30] pointer-events-none">
      <div class={['flex flex-col items-center gap-5', { late: starting() }]}>
        <Ring class="w-20 h-20" tone="text-white" />
        <p class="text-white/50 text-lg font-medium tracking-wider">{i18n.t.loading}</p>
      </div>
    </div>
  {/if}

  <!-- ERROR — instead of an endless spinner: a clear message + actions -->
  {#if playbackError}
    <!-- onoutrostart={releaseOverlay}: this overlay OWNS the focus while it is up (focusOnMount on
         Retry), and playbackError is cleared from four places, not just the button — so the hand-back
         belongs on the block, not in retryPlayback(). Without it the focused button was simply
         removed, focus fell to <body>, and since handleKeyDown sits on the container OK and the
         arrows went dead with the video happily playing again. releaseOverlay drops the trap too. -->
    <!-- In the dialog look (§220), as "Still watching?" next to it: a panel, the title, why, two buttons -->
    <div data-focus-trap transition:uiFade onoutrostart={releaseOverlay} onintrostart={trapOnReopen}
      class="absolute inset-0 flex items-center justify-center z-[80] bg-black/85">
      <div class="{DIALOG.panel} p-10 flex flex-col items-center gap-6 w-full max-w-lg mx-6 text-center">
        <svg class="w-14 h-14 text-red-400" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m0 3.75h.008M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
        </svg>
        <div>
          <h2 class={DIALOG.title}>{i18n.t.playbackError}</h2>
          <p class="text-lg text-gray-300 mt-3">{i18n.t[refusalText(playbackRefusal) || 'playbackErrorHint']}</p>
        </div>
        <div class="flex gap-3 w-full">
          <button bind:this={retryBtn} onclick={retryPlayback} {@attach focusOnMount()}
            class="{DIALOG.primary} flex-1 text-lg py-3.5">
            {i18n.t.retry}
          </button>
          <button onclick={() => onExit?.()}
            class="flex-1 bg-gray-700 text-white text-lg font-bold py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
            {i18n.t.back}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- The track a colour key switched to (nextTrack, §209), or what became of the subtitle (§271) — upper middle, clear of the HUD, the panel and the prompts -->
  {#if trackNote}
    {const l = $derived(trackNames.get(trackNote.index))}
    <div transition:uiFade class="absolute inset-x-0 top-[18%] z-[55] flex justify-center pointer-events-none">
      <div class="bg-black/85 border border-gray-700 rounded-xl px-8 py-4 shadow-2xl text-center max-w-[60%]">
        {#if trackNote.text}
          <div class="flex items-center gap-4 text-xl text-white font-semibold">
            {#if trackNote.text === 'waiting'}<Ring class="w-7 h-7 shrink-0" tone="text-white" />{i18n.t.subtitleWaiting}{:else}{i18n.t.subtitleFailed}{/if}
          </div>
        {:else}
        <div class="text-gray-400 uppercase tracking-wider text-sm font-bold mb-1">{trackNote.type === 'audio' ? i18n.t.audio : i18n.t.subtitles}</div>
        <div class="text-2xl text-white font-bold">
          {#if trackNote.index === -1}{i18n.t.subtitleOff}{:else}{l?.main}{#if l?.tech}<span class="text-gray-400 font-medium">{' · ' + l.tech}</span>{/if}{/if}
        </div>
        {/if}
      </div>
    </div>
  {/if}

  <!-- PLAYBACK INFO OVERLAY (opt-in, toggled by the info button) -->
  <!-- No backdrop-blur: it sits over the running video, so every video frame would force a
       re-sample (expensive on the B4). Slightly higher opacity keeps the text readable.
       Under the HUD's title, never over it (§222: it lay on the title while the HUD was up), whatever the title's
       height (hudTopH — two lines, series, episode); in the track panel's look. -->
  {#if showInfoOverlay}
    <div transition:uiFade style="top: calc({hudTopH}px + 4rem)"
      class="grow-in origin-top-left absolute left-10 z-[55] bg-gray-900/95 border border-gray-700 rounded-2xl p-6 text-lg shadow-2xl pointer-events-none max-w-md">
      <h2 class="text-2xl font-bold text-white mb-4">{i18n.t.playbackInfo}</h2>
      <div class="flex flex-col gap-2">
        <div class="flex justify-between gap-8">
          <span class="text-gray-400">{i18n.t.infoMethod}</span>
          <span class="font-bold {PLAY_METHODS[playMethod].color}">{PLAY_METHODS[playMethod].label}</span>
        </div>
        {#if infoVideoStream}
          <div class="flex justify-between gap-8">
            <span class="text-gray-400">{i18n.t.infoVideo}</span>
            <span class="text-white text-right tabular-nums">{[
              infoVideoStream.Codec ? videoCodecLabel(infoVideoStream) + (sendTargets.video ? ' → ' + videoCodecLabel(sendTargets.video) : '') : null,
              (liveStats.width && liveStats.height) ? `${liveStats.width}×${liveStats.height}` : (infoVideoStream.Width ? `${infoVideoStream.Width}×${infoVideoStream.Height}` : null),
              frameRateLabel(infoVideoStream) || null,
              bitrateLabel(infoVideoStream.BitRate)
            ].filter(Boolean).join(' · ')}</span>
          </div>
        {/if}
        {#if infoAudioStream}
          <div class="flex justify-between gap-8">
            <span class="text-gray-400">{i18n.t.audio}</span>
            <span class="text-white text-right tabular-nums">{[
              soundLabel(infoAudioStream) + (sendTargets.audio ? ' → ' + soundLabel(sendTargets.audio) : ''),
              languageName(infoAudioStream, i18n.lang)
            ].filter(Boolean).join(' · ')}</span>
          </div>
        {/if}
        <div class="flex justify-between gap-8">
          <span class="text-gray-400">{i18n.t.infoBuffer}</span>
          <span class="text-white tabular-nums">{i18n.t.secs.replace('{n}', liveStats.bufferAhead)}</span>
        </div>
        {#if liveStats.total > 0}
          <div class="flex justify-between gap-8">
            <span class="text-gray-400">{i18n.t.infoDropped}</span>
            <span class="text-white tabular-nums">{liveStats.dropped} / {liveStats.total}</span>
          </div>
        {/if}
      </div>
    </div>
  {/if}

  <!-- The pause's shade (plotShown): a flat dark layer under the HUD, faded on the compositor once. With the HUD's own
       shade it carries the plot over a white picture too. -->
  {#if plotShown}
    <div transition:uiFade class="absolute inset-0 z-40 bg-black/50 pointer-events-none"></div>
  {/if}

  <!-- MAIN OVERLAY — clicking the empty picture area (the overlay itself, not its buttons) pauses/plays, or closes the panel
       that is open, as a click beside does everywhere (§260).
       Its shade (.hud-shade, below) carries the HUD's text over any picture, a white one included (§147). -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="absolute inset-0 hud-shade flex flex-col justify-between p-10 transition-opacity duration-500 z-50
              {showControls ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}"
       onclick={(e) => { if (e.target !== e.currentTarget) return; if (showEpisodes) closeEpisodes(); else if (showSettings) toggleSettings(); else togglePlay(); }}>

    <!-- TOP: title + clock. Top and bottom slide in from their edge a little as the HUD fades (§213): translate, on
         the compositor; shown they carry no translate at all (no stacking context, no containing block). -->
    <div bind:clientHeight={hudTopH} class="flex items-start justify-between gap-6 transition-transform duration-500 {showControls ? '' : '-translate-y-3'}">
      <!-- min-w-0 so this block can actually shrink; without it a long episode name wraps over
           several lines. The clock/buttons on the right are already protected by shrink-0. -->
      <div class="min-w-0">
        <h1 class="text-3xl leading-[1.3] -my-[0.05em] font-bold drop-shadow-lg line-clamp-2">{item.Name}</h1>
        {#if item.SeriesName}
          <p class="text-gray-200 text-lg mt-1 truncate">{[item.SeriesName, item.SeasonName].filter(Boolean).join(' · ')}</p>
        {/if}
        {#if episodePosition || files.length}
          <p class="text-gray-300 text-base mt-0.5 font-semibold tracking-wide">{[episodePosition, files.length && partName(partAt)].filter(Boolean).join(' · ')}</p>
        {/if}
      </div>
      <div class="flex items-center gap-4 shrink-0">
        <button onclick={(e) => { e.stopPropagation(); controlOpener = e.currentTarget; onSyncplay?.(); }}
          aria-label={i18n.t.syncPlay} {@attach hint()}
          class="text-white/90 hover:text-blue-300 focus:text-white focus:bg-blue-600 rounded-lg p-2
                 focus:outline-none focus:ring-2 focus:ring-white">
          <svg class="w-7 h-7" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z"/>
          </svg>
        </button>
        {#if showClock}
          <span class="text-2xl font-semibold text-white/90 drop-shadow-lg tabular-nums">{clockNow}</span>
        {/if}
      </div>
    </div>

    <!-- The plot while paused — under the title, where the playback info would stand (the two never show together). -->
    {#if plotShown}
      <p transition:uiFade style="top: calc({hudTopH}px + 3.5rem)"
        class="absolute left-10 max-w-3xl text-xl leading-relaxed text-gray-200 line-clamp-4 pointer-events-none">{plotText}</p>
    {/if}

    <!-- BOTTOM: progress + buttons -->
    <div bind:clientHeight={hudBottomH} class="w-full flex flex-col gap-6 transition-transform duration-500 {showControls ? '' : 'translate-y-3'}">

      <!-- PROGRESS BAR — clean scrubbing, chapter markers only when enabled -->
      <div class="flex items-center gap-4 w-full">
        <span class="text-xl w-24 tabular-nums">{formatTime(hudTime)}</span>
        <div class="relative flex-1 flex items-center">
          <input
            type="range"
            min="0"
            max={duration || 0}
            value={hudTime}
            bind:this={seekBarEl}
            onpointerdown={onSeekStart}
            oninput={onSeekInput}
            onpointerup={onSeekEnd} onpointercancel={onSeekEnd}
            onkeydown={onSeekKey}
            style="background: linear-gradient(to right, var(--color-blue-500, #3b82f6) {seekPct}%, rgba(255,255,255,0.22) {seekPct}%);"
            class="seekbar w-full h-1.5 rounded-full appearance-none cursor-pointer focus:outline-none"
            aria-label={i18n.t.playbackPosition} aria-valuetext="{formatTime(hudTime)} {i18n.t.of} {formatTime(duration || 0)}"
          />
          {#if isSeeking}
            <!-- Preview follows the scrubber; chapter name (if any) stacked above → no overlap -->
            <div class="absolute bottom-full mb-4 -translate-x-1/2 pointer-events-none whitespace-nowrap flex flex-col items-center gap-0.5"
                 style="left: {Math.min(96, Math.max(4, seekPct))}%;">
              {#if trickplayTile}
                <!-- Trickplay preview image: cropped from the tile sheet -->
                <div class="rounded-lg overflow-hidden shadow-2xl ring-1 ring-white/25 mb-1.5"
                     style="width:{trickplayTile.w}px; height:{trickplayTile.h}px;
                            background-image:url('{trickplayTile.url}');
                            background-position:-{trickplayTile.x}px -{trickplayTile.y}px;
                            background-repeat:no-repeat;"></div>
              {/if}
              {#if showChapters && chapterNow >= 0}
                <span class="text-sm font-semibold text-white/80 drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)]">{chapterList[chapterNow].name}</span>
              {/if}
              <span class="text-4xl font-bold text-white tabular-nums drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)]">{formatTime(seekTime)}</span>
            </div>
          {/if}
          {#if hasChapterNav && duration > 0}
            <!-- Keyed by the server's number: two chapters at the same timestamp (common in rips) made
                 StartPositionTicks a duplicate key, and Svelte aborts the render on one. -->
            {#each chapterList as c (c.index)}
              <div class="absolute top-1/2 -translate-y-1/2 w-0.5 h-3 bg-white/60 rounded-full pointer-events-none"
                   style="left: {(c.start / duration) * 100}%"></div>
            {/each}
          {/if}
        </div>
        <div class="relative shrink-0">
          {#if timeMode === 'end'}
            <span class="absolute bottom-full right-2 mb-1 text-sm font-medium text-gray-400 whitespace-nowrap pointer-events-none">{i18n.t.endsAt}</span>
          {/if}
          <button onclick={(e) => { e.stopPropagation(); cycleTimeMode(); }}
            class="text-xl text-right tabular-nums cursor-pointer rounded-md px-2 py-1
                   hover:text-blue-300
                   focus:text-white focus:bg-blue-600 focus:ring-2 focus:ring-white focus:outline-none">
            {rightTimeLabel}
          </button>
        </div>
      </div>

      <!-- TRANSPORT CONTROLS -->
      <div class="flex justify-between items-center w-full px-4">
        <div class="flex items-center gap-6">

          <!-- Previous episode: |◄ — transport navigation (sequential) -->
          <button onclick={goToPrevEpisode}
            disabled={!prevEpisode}
            class="p-3 text-gray-400 hover:text-white focus:text-white focus:outline-none disabled:opacity-30"
            aria-label={prevPart ? partName(partAt - 1) : isFilm(prevEpisode ?? item) ? i18n.t.prevFilm : i18n.t.prevEpisode} {@attach hint()}>
            <!-- |◄ : bar on the left + triangle points LEFT -->
            <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
              <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/>
            </svg>
          </button>

          <!-- Chapter back — only when enabled AND chapter markers exist.
               Icon deliberately DIFFERENT from the episode skip: chevron onto a dot (= chapter marker). -->
          {#if hasChapterNav}
            <button onclick={chapterPrev} class="p-2.5 text-gray-500 hover:text-white focus:text-white focus:outline-none" aria-label={i18n.t.chapterPrev} {@attach hint()}>
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15 7l-5 5 5 5"/>
                <circle cx="8" cy="12" r="1.6" fill="currentColor" stroke="none"/>
              </svg>
            </button>
          {/if}

          <button data-ok-repeats onclick={() => skip(-seekBack)} class="p-3 text-gray-400 hover:text-white focus:text-white focus:outline-none"
            aria-label={i18n.t.rewindBy.replace('{n}', seekBack)} {@attach hint()}>
            <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12.066 11.2a1 1 0 000 1.6l5.334 4A1 1 0 0019 16V8a1 1 0 00-1.6-.8l-5.334 4zM4.066 11.2a1 1 0 000 1.6l5.334 4A1 1 0 0011 16V8a1 1 0 00-1.6-.8l-5.334 4z"/>
            </svg>
          </button>

          <button onclick={togglePlay} {@attach focusOnMount()} bind:this={playPauseBtn} aria-label={isPlaying ? i18n.t.pause : i18n.t.play}
            class="p-4 bg-white text-black rounded-full hover:scale-110 focus:scale-110 transition-transform focus:outline-none shadow-xl">
            {#if isPlaying}
              <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
            {:else}
              <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
            {/if}
          </button>

          <button data-ok-repeats onclick={() => skip(seekForward)} class="p-3 text-gray-400 hover:text-white focus:text-white focus:outline-none"
            aria-label={i18n.t.forwardBy.replace('{n}', seekForward)} {@attach hint()}>
            <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M11.934 12.8a1 1 0 000-1.6l-5.334-4A1 1 0 005 8v8a1 1 0 001.6.8l5.334-4zM19.934 12.8a1 1 0 000-1.6l-5.334-4A1 1 0 0013 8v8a1 1 0 001.6.8l5.334-4z"/>
            </svg>
          </button>

          <!-- Chapter forward — only when enabled AND chapter markers exist.
               Icon deliberately DIFFERENT from the episode skip: chevron onto a dot (= chapter marker). -->
          {#if hasChapterNav}
            <button onclick={chapterNext} class="p-2.5 text-gray-500 hover:text-white focus:text-white focus:outline-none" aria-label={i18n.t.chapterNext} {@attach hint()}>
              <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 7l5 5-5 5"/>
                <circle cx="16" cy="12" r="1.6" fill="currentColor" stroke="none"/>
              </svg>
            </button>
          {/if}

          <!-- Next episode: ►| — transport navigation (sequential), counts as a deliberate action -->
          <button onclick={() => goToNextEpisode(true)}
            disabled={!nextEpisode}
            class="p-3 text-gray-400 hover:text-white focus:text-white focus:outline-none disabled:opacity-30"
            aria-label={nextPart ? partName(partAt + 1) : isFilm(nextEpisode ?? item) ? i18n.t.nextFilm : i18n.t.nextEpisode} {@attach hint()}>
            <!-- ►| : triangle points RIGHT + bar on the right -->
            <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
              <path d="M16 6h2v12h-2zm-10 0l9 6-9 6V6z"/>
            </svg>
          </button>
        </div>

        <div class="flex items-center gap-4">

          <!-- ONLY THIS EPISODE — one-shot sleep switch (opt-in), first of the right group.
               Only visible when enabled AND an auto-advance is active (otherwise pointless). -->
          {#if playbackPrefs.sleepButton && autoAdvanceOn}
            <button onclick={(e) => { e.stopPropagation(); toggleStopAfter(); }} aria-label={isFilm(item) ? i18n.t.stopAfterFilm : i18n.t.stopAfterEpisode} {@attach hint()}
              class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white
                     {stopAfterThis ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>
              </svg>
            </button>
          {/if}
          <!-- EPISODES — the series' episode list (only for an episode of a series with more than one, not in a queue).
               A screen above a strip of three: the episode and its neighbours. Lines would read as the playlist's button
               beside it, a stack as the collection's. -->
          {#if canListEpisodes}
            <button onclick={(e) => { e.stopPropagation(); showEpisodes ? closeEpisodes() : openEpisodes(); }} aria-label={i18n.t.episodes} {@attach hint()}
              class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white
                     {showEpisodes ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3.5" width="18" height="11.5" rx="2"/>
                <path fill="currentColor" stroke="none" d="M10.2 6.6v5.3l4.6-2.65z"/>
                <path stroke-linecap="round" d="M4 19.5h4M10 19.5h4M16 19.5h4"/>
              </svg>
            </button>
          {/if}
          <!-- CHAPTERS — the list of them (issue #53); with the chapter marks, like the two jump buttons -->
          {#if hasChapterNav}
            <button onclick={(e) => { e.stopPropagation(); openSettings('chapters'); }} aria-label={i18n.t.chapters} {@attach hint()}
              class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white
                     {showSettings && settingsTab === 'chapters' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/>
              </svg>
            </button>
          {/if}
          <!-- Favorite -->
          <button onclick={toggleFavorite} aria-label={isFavorite ? i18n.t.removeFavorite : i18n.t.addFavorite} {@attach hint()}
            class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white {isFavorite ? 'text-red-500' : 'text-gray-400 hover:text-white focus:text-white'}">
            <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
            </svg>
          </button>

          <!-- Add to playlist -->
          <button onclick={(e) => { e.stopPropagation(); openPicker('playlist'); }} aria-label={i18n.t.addToPlaylist} {@attach hint()}
            class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white text-gray-400 hover:text-white focus:text-white">
            <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 6h13M3 12h9m-9 6h9m4-3v6m3-3h-6"/></svg>
          </button>

          {#if canManageCollections}
          <!-- Add to collection -->
          <button onclick={(e) => { e.stopPropagation(); openPicker('collection'); }} aria-label={i18n.t.addToCollection} {@attach hint()}
            class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white text-gray-400 hover:text-white focus:text-white">
            <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/></svg>
          </button>
          {/if}

          <!-- AUDIO — icon only (replaces the gear) -->
          <button onclick={(e) => { e.stopPropagation(); openSettings('audio'); }} aria-label={i18n.t.audio} {@attach hint()}
            class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white
                   {showSettings && settingsTab === 'audio' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
            <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"/>
            </svg>
          </button>

          <!-- SUBTITLES — icon only -->
          <button onclick={(e) => { e.stopPropagation(); openSettings('subtitle'); }} aria-label={i18n.t.subtitles} {@attach hint()}
            class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white
                   {showSettings && settingsTab === 'subtitle' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
            <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/>
              <text x="12" y="15.6" text-anchor="middle" font-size="8.5" font-weight="700" fill="currentColor" stroke="none" font-family="ui-sans-serif, system-ui, sans-serif">CC</text>
            </svg>
          </button>

          <!-- PLAYBACK INFO — only when enabled in the settings -->
          {#if playbackPrefs.showPlaybackInfo}
            <button onclick={(e) => { e.stopPropagation(); toggleInfoOverlay(); }} aria-label={i18n.t.playbackInfo} {@attach hint()}
              class="p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-white
                     {showInfoOverlay ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="9"/>
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 11v5"/>
                <circle cx="12" cy="8" r="0.6" fill="currentColor" stroke="none"/>
              </svg>
            </button>
          {/if}

        </div>
      </div>
    </div>

    <!-- EPISODE LIST — above the bar and its time line (hudBottomH), as wide as the HUD. The track panel's ground:
         dark, no white fill over the film (HDR, §230), no backdrop-blur (§ above). lookahead(): the cards stand in a
         scrolling row, where webOS 25's engine starts a lazy picture only once it is in view (§185). -->
    {#if showEpisodes}
      <div bind:this={episodesPanel} data-focus-trap transition:uiFade onoutrostart={dropTrapOnOutro} onintrostart={trapOnReopen} {@attach lookahead()}
        style="bottom: calc({hudBottomH}px + 3.5rem)"
        class="grow-in origin-bottom absolute left-10 right-10 bg-gray-900/95 border border-gray-700 rounded-2xl shadow-2xl z-[60] pt-5 flex flex-col gap-2">
        <div class="flex items-center gap-6 px-8 min-w-0">
          <h2 class="text-2xl font-bold text-white shrink-0">{i18n.t.episodes}</h2>
          {#if listSeasons.length > 1}
            <SeasonChips seasons={listSeasons} current={listSeason} onPick={pickListSeason} class="min-w-0" />
          {/if}
        </div>
        <div bind:this={episodesRow} data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar px-8 pt-4 pb-6">
          {#each listSteps.slice([{ items: listItems }])[0]?.items ?? [] as ep (ep.Id)}
            <EpisodeCard item={ep} onclick={() => pickEpisode(ep)} spoiler={isSpoiler(ep, spoilerProtection)}
              label={ep.Id === film.Id ? i18n.t.nowPlaying : ''} />
          {/each}
        </div>
      </div>
    {/if}

    <!-- SETTINGS PANEL — bind:this for webOS D-pad focus -->
    <!-- No backdrop-blur: at 95% opacity the blur is practically invisible, but over the
         running video it would still force a re-sample per video frame (expensive on the B4). -->
    {#if showSettings}
      <div bind:this={settingsPanel} data-focus-trap transition:uiFade onoutrostart={dropTrapOnOutro} onintrostart={trapOnReopen} tabindex="-1"
        aria-label={panelTitle}
        class="grow-in origin-bottom-right absolute bottom-32 right-12 bg-gray-900/95 border border-gray-700 rounded-2xl shadow-2xl z-[60] p-6 flex flex-col gap-6 {settingsTab === 'chapters' ? 'w-[32rem]' : 'w-96'} max-h-[60vh] focus:outline-none">

        <h2 class="text-2xl font-bold text-white">{panelTitle}</h2>

        <!-- lookahead(): the chapters' pictures a screen ahead, not all at once beside the running film (§185) -->
        <div class="overflow-y-auto hide-scrollbar flex flex-col gap-2" {@attach settingsTab === 'chapters' && lookahead()}>

          {#if settingsTab === 'audio'}
            {#each audioMenu as stream (stream.Index)}
              {const l = $derived(trackNames.get(stream.Index))}
              <button onclick={() => changeTrack('audio', stream.Index)} data-selected={selectedAudioIndex === stream.Index || null}
                class="text-left p-3 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white
                       {selectedAudioIndex === stream.Index ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                {l?.main}{#if l?.tech}<span class="opacity-70 in-data-selected:opacity-100">{' · ' + l.tech}</span>{/if}
              </button>
            {:else}
              <p class="text-gray-500 text-sm p-3">—</p>
            {/each}
          {:else if settingsTab === 'chapters'}
            <!-- Pictures only where the server made some (off by default there) -->
            {#each chapterList as c, n (c.index)}
              <button onclick={() => pickChapter(c)} data-selected={n === chapterNow || null}
                class="flex items-center gap-4 text-left {chapterPics ? 'p-2 pr-3' : 'p-3'} rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white
                       {n === chapterNow ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                {#if chapterPics}
                  <span class="shrink-0 w-24 aspect-video rounded-md overflow-hidden bg-gray-900">
                    {#if c.tag}<img src={chapterImageUrl(c)} alt="" loading="lazy" class="w-full h-full object-cover" />{/if}
                  </span>
                {/if}
                <span class="flex-1 min-w-0 line-clamp-2">{c.name}</span>
                <span class="shrink-0 tabular-nums opacity-70 in-data-selected:opacity-100">{formatTime(c.start)}</span>
              </button>
            {/each}
          {:else}
            <button onclick={() => changeTrack('subtitle', -1)} data-selected={selectedSubtitleIndex === -1 || null}
              class="text-left p-3 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white
                     {selectedSubtitleIndex === -1 ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
              {i18n.t.subtitleOff}
            </button>
            {#each subtitleMenu as stream (stream.Index)}
              {const l = $derived(trackNames.get(stream.Index))}
              <button onclick={() => changeTrack('subtitle', stream.Index)} data-selected={selectedSubtitleIndex === stream.Index || null}
                onfocus={() => askSubtitleAhead(stream)} onblur={leaveSubtitle} onpointermove={(e) => pointAtSubtitle(e, stream)} onpointerleave={() => { if (pointed === stream.Index) { pointed = null; leaveSubtitle(); } }}
                class="text-left p-3 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white
                       {selectedSubtitleIndex === stream.Index ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                {l?.main}{#if l?.tech}<span class="opacity-70 in-data-selected:opacity-100">{' · ' + l.tech}</span>{/if}
                {#if subWaiting && selectedSubtitleIndex === stream.Index}<Ring class="w-4 h-4 inline-block align-[-0.15em] ml-1" tone="text-white" late />{/if}
              </button>
            {/each}
          {/if}

          <!-- Offset control: sits outside the audio/subtitle branch above, so it must check the tab
               itself — otherwise it also shows up under "Audio", where it has no meaning. -->
          {#if settingsTab === 'subtitle' && (subtitleCues.length > 0 || assActive || graphicRenderer)}
            <div class="mt-3 pt-3 border-t border-gray-700/60 flex items-center justify-between gap-3 px-1">
              <span class="text-sm text-gray-300 font-medium">{i18n.t.subtitleOffset}</span>
              <div class="flex items-center gap-2">
                <button data-ok-repeats onclick={() => adjustSubtitleOffset(-0.5)} aria-label={formatOffset(-0.5)}
                  class="w-9 h-9 rounded-lg bg-gray-800 text-white text-xl font-bold leading-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white hover:bg-gray-700 focus:bg-gray-700">−</button>
                <span class="text-sm text-white w-16 text-center tabular-nums">{formatOffset(subtitleOffset)}</span>
                <button data-ok-repeats onclick={() => adjustSubtitleOffset(0.5)} aria-label={formatOffset(0.5)}
                  class="w-9 h-9 rounded-lg bg-gray-800 text-white text-xl font-bold leading-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white hover:bg-gray-700 focus:bg-gray-700">+</button>
              </div>
            </div>
          {/if}

        </div>
      </div>
    {/if}

  </div>
  <!-- END MAIN OVERLAY -->


  <!-- SUBTITLE OVERLAY — our own VTT renderer (native track display is unreliable on webOS).
       Moves up when the control bar is visible so nothing is covered: never lower than 11rem from the bottom, so it
       rises by max(0, 11rem − X%) — as translate, so the compositor runs it over the film; a moving `bottom` laid the
       line out and repainted it in every frame (§212). vh = % of this h-screen box. -->
  {#if currentSubtitleText && !showEpisodes}
    <div class="absolute inset-x-0 z-[65] flex justify-center px-[8%] pointer-events-none transition-transform duration-200"
         style="bottom:{subBottom}%" style:translate={showControls ? `0 min(0px, calc(${subBottom}vh - 11rem))` : '0 0'}>
      <span class="subtitle-box" data-text={currentSubtitleText} style={subStyle}>{currentSubtitleText}</span>
    </div>
  {/if}


  <!-- SKIP RECAP / INTRO — bottom left, one button for both (see activeSkip) -->
  {#if activeSkip}
    <!-- The Player's cards' dark ground, focus as the app's white ring (§230): focused from its first frame, a white fill
         was its look for the whole prompt — 83 % of its box near white; now 15 %. Unfocused (the HUD brought it back,
         or ◄► took the focus) it goes grey, or the two would read alike. -->
    <div transition:uiFade onoutrostart={releaseOverlay} class="absolute bottom-44 left-12 z-[70]">
      <button onclick={() => (activeSkip === 'recap' ? skipRecap() : skipIntro())} {@attach focusSkipPrompt}
        class="bg-gray-900/90 border border-gray-700 text-gray-300 font-bold text-2xl
               px-10 py-5 rounded-xl flex items-center gap-4 shadow-2xl
               focus:border-transparent focus:text-white focus:ring-4 focus:ring-white focus:outline-none">
        <!-- Double arrow right for "skip" -->
        <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
          <path d="M5.59 7.41L10.18 12l-4.59 4.59L7 18l6-6-6-6zM16 6h2v12h-2z"/>
        </svg>
        {activeSkip === 'recap' ? i18n.t.skipRecap : i18n.t.skipIntro}
      </button>
    </div>
  {/if}


  <!-- NEXT EPISODE — bottom right. "Play now" in both cards is the dialogs' primary (§230): white, it stood through the
       whole credits — the outro card from their start — as the brightest thing on an HDR screen. ONE card for the two
       (§243): the countdown's carries its bar. -->
  {#snippet nextCard(label, name, play, cancel, countdown = false)}
    <div class="bg-gray-900/95 border border-gray-700 rounded-2xl shadow-2xl p-6 w-[30rem] flex flex-col gap-3">
      <div class="flex items-center gap-3">
        {#if nextEpisodeImage}
          <img src={nextEpisodeImage} alt="" decoding="async"
            class="w-32 aspect-video object-cover rounded-lg shrink-0 bg-gray-800" />
        {/if}
        <div class="min-w-0 flex-1 flex flex-col gap-1">
          <span class="text-sm font-semibold text-gray-400 uppercase tracking-wider">{label}</span>
          <span class="text-xl font-bold text-white truncate">{name}</span>
          {#if nextEpisodeMeta}<span class="text-base text-gray-400">{nextEpisodeMeta}</span>{/if}
        </div>
      </div>
      {#if countdown}
        <!-- {#key}: changing an animation's properties on a live element does not reliably restart
             it, replacing the element does. Only a seek gets here, never a normal tick. -->
        <div class="h-1.5 bg-gray-700 rounded-full overflow-hidden">
          {#key countdownRun}
            <div class="h-full bg-blue-500 countdown-bar"
              style="--from:{barFrom}; --dur:{barSeconds}s;
                     animation-play-state:{isPlaying && !isBuffering ? 'running' : 'paused'};"></div>
          {/key}
        </div>
      {/if}
      <div class="flex gap-3">
        <button onclick={play} {@attach focusOnMount()}
          class="{DIALOG.primary} flex-1 text-lg py-3 flex items-center justify-center gap-2">
          <svg class="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
          {i18n.t.playNow}
        </button>
        <button onclick={cancel}
          class="px-4 bg-gray-700 text-white font-bold text-lg py-3 rounded-xl
                 focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
          {i18n.t.cancel}
        </button>
      </div>
    </div>
  {/snippet}

  <!-- AUTO-PLAY COUNTDOWN — with "Play now" / "Cancel" -->
  {#if nextCountdown !== null && nextEpisode}
    <div transition:uiFade onoutrostart={releaseOverlay} data-focus-trap class="absolute bottom-12 right-12 z-[70] transition-transform duration-300 {showControls ? '-translate-y-32' : ''}">
      {@render nextCard(isFilm(upNext) ? plural('nextFilmCountdown', nextCountdown) : plural('nextEpisodeCountdown', nextCountdown),
        nextEpisode.Name, () => goToNextEpisode(true), cancelCountdown, true)}
    </div>
  {/if}

  <!-- Manual "next episode" prompt (no countdown): appears with auto-play disabled OR after
       cancelling the timer. The user decides — "Cancel" stays on the current episode (outro). -->
  {#if outroPromptActive && upNext && nextCountdown === null && !outroDismissed && !showStillWatching && !showEpisodes && !showSettings}
    <div transition:uiFade onoutrostart={releaseOverlay} data-focus-trap class="absolute bottom-12 right-12 z-[70] transition-transform duration-300 {showControls ? '-translate-y-32' : ''}">
      {@render nextCard(isFilm(upNext) ? i18n.t.nextFilm : i18n.t.nextEpisode, upNext.Name,
        () => goToNextEpisode(true, upNext), () => { outroDismissed = countdownDismissed = true; })}
    </div>
  {/if}

  <!-- "Still watching?" – paused after inactivity. Its button is the dialogs' primary like the error's beside it and the
       next-episode cards (§230), not a white fill over the film. -->
  {#if showStillWatching}
    <!-- data-focus-trap: the prompt is the only thing that may take focus — spatial navigation must
         not reach the player controls underneath. -->
    <div data-focus-trap role="dialog" aria-modal="true" tabindex="-1"
      transition:uiFade onoutrostart={dropTrapOnOutro} class="absolute inset-0 z-[120] bg-black/85 flex items-center justify-center">
      <div class="{DIALOG.panel} p-12 flex flex-col items-center gap-7 max-w-md text-center">
        <svg class="w-16 h-16 text-gray-500" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M2.036 12.322a1 1 0 010-.644C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178a1 1 0 010 .644C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z"/>
          <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
        </svg>
        <h2 class="text-3xl font-bold text-white">{i18n.t.stillWatching}</h2>
        <button onclick={resumeFromStillWatching} {@attach focusOnMount()}
          class="{DIALOG.primary} text-xl px-10 py-4 flex items-center gap-3">
          <svg class="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
          {i18n.t.continueWatching}
        </button>
        <p class="text-gray-400 text-base">{i18n.t.stillWatchingTimeout}</p>
      </div>
    </div>
  {/if}

</div>

<!-- Add to collection / playlist (shared component) -->
<AddToPicker mode={pickerMode} item={film} {selectedUser}
  onCreated={onLibChanged}
  onClose={async () => { pickerMode = null; if (wasPlayingBeforePicker) videoElement?.play().catch(() => {}); wasPlayingBeforePicker = false; resetControlsTimeout(); await tick(); if (controlOpener && document.contains(controlOpener)) controlOpener.focus(); else playerContainer?.focus(); controlOpener = null; }} />

<style>
  /* The controls' shade (§147). Its job is the HUD's text over ANY picture: on a pure white frame — the worst case, no
     picture is brighter — every line keeps 4.5:1, down to "Episode X of Y" under a two-line title at 120 % (y ≈ 258 px,
     24 %: 0.675 black there). Top: 0.8 black to 14 %, then a smoothstep down to nothing at 54 %; bottom: a smoothstep from
     54 % up to 0.85 at 92 % (the time labels from 78 %). Smoothstep is flat at both ends — three straight pieces (it was
     0.8 → 0.65 at 28 % → 0 at 50 %) left a visible edge where the slope changed. Stops = 0.8·(1 − smoothstep), 8 steps. */
  .hud-shade {
    background-image: linear-gradient(to bottom,
      rgb(0 0 0 / 0.8) 14%, rgb(0 0 0 / 0.766) 19%, rgb(0 0 0 / 0.675) 24%, rgb(0 0 0 / 0.547) 29%, rgb(0 0 0 / 0.4) 34%,
      rgb(0 0 0 / 0.253) 39%, rgb(0 0 0 / 0.125) 44%, rgb(0 0 0 / 0.034) 49%, rgb(0 0 0 / 0) 54%,
      rgb(0 0 0 / 0.037) 58.75%, rgb(0 0 0 / 0.133) 63.5%, rgb(0 0 0 / 0.269) 68.25%, rgb(0 0 0 / 0.425) 73%,
      rgb(0 0 0 / 0.581) 77.75%, rgb(0 0 0 / 0.717) 82.5%, rgb(0 0 0 / 0.813) 87.25%, rgb(0 0 0 / 0.85) 92%);
  }

  /* JASSUB (ASS subtitles) puts its canvas right after the <video>: above the picture, below spinner and controls. */
  :global(canvas.JASSUB) { z-index: 20; }
  /* HDR brightness of PGS/VobSub (libbitsub appends its canvas to the video's parent) and ASS (JASSUB's, after the video):
     the root's only canvases. The step comes as a variable on the root: 17 steps, set once when playback starts (§189). */
  [data-sub-dim] > :global(canvas) { filter: brightness(var(--sub-dim)); }

  /* Auto-play countdown bar. Kept in the stylesheet rather than inline because Svelte scopes the
     @keyframes name together with the class — an inline `animation:` would reference a name that
     no longer exists. scaleX from a CSS variable, so one keyframe serves every restart.
     transform-origin:left → it empties towards the right. */
  .countdown-bar {
    transform-origin: left;
    animation: countdown-shrink var(--dur, 20s) linear forwards;
    /* Exempt from "Reduce animations". That setting forces animation-duration: 0ms !important on
       every element (App.svelte), and with `forwards` a zero-length run jumps straight to its END —
       scaleX(0) — so on a TV with the setting on the bar sat grey while the text counted down. Found
       on the B4, reproduced in desktop Chromium, so not a Chromium 120 issue. This is not decoration
       but the remaining time, and it runs on the compositor, i.e. the cheap kind the setting exists
       to spare. !important plus this rule's higher specificity (class + scope hash, 0-2-0, against
       the global rule's 0-1-0) is what lets it win. */
    animation-duration: var(--dur, 20s) !important;
  }
  @keyframes countdown-shrink {
    from { transform: scaleX(var(--from, 1)); }
    to   { transform: scaleX(0); }
  }

  /* Seek bar — watched part blue, rest light (consistent across all browsers),
     white handle, subtle focus aura instead of a strong ring (modern player style). The aura comes at once, like every
     focus in the app (§212): its 150 ms fade repainted the blurred shadow on the main thread in every frame (§223). */
  :global(.seekbar) { -webkit-appearance: none; appearance: none; }
  :global(.seekbar::-webkit-slider-thumb) {
    -webkit-appearance: none; appearance: none;
    width: 16px; height: 16px; border-radius: 9999px;
    background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.5); cursor: pointer;
  }
  :global(.seekbar::-moz-range-thumb) {
    width: 16px; height: 16px; border: none; border-radius: 9999px;
    background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.5); cursor: pointer;
  }
  :global(.seekbar:focus::-webkit-slider-thumb) {
    width: 24px; height: 24px;
    box-shadow: 0 0 0 5px var(--color-blue-500, #3b82f6), 0 0 16px 3px color-mix(in oklab, var(--color-blue-500, #3b82f6) 55%, transparent);
  }
  :global(.seekbar:focus::-moz-range-thumb) {
    width: 24px; height: 24px;
    box-shadow: 0 0 0 5px var(--color-blue-500, #3b82f6), 0 0 16px 3px color-mix(in oklab, var(--color-blue-500, #3b82f6) 55%, transparent);
  }

</style>
