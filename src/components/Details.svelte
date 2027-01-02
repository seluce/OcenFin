<script module>
  import { pageMemory } from '../utils.js';
  // The title pages last left for another page — a similar title, a person, a collection, the player (§256): the way back
  // puts the page up as it stood, at once, and asks again behind it. It loaded all over again, a spinner first — one to
  // two round trips to the server on every Back. Only ways back read it; a title opened afresh is asked for as always.
  // The view's own $state, as the list views keep theirs (§166): a mark made on the page is on the page Back shows.
  const kept = pageMemory(6);   // pages: keepPage() writes them, putUp() reads them
</script>

<script>
  import { i18n, LANGUAGES, plural, baseLang } from '../i18n.svelte.js';
  import { toggleWatchlist, inWatchlist } from '../watchlist.svelte.js';
  import { dlog, isBackKey, focusOnMount, itemProgress, minutesLeft, episodeCode, backdropUrl, logoUrl, runtimeLabel, itemLength, frameRateLabel, sizeLabel, bitrateLabel, endsAtLabel, authHeaders, popIcon, lateFade, blurUp, itemBlurHash, blurHashTint, makeFocusReturn, holdCardFocus, answerShape, takeMark, takeMarks, hint, longPress, scrollByKey, clampWatch, DIALOG, isSpoiler, getItemImageUrlWithFallbacks as getItemImageUrl } from '../utils.js';
  import { setFavorite, setPlayed, marksAt, marksSince, markedSince, afterMarks } from '../marks.js';
  import { askAhead, titleText } from '../ahead.js';
  import { filmParts, wholeFilm } from '../parts.js';
  import Dialog from './Dialog.svelte';
  import TextDialog from './TextDialog.svelte';
  import PageNote from './PageNote.svelte';
  import ShareDialog from './ShareDialog.svelte';
  import { pickDefaultTracks, rememberChoice, orderTracks } from '../trackmemory.js';
  import { trackLabels, soundLabel, videoCodecLabel } from '../tracklabel.js';
  import { playThemeFor, stopTheme, suppressTheme } from '../thememusic.js';
  import { refusalText, buildPlayQueue, playableFor, hasEarlierEpisodes, markEarlierPlayed, playbackPlan, startParams, prefetchPlaybackInfo, peekPlaybackInfo, playMethodOf, transcodeTargets, defaultAudioIndex, audioTranscodes, soundConverts, subtitleBurns, PLAY_METHODS, DIRECT_MAX_BITRATE } from '../playback.js';
  import { session } from '../session.svelte.js';
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import AddToPicker from './AddToPicker.svelte';
  import SubtitleSearch from './SubtitleSearch.svelte';
  import EpisodeCard from './EpisodeCard.svelte';
  import CardStatus from './CardStatus.svelte';
  import SeasonChips from './SeasonChips.svelte';
  import { cardSteps } from '../cardsteps.svelte.js';
  import TitleMeta from './TitleMeta.svelte';
  import PersonCard from './PersonCard.svelte';
  import Ring from './Ring.svelte';

  let {
    item,
    selectedUser,
    playbackPrefs = { audioLanguage: 'default', subtitleLanguage: 'default' },
    use24h = true,              // time format for the "ends at" chip (follows the setting)
    spoilerProtection = true,   // slightly obscure thumbnails of unwatched episodes
    detailsBackdrop = true,     // show the hero backdrop on the detail page (own toggle, decoupled from reduceAnimations)
    detailsLogo = false,        // title as a logo graphic instead of text (falls back to text if no logo exists)
    focusItemId = null, focusScrollTop = 0,   // where to land when App brings us back (person page)
    takeResume = null,          // App: hands back, ONCE, what was on screen when we were left for a collection, a person page or the player,
                                // and where the player left its title (`left`, maybe alone)
    onClose, onLibChanged, onOpenPerson, onOpenCollection, onPlayVideo,   // callback props
    onProgressChanged,          // something was marked (un)watched → App refreshes Continue watching and Up next on the dashboard
    onContextMenu,              // (item) => void — long OK on a card of the episode/season row or "more like this" (§238)
    onTrailerPlaying,           // (bool) => void — a trailer runs in the page's own window: no screensaver over it (§260)
  } = $props();

  let fullItem     = $state(null);
  // The title's own colour (poster, else backdrop): page background, the backdrop's fade, the rows'
  // background and the poster's shadow colour. Set as plain values on exactly those four elements —
  // as ONE variable on the root, every title change recalculated the style of the whole page
  // (measured, CODE-HEALTH §47). Solid colours and the existing shadow: no layer, blur or animation.
  let tint = $derived(blurHashTint(itemBlurHash(fullItem) || itemBlurHash(fullItem, 'Backdrop')));
  let relatedItems = $state([]);
  // A series page (§239): its seasons as chips and ONE season's episodes in the row (relatedItems) — no season posters.
  // The season lists already asked for are kept while the page stands ($state, so a mark in the row reaches the kept
  // list: Svelte writes through the proxy, not into the object it wraps), and ◄► over the chips ask nothing twice.
  let seasons  = $state([]);       // the series' seasons, as the server lists them (no pictures) — none: no chips
  let seasonId = $state(null);     // the season the row shows
  let seasonEps = $state({});      // season id → its episodes
  let seasonsIn = false, flat = false;   // answers in; `flat`: episodes without seasons — a row, no chips
  let nextIn = $state(false);      // … the next episode's: the button keeps room for its number until then
  let rowAsked = $state(false);    // the first season asked for has answered — failed counts too: the chips ask again (§240)
  let rowEl = $state();
  const rowSteps = cardSteps();    // a season of 150 episodes goes up in steps (a return to the 60th reaches it first)
  function putRow(items) { rowSteps.reset(); relatedItems = items; rowDue = false; rowSteps.grow(() => relatedItems.length); }
  // The episode row is still on its way: what stands below it — extras, cast, collections, suggestions — waits for it (§259;
  // the home screen builds top-down as well, §106). The cast came with the title and was pushed 600 px down by the row a moment
  // later. At most ROW_WAIT, and never on a way back: the card to land on can be one of them.
  let rowDue = $state(false), rowDueTimer = 0, castWaited = false;
  const ROW_WAIT = 1500;
  onDestroy(() => clearTimeout(rowDueTimer));
  // Series/season pages: what Play starts (playableFor — Next Up, else the first episode), fetched
  // with the page so the button can SAY it ("Play · S2:E2") and the episode row can mark it. Play
  // then starts exactly that one.
  let nextToPlay = $state(null);
  // The episode the row's description panel shows: the one under the focus, else the next one.
  let focusedEpisode = $state(null);
  // "Mark earlier episodes as watched" in the ⋮ menu: null | 'busy' | { n } — see markEarlier().
  let earlier = $state(null);
  // "S1:E2 · Title" — the episode row's panel and the share dialog (the number: episodeCode, utils.js, §141)
  const epTitle = (ep) => [episodeCode(ep), ep?.Name].filter(Boolean).join(' · ');
  let similarItems = $state([]);
  let collections  = $state([]);   // collections (BoxSets) that contain the title — Jellyfin 12+
  let collectionsEl = $state();
  let extras       = $state([]);   // special features (making-ofs, deleted scenes, …)
  let isLoading    = $state(true);

  let selectedAudioIndex    = $state(-1);
  let selectedSubtitleIndex = $state(-1);
  let selectedMediaSourceId = $state(null);   // chosen version (FullHD/4K …), when several exist

  // currently chosen source (for stream info, audio/subtitle tracks)
  let selectedSource = $derived(
    fullItem?.MediaSources?.find(s => s.Id === selectedMediaSourceId)
    || fullItem?.MediaSources?.[0] || null
  );

  // Technical badges for the CURRENT version (resolution / dynamic range / codec / premium
  // audio). Derived from selectedSource + selectedAudioIndex, so switching the version or the
  // audio track updates them automatically. SDR and common audio formats are intentionally
  // omitted — the badge row is for standout capabilities, not every codec detail.
  let techBadges = $derived.by(() => {
    const streams = selectedSource?.MediaStreams || [];
    const v = streams.find(s => s.Type === 'Video');
    if (!v) return [];
    const out = [];
    // premium=true → standout capabilities (brighter badge); baseline stays dimmer.
    const r = resLabel(v);
    if (r) out.push({ label: r, premium: r === '4K' });
    const range = rangeLabel(v);
    if (range) out.push({ label: range, premium: true });
    const codec = videoCodecLabel(v);
    if (codec) out.push({ label: codec, premium: false });
    // Premium audio of the SELECTED track (fallback: source default, then first audio)
    const audio = streams.find(s => s.Type === 'Audio' && s.Index === selectedAudioIndex)
               || streams.find(s => s.Type === 'Audio' && s.Index === selectedSource?.DefaultAudioStreamIndex)
               || streams.find(s => s.Type === 'Audio');
    if (audio) {
      const meta = `${audio.Profile || ''} ${audio.DisplayTitle || ''}`.toLowerCase();
      const ac = (audio.Codec || '').toLowerCase();
      if (meta.includes('atmos')) out.push({ label: 'Dolby Atmos', premium: true });
      else if (meta.includes('dts:x') || meta.includes('dts-x')) out.push({ label: 'DTS:X', premium: true });
      else if (ac === 'truehd') out.push({ label: 'Dolby TrueHD', premium: true });
      else if (meta.includes('dts-hd ma')) out.push({ label: 'DTS-HD MA', premium: true });
    }
    return out;
  });

  // Resolution class from a video stream — classify by WIDTH (the standard), not height:
  // widescreen films (e.g. 1920x800, 2.40:1) have reduced height and would otherwise
  // mis-read as 720p even though they are a full 1080p source.
  function resLabel(v) {
    const w = v?.Width || 0, h = v?.Height || 0;
    return (w >= 3840 || h >= 2160) ? '4K'
         : (w >= 1920 || h >= 1080) ? '1080p'
         : (w >= 1280 || h >= 720)  ? '720p'
         : (h ? h + 'p' : '');
  }

  // Dynamic range as the badges and the version list name it; '' for SDR (the codec: videoCodecLabel(), tracklabel.js).
  function rangeLabel(v) {
    const range = (v?.VideoRangeType || v?.VideoRange || '').toUpperCase();
    return range.includes('DOVI') || range.includes('DOLBY') ? 'Dolby Vision'
         : range.includes('HDR10PLUS') || range.includes('HDR10+') ? 'HDR10+'
         : range.includes('HDR10') ? 'HDR10'
         : range.includes('HLG') ? 'HLG'
         : range === 'HDR' ? 'HDR' : '';
  }

  // The media info's finer picture details (§148). Dynamic range by VideoRangeType, Dolby Vision with its profile in
  // the usual notation (profile.compatibility: 8.1 = HDR10 underneath, 8.4 = HLG, 7.6 = a disc's HDR10, 5 = none)
  // and what a TV without Dolby Vision shows instead — the base layer.
  const RANGE_TYPES = { SDR: 'SDR', HDR10: 'HDR10', HDR10Plus: 'HDR10+', HLG: 'HLG' };
  const DV_BASE = { DOVIWithHDR10: 'HDR10', DOVIWithEL: 'HDR10', DOVIWithHLG: 'HLG', DOVIWithSDR: 'SDR', DOVIWithHDR10Plus: 'HDR10+', DOVIWithELHDR10Plus: 'HDR10+' };
  function rangeDetail(v) {
    const t = v?.VideoRangeType || '';
    if (!t.startsWith('DOVI')) return RANGE_TYPES[t] || (v?.VideoRange && v.VideoRange !== 'Unknown' ? v.VideoRange : '');
    const p = v.DvProfile ? ` ${v.DvProfile}${v.DvBlSignalCompatibilityId ? '.' + v.DvBlSignalCompatibilityId : ''}` : '';
    return `Dolby Vision${p}${DV_BASE[t] ? ' + ' + DV_BASE[t] : ''}`;
  }
  const kHz = (hz) => hz ? `${new Intl.NumberFormat(i18n.lang, { maximumFractionDigits: 1 }).format(hz / 1000)} kHz` : '';
  const fileName = (path) => (path || '').split(/[\\/]/).pop();

  // A version's own name (§134). Jellyfin names an alternate version after what its file adds to the folder's name
  // ("2160p Remux", "Director's Cut"); the main file, and a version grouped in by hand, after the whole file name,
  // which starts with the title — that prefix and a year after it say nothing here. A name that is only the
  // resolution ("1080p", "2160p", "4K") repeats the technical part and is dropped too.
  const RES_WORDS = { '4K': ['4k', '2160p', 'uhd'], '1080p': ['1080p', 'fhd', 'full hd'], '720p': ['720p', 'hd'] };
  function versionName(src, res) {
    let n = (src?.Name || '').trim();
    const t = (fullItem?.Name || '').trim();
    if (t && n.toLowerCase().startsWith(t.toLowerCase()))
      n = n.slice(t.length).replace(/^[\s._-]*(?:\(?(?:19|20)\d{2}\)?(?=[\s._)-]|$))?[\s._)-]*/, '').trim();
    const plain = n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return !plain || (RES_WORDS[res] || [res.toLowerCase()]).includes(plain) ? '' : n;
  }
  // Every version's label: { name, tech, extra }. Two versions that still read the same (two 1080p encodes, a
  // version named like the title) get their size, and where even that does not tell them apart, a number —
  // the list used to show "4K HEVC" twice for a Dolby Vision remux and an HDR10 director's cut.
  let sourceLabels = $derived.by(() => {
    const srcs = fullItem?.MediaSources || [];
    const labels = new Map(srcs.map(src => {
      const v = (src.MediaStreams || []).find(s => s.Type === 'Video');
      const res = resLabel(v);
      const tech = [res, rangeLabel(v), videoCodecLabel(v)].filter(Boolean).join(' ');
      const name = versionName(src, res);
      return [src.Id, { name: name || (tech ? '' : src.Name || i18n.t.source), tech, extra: '' }];
    }));
    const alike = (key) => srcs.reduce((m, src) => { const k = key(labels.get(src.Id)); m.set(k, (m.get(k) || 0) + 1); return m; }, new Map());
    const base = (l) => `${l.name}|${l.tech}`;
    let counts = alike(base);
    for (const src of srcs) { const l = labels.get(src.Id); if (counts.get(base(l)) > 1 && src.Size > 0) l.extra = sizeLabel(src.Size); }
    const full = (l) => `${base(l)}|${l.extra}`;
    counts = alike(full);
    const nth = new Map();
    for (const src of srcs) {
      const l = labels.get(src.Id), k = full(l);
      if (counts.get(k) > 1) { nth.set(k, (nth.get(k) || 0) + 1); l.extra = [l.extra, `#${nth.get(k)}`].filter(Boolean).join(' · '); }
    }
    return labels;
  });

  // The audio and subtitle lists in the order orderTracks gives them (the profile's languages first).
  let audioChoices    = $derived(orderTracks(selectedSource?.MediaStreams, 'Audio', playbackPrefs, baseLang(i18n.lang)));
  let subtitleChoices = $derived(orderTracks(selectedSource?.MediaStreams, 'Subtitle', playbackPrefs, baseLang(i18n.lang)));
  // Their names (tracklabel.js): language, flags and what the Title adds; tracks that read the same get a number
  let trackNames = $derived(trackLabels(selectedSource?.MediaStreams));

  // Choose default audio/subtitle for a source — the shared rule in trackmemory.js, which the Player
  // applies to every start that does not come through this page (series play button, play-all, …).
  let subtitleByHand = false;   // plain let: nothing renders from it
  function applySourceDefaults(src) {
    const t = pickDefaultTracks(src, { seriesId: fullItem?.SeriesId, prefs: playbackPrefs });
    selectedAudioIndex    = t.audio;
    selectedSubtitleIndex = t.subtitle;
    subtitleByHand = false;
  }

  // A track picked here counts like one picked in the Player's menu: it becomes the series' memory.
  // The Player plays exactly what is chosen here (§260); the next episode finds its tracks through that memory.
  // With "only for foreign audio" the subtitle depends on the audio, so another audio track picks it
  // again — unless a subtitle was picked here by hand (subtitleByHand, above applySourceDefaults).
  function pickTrack(kind, index) {
    if (kind === 'audio') {
      selectedAudioIndex = index;
      if (playbackPrefs.subtitleSmart && !subtitleByHand && selectedSource)
        selectedSubtitleIndex = pickDefaultTracks(selectedSource, { seriesId: fullItem?.SeriesId, prefs: playbackPrefs, audio: index }).subtitle;
    } else { selectedSubtitleIndex = index; subtitleByHand = true; }
    rememberChoice(fullItem?.SeriesId, kind, index, getMediaStreams(kind === 'audio' ? 'Audio' : 'Subtitle'), playbackPrefs);
  }

  // ---- Find subtitles with the server's providers (SubtitleSearch) ---------------------------------
  // Only for profiles the server lets manage subtitles (admin, or "allow subtitle management") — the
  // search and the download both answer 403 otherwise.
  const canSearchSubtitles = $derived(!!(selectedUser?.Policy?.IsAdministrator || selectedUser?.Policy?.EnableSubtitleManagement));
  let subtitleSearchOpen = $state(false);
  const subtitleSearchReturn = makeFocusReturn();
  function openSubtitleSearch() {
    subtitleSearchReturn.capture(openTrigger || document.activeElement);
    closeDropdown(false);
    subtitleSearchOpen = true;
  }
  function closeSubtitleSearch() {
    subtitleSearchOpen = false;
    // Back where it was opened — unless that was the "Search subtitles" button of a title WITHOUT
    // subtitles, which has just turned into the dropdown: then the dropdown. Two ticks: the dialog's trap goes a moment
    // after the flush, and the pressed result holds focus through the fade — nobody took it over then (§260).
    const opener = subtitleSearchReturn.cancel();
    tick().then(() => tick()).then(() => (opener?.isConnected ? opener : document.querySelector('[data-subtitle-trigger]'))?.focus());
  }
  // The language to search first: the profile's subtitle language, else the app's.
  const subtitleSearchLang = $derived(LANGUAGES.some(l => l.key === playbackPrefs.subtitleLanguage) ? playbackPrefs.subtitleLanguage : baseLang(i18n.lang));
  // The server reads a downloaded subtitle in with a refresh it queues — wait for the new track (a
  // stream this version did not have before, by content, since indexes of external files can shift)
  // and pick it. Bounded; false when it is not there yet, and the dialog says it will turn up.
  async function awaitNewSubtitle() {
    const id = fullItem?.Id, srcId = selectedMediaSourceId;
    const key = (st) => `${st.Codec}|${st.Language}|${st.Path || st.DisplayTitle || ''}|${st.IsForced}`;
    const before = new Set(getMediaStreams('Subtitle').map(key));
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 1500));
      if (!alive || fullItem?.Id !== id) return false;
      try {
        const r = await fetch(`${session.serverUrl}/Items/${id}?UserId=${selectedUser.Id}`, { headers: authHeaders() });
        if (!r.ok) continue;
        const d = await r.json();
        const src = (d.MediaSources || []).find(x => x.Id === srcId) || d.MediaSources?.[0];
        const added = (src?.MediaStreams || []).find(st => st.Type === 'Subtitle' && !before.has(key(st)));
        if (!added || !alive || fullItem?.Id !== id) continue;
        const here = document.activeElement;
        fullItem.MediaSources = d.MediaSources;
        fullItem.MediaStreams = d.MediaStreams;
        // The dialog closed meanwhile: its button, focused again, has just turned into the dropdown (§260)
        tick().then(() => { if (!here?.isConnected && document.activeElement === document.body) document.querySelector('[data-subtitle-trigger]')?.focus(); });
        if (selectedMediaSourceId === srcId) pickTrack('subtitle', added.Index);   // not onto another version, picked once the dialog was closed (§260)
        dlog('[subtitles] downloaded track on the title after', (i + 1) * 1.5, 's:', added.DisplayTitle || added.Language);
        return true;
      } catch { /* next try */ }
    }
    return false;
  }

  // On resolution/version change: reset the tracks to the source's default values
  function onSourceChange() {
    const src = fullItem?.MediaSources?.find(s => s.Id === selectedMediaSourceId);
    if (src) applySourceDefaults(src);
  }

  // ---- Custom dropdowns (resolution/audio/subtitle) -------------------------------------------
  // The track chips under the action row (§216): a choice is a filled pill with an arrow, a fact a quiet one.
  const CHIP = 'max-w-[32rem] flex items-center gap-2.5 pl-4 pr-3.5 py-2 rounded-full bg-gray-800/80 shadow-lg focus:bg-gray-700 focus:outline-none focus:ring-4 focus:ring-blue-500';
  const CHIP_STATIC = 'max-w-[32rem] min-w-0 flex items-center gap-2.5 px-4 py-2 rounded-full border border-white/10 bg-black/30 text-gray-300';
  const CHIP_ICON = 'w-5 h-5 shrink-0 text-gray-400';
  const CHIP_LIST = 'pop-in absolute left-0 z-30 w-max min-w-full max-w-[36rem] overflow-y-auto hide-scrollbar flex flex-col gap-1 bg-gray-900 rounded-xl border border-gray-700 p-1 shadow-2xl';
  const CHIP_OPT = 'text-left text-base px-4 py-2 scroll-my-1 rounded-lg focus:outline-none focus:ring-2 focus:ring-white';
  // A native <select> freezes on webOS on the back button → D-pad-capable custom dropdowns.
  let openDropdown = $state(null);     // 'resolution' | 'audio' | 'subtitle' | 'kebab'
  let openTrigger  = null;     // trigger button (DOM ref; focus returns there on close)

  async function toggleDropdown(key, e) {
    if (openDropdown === key) { openDropdown = null; openTrigger = null; return; }
    openDropdown = key;
    openTrigger  = e.currentTarget;
    // Put focus on the active (blue-highlighted) element, otherwise on the first option —
    // more intuitive than starting at the very top every time.
    const panel = e.currentTarget.closest('[data-dropdown]');
    await tick();
    const active = panel?.querySelector('[data-opt][data-active="true"]');
    // preventScroll: a list scrolls itself to its active entry (placeList), the page stays where it is
    (active || panel?.querySelector('[data-opt]'))?.focus({ preventScroll: true });
  }
  // The open version/audio/subtitle list floats over the page (§134): below its chip, or above it where the room
  // below is short and above is larger, as tall as its entries, that room or 60 % of the screen allow, scrolling in
  // itself with the active entry in the middle. Opened above, ▼ from its last entry lands on the field below it —
  // the same as ▲ from the first entry of a list below (and of the inline lists before). Opened inline, 25 subtitles pushed the page along until the field itself was gone.
  function placeList(node) {
    const field = node.previousElementSibling;
    if (!field || !scrollEl) return;
    const area = scrollEl.getBoundingClientRect(), r = field.getBoundingClientRect();
    const gap = 0.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 20);
    const below = area.bottom - r.bottom - 3 * gap, above = r.top - area.top - 3 * gap;
    const h = node.offsetHeight;   // border box, like the max-height it is compared with
    const up = h > below && above > below;
    // at most 60 % of the screen, like the Player's track panel: the page around it stays readable
    node.style.maxHeight = `${Math.max(Math.min(h, up ? above : below, 0.6 * area.height), 8 * gap)}px`;
    if (up) node.style.bottom = `calc(100% + ${gap}px)`; else node.style.top = `calc(100% + ${gap}px)`;
    // From its chip's left edge, as wide as its entries (§216); where that would run past the screen, from its right edge
    const left = node.offsetWidth <= area.right - r.left - 2 * gap;
    if (!left) { node.style.left = 'auto'; node.style.right = '0'; }
    node.style.transformOrigin = `${up ? 'bottom' : 'top'} ${left ? 'left' : 'right'}`;   // it opens out of its chip (pop-in, §213)
    const active = node.querySelector('[data-active="true"]');
    if (active) node.scrollTop = active.offsetTop - (node.clientHeight - active.offsetHeight) / 2;
  }
  function closeDropdown(refocus = true) {
    const t = openTrigger;
    openDropdown = null; openTrigger = null;
    if (refocus) t?.focus();
  }
  function onDropdownBack(e) {
    // Back closes only the open dropdown — not the detail view.
    if (openDropdown && isBackKey(e)) { e.preventDefault(); e.stopPropagation(); closeDropdown(); }
  }
  function onDropdownOutside(e) {
    // A Magic Remote click outside the dropdown closes it (like a normal dropdown) — one on empty ground leaves the focus
    // in the list (spatialnav), so it goes back to the chip (§260).
    if (openDropdown && !e.target.closest('[data-dropdown]')) closeDropdown(!!document.activeElement?.closest('[data-dropdown]'));
  }
  onMount(()   => { window.addEventListener('keydown', onDropdownBack, true); window.addEventListener('click', onDropdownOutside); });
  onDestroy(() => { window.removeEventListener('keydown', onDropdownBack, true); window.removeEventListener('click', onDropdownOutside); });

  // ---- Add to collection / playlist -----------------------------------------------------------
  // The dialog itself lives in the shared component <AddToPicker>; here only the trigger.
  let pickerMode = $state(null);   // null | 'collection' | 'playlist'

  // Trailer modal
  let trailerEmbedUrl = $state(null);
  let trailerPlaying  = $state(false);   // a video file of its own; YouTube's frame reports nothing
  let trailerFailed   = $state(false);
  let showMediaInfo   = $state(false);   // media info modal
  let mediaInfoScroll = $state();           // the modal's scroll container (bind:this, for D-pad scrolling)

  // ---- How the CURRENT choice plays (version + audio + subtitle), shown in the media info (CODE-HEALTH §149) ----
  // Asked when the dialog opens, with exactly the request "Play" makes — playbackPlan() is the Player's rule — and
  // through the prefetch cache: the answer asked ahead for Play is shown here, and Play takes it. The server
  // decides with the device profile, which is the same on every webOS 25 TV; its own limits are in the answer too.
  let playPlan = $state(null);   // null while asked | { method, notes: [i18n keys], sound } | { error: i18n key }
  let planAsk = 0;
  async function askPlayPlan() {
    const src = selectedSource, id = fullItem?.Id;
    if (!src || !id) return;
    const ask = ++planAsk;
    playPlan = null;
    const plan = playbackPlan(src.MediaStreams, selectedAudioIndex, selectedSubtitleIndex, playbackPrefs, false, { container: src.Container });
    try {
      const info = await peekPlaybackInfo(startParams({ userId: selectedUser.Id, itemId: id, audio: selectedAudioIndex, subtitle: selectedSubtitleIndex,
        mediaSourceId: selectedMediaSourceId, plan }));
      if (ask === planAsk) playPlan = describePlan(info.mediaSource, plan, src);
    } catch (e) {
      if (ask !== planAsk) return;
      playPlan = { error: refusalText(e?.code) || 'miPlanFailed' };
    }
  }
  // ---- Play asked ahead (§259) ----
  // Once the page is complete, the server is asked what Play will ask it — again after another version or track — and the
  // start takes that answer. A series' or season's Play starts its next episode: that one is asked for whole first, as the
  // Player would, and its tracks come from the rule the Player picks them by.
  let settled = $state(null);   // the title whose rows are all in, or have failed: they go first
  let nextFull = null;          // nextToPlay with its files, for handlePlay
  const nextId = $derived(nextToPlay?.Id);   // a refresh brings the same episode as a new object: nothing to ask
  // Not a link (.strm): the server opens it at every such question, to look what is in it (§260); nor a file whose streams are not known yet
  const playable = (src) => !src?.IsRemote && src?.MediaStreams?.some(s => s.Type === 'Video');
  function askStart(itemId, src, audio, subtitle, mediaSourceId) {
    const plan = playbackPlan(src.MediaStreams, audio, subtitle, playbackPrefs, false, { container: src.Container });
    prefetchPlaybackInfo(startParams({ userId: selectedUser.Id, itemId, audio, subtitle, mediaSourceId, plan }));
  }
  async function askNextStart(id) {
    const text = await askAhead(id, selectedUser.Id);
    if (!text || !alive || nextToPlay?.Id !== id) return;
    const full = JSON.parse(text), src = full.MediaSources?.[0];
    if (!playable(src)) return;
    nextFull = full;
    const t = pickDefaultTracks(src, { seriesId: full.SeriesId, prefs: playbackPrefs });
    askStart(full.Id, src, t.audio, t.subtitle, src.Id);
  }
  $effect(() => {
    if (!settled || fullItem?.Id !== settled) return;
    const src = selectedSource, audio = selectedAudioIndex, subtitle = selectedSubtitleIndex, version = selectedMediaSourceId, next = nextId, id = settled;
    const go = asked.next ? next && (() => askNextStart(next)) : playable(src) && (() => askStart(id, src, audio, subtitle, version));
    if (!go) return;
    const timer = setTimeout(go, 200);   // ▲▼ through a list of tracks asks for the one it ends on
    return () => clearTimeout(timer);
  });

  // The server's TranscodeReasons, said in the user's words — the first matching rule wins (bitrate before video).
  const REASONS = [
    [/Bitrate/, 'miWhyBitrate'], [/^Subtitle/, 'miWhySubBurn'], [/^SecondaryAudio/, 'miWhyAudioTrack'],
    [/^(Video|RefFrames|Anamorphic|Interlaced|UnknownVideo)/, 'miWhyVideo'], [/^(Audio|UnknownAudio)/, 'miWhyAudio'],
    [/^Container/, 'miWhyContainer'],
  ];
  // Why it transcodes — OcenFin's own reasons first, then the server's — and what that does to picture and sound,
  // the latter only where the answer makes it certain (transcodeTargets(), playback.js — the Player's info reads it too).
  function describePlan(ms, plan, src) {
    const method = playMethodOf(ms);
    if (method !== 'Transcode') return { method, notes: ['miUnchanged'] };
    const streams = src.MediaStreams || [];
    const audioIdx = selectedAudioIndex !== -1 ? selectedAudioIndex : defaultAudioIndex(streams);
    const { reasons, video, audio } = transcodeTargets(ms, streams.find(s => s.Type === 'Video'),
      streams.find(s => s.Type === 'Audio' && s.Index === audioIdx), plan);
    const why = new Set();
    if (plan.explicitAudio) why.add('miWhyAudioTrack');
    if (plan.subBurns) why.add('miWhySubBurn');
    for (const r of reasons) {
      const key = REASONS.find(([re]) => re.test(r))?.[1] || 'miWhyOther';
      // A transcode OcenFin asked for itself is capped (TRANSCODE_MAX_BITRATE) — the server then names the bitrate,
      // which is a consequence there, not a cause. It stays a cause when the file is above the Direct Play limit too.
      if (key === 'miWhyBitrate' && !plan.enableDirectPlay && !(src.Bitrate > DIRECT_MAX_BITRATE)) continue;
      why.add(key);
    }
    if (!why.size) why.add('miWhyOther');
    return { method, sound: audio ? soundLabel(audio) : '',
      notes: [...why, ...(video ? ['miVideoReencode'] : []), ...(audio ? ['miAudioReencode'] : [])] };
  }
  // The list markers: which track turns the playback into a transcode before it is picked (the same rule) — an audio
  // track only where the TV cannot switch to it itself (§191), or in a codec it gets converted anyway, the default too
  const audioConverts = (index) => audioTranscodes(selectedSource?.MediaStreams, index, selectedSource?.Container)
    || soundConverts(selectedSource?.MediaStreams, index, selectedSource?.Container);
  // The plot stays clamped to four lines (the hero must leave room for the buttons). Where that cuts it, the text is a
  // button and OK shows all of it in a dialog (CODE-HEALTH §136, TextDialog) — on a TV there was no other way to read
  // the rest. Not cut → the button is disabled, which takes it out of the D-pad and the pointer: no extra stop for
  // nothing. clampWatch (utils.js) measures it.
  let overviewClamped = $state(false);
  let showOverview    = $state(false);
  let overviewBtn     = $state();
  const overviewFocus = makeFocusReturn();
  $effect(() => { if (!showOverview && overviewFocus.pending) overviewFocus.restore(); });

  // Share: QR code with a public title link (IMDb/TMDb) — anyone can scan it, no server access needed.
  let showShare = $state(false);
  let kebabBtnEl = $state();                 // three-dots button (bind:this)
  const shareFocus = makeFocusReturn();   // focus return after closing the share modal
  // The same return for media info + playlist/collection picker (never open at once): without it
  // focus fell to the body after closing → the navigation caught it (share was correct,
  // the other three weren't). Now it lands back on the three-dots button.
  const menuReturn = makeFocusReturn();
  // May this profile manage collections? Policy.EnableCollectionManagement comes with the
  // login user. Deliberately hide only on an explicit false: if the field is missing, the entry
  // stays visible and the 403 fallback in AddToPicker kicks in. Admins have true.
  const canManageCollections = $derived(selectedUser?.Policy?.EnableCollectionManagement !== false);
  // After closing the share modal, put focus back on the three dots.
  $effect(() => { if (!showShare && shareFocus.pending) shareFocus.restore(); });
  $effect(() => { if (!showMediaInfo && !pickerMode && menuReturn.pending) menuReturn.restore(); });
  // Closing the collection picker asks for "Included in" again: the title may be in one more now (§260).
  $effect(() => { if (pickerMode === 'collection') return () => { if (fullItem) loadCollections(fullItem.Id, detailToken); }; });
  let shareTarget = $state(null);   // what the QR code says (ShareDialog draws it)
  // Public link (IMDb/TMDb) of an item — or null if none can be built. A season has no public ID of its
  // own and an episode only sometimes (IMDb), so both go through their SERIES' IDs: on IMDb the season's
  // episode list, on TMDb the season or episode page. They used to fall back to the plain series page.
  // An episode prefers TMDb's own page over IMDb's season list, a season IMDb's list; season 0 (specials)
  // has no list on IMDb → its series page.
  function buildShareUrl(item, series) {
    const p = item?.ProviderIds || {};
    if (item?.Type !== 'Season' && p.Imdb) return `https://www.imdb.com/title/${p.Imdb}/`;
    if (item?.Type !== 'Season' && item?.Type !== 'Episode')
      return p.Tmdb && (item?.Type === 'Movie' || item?.Type === 'Series')
        ? `https://www.themoviedb.org/${item.Type === 'Series' ? 'tv' : 'movie'}/${p.Tmdb}` : null;
    const sp = series?.ProviderIds || {};
    const sn = item.Type === 'Season' ? item.IndexNumber : item.ParentIndexNumber;
    const en = item.Type === 'Episode' ? item.IndexNumber : null;
    const imdb = sp.Imdb ? `https://www.imdb.com/title/${sp.Imdb}/${sn >= 1 ? `episodes/?season=${sn}` : ''}` : null;
    const tmdb = sp.Tmdb && sn != null ? `https://www.themoviedb.org/tv/${sp.Tmdb}/season/${sn}${en != null ? `/episode/${en}` : ''}` : null;
    return (en != null ? tmdb || imdb : imdb || tmdb) || null;
  }
  // Title as a readable fallback (a scan shows the name to look up, never a dead link). A season or an
  // episode carries its series — "Season 2" alone finds nothing — and an episode the S02E01 form a search
  // understands.
  function shareTitleText(item) {
    const two = (n) => String(n).padStart(2, '0');
    if (item?.SeriesName && item.Type === 'Episode' && item.ParentIndexNumber != null && item.IndexNumber != null)
      return `${item.SeriesName} S${two(item.ParentIndexNumber)}E${two(item.IndexNumber)} – ${item.Name}`;
    if (item?.SeriesName && (item.Type === 'Season' || item.Type === 'Episode')) return `${item.SeriesName} – ${item.Name}`;
    return item?.ProductionYear ? `${item.Name} (${item.ProductionYear})` : (item?.Name || '');
  }
  async function openShare() {
    shareFocus.capture(kebabBtnEl);
    showShare = true;
    shareTarget = null;
    // A season, or an episode without its own IMDb ID, links through its series (see buildShareUrl).
    let series = null;
    if ((fullItem.Type === 'Season' || fullItem.Type === 'Episode') && fullItem.SeriesId && !fullItem.ProviderIds?.Imdb) {
      try {
        const res = await fetch(`${session.serverUrl}/Items/${fullItem.SeriesId}?UserId=${selectedUser.Id}`, { headers: authHeaders() });
        if (res.ok) series = await res.json();
      } catch { /* series unreachable → title fallback below */ }
    }
    shareTarget = buildShareUrl(fullItem, series) || shareTitleText(fullItem);
    dlog('[share]', fullItem.Type, '→', shareTarget);
  }

  // The media info's groups (§220): each a card of its own, named in a bar under the title that marks the group in
  // view and takes ◄► (and a click) to the next one — eight audio tracks and twenty subtitles ran into each other, and
  // the sound was a long way down. ▲▼ still scroll. A group shows only where the file has something for it.
  const MI_ICONS = {
    play:     'M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.347a1.125 1.125 0 010 1.972l-11.54 6.347a1.125 1.125 0 01-1.667-.986V5.653z',
    file:     'M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z',
    Video:    'M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 01-1.125-1.125M3.375 19.5h1.5C5.496 19.5 6 18.996 6 18.375m-3.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-1.5A1.125 1.125 0 0118 18.375M20.625 4.5H3.375m17.25 0c.621 0 1.125.504 1.125 1.125M20.625 4.5h-1.5C18.504 4.5 18 5.004 18 5.625m3.75 0v1.5c0 .621-.504 1.125-1.125 1.125M3.375 4.5c-.621 0-1.125.504-1.125 1.125M3.375 4.5h1.5C5.496 4.5 6 5.004 6 5.625m-3.75 0v1.5c0 .621.504 1.125 1.125 1.125m0 0h1.5m-1.5 0c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m1.5-3.75C5.496 8.25 6 7.746 6 7.125v-1.5M4.875 8.25C5.496 8.25 6 8.754 6 9.375v1.5m0-5.25v5.25m0-5.25C6 5.004 6.504 4.5 7.125 4.5h9.75c.621 0 1.125.504 1.125 1.125m1.125 2.625h1.5m-1.5 0A1.125 1.125 0 0118 7.125v-1.5m1.125 2.625c-.621 0-1.125.504-1.125 1.125v1.5m2.625-2.625c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125M18 5.625v5.25M7.125 12h9.75m-9.75 0A1.125 1.125 0 016 10.875M7.125 12C6.504 12 6 12.504 6 13.125m0-2.25C6 11.496 5.496 12 4.875 12M18 10.875c0 .621-.504 1.125-1.125 1.125M18 10.875c0 .621.504 1.125 1.125 1.125m-2.25 0c.621 0 1.125.504 1.125 1.125m-12 5.25v-5.25m0 5.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125m-12 0v-1.5c0-.621-.504-1.125-1.125-1.125M18 18.375v-5.25m0 5.25v-1.5c0-.621.504-1.125 1.125-1.125M18 13.125v1.5c0 .621.504 1.125 1.125 1.125M18 13.125c0-.621.504-1.125 1.125-1.125M6 13.125v1.5c0 .621-.504 1.125-1.125 1.125M6 13.125C6 12.504 5.496 12 4.875 12m-1.5 0h1.5m-1.5 0c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125M19.125 12h1.5m0 0c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h1.5m14.25 0h1.5',
    Audio:    'M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z',
    Subtitle: 'M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z',
  };
  let miGroups = $derived.by(() => {
    const src = selectedSource;
    if (!src) return [];
    const count = (type) => (src.MediaStreams || []).filter(s => s.Type === type).length;
    const file = src.Container || sizeLabel(src.Size) || bitrateLabel(src.Bitrate) || fileName(src.Path);
    return [
      { key: 'play', label: i18n.t.miPlayback },
      ...(file ? [{ key: 'file', label: i18n.t.miFile }] : []),
      ...(count('Video') ? [{ key: 'Video', label: i18n.t.infoVideo }] : []),
      ...(count('Audio') ? [{ key: 'Audio', label: i18n.t.audio, count: count('Audio') }] : []),
      ...(count('Subtitle') ? [{ key: 'Subtitle', label: i18n.t.subtitles, count: count('Subtitle') }] : []),
    ];
  });
  let miCurrent = $state(0);       // the group the bar marks
  let miHead = $state();           // the sticky title + bar, whose height the groups land under
  let miJumpedAt = 0;              // a jump marks its group at once; the scroll it starts must not mark another
  let miFrame = 0;
  function mediaInfoKey(e) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); e.stopPropagation();
      miGo(Math.max(0, Math.min(miGroups.length - 1, miCurrent + (e.key === 'ArrowRight' ? 1 : -1))));
      return;
    }
    scrollByKey(e, mediaInfoScroll);
  }
  function miGo(i) {
    const sc = mediaInfoScroll, sec = sc?.querySelector(`[data-mi="${miGroups[i]?.key}"]`);
    if (!sec) return;
    miCurrent = i; miJumpedAt = performance.now();
    const top = i === 0 ? 0 : sc.scrollTop + sec.getBoundingClientRect().top - sc.getBoundingClientRect().top - (miHead?.offsetHeight || 0) - 16;
    sc.scrollTo({ top, behavior: 'smooth' });
  }
  // Scrolled by ▲▼ or the wheel: the bar marks the last group whose card has reached it (the last one at the bottom)
  function miScrolled() {
    if (miFrame || performance.now() - miJumpedAt < 700) return;
    miFrame = requestAnimationFrame(() => {
      miFrame = 0;
      const sc = mediaInfoScroll;
      if (!sc) return;
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) { miCurrent = miGroups.length - 1; return; }
      const line = sc.getBoundingClientRect().top + (miHead?.offsetHeight || 0) + 48;
      let cur = 0;
      miGroups.forEach((g, i) => { const el = sc.querySelector(`[data-mi="${g.key}"]`); if (el && el.getBoundingClientRect().top <= line) cur = i; });
      miCurrent = cur;
    });
  }

  const YOUTUBE_APP_ID = 'youtube.leanback.v4';   // LG webOS YouTube app

  // The trailer button, for the way back: the overlay takes the focus and closing it removed the
  // focused element with nothing to land on, so the next key opened the sidebar.
  let trailerOpener = null;

  // Which of the title's trailers: the first whose NAME says the app's language, else the first one.
  // Jellyfin keeps no language per trailer, only URL and name, and a normal metadata refresh APPENDS
  // what it fetched to the trailers it had (MetadataService: Concat … DistinctBy Url). A library once
  // read in English, or an NFO file from Radarr/Sonarr, therefore keeps its English trailer IN FRONT of
  // the German ones TMDb returns now — and the first one was all that ever played. TMDb's German
  // trailers mostly say so in the name ("Trailer Deutsch German", CODE-HEALTH §90). Matched at a word
  // start: the language's own name cut to five letters (Русск… also finds "на русском") and its English
  // name. No language codes — "DE", "IT" or "ES" turn up in titles for other reasons.
  function pickTrailer(list) {
    const lang = baseLang(i18n.lang);   // pt-BR looks for "Portu…"/"Portuguese", not "Brazilian"
    const names = [LANGUAGES.find(l => l.key === lang)?.name?.slice(0, 5)];
    try { names.push(new Intl.DisplayNames(['en'], { type: 'language' }).of(lang).split(' ')[0]); } catch { /* own name only */ }
    // Letters only (language names), so nothing in them needs escaping for the RegExp.
    const words = names.filter(Boolean).map(n => new RegExp(`(^|[^\\p{L}])${n}`, 'iu'));
    const i = Math.max(0, list.findIndex(t => words.some(w => w.test(t?.Name || ''))));
    dlog('[trailer]', list.length, 'trailer(s) · playing', i, `"${list[i]?.Name || ''}"`, '· app language', lang);
    return list[i];
  }

  function openTrailer() {
    if (!fullItem?.RemoteTrailers?.length) return;
    trailerOpener = document.activeElement;
    trailerFailed = false;
    const url     = pickTrailer(fullItem.RemoteTrailers).Url;
    // v= need not come first: watch?feature=…&v=…
    const match   = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/))([^&?\s]{11})/);
    const videoId = match ? match[1] : null;

    // On the TV: launch the native YouTube app. Embeds fail on webOS due to the referer/
    // platform restriction (error 153), so launching the native app is the reliable path.
    if (videoId && window.webOS?.service?.request) {
      window.webOS.service.request('luna://com.webos.applicationManager', {
        method: 'launch',
        parameters: { id: YOUTUBE_APP_ID, params: { contentTarget: `v=${videoId}` } },
        onFailure: () => {   // app not present etc. → embed as a fallback
          trailerEmbedUrl = `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&playsinline=1&modestbranding=1`;
        },
      });
      return;   // the YouTube app takes over; no in-app modal needed
    }

    // Browser/development (no webOS) or no YouTube URL → via overlay as before.
    if (videoId) {
      trailerEmbedUrl = `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&playsinline=1&modestbranding=1`;
    } else if (/^https?:\/\//i.test(url)) {
      // Raw fallback = a direct video-file trailer. RemoteTrailers[].Url is EXTERNAL metadata
      // (TMDb/NFO scrape), so accept only an http(s) URL here — a javascript:/data: value must
      // never reach the <video>/<iframe> src below. The iframe branch is additionally pinned to
      // our own youtube-nocookie URLs (see the template), so external input can never select it.
      trailerEmbedUrl = url;
    }
  }

  // Cast: actors (max. 20) from the People data, ONE card per person. Jellyfin lists a person once per role — a voice
  // actor with three characters, as anime metadata names each one — and the row is keyed by Id: the repeated Id threw
  // each_key_duplicate and the page never finished loading (CODE-HEALTH §131). The roles go onto the one card.
  // The directors go in front (§237), three at most, captioned "Director" — the line above the plot names them, but only
  // a card leads to their other work. One who also acts keeps ONE card (the row is keyed by Id), with both captions.
  let castMembers = $derived.by(() => {
    const byId = new Map();
    for (const p of fullItem?.People || []) {
      if (p.Type !== 'Actor') continue;
      const seen = byId.get(p.Id);
      if (!seen) byId.set(p.Id, { ...p });
      else if (p.Role && !(seen.Role || '').split(' / ').includes(p.Role)) seen.Role = seen.Role ? `${seen.Role} / ${p.Role}` : p.Role;
    }
    const directed = new Map();
    for (const p of fullItem?.People || []) {
      if (p.Type !== 'Director' || !p.Id || directed.has(p.Id) || directed.size >= 3) continue;
      const acts = byId.get(p.Id);
      byId.delete(p.Id);
      directed.set(p.Id, { ...p, Role: [i18n.t.director, acts?.Role].filter(Boolean).join(' · ') });
    }
    return [...directed.values(), ...[...byId.values()].slice(0, 20)];
  });

  // An episode's place and air date, in place of the year at the start of the meta line (TitleMeta, CODE-HEALTH §136):
  // "S1:E2", "S1:E2–3" for a double episode (episodeCode, as every card writes it since §141), the date in the UI
  // language. In UTC: PremiereDate is midnight UTC, and local time west of Greenwich showed the day before. With no
  // number, no date and no year there is nothing to lead with — null, and the line starts with the running time.
  let episodeMeta = $derived.by(() => {
    if (fullItem?.Type !== 'Episode') return null;
    const code = episodeCode(fullItem);
    const d = fullItem.PremiereDate ? new Date(fullItem.PremiereDate) : null;
    const date = d && !isNaN(d) ? d.toLocaleDateString(i18n.lang, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
    return code || date || fullItem.ProductionYear ? { code, date } : null;
  });
  let metaLead = $derived(episodeMeta
    ? [episodeMeta.code, episodeMeta.date || (fullItem.ProductionYear ? String(fullItem.ProductionYear) : '')].filter(Boolean)
    : null);
  // A started title says how much is left, in the words of the Continue watching pill (minutesLeft, utils.js), in the
  // meta row before "ends at" — on the Resume button it pushed the icon buttons onto a second line (§137).
  // A film in several files (parts.js, §297): those after the first. `film` counts over all of them — length, place, "ends at";
  // everything else on the page reads fullItem, which is the film and its first file.
  let parts = $state.raw([]);
  let film = $derived(wholeFilm(fullItem, parts));
  let resumeLeft = $derived(minutesLeft(film));
  // Genres and direction, one quiet line above the plot (CODE-HEALTH §135): the genres the library's info preview
  // shows, plus who directed it — both come with /Items/{id}. Three at most each (an anthology names a dozen
  // directors); a director is listed once per Id, like the cast. Writers and studios left out on purpose.
  let genreLine = $derived((fullItem?.Genres || []).slice(0, 3).join(' · '));
  let directors = $derived.by(() => {
    const names = [...new Map((fullItem?.People || []).filter(p => p.Type === 'Director' && p.Name)
      .map(p => [p.Id || p.Name, p.Name])).values()];
    if (!names.length) return null;
    const list = names.length > 3 ? names.slice(0, 3).join(', ') + ' …'
      : new Intl.ListFormat(i18n.lang, { type: 'conjunction' }).format(names);
    const [pre, post = ''] = i18n.t.directedBy.split('{names}');
    return { pre, list, post };
  });

  function closeTrailer() {
    const el = dropTrailer();
    tick().then(() => { if (el?.isConnected) el.focus(); });
  }
  // App: the parental PIN's lock came up over it — it went on with its sound under the pad (§260). Hands back the button
  // it was opened from, null without a window.
  export function dropTrailer() {
    const el = trailerEmbedUrl ? trailerOpener : null;
    trailerEmbedUrl = trailerOpener = null; trailerPlaying = false;
    return el;
  }


  // Stale guard (pattern like in Search/Library): the breadcrumb navigation (episode → series → season)
  // switches the item quickly in succession — only responses to the MOST RECENT request may
  // write fullItem/relatedItems/similarItems, otherwise a slow old response overwrites
  // the new view.
  let detailToken = 0;

  // Reactive: reloads as soon as the 'item' prop changes. untrack() so the effect reacts ONLY to
  // item — not to session/selectedUser that loadFullDetails reads synchronously internally.
  // A change of `item` means a FRESH entry from App, never internal navigation — so the chain
  // starts over and Back leads back out rather than sideways into the previous visit.
  $effect(() => {
    const id = item?.Id;
    if (!id) return;
    untrack(() => {
      // Back from a collection, a person page or the player opened from this page: App returns what was on screen and the chain
      // that led there, so we land on THAT title rather than the entry point. A function, called
      // once — a plain prop would still be lying around for the next, unrelated mount.
      const given = takeResume?.(), resume = given?.id ? given : null;
      if (given?.left) { playerLeft = { ...given.left, until: Infinity }; playerLeft.told = new Promise(done => { playerLeft.done = done; }); }
      dlog('[details] mount', id, resume ? `→ shows ${resume.id}, ${resume.stack.length} step(s) back` : '(fresh)');
      navStack = resume ? [...resume.stack] : [];
      restorePending = !!focusItemId;   // set BEFORE the load, so the play button holds back
      if (resume) loadFullDetails(resume.id, resume.card, resume.played ? 'player' : 'back');
      else        loadFullDetails(id, cardOf(item));
      restoreSpot({ focusId: focusItemId, scrollTop: focusScrollTop });
    });
  });

  // Theme music (opt-in): resolve per item and per scope. Movie ↔ scope 'movies', the whole
  // series family (Series/Season/Episode) ↔ scope 'series'; anything else never plays. The module
  // keeps ONE audio element across item changes, so browsing within a series doesn't restart the
  // theme — identity is the theme answer's OwnerId, i.e. the series. Everything async and every
  // failure is silent inside the module. Leaving the view (dashboard OR starting playback — both
  // unmount Details, the Player replaces the view) fades out via onDestroy below.
  //
  // Keyed on fullItem, NOT on item: `item` is the ENTRY point and deliberately stays put while the
  // page navigates on (§19), so a jump through "more like this" never reached this effect and the
  // previous title's theme kept playing under a different film. `fullItem` is what is on screen.
  //
  // While it is null the effect does NOT stop anything: navigateTo()/handleBackKey() blank it for
  // the spinner, and stopping there would chop the theme on every step INSIDE a series, which the
  // OwnerId identity above exists to avoid. The new title's own call settles it a moment later —
  // same owner keeps playing, a different owner swaps, and no theme at all resolves to silence
  // inside playThemeFor().
  $effect(() => {
    const shown = fullItem;
    const on    = !!playbackPrefs.themeMusic;
    const scope = playbackPrefs.themeMusicScope || 'both';
    const vol   = playbackPrefs.themeMusicVolume ?? 40;
    if (!on || loadError) { stopTheme(); return; }   // could not be loaded: no other title comes to settle it (§260)
    if (!shown?.Id) return;                     // still loading — leave what is playing alone
    const type = shown.Type;
    const fits = (type === 'Movie' && scope !== 'series')
              || ((type === 'Series' || type === 'Season' || type === 'Episode') && scope !== 'movies');
    if (fits) untrack(() => playThemeFor(shown, selectedUser.Id, vol));
    else stopTheme();
  });
  onDestroy(stopTheme);
  // The trailer window has its own sound: the theme pauses under it and comes back when it closes (§195). The cleanup
  // runs on closing and on unmount alike; after stopTheme() it finds nothing to bring back.
  $effect(() => {
    if (!trailerEmbedUrl) return;
    suppressTheme('trailer', true);
    return () => suppressTheme('trailer', false);
  });
  $effect(() => { if (trailerPlaying) { onTrailerPlaying?.(true); return () => onTrailerPlaying?.(false); } });

  let loadStartedAt = 0;   // for the similar-row timing below
  // The title could not be loaded: deleted meanwhile (from Continue watching, the watchlist, a
  // suggestion), no access any more, or the server did not answer. The page used to stay EMPTY —
  // no message, nothing focusable, the next key opened the sidebar.
  // 'gone' (404) offers only Back; 'failed' Retry as well (§260), and once the lost connection is back the page loads by itself:
  // the dialog over it closes by itself too, and left the page as it was, nothing focused.
  let loadError = $state(null);   // null | 'gone' | 'failed'
  let lastLoad = null;            // [id, card] — `item` is the entry, not always the title that failed
  function retryLoad() { restorePending = false; loadFullDetails(...lastLoad); }
  let wasLost = false;
  $effect(() => {
    const lost = session.connectionLost;
    if (wasLost && !lost && untrack(() => loadError) === 'failed') untrack(retryLoad);
    wasLost = lost;
  });
  // What the rows under a title ask for: the type decides, and for an episode or a season so do its
  // series and season. All of that comes with every LIST item too, so the card a title was opened
  // from already knows it — and the rows can be asked for together with the title instead of a round
  // trip after it (§132). `cardOf` keeps only those fields, for the way back as well.
  // A series' card on the way back carries the season its page showed (`season`, §239): its episodes go out with the
  // title, and the card Back looks for is there in time.
  const cardOf = (it) => (it?.Id && it.Type) ? { Id: it.Id, Type: it.Type, SeriesId: it.SeriesId, SeasonId: it.SeasonId, season: it.season } : null;
  const shownCard = () => fullItem?.Type === 'Series' && seasonId ? { ...cardOf(fullItem), season: seasonId } : cardOf(fullItem);
  function rowsFor(it) {
    const t = it.Type;
    return {
      similar: (t === 'Season' || t === 'Episode') ? (it.SeriesId || it.Id) : it.Id,
      // a series: the season the way back names — the title itself names none, and must not drop the row the card asked for
      related: t === 'Episode' ? (it.SeasonId || null) : t === 'Season' ? it.Id : t === 'Series' ? (it.season ?? asked.related) : null,
      seasons: t === 'Series' ? it.Id : null,
      next:    (t === 'Series' || t === 'Season') ? it.Id : null,
    };
  }
  // What is in flight for the title being loaded. An answer for anything else is dropped — that is
  // how a row asked for on the card's word is corrected once the title says otherwise.
  let asked = { similar: null, related: null, next: null, seasons: null };
  // A row that comes in with the title waits for the frame AFTER the one that first draws it: drawn in
  // the same frame, the rows cost the title 9 ms on a throttled CPU (§132), and the title is what a
  // page is judged by. One frame later is still a whole round trip earlier than they used to come.
  // Not the next episode: it names the play button, which belongs to the title.
  let titleDrawn = Promise.resolve();
  // ... and fades in when it comes (§213; the cast arrives WITH the title and does not, unless it waited for the episode row)
  const fadeRow = lateFade();
  let atOnce = false;   // a page put up whole (putUp): its rows come with it and do not fade
  const rowIn = (node) => { if (!atOnce) fadeRow(node); };
  const castIn = (node) => { if (castWaited) rowIn(node); };
  // Returns the requests it sent; each resolves to whether its row came (one dropped as outdated counts as come).
  function askRows(it, myToken) {
    const want = rowsFor(it), sent = [];
    if (want.similar !== asked.similar) { asked.similar = want.similar; similarItems = []; sent.push(loadSimilarItems(want.similar, myToken)); }
    if (want.seasons !== asked.seasons) {
      asked.seasons = want.seasons; seasons = []; seasonsIn = false; flat = false;
      if (!want.seasons) seasonId = null; else sent.push(loadSeasons(want.seasons, myToken));
    }
    if (want.related !== asked.related) {
      asked.related = want.related; relatedItems = [];
      if (want.seasons) seasonId = want.related;
      if (want.related) sent.push(loadRelatedItems(want.related, myToken));
    }
    if (want.next !== asked.next)       { asked.next = want.next; nextToPlay = null; nextIn = false; if (want.next) sent.push(loadNextToPlay(it, myToken)); }
    return sent;
  }

  // The series' seasons — the request the season posters came from, without pictures and plot. Episodes instead of
  // seasons (a series kept without season folders): those are the row, with pictures, and there are no chips.
  async function loadSeasons(seriesId, myToken) {
    const at = marksAt();
    let items = [], came = false;
    try {
      const res = await fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${seriesId}&EnableImages=false&SortBy=SortName&IsMissing=false&EnableTotalRecordCount=false`,
        { headers: authHeaders() });
      if (res.ok) { items = ((await res.json()).Items || []).map(s => asLeft(s, at)); came = true; }
      else console.warn('[details] seasons → HTTP', res.status);
    } catch (e) { console.error(e); }
    await titleDrawn;
    if (myToken !== detailToken || asked.seasons !== seriesId) return true;
    seasonsIn = true;
    const found = items.filter(i => i.Type === 'Season');
    if (!found.length && items.length) {
      flat = true;
      if (seasonId) return came;
      asked.related = seriesId;
      return loadRelatedItems(seriesId, myToken);
    }
    seasons = found;
    for (const s of found) syncSeason(s.Id);
    decideSeason(myToken);
    return came;
  }

  // Which season the page opens on (§239): the way back's (askRows) → the next episode's → the first regular season
  // with something unwatched → the first. The next episode's as soon as it is known — the seasons may still be on
  // their way; the rule once both are in. The row then comes one round after the title. Seasons that could not be
  // listed: the next episode's season anyway, without chips. A season's own page keeps its row: its next episode can be a
  // special, whose SeasonId is another season's (§260).
  function decideSeason(myToken) {
    if (myToken !== detailToken || !asked.seasons || seasonId || flat) return;
    const next = nextToPlay?.SeasonId;
    let id = next && (!seasonsIn || !seasons.length || seasons.some(s => s.Id === next)) ? next : null;
    if (!id && seasonsIn && nextIn) id = (seasons.find(s => s.IndexNumber > 0 && !s.UserData?.Played) ?? seasons[0])?.Id ?? null;
    if (id) showSeason(id, myToken);
    else if (seasonsIn && nextIn) rowDue = false;   // a series without any episodes
  }

  // A chip was picked: a page restored by Back is the user's again — its row starts anew like any other (§240).
  function pickSeason(id) { restorePending = false; showSeason(id); }
  // Another season into the row: a kept one at once, else the row on screen stays until the new one is in.
  function showSeason(id, myToken = detailToken) {
    if (!id || (id === seasonId && relatedItems.length && seasonEps[id] === relatedItems)) return;
    seasonId = id; asked.related = id; focusedEpisode = null;
    if (seasonEps[id]) seasonRow(id);
    else loadRelatedItems(id, myToken);
  }
  // A season's episodes into the row; on a fresh page or a switch it starts at its first episode, or — when the next one
  // would stand beyond the screen — with the one before the next at the edge (a page restored by Back lands on its card
  // instead — restoreSpot). ▼ can be quicker than the answer: focus then stands on a card that goes now, and is handed to
  // the new row's (the next episode, else the first; a season without any: its chip) instead of falling to <body> (§240).
  async function seasonRow(id) {
    const held = rowEl?.contains(document.activeElement);
    putRow(seasonEps[id]);
    syncSeason(id);
    if (!restorePending) placeRow(id, held);
  }
  async function placeRow(id, held = false) {
    const at = relatedItems.findIndex(e => e.Id === nextToPlay?.Id);
    if (at > 0) rowSteps.reach(at);
    await tick();
    if (!rowEl || seasonId !== id) return;
    const card = at > 0 ? rowEl.querySelector(`[data-item-id="${nextToPlay.Id}"]`) : null, first = rowEl.firstElementChild;
    const beyond = card && card.offsetLeft - first.offsetLeft + card.offsetWidth > rowEl.clientWidth;
    rowEl.scrollLeft = beyond ? (card.previousElementSibling ?? card).offsetLeft - first.offsetLeft : 0;
    if (held) (card ?? first ?? rootEl.querySelector('[data-focus-group="details-seasons"] [data-group-current]'))?.focus({ preventScroll: true });
  }
  // A season's tick follows its episodes once they are known: a mark in the row, "mark earlier", the server's own count
  function syncSeason(id) {
    const s = seasons.find(x => x.Id === id), eps = seasonEps[id];
    if (!s || !eps?.length) return;
    const all = eps.every(e => e.UserData?.Played);
    if (!!s.UserData?.Played !== all) s.UserData = { ...s.UserData, Played: all };
  }
  let chipSeasons = $derived(seasons.map(s => ({ Id: s.Id, Name: s.Name, watched: !!s.UserData?.Played })));

  // ---- The page kept for the way back (§256) ----
  let shape = '';          // the title's answer without its marks (answerShape, utils.js), and the row's by its parent
  let rowShape = {};
  let whole = false;       // the title and every row it asked for have come — only such a page is kept
  // An answer from before a mark — asked for before it went out, or while the server was still at it (a long series takes
  // seconds) — must not take it back (§260): its marks are dropped, and the page asks again once no mark is on its way —
  // unless it has done so since (`freshAt`: marksAt() at the last refresh).
  let again = false, freshAt = -1;
  const askAgain = () => { if (again && alive) { again = false; clearTimeout(refreshTimer); refreshTimer = setTimeout(askPage, 300); } };
  function outdated(at) {   // at: marksAt() as the answer was asked for
    if (!markedSince(at)) return false;
    if (markedSince(freshAt)) { again = true; afterMarks(askAgain); }
    return true;
  }
  // Where the player has just left its title ({ id, marks }, App's returnFromPlayer): the page is up before the server has the
  // report, and OK at once started the film from its state before playback — whose own first reports then wrote that over the
  // place reached (§260). Laid over the page and every answer asked for before the report was through (`until`: marksAt() then;
  // `told` settles) — a transcode's takes seconds, the server ends its encoder first.
  let playerLeft = null;
  // So are the marks made here since `at` (marksSince): a person's page, the row's own menu, a mark while the row was on its way.
  function asLeft(it, at) {
    if (!it) return it;
    let marks = marksSince(it, at);
    if (it.Id === playerLeft?.id && at < playerLeft.until) marks = { ...marks, ...playerLeft.marks, ...marksSince(it, playerLeft.until) };
    if (marks) it.UserData = { ...it.UserData, ...marks };
    return it;
  }
  const pageKey = (id) => `${session.serverUrl}|${selectedUser.Id}|${id}`;
  // Called as the page is left for one that leads back to it. Not whole (left before a row was in, a row that failed) →
  // no page, and none from an earlier visit either: Back then loads as it always did. Of a series' seasons only the one
  // shown: the others are asked again when picked, "mark earlier" on an episode's page may have reached them.
  function keepPage() {
    const key = pageKey(fullItem.Id);
    if (!whole || (asked.seasons && !flat && seasonEps[seasonId] !== relatedItems)) { kept.drop(key); return; }
    kept.put({ key, at: marksAt(), title: fullItem, shape, related: relatedItems, rowShape: rowShape[asked.related], seasons, seasonId, flat, rowAsked,
      next: nextToPlay, similar: similarItems, collections, extras, asked: { ...asked }, parts,
      audio: selectedAudioIndex, subtitle: selectedSubtitleIndex, source: selectedMediaSourceId, byHand: subtitleByHand,
      rule: pickDefaultTracks(selectedSource, { seriesId: fullItem.SeriesId, prefs: playbackPrefs }) });
  }
  function putUp(page) {
    for (const it of [page.title, page.next, ...page.related, ...page.seasons, ...page.similar, ...page.extras, ...page.parts]) asLeft(it, page.at);
    fullItem = page.title; parts = page.parts; shape = page.shape; asked = { ...page.asked };
    seasons = page.seasons; seasonId = page.seasonId; flat = page.flat; rowAsked = page.rowAsked; seasonsIn = nextIn = true;
    if (seasonId) seasonEps = { [seasonId]: page.related };
    rowShape = { [asked.related]: page.rowShape };
    nextToPlay = page.next;
    if (seasonId) seasonRow(seasonId); else putRow(page.related);
    similarItems = page.similar; collections = page.collections; extras = page.extras;
    selectedMediaSourceId = page.source; selectedAudioIndex = page.audio; selectedSubtitleIndex = page.subtitle; subtitleByHand = page.byHand;
    // The tracks chosen here stay, as the player got them (§260: the memory cannot tell two alike apart)
    // — unless the rule gives another one now: the series' memory was changed since, in the player or on another page
    const rule = pickDefaultTracks(selectedSource, { seriesId: fullItem.SeriesId, prefs: playbackPrefs });
    if (rule.audio !== page.rule.audio) selectedAudioIndex = rule.audio;
    if (rule.subtitle !== page.rule.subtitle) { selectedSubtitleIndex = rule.subtitle; subtitleByHand = false; }
    titleDrawn = Promise.resolve();
    isLoading = false; whole = true; settled = fullItem.Id;
  }
  // Asked again behind a page on screen — one put up from the memory, or any page once the player has reported where the
  // title was left (App's onStopped: the page is up before that report goes out, and showed the state before it — a film
  // seen to its end stood there without its tick). Mostly only marks come of it, written where they differ: nothing on the
  // page moves. The suggestions and seasons stay the ones on screen (the server orders like titles by chance), with their
  // marks fresh.
  let refreshTimer = 0, refreshDue = false;
  onDestroy(() => clearTimeout(refreshTimer));
  export function refresh() {   // App's onStopped: the report is through, refused or not
    if (playerLeft) { playerLeft.until = marksAt(); playerLeft.done(); }
    askPage();
  }
  export function askPage() {   // App's too, back from another app (pageAfresh)
    clearTimeout(refreshTimer);
    if (isLoading) { refreshDue = true; return; }
    if (fullItem) refreshPage(fullItem, detailToken);
  }
  // `goesOn`: a series page whose own Play started what was watched — it stands where the series goes on (§239), so the
  // row follows the next episode, into its season or along the one shown; not once the user is in there.
  async function refreshPage(shown, myToken, goesOn = false) {
    const at = freshAt = marksAt();
    if (asked.related) refreshRow(asked.related, myToken);
    if (asked.next) loadNextToPlay(shown, myToken).then(() => {
      if (!goesOn || myToken !== detailToken || !nextToPlay?.SeasonId || document.activeElement?.closest('[data-focus-group^="details-seasons"], [data-focus-group="details-episodes"]')) return;
      if (nextToPlay.SeasonId === seasonId) placeRow(seasonId); else showSeason(nextToPlay.SeasonId, myToken);
    });
    loadCollections(shown.Id, myToken);
    if (extras.length) loadExtras(shown.Id, myToken);   // where one was left: played again it started at the old place (§260)
    if (seasons.length || similarItems.length) refreshMarks(shown, myToken, [...seasons, ...similarItems]);
    try {
      const res = await fetch(`${session.serverUrl}/Items/${shown.Id}?UserId=${selectedUser.Id}`, { headers: authHeaders() });
      const text = res.ok ? await res.text() : null;
      if (myToken !== detailToken) return;
      if (res.status === 404) {   // deleted meanwhile: said as on opening it
        // What is open over the page goes first: it came up again by itself over the title Back led to (§260)
        closeDropdown(false);
        for (const f of [overviewFocus, shareFocus, menuReturn, subtitleSearchReturn]) f.cancel();
        showMediaInfo = showOverview = showShare = subtitleSearchOpen = false; pickerMode = null; dropTrailer();
        await tick(); await tick();   // its trap would pull focus back in
        if (myToken !== detailToken) return;
        fullItem = null; loadError = 'gone';
        return;
      }
      if (!text) return;
      const data = asLeft(JSON.parse(text), at), now = answerShape(text);
      if (data.PartCount > 1) {
        const files = await filmParts(data, selectedUser.Id);
        if (myToken !== detailToken) return;
        if (files.length && !markedSince(at)) parts = files.map(p => asLeft(p, at));
      }
      if (outdated(at)) data.UserData = shown.UserData;
      else if (item?.Id === shown.Id) takeMark(item, { ...data.UserData });   // the card it was opened from, as togglePlayed does
      if (now === shape) { takeMark(shown, data.UserData); return; }
      shape = now;
      fullItem = data;
      const src = selectedSource, has = (type, i) => i === -1 || src?.MediaStreams?.some(s => s.Type === type && s.Index === i);
      if (src && (src.Id !== selectedMediaSourceId || !has('Audio', selectedAudioIndex) || !has('Subtitle', selectedSubtitleIndex))) {
        selectedMediaSourceId = src.Id;
        applySourceDefaults(src);
      }
    } catch { /* the page stands as it was */ }
  }

  // `back`: a way back ('back', or 'player' — its marks are asked once the player has reported) → the kept page, if there
  // is one. A series page whose own Play started the episode comes without the season (App, §239): goesOn above.
  async function loadFullDetails(itemId, card = null, back = '') {
    const myToken = ++detailToken, at = marksAt();
    clearTimeout(refreshTimer); refreshDue = again = false; freshAt = -1;
    clearTimeout(rowDueTimer); rowDue = false;
    loadStartedAt = performance.now();
    isLoading    = true;
    loadError    = null;
    lastLoad     = [itemId, card];
    fullItem     = null;
    parts        = [];
    relatedItems = [];
    seasons = []; seasonId = null; seasonEps = {}; seasonsIn = false; nextIn = false; flat = false; rowAsked = false;
    nextToPlay = null;
    focusedEpisode = null;
    similarItems = [];
    collections  = [];
    extras = [];
    earlier = null;
    selectedAudioIndex    = -1;
    selectedSubtitleIndex = -1;
    selectedMediaSourceId = null;
    asked = { similar: null, related: null, next: null, seasons: null };
    shape = ''; rowShape = {}; whole = false; settled = null; nextFull = null; nextAsk = null;
    const page = back ? kept.get(pageKey(itemId)) : null;
    const goesOn = !!page?.seasonId && !card?.season;
    if (page && (goesOn || (page.seasonId ?? null) === (card?.season ?? null))) {
      await tick();   // the page left goes first (the spinner's branch, never painted): this one mounts anew, focus and all
      if (myToken !== detailToken) return;
      atOnce = true;
      putUp(page);
      tick().then(() => { atOnce = false; });
      dlog('[details] kept page', itemId, 'up in', Math.round(performance.now() - loadStartedAt), 'ms');
      if (back === 'player') refreshTimer = setTimeout(askPage, 2000);   // at the latest — see refresh()
      else refreshPage(fullItem, myToken, goesOn);
      return;
    }
    let drawn;
    titleDrawn = new Promise(r => { drawn = r; });

    // The rows go out WITH the title, not after it. They stay off screen until it is there
    // ({:else if fullItem}), so a quick one cannot land first.
    const sent = [loadCollections(itemId, myToken), loadExtras(itemId, myToken)];
    if (card?.Id === itemId) sent.push(...askRows(card, myToken));

    try {
      const text = await titleText(itemId, selectedUser.Id);   // asked ahead by the card's focus, mostly (§259)
      if (myToken !== detailToken) return;   // a different item was opened meanwhile → discard
      if (text) {
        const title = asLeft(JSON.parse(text), at);
        if (title.PartCount > 1) {
          const files = await filmParts(title, selectedUser.Id);
          if (myToken !== detailToken) return;
          parts = files.map(p => asLeft(p, at));
        }
        fullItem = title;
        shape = answerShape(text);
        outdated(at);
        // The rows now share the server with this request (§132) — this tells whether a server keeps the title quick.
        dlog('[details] title in', Math.round(performance.now() - loadStartedAt), 'ms', card?.Id === itemId ? '(rows asked along)' : '');

        if (fullItem.MediaSources?.length > 0) {
          const src = fullItem.MediaSources[0];
          selectedMediaSourceId = src.Id;   // preselect the first version
          applySourceDefaults(src);
        }

        // "Similar" for a season or an episode goes through the SERIES (otherwise the server returns
        // similar seasons of other series). Asked again only where the title says something else than
        // the card did — or when there was no card to go by.
        sent.push(...askRows(fullItem, myToken));
        rowDue = castWaited = !restorePending && !!(asked.related || asked.seasons);
        if (rowDue) rowDueTimer = setTimeout(() => { rowDue = false; }, ROW_WAIT);
        Promise.all(sent).then(came => { if (myToken === detailToken) { whole = came.every(Boolean); settled = itemId; } });
      } else loadError = 'gone';
    } catch (e) { console.error(e); if (myToken === detailToken) loadError = 'failed'; }
    // Only clear the spinner if we're still current — otherwise an old response kills the new one's.
    finally {
      if (myToken === detailToken) isLoading = false;
      if (refreshDue && myToken === detailToken) askPage();
      requestAnimationFrame(() => requestAnimationFrame(drawn));   // the first frame draws the title
    }
  }

  // Extras / special features of the opened item (movie, series or season).
  // NOTE: the endpoint returns a DIRECT array, not { Items }.
  async function loadExtras(itemId, myToken) {
    const at = marksAt();
    try {
      const res = await fetch(
        `${session.serverUrl}/Items/${itemId}/SpecialFeatures?userId=${selectedUser.Id}`,
        { headers: authHeaders() }
      );
      if (res.ok) {
        const d = await res.json(); await titleDrawn; if (myToken !== detailToken) return true;
        const found = (Array.isArray(d) ? d : (d.Items || [])).map(e => asLeft(e, at));
        if (!takeMarks(extras, found)) holdCardFocus(rootEl?.querySelector('[data-focus-group="details-extras"]'), scrollEl?.querySelector('[data-primary-action]'), () => { extras = found; });
      }
      return true;
    } catch { return false; }   // extras are optional
  }

  // Collections that contain this very title — new in Jellyfin 12. Older servers answer 404 and the
  // row simply stays away. Its cards carry data-item-id, so the way back from a collection can land
  // on them; that relies on the row being quick, which the timing line is there to confirm.
  async function loadCollections(itemId, myToken) {
    const t0 = performance.now();
    try {
      const res = await fetch(
        `${session.serverUrl}/Items/${itemId}/Collections?UserId=${selectedUser.Id}`,
        { headers: authHeaders() }
      );
      if (!res.ok) return true;
      const found = (await res.json()).Items || [];
      await titleDrawn;
      if (myToken !== detailToken) return true;
      // Asked again behind the page (refreshPage): the same collections stay as they stand
      if (found.length === collections.length && found.every((c, i) => c.Id === collections[i].Id)) return true;
      holdCardFocus(collectionsEl, scrollEl?.querySelector('[data-primary-action]'), () => { collections = found; });
      dlog('[details] collections', collections.length, 'in', Math.round(performance.now() - t0), 'ms');
      return true;
    } catch { return false; }   // optional row
  }

  async function loadSimilarItems(itemId, myToken) {
    const t0 = performance.now();
    try {
      const res = await fetch(
        `${session.serverUrl}/Items/${itemId}/Similar?Limit=10`,
        { headers: authHeaders() }
      );
      if (res.ok) {
        const d = await res.json();
        await titleDrawn;
        if (myToken !== detailToken || asked.similar !== itemId) return true;
        similarItems = d.Items || [];
        // The way back onto a suggestion card relies on this row arriving inside restoreSpot's
        // ~1.2 s (CODE-HEALTH §40) — this line tells whether a server still manages that.
        const now = performance.now();
        dlog('[details] similar', similarItems.length, 'items · request', Math.round(now - t0), 'ms · on screen',
             Math.round(now - loadStartedAt), 'ms after the page started (restore waits ~1200 ms)');
      }
      return res.ok;
    } catch (e) { console.error(e); return false; }
  }

  // Behind a page put up again, and after a mark, the button names the episode from before until the answer is in — the one
  // just watched, with its old position. Play waits for the answer (§260) — and an answer that still names what was just seen
  // to its end is none before the server has the report: refresh() asks again then.
  let nextAsk = null, nextAsks = 0, nextGot = 0;
  const nextSeen = () => playerLeft?.until === Infinity && playerLeft.marks.Played && nextToPlay?.Id === playerLeft.id;
  function loadNextToPlay(it, myToken) {
    const ask = nextAsk = askNextToPlay(it, myToken);
    ask.then(() => { if (nextAsk === ask) nextAsk = null; });
    return ask;
  }
  async function askNextToPlay(it, myToken) {
    let came = false;
    const at = marksAt(), mine = ++nextAsks;
    try {
      const ep = await playableFor(it, { serverUrl: session.serverUrl, userId: selectedUser.Id, headers: authHeaders() });
      // Two marks in a row ask twice: the older answer may come last (§260)
      if (myToken === detailToken && asked.next === it.Id && mine > nextGot) { nextGot = mine; nextToPlay = asLeft(ep, at); }
      came = true;
    } catch { /* the button just says "Play"; handlePlay resolves it again */ }
    if (myToken === detailToken && asked.next === it.Id) { nextIn = true; decideSeason(myToken); }   // a series' row (§239)
    return came;
  }

  // A season's (a series without seasons': its) episodes: { items, now: the answer's shape }, null when they did not come
  async function askEpisodes(parentId) {
    const at = marksAt();
    try {
      const res = await fetch(
        `${session.serverUrl}/Items?UserId=${selectedUser.Id}&ParentId=${parentId}&Fields=Overview&ImageTypeLimit=1&SortBy=SortName&IsMissing=false&EnableTotalRecordCount=false`,
        { headers: authHeaders() }
      );
      if (res.ok) { const text = await res.text(); return { items: (JSON.parse(text).Items || []).map(e => asLeft(e, at)), now: answerShape(text) }; }
      console.warn('[details] episodes → HTTP', res.status);
    } catch (e) { console.error(e); }
    return null;
  }
  // The row asked again behind the page: marks only, else the row as it is now — focus stays, or goes to the neighbour
  async function refreshRow(parentId, myToken) {
    const at = marksAt(), got = await askEpisodes(parentId);
    if (!got || myToken !== detailToken || outdated(at)) return;
    if (asked.related !== parentId) {   // another chip picked meanwhile: this season is kept, and its chip asks nothing (§260)
      if (seasonEps[parentId] && takeMarks(seasonEps[parentId], got.items)) syncSeason(parentId);
      return;
    }
    if (got.now !== rowShape[parentId] || !takeMarks(relatedItems, got.items)) {
      rowShape[parentId] = got.now;
      holdCardFocus(rowEl, scrollEl?.querySelector('[data-primary-action]'), () => {
        if (asked.seasons && !flat) { seasonEps[parentId] = got.items; relatedItems = seasonEps[parentId]; }
        else relatedItems = got.items;
      });
      rowSteps.grow(() => relatedItems.length);   // it can be longer now (§260)
    }
    syncSeason(parentId);
  }
  async function loadRelatedItems(parentId, myToken) {
    const got = await askEpisodes(parentId), items = got?.items;
    await titleDrawn;
    if (myToken !== detailToken) return true;
    const bySeason = asked.seasons && !flat;
    // Its chip left and picked again before the first answer: the second must not build the row again under the focus (§260)
    if (bySeason && seasonEps[parentId]) return true;
    if (got) rowShape[parentId] = got.now;
    // a series' season is kept even when another was picked meanwhile — ◄► back over its chip asks nothing
    if (bySeason && items) seasonEps[parentId] = items;
    if (asked.related !== parentId) return true;
    rowDue = false;
    if (!bySeason) { if (items) putRow(items); return !!items; }
    rowAsked = true;
    if (items) seasonRow(parentId);
    // It did not come: the chip goes back to the season the row shows (none at first), and OK on it asks again (§240)
    else seasonId = asked.related = Object.keys(seasonEps).find(id => seasonEps[id] === relatedItems) ?? null;
    return !!items;
  }

  // The series/season starts and the random episode wait on the server. Gone or on another title by
  // the time it answers (Back, a step along the chain, a second press already playing) → nothing
  // is started: the Player used to pop up over whatever was on screen by then.
  let alive = true;
  onDestroy(() => { alive = false; });
  const stillHere = (id) => alive && fullItem?.Id === id;

  // A series' or season's Play spins while it looks up what to play (only when the page has not found it already) and
  // takes no second press; when nothing can start it says so where Shuffle does (§178) — it did nothing at all.
  let playBusy = $state(null);   // the title's id while its next episode is asked
  async function handlePlay() {
    if (fullItem.Type === 'Series' || fullItem.Type === 'Season') {
      const startedOn = fullItem.Id;
      if (playBusy === startedOn) return;
      startFailed = null;
      // Series: Next Up, and once everything is watched the first episode again. Season: its first
      // unwatched episode, else its first. Neither lands on a special or a placeholder episode
      // (playback.js). The season used to ask for "IsNotPlayed", a filter Jellyfin does not have —
      // it was dropped silently, so a season always started at its episode 1.
      // The one the button names, if it is known already and not being asked again; otherwise resolve it now.
      let ep = nextAsk || nextSeen() ? null : nextToPlay;
      if (!ep) {
        playBusy = startedOn;
        try { while (nextAsk || nextSeen()) await (nextAsk ?? playerLeft.told); if (stillHere(startedOn)) ep = nextToPlay ?? await playableFor(fullItem, { serverUrl: session.serverUrl, userId: selectedUser.Id, headers: authHeaders() }); }
        catch (e) { console.error(e); }
        finally { if (playBusy === startedOn) playBusy = null; }
      }
      if (!stillHere(startedOn)) return;
      if (ep) onPlayVideo?.({ item: nextFull?.Id === ep.Id ? { ...nextFull, UserData: ep.UserData } : ep, audioIndex: -1, subtitleIndex: -1 });
      else startFailed = startedOn;
    } else {
      onPlayVideo?.({ item: fullItem, audioIndex: selectedAudioIndex, subtitleIndex: selectedSubtitleIndex, mediaSourceId: selectedMediaSourceId, tracksChosen: true });
    }
  }

  // "From the beginning": same item, but resume position at 0 → the Player starts at zero.
  function playFromBeginning() {
    const fresh = { ...fullItem, PartIndex: 0, UserData: { ...(fullItem.UserData || {}), PlaybackPositionTicks: 0 } };
    onPlayVideo?.({ item: fresh, audioIndex: selectedAudioIndex, subtitleIndex: selectedSubtitleIndex, mediaSourceId: selectedMediaSourceId, tracksChosen: true });
  }

  // Random episode — for long series "just play something". Series → from ALL episodes (recursively across all
  // seasons, specials/season 0 excluded); season → only from this season. Uniformly distributed, incl. already
  // watched ones (deliberately: comfort rewatch). Ends up in the Player via onPlayVideo like handlePlay.
  // The button spins while the episodes are asked and takes no second press; when they could not be, it says so at the
  // end of the buttons' row (§176) — it did nothing at all. Both by the title's id: a step along the chain leaves them
  // behind.
  let shuffleBusy = $state(null);   // the title's id while its episodes are asked
  let startFailed = $state(null);   // the title's id when Play or Shuffle could not start (one message, the row's end)
  async function playRandomEpisode() {
    // Shared expansion (playback.js): all episodes across seasons for a series, this season only
    // for a season, specials excluded — the identical pool the old inline query built; the random
    // draw ignores buildPlayQueue's ordering.
    const startedOn = fullItem.Id;
    if (shuffleBusy === startedOn) return;
    startFailed = null;
    shuffleBusy = startedOn;
    let pool = null;
    try { pool = await buildPlayQueue([fullItem], { serverUrl: session.serverUrl, userId: selectedUser.Id, headers: authHeaders() }); }
    finally { if (shuffleBusy === startedOn) shuffleBusy = null; }
    if (!stillHere(startedOn)) return;
    if (!pool?.length) { startFailed = startedOn; return; }   // none but specials: said as Play says it (§260)
    onPlayVideo?.({ item: pool[Math.floor(Math.random() * pool.length)], audioIndex: -1, subtitleIndex: -1 });
  }

  // Both toggles act on what is ON SCREEN and additionally write the change into the ENTRY object,
  // because that is the very object the origin list renders — which is what makes the card behind us
  // update without a reload. That second write is only correct while the page still shows the title
  // we came in on: after a jump through "more like this" the entry is a different film, and marking
  // THIS one watched used to put the tick on ITS card in the library. Both are captured once, so a
  // rollback cannot land on a title the user navigated to in the meantime.
  async function togglePlayed(e) {
    // Toggle optimistically and locally — no reload of the whole detail page
    const shown = fullItem;
    const carry = !!item && item.Id === shown.Id;
    const willBePlayed = !shown.UserData?.Played;
    if (willBePlayed) popIcon(e?.currentTarget);
    const was = shown.UserData, wasItem = carry ? item.UserData : null;
    // The position goes too, as on the server (the card menu's reset relies on it, "mark earlier" below writes it, §168):
    // the card Back returned to showed the tick AND the bar of a started title, and this page kept "Resume"
    shown.UserData = { ...shown.UserData, Played: willBePlayed, PlaybackPositionTicks: 0, PlayedPercentage: 0 };   // a started series' bar as well (§260)
    if (carry) item.UserData = { ...item.UserData, Played: willBePlayed, PlaybackPositionTicks: 0, PlayedPercentage: 0 };
    parts = parts.map(p => ({ ...p, UserData: { ...p.UserData, Played: willBePlayed, PlaybackPositionTicks: 0 } }));
    if (await setPlayed(shown, selectedUser.Id, willBePlayed)) {
      // The home screen's Continue watching and Up next follow — a series or season marked here takes its
      // episode out of Continue watching, an episode moves Up next on (CODE-HEALTH §140)
      onProgressChanged?.();
      // The rest of the page follows, as on the server (§207): a series' or season's mark reaches everything in the row
      // below, an episode's its own card there, and Play names the next episode afresh. Not a mark taken back meanwhile: the
      // second one waits its turn (marks.js), and the row would say the opposite of the button until it is through (§260).
      if (fullItem === shown && shown.UserData.Played === willBePlayed) {
        for (const it of relatedItems) if (shown.Type !== 'Episode' || it.Id === shown.Id)
          it.UserData = { ...it.UserData, Played: willBePlayed, PlaybackPositionTicks: 0 };
        // a series' mark reaches its chips and every season kept on the page (§239)
        if (shown.Type === 'Series') {
          for (const se of seasons) se.UserData = { ...se.UserData, Played: willBePlayed };
          for (const list of Object.values(seasonEps)) for (const it of list) it.UserData = { ...it.UserData, Played: willBePlayed, PlaybackPositionTicks: 0 };
        }
        if (asked.next) loadNextToPlay(shown, detailToken);
      }
    } else {
      // Roll back — an error ANSWER counts too: the tick used to stay although the server had refused
      shown.UserData = was;
      if (carry) item.UserData = wasItem;
      if (fullItem === shown) {   // with a press before or after it, the server alone knows what stands — a kept season's chip asks again too
        for (const id of Object.keys(seasonEps)) if (seasonEps[id] !== relatedItems) delete seasonEps[id];
        askPage();
      }
    }
  }

  // "Mark earlier episodes as watched" (playback.js) from the ⋮ menu of an episode or a season. The entry
  // reports in place — how many, or that everything before was watched already — and the menu stays
  // open; episodes in the row below that were marked get their tick at once. Bound to the title it
  // started on: after a step along the chain meanwhile, the new page is left alone. State: `earlier`, above.
  async function markEarlier() {
    if (earlier) return;
    const on = fullItem;
    earlier = 'busy';
    try {
      const { found, done } = await markEarlierPlayed(on, { serverUrl: session.serverUrl, userId: selectedUser.Id, headers: authHeaders() });
      if (done.length) onProgressChanged?.();
      if (fullItem !== on) return;
      const marked = new Set(done);
      for (const ep of relatedItems) if (marked.has(ep.Id)) ep.UserData = { ...ep.UserData, Played: true, PlaybackPositionTicks: 0 };
      earlier = found && !done.length ? null : { n: done.length };
    } catch (e) {
      console.warn('[details] mark earlier episodes:', e?.message || e);
      if (fullItem === on) earlier = null;
    }
  }

  async function toggleFavorite(e) {
    const shown = fullItem;
    const carry = !!item && item.Id === shown.Id;   // see togglePlayed above
    const willBeFav = !shown.UserData?.IsFavorite;
    if (willBeFav) popIcon(e?.currentTarget);
    shown.UserData = { ...shown.UserData, IsFavorite: willBeFav };
    if (carry) item.UserData = { ...item.UserData, IsFavorite: willBeFav };
    // An episode's own card in the row below, which its card menu reads (§238) — togglePlayed writes it too
    const own = relatedItems.find(it => it.Id === shown.Id);
    if (own) own.UserData = { ...own.UserData, IsFavorite: willBeFav };
    if (!(await setFavorite(shown, selectedUser.Id, willBeFav))) {   // rolled back, see togglePlayed
      shown.UserData = { ...shown.UserData, IsFavorite: !willBeFav };
      if (carry) item.UserData = { ...item.UserData, IsFavorite: !willBeFav };
      if (own) own.UserData = { ...own.UserData, IsFavorite: !willBeFav };
      if (fullItem === shown) askPage();
    }
  }

  // Navigating INSIDE this page — a season from a series, an episode from a season, the series or
  // season from the breadcrumb, another title from "more like this". All of it stays here rather
  // than going through App: `item` is the ENTRY point and App's return logic depends on it staying
  // that way (which card to focus again, whether the opened title still matches the library's
  // filter). What is currently shown is `fullItem`, and that is what this chain tracks.
  //
  // Ids, not objects: the page itself is in `kept` (§256) — coming back puts it up and refreshes it
  // behind, or loads it afresh with all its rows when it was not kept whole.
  // Each step also carries where you were standing on that page — the card and how far it was
  // scrolled — so coming back lands exactly there instead of at the top, as everywhere else in
  // the app.
  let navStack = [];
  let scrollEl = $state();
  let rootEl;               // the page's root — restoreSpot watches it for the card to appear
  // While a spot is being restored the play button must NOT grab focus on mount, or it would win
  // the race against the card, which only exists once its row has loaded.
  //
  // Deliberately NOT $state, and deliberately never cleared while a restore runs. `{@attach}` is a
  // reactive expression: making this a rune meant Svelte tore the attachment down and built it
  // again the moment the flag flipped back — and building it CALLS it, so the play button grabbed
  // focus right after the card had been given it. Measured with a probe: mount ran with
  // enabled=false (the brake worked), then flipping the flag ran it again with enabled=true and
  // moved focus. It was never the brake that failed, it was releasing it.
  //
  // As a plain variable it is read once, when the button mounts. Every ENTRY point sets it — a
  // forward jump to false, a step back or a hand-off from App to true — so it is always correct at
  // that moment and nothing has to touch it in between.
  let restorePending = false;
  // Passed to {@attach} as the function ITSELF, never as focusOnMount(!restorePending): a call in
  // the template would read the flag there, which both makes Svelte demand $state for it and brings
  // back the bug that costs — as $state the attachment is rebuilt when the flag flips, and building
  // an attachment RUNS it, so the play button stole focus right after the card had it. Read here,
  // the flag is evaluated once, at mount.
  const focusUnlessRestoring = (node) => { if (!restorePending) node.focus(); };
  const NAV_STACK_MAX = 30;   // the app runs for days; series ↔ season ping-pong must not grow forever

  // Every step remembers the card it left from and the scroll offset, the suggestions row included.
  // That row used to be the one exception (§19/§28): /Items/{id}/Similar came too late for
  // restoreSpot on Jellyfin 10.x. On 12.1 it was measured on the B4 at 215–296 ms after the page
  // started (CODE-HEALTH §40), well inside the window, so it is restored like every other row.
  // `from`: the card left from — the focused one, unless the card menu holds focus by then (openFromMenu).
  function navigateTo(id, card = null, from = document.activeElement) {
    restorePending = false;   // going forward: the play button is the right landing spot again
    if (fullItem?.Id) {
      keepPage();
      navStack.push({
        id: fullItem.Id,
        card: shownCard(),
        focusId: from?.getAttribute?.('data-item-id') ?? null,
        scrollTop: scrollEl?.scrollTop || 0,
      });
      if (navStack.length > NAV_STACK_MAX) navStack.shift();
    }
    isLoading = true;
    fullItem  = null;   // show the spinner immediately
    loadFullDetails(id, cardOf(card));
  }

  // For App, before it leaves for a view that unmounts us: the title on screen and the chain behind
  // it, since both live only in this component. Handed back through takeResume. `spot`: the card left from — App
  // passes the card a menu's Play came from (focus is in the menu then); the way back from the player lands on it (§238).
  export function snapshot(spot = document.activeElement) {
    if (!fullItem?.Id) return null;
    keepPage();
    const focusId = rootEl?.contains(spot) ? spot.getAttribute?.('data-item-id') ?? null : null;
    return { id: fullItem.Id, card: shownCard(), stack: navStack.map(s => ({ ...s })), focusId, scrollTop: scrollEl?.scrollTop || 0 };
  }

  // The card menu's "Details" and "Go to the show" on a card of this page (§238): a step of this page's chain like a
  // click on the card. App's showItemDetails() would have made the page its own origin — Back went round in a circle.
  // The menu holds focus by then, so App names the card for the way back. False when the title is on screen already.
  export function openFromMenu(target, card) {
    if (!target?.Id || target.Id === fullItem?.Id) return false;
    navigateTo(target.Id, target, card);
    return true;
  }

  // The card menu changed a card of this page (§238). One truth: the title on screen and the entry take its marks
  // when it is the same title — an episode page holds its own card in the row, a second object; the earlier episodes
  // "mark earlier" took get their tick; a series' or season's Play names its next episode afresh.
  const MARKS = ['Played', 'IsFavorite', 'PlaybackPositionTicks'];
  export function cardChanged(card, marked = []) {
    const shown = fullItem;
    if (!shown || !card?.Id) return;
    const marks = Object.fromEntries(MARKS.filter(k => card.UserData?.[k] !== undefined).map(k => [k, card.UserData[k]]));
    if (card.Id === shown.Id && card !== shown) shown.UserData = { ...shown.UserData, ...marks };
    if (item?.Id === card.Id && item !== card) item.UserData = { ...item.UserData, ...marks };
    const done = new Set(marked || []);
    const lists = [relatedItems, ...Object.values(seasonEps)];
    for (const list of lists) for (const ep of list) if (done.has(ep.Id)) ep.UserData = { ...ep.UserData, Played: true, PlaybackPositionTicks: 0 };
    // A season chip's menu marked the season (§239): its kept episodes follow — only when its mark now differs from
    // theirs (syncSeason keeps the two in step, so a heart on the chip leaves them alone)
    const eps = card.Type === 'Season' ? seasonEps[card.Id] : null;
    if (eps?.length && !!card.UserData?.Played !== eps.every(e => e.UserData?.Played))
      for (const ep of eps) ep.UserData = { ...ep.UserData, Played: !!card.UserData.Played, PlaybackPositionTicks: 0 };
    for (const id of Object.keys(seasonEps)) syncSeason(id);
    if (asked.next && (done.size || card.Type === 'Season' || relatedItems.some(r => r.Id === card.Id))) {
      loadNextToPlay(shown, detailToken);
      refreshMarks(shown, detailToken);
    }
  }
  // What a mark in the row makes of the title and its seasons is the server's count (§240): "mark earlier" reaches seasons
  // not opened here, the last episode finishes the series, one taken back opens it again — its own button and the card
  // behind the page (the entry) said otherwise. One request, no pictures. Dropped when the page's own marks moved on.
  // `cards`: whose marks come along — behind a page put up again its suggestions' too (refreshPage).
  let marksAsked = 0;
  async function refreshMarks(shown, myToken, cards = seasons) {
    const mine = ++marksAsked, at = marksAt();
    try {
      const res = await fetch(`${session.serverUrl}/Items?UserId=${selectedUser.Id}&Ids=${[...new Set([shown, ...cards].map(s => s.Id))].join(',')}&EnableImages=false&EnableTotalRecordCount=false`,
        { headers: authHeaders() });
      if (!res.ok) return;
      const now = new Map(((await res.json()).Items || []).map(i => [i.Id, asLeft(i, at).UserData]));
      if (mine !== marksAsked || myToken !== detailToken || outdated(at)) return;
      for (const s of cards) takeMark(s, now.get(s.Id));
      const own = now.get(shown.Id);
      if (!own) return;
      takeMark(shown, own);
      if (item?.Id === shown.Id && item !== shown) item.UserData = { ...own };
    } catch { /* the marks made here stand; the next visit asks anyway */ }
  }

  // Back: one level up inside the page first. Returns false once the chain is empty, which is the
  // parent's signal to leave Details altogether — same contract as Collection.handleBackKey().
  export function handleBackKey() {
    const prev = navStack.pop();
    if (prev === undefined) return false;
    restorePending = !!prev.focusId;
    isLoading = true;
    fullItem  = null;
    loadFullDetails(prev.id, prev.card, 'back');
    restoreSpot(prev);
    return true;
  }

  // The row holding that card is fetched separately and arrives after the title itself, so this
  // waits for it — bounded attempts, no interval, in the shape App uses for the same job. Scroll
  // first, then focus: focusing alone would only drag the card barely into view and leave the page
  // somewhere else. Stands down as soon as anything else holds focus, so it cannot fight a user
  // who navigated on, and gives up quietly if that card is gone.
  async function restoreSpot({ focusId, scrollTop }) {
    if (!focusId) return;
    const myToken = detailToken;
    let tries = 0, lastTop = null, settled = 0;

    // Applying the offset once is not enough: the page arrives in stages, so with rows still
    // missing below it gets clamped (900 became 602 in a measurement) and with a row arriving above
    // the card slides down. So it re-applies until the card's position and the offset hold still.
    const attempt = () => {
      if (myToken !== detailToken || !alive) return sighting?.disconnect();   // a newer navigation took over, or the page is gone
      if (isLoading) { setTimeout(attempt, 50); return; }   // the title itself takes longer than the steps last (§260): they count from its page on
      rowSteps.reach(relatedItems.findIndex(r => r.Id === focusId));   // the 60th episode is not built yet (§239)
      const card = scrollEl?.querySelector(`[data-item-id="${focusId}"]`);
      const active = document.activeElement;
      if (active && active !== document.body && active !== card) return sighting?.disconnect();   // focus moved on
      if (card) {
        sighting?.disconnect();
        scrollEl.scrollTop = scrollTop;                // the view first, then the focus
        card.focus();
        const pos = card.offsetTop;
        settled = (pos === lastTop && scrollEl.scrollTop === scrollTop) ? settled + 1 : 0;
        lastTop = pos;
        if (settled >= 3) return;                      // nothing moved any more — done
      }
      if (++tries < 24) { setTimeout(attempt, 50); return; }   // ~1.2 s, ample for those rows
      sighting?.disconnect();
      // Gave up without the card: its row never came (a server under load) or the card is gone.
      // The play button held back its own focus for this restore, so without this nothing would be
      // focused and the next key press would open the sidebar. Land where a fresh page lands.
      if (!card && (!document.activeElement || document.activeElement === document.body)) {
        scrollEl?.querySelector('[data-primary-action]')?.focus();
      }
    };
    await tick();
    // The card's row lands BETWEEN two steps, and for up to 50 ms the page stood there unscrolled with
    // nothing focused (§132). So the moment the card appears, the spot is applied once — before that
    // frame is painted. Only that first sighting: whether things hold still is still judged by the
    // steps above, which count from their own first sighting exactly as before.
    // Watched on the root: the scroller itself is still missing while the spinner shows.
    const sighting = rootEl && new MutationObserver(() => {
      if (myToken !== detailToken) { sighting.disconnect(); return; }
      const card = scrollEl?.querySelector(`[data-item-id="${focusId}"]`);
      if (!card) return;
      sighting.disconnect();
      const active = document.activeElement;
      if (active && active !== document.body && active !== card) return;
      scrollEl.scrollTop = scrollTop;
      card.focus();
    });
    sighting?.observe(rootEl, { childList: true, subtree: true });
    attempt();
  }



  // Backdrop and logo — the title's own, else its series' (an episode, a season); null → no picture / the text title.
  // Not asked for from the card at OK (tried, §185): with six connections to an HTTP/1.1 server a picture not yet in the
  // page waits behind the title's own requests, and the backdrop was painted ~25 ms LATER than when the page asks.
  const getItemBackdropUrl = (targetItem) => backdropUrl(targetItem, 1920, 80);
  const getItemLogoUrl = (targetItem) => logoUrl(targetItem, 200);

  function getMediaStreams(type) {
    return (selectedSource?.MediaStreams || []).filter(s => s.Type === type);
  }

</script>

<!-- A track that turns the playback into a transcode, said before it is picked (playbackPlan's rule, §149) -->
{#snippet trackTag(key)}<span class="shrink-0 ml-3 text-xs text-amber-300 in-data-active:text-white">{i18n.t[key]}</span>{/snippet}

<!-- The track chips' pieces (§216). The chevron turns by `transform`, not Tailwind's rotate-180 (the `rotate` property):
     on an SVG element Chromium cannot run that one on the compositor, so it cost the main thread a frame each (§223). -->
{#snippet chevron(key)}
  <svg class="w-4 h-4 shrink-0 opacity-70 transition-transform {openDropdown === key ? '[transform:rotate(180deg)]' : ''}" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
{/snippet}
{#snippet audioIcon()}
  <svg class={CHIP_ICON} fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"/></svg>
{/snippet}
{#snippet subtitleIcon()}
  <svg class={CHIP_ICON} fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z"/></svg>
{/snippet}

<!-- An audio or subtitle track: language, forced/SDH/original and what its title adds, then codec or format dimmer (tracklabel.js, §138) -->
{#snippet trackName(s)}
  {const l = $derived(trackNames.get(s?.Index))}
  {#if l}{l.main}{#if l.tech}<span class="opacity-70 in-data-active:opacity-100">{' · ' + l.tech}</span>{/if}{/if}
{/snippet}

<!-- A version as the list and its field name it: its own name, then resolution, range and codec dimmer (sourceLabels) -->
{#snippet versionLabel(src)}
  {const l = $derived(sourceLabels.get(src?.Id))}
  {#if l}{#if l.name}{l.name}{#if l.tech}<span class="opacity-70 in-data-active:opacity-100">{' · ' + l.tech}</span>{/if}{:else}{l.tech}{/if}{#if l.extra}<span class="opacity-70 in-data-active:opacity-100">{' · ' + l.extra}</span>{/if}{/if}
{/snippet}

<!-- -ml-24: the page (its title colour too) and its backdrop run under the sidebar's rail to the screen's edge (§217); its
     three states keep their place by pl-24 -->
<div bind:this={rootEl} class="-ml-24 flex flex-col h-full relative overflow-hidden" style:background-color={tint?.bg}>
  {#if isLoading}
    <div class="flex-1 flex items-center justify-center pl-24">
      <Ring late />
    </div>

  {:else if loadError}
    <div class="flex-1 flex items-center justify-center p-10 pl-34" data-focus-group="details-top">
      <PageNote text={loadError === 'gone' ? i18n.t.itemLoadFailed : i18n.t.loadFailed}>
        {#snippet actions()}
          <div class="flex gap-3 mt-1">
            {#if loadError === 'failed'}
              <button onclick={retryLoad} {@attach focusOnMount()} class="{DIALOG.primary} text-lg px-8 py-3.5">
                {i18n.t.retry}
              </button>
            {/if}
            <button onclick={() => { if (!handleBackKey()) onClose?.(); }} {@attach focusOnMount(loadError === 'gone')}
              class="bg-gray-700 text-white text-lg font-bold px-8 py-3.5 rounded-xl focus:outline-none focus:ring-4 focus:ring-white hover:bg-gray-600">
              {i18n.t.back}
            </button>
          </div>
        {/snippet}
      </PageNote>
    </div>

  {:else if fullItem}

    <!-- scroll-padding-top: spatial navigation scrolls with block:'nearest', which parks an
         element flush against the top edge — the back button would sit at the very screen
         edge with its ring-4 focus ring clipped. Same value as in Library/Settings. -->
    <div bind:this={scrollEl} class="flex-1 overflow-y-auto hide-scrollbar pl-24 [scroll-padding-top:4rem]">

      <!-- ════ CINEMATIC HERO BANNER — the backdrop scrolls along, fading into the page colour (title tint, else app gray) at bottom/left ════ -->
      <div class="relative">
        {#if detailsBackdrop && getItemBackdropUrl(fullItem)}
          <div class="absolute inset-y-0 right-0 -left-24 z-0 max-h-[95vh] overflow-hidden" style:--color-gray-900={tint?.bg}>
            <img src={getItemBackdropUrl(fullItem)} {@attach blurUp(itemBlurHash(fullItem, 'Backdrop'))} alt="" class="w-full h-full object-cover object-top" />
            <div class="absolute inset-0 bg-gradient-to-t from-gray-900 via-gray-900/60 to-gray-900/20"></div>
            <div class="absolute inset-0 bg-gradient-to-r from-gray-900/85 via-gray-900/40 to-transparent"></div>
          </div>
        {/if}

        <!-- z-20 keeps the hero above the content rows below (z-10): "relative z-10" there
             creates its own stacking level, so the absolutely positioned "More" dropdown
             would otherwise be painted *underneath* the opaque rows and appear cut off. -->
        <div class="relative z-20 p-10 pt-16">

          <!-- BREADCRUMB + BACK -->
      <div class="flex items-center gap-6 mb-10" data-focus-group="details-top">
        <button onclick={() => { if (!handleBackKey()) onClose?.(); }}
          class="bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 px-6 py-2 rounded-lg text-white font-bold focus:outline-none focus:ring-4 focus:ring-white">
          {i18n.t.back}
        </button>
        {#if fullItem.Type === 'Episode' && fullItem.SeriesId}
          <div class="flex items-center text-xl font-semibold text-gray-400 gap-2">
            <button onclick={() => navigateTo(fullItem.SeriesId, { Id: fullItem.SeriesId, Type: 'Series' })}
              class="hover:text-white focus:text-white focus:outline-none">{fullItem.SeriesName}</button>
            {#if fullItem.SeasonId}
              <span>/</span>
              <button onclick={() => navigateTo(fullItem.SeasonId, { Id: fullItem.SeasonId, Type: 'Season', SeriesId: fullItem.SeriesId })}
                class="hover:text-white focus:text-white focus:outline-none">{fullItem.SeasonName}</button>
            {/if}
          </div>
        {:else if fullItem.Type === 'Season' && fullItem.SeriesId}
          <!-- A season page said only "Season 2" — which series, the page did not tell. -->
          <div class="flex items-center text-xl font-semibold text-gray-400 gap-2">
            <button onclick={() => navigateTo(fullItem.SeriesId, { Id: fullItem.SeriesId, Type: 'Series' })}
              class="hover:text-white focus:text-white focus:outline-none">{fullItem.SeriesName}</button>
          </div>
        {/if}
      </div>

      <!-- HERO — the focus group spans the poster too, although nothing in it is focusable. Up/Down
           only hands over to a group that overlaps horizontally (spatialnav nearestGroup), and Back
           sits above the poster: with the group on the text column alone, Down from Back skipped
           the play button and landed in the episodes or cast row below. -->
      <div class="flex gap-12 items-start mb-8" data-focus-group="details-hero">

        <!-- With a picture its own height; without one the shape of the cards (an episode's still is 16:9) — the box had
             no height then and showed as a thin line (§143). -->
        <div class="w-64 shrink-0 rounded-xl overflow-hidden shadow-2xl border-2 border-gray-700 bg-gray-800 relative
          {getItemImageUrl(fullItem) ? '' : fullItem.Type === 'Episode' ? 'aspect-video' : 'aspect-[2/3]'}"
          style:--tw-shadow-color={tint?.glow}>
          {#if getItemImageUrl(fullItem)}
            <img src={getItemImageUrl(fullItem)} {@attach blurUp(itemBlurHash(fullItem))} alt={fullItem.Name} class="w-full h-full object-cover" />
          {/if}
          {#if itemProgress(film) > 0}
            <!-- Resume progress on the poster — same style as the episode thumbnails -->
            <div class="absolute bottom-0 left-0 w-full h-1.5 bg-gray-900/80">
              <div class="h-full bg-blue-500" style="width:{itemProgress(film)}%"></div>
            </div>
          {/if}
        </div>

        <!-- The width cap sits on the text (title, meta, description), not on this column: the action
             row may run past the text into the free space on the right. Capped, it was 1120px wide
             and its labelled buttons shrank until "Von Anfang an" wrapped; the widest rows (Russian,
             series with a trailer) need 1241px of the 1320px there are. Where even that is not
             enough (UI size "large", nearly every language) the row wraps: the icon buttons move to
             a second line instead of a label breaking into three lines or the row running off screen. -->
        <div class="flex-1 min-w-0">
          <!-- line-clamp-2: an unbounded title wraps and pushes the description and the action
               buttons down, and the hero area is capped at 95vh — so they can leave the screen. -->
          <!-- Off by default on purpose: the poster to the left already carries the title as
               artwork, so a logo beside it shows the same thing twice. Kept as a positive opt-in
               ("show the logo") rather than an inverted "show text instead" — an inverted label
               reads as a double negative when switched off, and flipping the meaning of a key that
               is already persisted would silently invert it for everyone who had set it. -->
          {#if detailsLogo}
            <!-- Reserved slot, only while logos are enabled. A logo's height depends entirely on
                 its aspect ratio — a wide wordmark is short, a stacked emblem is tall — and a
                 title without a logo falls back to text at a third height again. Without a floor,
                 the meta row and the play buttons sat at a different height on every title you
                 opened. min-h (not a fixed h) keeps the common cases identical while still letting
                 a rare two-line fallback title have its second line, and costs nothing when the
                 option is off. items-end pins the baseline, so the gap below is always the same. -->
            <div class="min-h-28 max-w-4xl flex items-end mb-4">
              {#if getItemLogoUrl(fullItem)}
                <img src={getItemLogoUrl(fullItem)} alt={fullItem.Name}
                     class="max-h-28 max-w-full w-auto object-contain object-left-bottom drop-shadow-lg" />
              {:else}
                <h1 class="text-6xl leading-[1.3] -my-[0.15em] font-bold text-white drop-shadow-lg line-clamp-2">{fullItem.Name}</h1>
              {/if}
            </div>
          {:else}
            <!-- leading-[1.3] + the negative margin: a clamp hides overflow, and at text-6xl's line height of 1 that cut
                 the descenders (p, g, y) off every title. The margin gives the extra height back, so a one-line title
                 sits where it did (§143). Every big title that clamps or truncates does the same. -->
            <h1 class="max-w-4xl text-6xl leading-[1.3] -mt-[0.15em] mb-[calc(1rem-0.15em)] font-bold text-white drop-shadow-lg line-clamp-2">{fullItem.Name}</h1>
          {/if}

          <!-- META — the line the banner and the library's preview show too (TitleMeta, §141); an episode leads with its
               number and air date (§136), a film or episode adds time left and "ends at" after its running time -->
          <TitleMeta item={film} lead={metaLead}
            extra={[resumeLeft ? `${resumeLeft} ${i18n.t.mins} ${i18n.t.remaining}` : '', endsAtLabel(film, use24h)].filter(Boolean)}
            class="max-w-4xl flex items-center flex-wrap gap-x-[0.5em] gap-y-2 text-lg text-gray-200 mb-6 [text-shadow:0_1px_4px_rgba(0,0,0,0.75)]" />

          {#if techBadges.length}
            <!-- Technical capabilities of the selected version (reactive: see techBadges) -->
            <div class="flex items-center flex-wrap gap-2 -mt-3 mb-6">
              {#each techBadges as badge (badge.label)}
                <span class="px-2.5 py-1 rounded text-sm font-bold tracking-wide border {badge.premium ? 'bg-white/15 border-white/30 text-white' : 'bg-black/40 border-white/15 text-gray-300'}">{badge.label}</span>
              {/each}
            </div>
          {/if}

          {#if genreLine || directors}
            <div class="max-w-4xl flex flex-wrap gap-x-8 gap-y-1 text-lg text-gray-300 mb-4 [text-shadow:0_1px_4px_rgba(0,0,0,0.75)]">
              {#if genreLine}<span>{genreLine}</span>{/if}
              {#if directors}<span><span class="text-gray-400">{directors.pre}</span>{directors.list}<span class="text-gray-400">{directors.post}</span></span>{/if}
            </div>
          {/if}

          <!-- Nothing rather than "No description available": seasons rarely have one, and the filler
               line read like an error. -->
          {#if fullItem.Overview}
            <!-- The padding sits outside the text (negative margins, max width + 1.5rem): it wraps and clamps exactly
                 as the plain paragraph did, and the focus ring gets room around it. -->
            <button bind:this={overviewBtn} disabled={!overviewClamped}
              onclick={() => { overviewFocus.capture(overviewBtn); showOverview = true; }}
              class="block max-w-[57.5rem] text-left -mx-3 -mt-2 px-3 py-2 mb-8 rounded-xl focus:outline-none focus:ring-4 focus:ring-white">
              <span {@attach clampWatch(fullItem.Overview, (cut) => overviewClamped = cut)} class="text-xl text-gray-300 line-clamp-4 leading-relaxed">{fullItem.Overview}</span>
            </button>
          {:else}
            <div class="mb-6"></div>
          {/if}

          <!-- ACTION BUTTONS -->
          <div class="flex flex-wrap items-center gap-4 {fullItem.MediaSources?.length > 0 ? 'mb-7' : 'mb-12'}">
            <button onclick={handlePlay} {@attach focusUnlessRestoring} data-primary-action
              class="bg-white hover:bg-gray-200 focus:bg-gray-200 text-black font-bold text-2xl px-12 py-4 rounded-xl
                     focus:outline-none focus:ring-4 focus:ring-blue-500 flex items-center gap-3 shadow-lg">
              {#if playBusy === fullItem.Id}
                <Ring class="w-8 h-8 p-1" tone="text-black" />
              {:else}
                <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 20 20"><path d="M4 4l12 6-12 6z"/></svg>
              {/if}
              {#if nextToPlay && nextToPlay.Type === 'Episode'}
                {nextToPlay.UserData?.PlaybackPositionTicks > 0 ? i18n.t.resumePlay : i18n.t.play}
                <span class="text-xl font-semibold text-gray-600">{episodeCode(nextToPlay)}</span>
              {:else if film.UserData?.PlaybackPositionTicks > 0}{i18n.t.resumePlay}{:else}{i18n.t.play}{/if}
              {#if !nextIn && (fullItem.Type === 'Series' || fullItem.Type === 'Season')}
                <!-- room for the next episode's number: the buttons beside it moved as it came (§260) -->
                <span class="w-[2.5em] text-xl"></span>
              {/if}
            </button>

            {#if fullItem.Type === 'Series' || fullItem.Type === 'Season'}
              <button onclick={playRandomEpisode}
                class="bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white font-bold text-lg px-8 py-4 rounded-xl
                       focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg flex items-center gap-2">
                {#if shuffleBusy === fullItem.Id}
                  <Ring class="w-6 h-6" tone="text-white" />
                {:else}
                  <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24">
                    <polyline points="16 3 21 3 21 8"/>
                    <line x1="4" y1="20" x2="21" y2="3"/>
                    <polyline points="21 16 21 21 16 21"/>
                    <line x1="15" y1="15" x2="21" y2="21"/>
                    <line x1="4" y1="4" x2="9" y2="9"/>
                  </svg>
                {/if}
                {i18n.t.shuffle}
              </button>
            {/if}

            {#if film.UserData?.PlaybackPositionTicks > 0 && fullItem.Type !== 'Series' && fullItem.Type !== 'Season'}
              <button onclick={playFromBeginning}
                class="bg-gray-800 hover:bg-gray-700 focus:bg-gray-700 text-white font-bold text-lg px-7 py-4 rounded-xl
                       focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg flex items-center gap-2">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3"/>
                </svg>
                {i18n.t.playFromStart}
              </button>
            {/if}

            {#if fullItem.RemoteTrailers?.length > 0}
              <button onclick={openTrailer} {@attach hint()} aria-label={i18n.t.trailer}
                class="p-4 rounded-xl bg-gray-800 text-white hover:bg-gray-700 focus:bg-gray-700
                       focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg">
                <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M4.5 4.5a3 3 0 00-3 3v9a3 3 0 003 3h8.25a3 3 0 003-3v-9a3 3 0 00-3-3H4.5zM19.94 18.75l-2.69-2.69V7.94l2.69-2.69c.944-.945 2.56-.276 2.56 1.06v11.38c0 1.336-1.616 2.005-2.56 1.06z"/>
                </svg>
              </button>
            {/if}

            <button onclick={togglePlayed} {@attach hint()}
              aria-label={fullItem.UserData?.Played ? i18n.t.markUnwatched : i18n.t.markWatched}
              class="p-4 rounded-xl focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg
                     {fullItem.UserData?.Played ? 'bg-green-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 20 20">
                <path fill-rule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clip-rule="evenodd"/>
              </svg>
            </button>

            <button onclick={toggleFavorite} {@attach hint()}
              aria-label={fullItem.UserData?.IsFavorite ? i18n.t.removeFavorite : i18n.t.addFavorite}
              class="p-4 rounded-xl focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg
                     {fullItem.UserData?.IsFavorite ? 'bg-red-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
              </svg>
            </button>

            <button onclick={(e) => { if (!inWatchlist(fullItem.Id)) popIcon(e.currentTarget); toggleWatchlist(fullItem); }} {@attach hint()}
              aria-label={inWatchlist(fullItem.Id) ? i18n.t.removeFromWatchlist : i18n.t.addToWatchlist}
              class="p-4 rounded-xl focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg
                     {inWatchlist(fullItem.Id) ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white focus:text-white'}">
              <svg class="w-8 h-8" fill={inWatchlist(fullItem.Id) ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0111.186 0z"/>
              </svg>
            </button>

            {#if fullItem.MediaSources?.length > 0 || fullItem.Type === 'Series' || fullItem.Type === 'Season'}
              <div class="relative" data-dropdown data-focus-trap={openDropdown === 'kebab' || undefined}>
                <button bind:this={kebabBtnEl} onclick={(e) => toggleDropdown('kebab', e)} {@attach hint()} aria-label={i18n.t.more}
                  class="p-4 rounded-xl bg-gray-800 text-gray-400 hover:text-white focus:text-white focus:outline-none focus:ring-4 focus:ring-blue-500 shadow-lg">
                  <svg class="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                </button>
                {#if openDropdown === 'kebab'}
                  <div class="pop-in origin-top-right absolute right-0 mt-2 z-50 w-80 max-h-[70vh] overflow-y-auto hide-scrollbar flex flex-col gap-1 bg-gray-900 rounded-xl border border-gray-700 p-2 shadow-2xl">
                    {#if hasEarlierEpisodes(fullItem)}
                      <!-- Stays open on purpose: the entry itself reports the result (see markEarlier). -->
                      <button onclick={markEarlier}
                        class="text-left text-base px-4 py-3 rounded-lg text-gray-200 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white flex items-center gap-3 {earlier === 'busy' ? 'opacity-60' : ''}">
                        <svg class="w-6 h-6 shrink-0 {earlier?.n >= 0 ? 'text-green-400' : 'text-gray-400'}" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M1.5 12.5l4.5 4.5 9-10M11 16.5l.5.5 9-10"/></svg>
                        {earlier?.n > 0 ? plural('earlierMarked', earlier.n) : earlier?.n === 0 ? i18n.t.earlierAllWatched : i18n.t.markEarlierWatched}
                      </button>
                    {/if}
                    {#if fullItem.MediaSources?.length > 0}
                      <button onclick={() => { menuReturn.capture(kebabBtnEl); closeDropdown(false); showMediaInfo = true; miCurrent = 0; askPlayPlan(); }}
                        class="text-left text-base px-4 py-3 rounded-lg text-gray-200 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white flex items-center gap-3">
                        <svg class="w-6 h-6 shrink-0 text-gray-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                        {i18n.t.mediaInfo}
                      </button>
                    {/if}
                    <button onclick={() => { menuReturn.capture(kebabBtnEl); closeDropdown(false); pickerMode = 'playlist'; }}
                      class="text-left text-base px-4 py-3 rounded-lg text-gray-200 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white flex items-center gap-3">
                      <svg class="w-6 h-6 shrink-0 text-gray-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M3 6h13M3 12h9m-9 6h9m4-3v6m3-3h-6"/></svg>
                      {i18n.t.addToPlaylist}
                    </button>
                    {#if canManageCollections}
                    <button onclick={() => { menuReturn.capture(kebabBtnEl); closeDropdown(false); pickerMode = 'collection'; }}
                      class="text-left text-base px-4 py-3 rounded-lg text-gray-200 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white flex items-center gap-3">
                      <svg class="w-6 h-6 shrink-0 text-gray-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/></svg>
                      {i18n.t.addToCollection}
                    </button>
                    {/if}
                    <button onclick={() => { closeDropdown(false); openShare(); }}
                      class="text-left text-base px-4 py-3 rounded-lg text-gray-200 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-white flex items-center gap-3">
                      <svg class="w-6 h-6 shrink-0 text-gray-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/></svg>
                      {i18n.t.share}
                    </button>
                  </div>
                {/if}
              </div>
            {/if}
            <!-- At the row's end (§176), lower than the buttons: nothing moves. Play's failure too (§178) -->
            {#if startFailed === fullItem.Id}
              <p class="whitespace-nowrap text-red-400 text-sm font-semibold [text-shadow:0_1px_4px_rgba(0,0,0,0.75)]">{i18n.t.actionFailed}</p>
            {/if}
          </div>

          <!-- TRACKS as chips (§216): a version, audio or subtitle choice is a chip that opens its list; a single audio
               track or no subtitles is a quiet chip without the arrow. A single version needs none — the badges under the
               meta line name its resolution, range and codec. The lists float as before (placeList), as wide as their
               entries need. -->
          {#if fullItem.MediaSources?.length > 0}
            <div class="flex flex-wrap items-center gap-3">

              <!-- VERSION: only with several -->
              {#if fullItem.MediaSources.length > 1}
                <div class="relative min-w-0" data-dropdown data-focus-trap={openDropdown === 'resolution' || undefined}>
                  <button onclick={(e) => toggleDropdown('resolution', e)} class="{CHIP} text-gray-200">
                    <svg class={CHIP_ICON} fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z"/></svg>
                    <span class="truncate">{@render versionLabel(selectedSource)}</span>
                    {@render chevron('resolution')}
                  </button>
                  {#if openDropdown === 'resolution'}
                    <div {@attach placeList} class={CHIP_LIST}>
                      {#each fullItem.MediaSources as src (src.Id)}
                        <button onclick={() => { selectedMediaSourceId = src.Id; onSourceChange(); closeDropdown(); }} data-opt data-active={src.Id === selectedMediaSourceId || undefined}
                          class="{CHIP_OPT} {src.Id === selectedMediaSourceId ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                          {@render versionLabel(src)}
                        </button>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/if}

              <!-- AUDIO: a list with several tracks, else what the one track is -->
              {#if getMediaStreams('Audio').length > 1}
                <div class="relative min-w-0" data-dropdown data-focus-trap={openDropdown === 'audio' || undefined}>
                  <button onclick={(e) => toggleDropdown('audio', e)} class="{CHIP} text-gray-200">
                    {@render audioIcon()}
                    <span class="truncate">{@render trackName(getMediaStreams('Audio').find(s => s.Index === selectedAudioIndex))}</span>
                    {#if audioConverts(selectedAudioIndex)}{@render trackTag('miTagTranscode')}{/if}
                    {@render chevron('audio')}
                  </button>
                  {#if openDropdown === 'audio'}
                    <div {@attach placeList} class={CHIP_LIST}>
                      {#each audioChoices as stream (stream.Index)}
                        <button onclick={() => { pickTrack('audio', stream.Index); closeDropdown(); }} data-opt data-active={stream.Index === selectedAudioIndex || undefined}
                          class="flex items-baseline {CHIP_OPT} {stream.Index === selectedAudioIndex ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                          <span class="min-w-0 mr-auto">{@render trackName(stream)}</span>
                          {#if audioConverts(stream.Index)}{@render trackTag('miTagTranscode')}{/if}
                        </button>
                      {/each}
                    </div>
                  {/if}
                </div>
              {:else if getMediaStreams('Audio').length === 1}
                <span class={CHIP_STATIC}>
                  {@render audioIcon()}
                  <span class="truncate">{@render trackName(getMediaStreams('Audio')[0])}</span>
                </span>
              {/if}

              <!-- SUBTITLES: a list with "Off" when there are tracks -->
              {#if getMediaStreams('Subtitle').length > 0}
                <div class="relative min-w-0" data-dropdown data-focus-trap={openDropdown === 'subtitle' || undefined}>
                  <button onclick={(e) => toggleDropdown('subtitle', e)} data-subtitle-trigger class="{CHIP} text-gray-200">
                    {@render subtitleIcon()}
                    <span class="truncate">{#if selectedSubtitleIndex === -1}{i18n.t.subtitleOff}{:else}{@render trackName(getMediaStreams('Subtitle').find(s => s.Index === selectedSubtitleIndex))}{/if}</span>
                    {#if selectedSubtitleIndex !== -1 && subtitleBurns(getMediaStreams('Subtitle').find(s => s.Index === selectedSubtitleIndex), playbackPrefs)}{@render trackTag('miTagBurned')}{/if}
                    {@render chevron('subtitle')}
                  </button>
                  {#if openDropdown === 'subtitle'}
                    <div {@attach placeList} class={CHIP_LIST}>
                      <button onclick={() => { pickTrack('subtitle', -1); closeDropdown(); }} data-opt data-active={selectedSubtitleIndex === -1 || undefined}
                        class="{CHIP_OPT} {selectedSubtitleIndex === -1 ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                        {i18n.t.subtitleOff}
                      </button>
                      {#each subtitleChoices as stream (stream.Index)}
                        <button onclick={() => { pickTrack('subtitle', stream.Index); closeDropdown(); }} data-opt data-active={stream.Index === selectedSubtitleIndex || undefined}
                          class="flex items-baseline {CHIP_OPT} {stream.Index === selectedSubtitleIndex ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-gray-700 focus:bg-gray-700'}">
                          <span class="min-w-0 mr-auto">{@render trackName(stream)}</span>
                          {#if subtitleBurns(stream, playbackPrefs)}{@render trackTag('miTagBurned')}{/if}
                        </button>
                      {/each}
                      {#if canSearchSubtitles}
                        <button onclick={openSubtitleSearch} data-opt
                          class="{CHIP_OPT} mt-1 border-t border-gray-700/70 rounded-t-none text-blue-300 hover:bg-gray-700 focus:bg-gray-700">
                          {i18n.t.subtitleSearch}
                        </button>
                      {/if}
                    </div>
                  {/if}
                </div>
              {:else}
                <!-- No subtitle track: say so, quietly; with the right to search, the search beside it — no track at all
                     is exactly when it helps most -->
                <span class={CHIP_STATIC}>
                  {@render subtitleIcon()}
                  <span class="truncate">{i18n.t.subtitleOff}</span>
                </span>
                {#if canSearchSubtitles}
                  <button onclick={openSubtitleSearch} class="{CHIP} text-blue-300">
                    <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z"/></svg>
                    <span class="truncate">{i18n.t.subtitleSearch}</span>
                  </button>
                {/if}
              {/if}

            </div>
          {/if}

        </div>
      </div>
        </div>
      </div>
      <!-- ════ /HERO-BANNER ════ -->

      <!-- CONTENT (rows) on the page colour — its own focus group per row,
           so D-pad LEFT at the start of a row jumps directly to the sidebar. -->
      <div class="relative z-10 px-10 pb-16 bg-gray-900 flex flex-col" style:background-color={tint?.bg}>

      <!-- EPISODES — a series: "Episodes" with its seasons as chips (their own focus group, the shown one entered first)
           and that season's episodes (§239); a season its episodes, an episode the rest of its season. The row is a
           group of its own that is entered on the next episode the first time (data-enter-here, spatialnav's entryOf),
           after that where it was left. Long OK on a chip or a card: the card menu (§238). The chips come with the
           first season's answer (no chips over an empty row meanwhile), and stay over a season that has none or failed. -->
      {#if relatedItems.length > 0 || (chipSeasons.length > 1 && rowAsked)}
        <div {@attach rowIn} class="mt-8 border-t border-gray-800 pt-8">
          <div class="flex items-center gap-6 mb-6 min-w-0">
            <h2 class="text-3xl font-bold text-white shrink-0">
              {#if fullItem.Type === 'Series' || fullItem.Type === 'Season'}{i18n.t.episodes}
              {:else}{i18n.t.moreFromSeason} {fullItem.SeasonName || ''}
              {/if}
            </h2>
            {#if fullItem.Type === 'Series' && chipSeasons.length > 1}
              <!-- as wide as the row below (flex-1): ▲ from any episode reaches the chips — spatialnav takes only a group
                   that overlaps the card sideways, and chips as narrow as two left ▲ from the third card to Play -->
              <div data-focus-group="details-seasons" class="flex-1 min-w-0">
                <SeasonChips seasons={chipSeasons} current={seasonId} onPick={pickSeason} markCurrent
                  onmenu={(id) => onContextMenu?.(seasons.find(x => x.Id === id))} chipClass="scroll-mb-[22rem]" />
              </div>
            {/if}
          </div>
          <div bind:this={rowEl} data-focus-group="details-episodes" data-focus-grid="row" data-enter-first-fresh
            class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-8 -mx-4 px-4">
            {#each rowSteps.slice([{ items: relatedItems }])[0]?.items ?? [] as ep (ep.Id)}
              <EpisodeCard item={ep} onclick={() => navigateTo(ep.Id, ep)} spoiler={isSpoiler(ep, spoilerProtection)}
                onmenu={() => onContextMenu?.(ep)} enter={ep.Id === (fullItem.Type === 'Episode' ? fullItem.Id : nextToPlay?.Id)}
                onfocus={() => { if (ep.Type === 'Episode') focusedEpisode = ep; }}
                label={ep.Id === nextToPlay?.Id && ep.Type === 'Episode' ? i18n.t.nextUp : ''} />
            {/each}
          </div>
          <!-- The row showed a number and a title only. Underneath now: the episode under the focus —
               or, until the row is entered, the next one — with its length and description. Fixed
               height, so the page below does not jump while moving along the row. The description
               stays hidden for an episode the spoiler protection blurs. -->
          {#if relatedItems[0]?.Type === 'Episode'}
            {const shown = $derived(focusedEpisode || relatedItems.find(e => e.Id === nextToPlay?.Id) || null)}
            <div class="-mt-2 min-h-[7.5rem] max-w-5xl">
              {#if shown}
                <p class="text-xl font-bold text-white">
                  {epTitle(shown)}{#if itemLength(shown)}<span class="text-gray-400 font-medium">{' · '}{itemLength(shown)}</span>{/if}
                </p>
                {#if shown.Overview && !isSpoiler(shown, spoilerProtection)}
                  <p class="text-lg text-gray-300 mt-2 line-clamp-3 leading-relaxed">{shown.Overview}</p>
                {/if}
              {/if}
            </div>
          {/if}
        </div>
      {/if}

      {#if !rowDue}
      <!-- EXTRAS (special features) — play directly, extras have no own detail page -->
      {#if extras.length > 0}
        <div {@attach rowIn} class="mt-8 border-t border-gray-800 pt-8" data-focus-group="details-extras">
          <h2 class="text-3xl font-bold text-white mb-6">{i18n.t.extras}</h2>
          <div data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-8 -mx-4 px-4">
            {#each extras as ex (ex.Id)}
              <button data-item-id={ex.Id} onclick={() => onPlayVideo?.({ item: ex, audioIndex: -1, subtitleIndex: -1 })}
                class="shrink-0 w-80 scroll-m-4 group isolate flex flex-col focus:outline-none text-left">
                <div class="aspect-video w-full bg-gray-800 rounded-xl overflow-hidden border-4 border-transparent group-focus:border-white shadow-xl scale-100 group-focus:scale-105 group-focus:focus-glow transition-transform duration-200">
                  {#if getItemImageUrl(ex, 'landscape')}
                    <img src={getItemImageUrl(ex, 'landscape')} {@attach blurUp(itemBlurHash(ex))} alt={ex.Name} class="w-full h-full object-cover" loading="lazy" />
                  {:else}
                    <div class="w-full h-full flex items-center justify-center text-gray-600">
                      <svg class="w-12 h-12" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                    </div>
                  {/if}
                </div>
                <span class="mt-3 text-sm font-bold text-gray-300 group-focus:text-white truncate w-full">{ex.Name}</span>
                {#if runtimeLabel(ex.RunTimeTicks)}<span class="text-xs text-gray-400">{runtimeLabel(ex.RunTimeTicks)}</span>{/if}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- CAST (tappable → the person's filmography) — belongs to the title, so above Similar -->
      {#if castMembers.length > 0}
        <div {@attach castIn} class="mt-8 border-t border-gray-800 pt-8" data-focus-group="details-cast">
          <!-- With a director in it the row is Jellyfin's "Cast & Crew" (§237) — over one director alone "Cast" read wrong -->
          <h2 class="text-3xl font-bold text-white mb-6">{castMembers[0].Type === 'Director' ? i18n.t.castCrew : i18n.t.cast}</h2>
          <div data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-8 -mx-4 px-4">
            {#each castMembers as person (person.Id)}
              <PersonCard {person} onclick={() => onOpenPerson?.(person)} caption={person.Role} class="shrink-0 w-36 scroll-m-4" />
            {/each}
          </div>
        </div>
      {/if}

      <!-- INCLUDED IN — the collections holding this title; a card opens the collection view -->
      {#if collections.length > 0}
        <div {@attach rowIn} class="mt-8 border-t border-gray-800 pt-8" data-focus-group="details-collections">
          <h2 class="text-3xl font-bold text-white mb-6">{i18n.t.includedIn}</h2>
          <div bind:this={collectionsEl} data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-8 -mx-4 px-4">
            {#each collections as col (col.Id)}
              <button onclick={() => onOpenCollection?.(col)} data-item-id={col.Id} class="shrink-0 w-48 scroll-m-4 group isolate flex flex-col focus:outline-none text-left">
                <div class="aspect-[2/3] w-full bg-gray-800 rounded-xl overflow-hidden border-4 border-transparent group-focus:border-white shadow-xl scale-100 group-focus:scale-105 group-focus:focus-glow transition-transform duration-200">
                  {#if getItemImageUrl(col, 'portrait')}
                    <img src={getItemImageUrl(col, 'portrait')} {@attach blurUp(itemBlurHash(col))} alt={col.Name} class="w-full h-full object-cover" loading="lazy" />
                  {/if}
                </div>
                <span class="mt-3 text-sm font-bold text-gray-300 group-focus:text-white truncate w-full">{col.Name}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- SIMILAR -->
      {#if similarItems.length > 0}
        <div {@attach rowIn} class="mt-8 border-t border-gray-800 pt-8" data-focus-group="details-similar">
          <h2 class="text-3xl font-bold text-white mb-6">{i18n.t.similar}</h2>
          <div data-focus-grid="row" class="flex gap-6 overflow-x-auto hide-scrollbar pt-4 -mt-4 pb-8 -mx-4 px-4">
            {#each similarItems as si (si.Id)}
              <button onclick={() => navigateTo(si.Id, si)} data-item-id={si.Id} data-type={si.Type}
                {@attach longPress()} onlongpress={() => onContextMenu?.(si)} class="shrink-0 w-48 scroll-m-4 group isolate flex flex-col focus:outline-none text-left">
                <div class="aspect-[2/3] w-full bg-gray-800 rounded-xl overflow-hidden border-4 border-transparent group-focus:border-white shadow-xl scale-100 group-focus:scale-105 group-focus:focus-glow transition-transform duration-200 relative">
                  <CardStatus item={si} />
                  {#if getItemImageUrl(si, 'portrait')}
                    <img src={getItemImageUrl(si, 'portrait')} {@attach blurUp(itemBlurHash(si))} alt={si.Name} class="w-full h-full object-cover" loading="lazy" />
                  {/if}
                </div>
                <span class="mt-3 text-sm font-bold text-gray-300 group-focus:text-white truncate w-full">{si.Name}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      {/if}
      </div>
      <!-- ════ /CONTENT ════ -->
    </div>
  {/if}
</div>

<!-- TRAILER MODAL — YouTube embed or direct video -->
{#if trailerEmbedUrl}
  <div
    data-focus-trap
    role="dialog"
    tabindex="-1"
    class="fixed inset-0 bg-black z-[200] flex items-center justify-center"
    onkeydown={(e) => { if (isBackKey(e)) { e.stopPropagation(); closeTrailer(); } }}
  >
    <!-- Close button (top right, above the video) -->
    <button
      onclick={closeTrailer}
      {@attach focusOnMount()}
      aria-label={i18n.t.close}
      class="absolute top-6 right-8 z-10 text-white/80 hover:text-white focus:text-white
             bg-black/50 rounded-full p-3 focus:outline-none focus:ring-4 focus:ring-white"
    >
      <svg class="w-9 h-9" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
      </svg>
    </button>

    <!-- Fullscreen: the video fills the screen -->
    {#if trailerEmbedUrl.startsWith('https://www.youtube-nocookie.com/embed/')}
      <iframe
        src={trailerEmbedUrl}
        class="w-full h-full"
        allow="autoplay; fullscreen"
        allowfullscreen
        title={i18n.t.trailer}
      ></iframe>
    {:else if trailerFailed}
      <PageNote text={i18n.t.actionFailed} />
    {:else}
      <!-- Plays at once with its sound: this window opens only on the Trailer button, so starting is what was asked for. -->
      <!-- svelte-ignore a11y_media_has_caption, a11y_autoplay -->
      <video
        src={trailerEmbedUrl}
        class="w-full h-full object-contain"
        autoplay
        controls
        onplay={() => trailerPlaying = true}
        onpause={() => trailerPlaying = false}
        onerror={() => { trailerFailed = true; trailerPlaying = false; }}
      ></video>
    {/if}
  </div>
{/if}

<!-- MEDIA INFO (codec, bitrate, languages, …) — only to read: the panel holds focus, ▲▼ scroll it, ◄► jump between its
     groups, Back or a click beside it closes (§220). How it plays, the file, then the tracks by kind — each group a card. -->
{#snippet miHeading(g)}
  <h3 class="{DIALOG.heading} flex items-center gap-2.5 mb-2">
    <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d={MI_ICONS[g.key]}/></svg>
    {g.label}{#if g.count}<span class="ml-1 text-gray-400 tabular-nums">{g.count}</span>{/if}
  </h3>
{/snippet}
{#if showMediaInfo && fullItem?.MediaSources?.length}
  <Dialog z="z-[200]" onBack={() => showMediaInfo = false} onBackdrop={() => showMediaInfo = false} onkeydown={mediaInfoKey}>
    <div bind:this={mediaInfoScroll} tabindex="-1" {@attach focusOnMount()} onscroll={miScrolled}
      class="{DIALOG.panel} {DIALOG.still} w-full max-w-3xl max-h-[85vh] overflow-y-auto hide-scrollbar">
      <!-- The title and the groups' bar stay; the bar marks the group in view. Its entries are for the pointer (no
           focus — the panel keeps it, ◄► do the same on the remote). -->
      <div bind:this={miHead} class="px-8 pt-8 sticky top-0 bg-gray-800 z-10">
        <h2 class={DIALOG.title}>{i18n.t.mediaInfo}</h2>
        <div class="flex flex-wrap gap-x-7 mt-4 border-b border-gray-700">
          {#each miGroups as g, i (g.key)}
            <button tabindex="-1" onmousedown={(e) => e.preventDefault()} onclick={() => miGo(i)}
              class="-mb-px pb-3 text-lg font-bold border-b-[3px] focus:outline-none {i === miCurrent ? 'text-white border-blue-500' : 'text-gray-400 border-transparent hover:text-white'}">
              {g.label}{#if g.count}<span class="ml-2 font-semibold tabular-nums {i === miCurrent ? 'text-gray-300' : 'text-gray-400'}">{g.count}</span>{/if}
            </button>
          {/each}
        </div>
      </div>
      <!-- Shows the currently CHOSEN version (not stubbornly the first) — follows the resolution selection -->
      {#each (selectedSource ? [selectedSource] : []) as src (src.Id)}
        {const group = $derived((key) => miGroups.find(g => g.key === key))}
        <div class="px-8 pt-6 pb-8 flex flex-col gap-4">
          <!-- How the current choice plays — the Player's names and colours; why, and what it does to picture and sound -->
          <section data-mi="play" class="bg-gray-900/50 rounded-xl px-6 py-5">
            {@render miHeading(group('play'))}
            {#if !playPlan}
              <div class="text-xl text-gray-400 font-bold">…</div>
            {:else if playPlan.error}
              <div class="text-lg text-gray-300">{i18n.t[playPlan.error]}</div>
            {:else}
              <div lang="en" class="text-xl font-bold {PLAY_METHODS[playPlan.method].color}">{PLAY_METHODS[playPlan.method].label}</div>
              {#each playPlan.notes as note (note)}<div class="text-lg text-gray-300">{i18n.t[note].replace('{sound}', playPlan.sound)}</div>{/each}
            {/if}
          </section>

          <!-- The file: container / size / total bitrate, and which file this version is (several versions, or a title
               found twice) — the name, not the server's folders -->
          {#if group('file')}
            <section data-mi="file" class="bg-gray-900/50 rounded-xl px-6 py-5">
              {@render miHeading(group('file'))}
              <div class="grid grid-cols-3 gap-x-6 gap-y-4">
                {#if src.Container}
                  <div lang="en"><div class="text-base text-gray-400">Container</div><div class="text-lg text-white font-semibold uppercase">{src.Container}</div></div>
                {/if}
                {#if sizeLabel(src.Size)}
                  <div><div class="text-base text-gray-400">{i18n.t.miSize}</div><div class="text-lg text-white font-semibold">{sizeLabel(src.Size)}</div></div>
                {/if}
                {#if bitrateLabel(src.Bitrate)}
                  <div><div class="text-base text-gray-400">{i18n.t.miBitrate}</div><div class="text-lg text-white font-semibold">{bitrateLabel(src.Bitrate)}</div></div>
                {/if}
                <!-- the card's heading already says "File": the name stands on its own -->
                {#if fileName(src.Path)}
                  <div class="col-span-3 text-lg text-white font-semibold break-all">{fileName(src.Path)}</div>
                {/if}
              </div>
            </section>
          {/if}

          <!-- The tracks by kind, in the file's order — named as everywhere else (§148): a video track like its version
               (sourceLabels), audio and subtitles by trackLabels (language in the app's language, flags, format), never
               the server's DisplayTitle. Cover pictures, fonts and data streams are left out. -->
          {#each ['Video', 'Audio', 'Subtitle'] as type (type)}
            {const streams = $derived((src.MediaStreams || []).filter(s => s.Type === type))}
            {#if streams.length && group(type)}
              <section data-mi={type} class="bg-gray-900/50 rounded-xl px-6 pt-5 pb-2">
                {@render miHeading(group(type))}
                <div class="flex flex-col divide-y divide-gray-700/60">
                  {#each streams as s (s.Index)}
                    {const name = $derived(s.Type === 'Video' ? { main: [resLabel(s), rangeLabel(s), videoCodecLabel(s)].filter(Boolean).join(' '), tech: '' } : trackNames.get(s.Index))}
                    <div class="py-3">
                      <div class="flex items-baseline gap-3">
                        <span class="text-xl text-white font-semibold truncate">{name?.main || s.Codec?.toUpperCase() || '—'}</span>
                        {#if name?.tech}<span class="text-lg text-gray-400 shrink-0">{name.tech}</span>{/if}
                      </div>
                      {#if s.Type === 'Video'}
                        <div class="grid grid-cols-2 gap-x-6 gap-y-1 mt-1 text-base text-gray-300">
                          {#if s.Codec}<div><span class="text-gray-400">Codec:&nbsp;</span>{[videoCodecLabel(s), s.Profile].filter(Boolean).join(' ')}</div>{/if}
                          {#if s.Width}<div><span class="text-gray-400">{i18n.t.miResolution}:&nbsp;</span>{s.Width}×{s.Height}{s.IsInterlaced ? ` · ${i18n.t.miInterlaced}` : ''}</div>{/if}
                          {#if rangeDetail(s)}<div><span class="text-gray-400">{i18n.t.miRange}:&nbsp;</span>{rangeDetail(s)}</div>{/if}
                          {#if s.BitDepth}<div><span class="text-gray-400">{i18n.t.miBitDepth}:&nbsp;</span>{s.BitDepth} bit</div>{/if}
                          {#if frameRateLabel(s)}<div><span class="text-gray-400">{i18n.t.miFramerate}:&nbsp;</span>{frameRateLabel(s)}</div>{/if}
                          {#if bitrateLabel(s.BitRate)}<div><span class="text-gray-400">{i18n.t.miBitrate}:&nbsp;</span>{bitrateLabel(s.BitRate)}</div>{/if}
                        </div>
                      {:else if s.Type === 'Audio' && (s.SampleRate || s.BitDepth || s.BitRate)}
                        <div class="grid grid-cols-2 gap-x-6 gap-y-1 mt-1 text-base text-gray-300">
                          {#if s.SampleRate}<div><span class="text-gray-400">{i18n.t.miSampleRate}:&nbsp;</span>{kHz(s.SampleRate)}</div>{/if}
                          {#if s.BitDepth}<div><span class="text-gray-400">{i18n.t.miBitDepth}:&nbsp;</span>{s.BitDepth} bit</div>{/if}
                          {#if bitrateLabel(s.BitRate)}<div><span class="text-gray-400">{i18n.t.miBitrate}:&nbsp;</span>{bitrateLabel(s.BitRate)}</div>{/if}
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              </section>
            {/if}
          {/each}
        </div>
      {/each}
    </div>
  </Dialog>
{/if}

<!-- THE WHOLE PLOT — opened from the clamped text in the hero (overviewClamped); ▲▼ scroll a long one -->
{#if showOverview && fullItem?.Overview}
  <TextDialog title={fullItem.Name} text={fullItem.Overview} onClose={() => showOverview = false} />
{/if}

<!-- Share: QR code with a title link (IMDb/TMDb) to scan -->
{#if showShare}
  <ShareDialog target={shareTarget} hint={i18n.t.shareHint} onClose={() => showShare = false}>
    <!-- A season or an episode alone read "Season 2" / "Episode 1": the series first, then which part
         of it, in the episode row's own form ("S2:E1 · title"). -->
    {#if fullItem?.SeriesName && (fullItem.Type === 'Season' || fullItem.Type === 'Episode')}
      <div class="text-center break-words">
        <p class="text-white font-bold">{fullItem.SeriesName}</p>
        <p class="text-gray-300 font-semibold mt-1">{fullItem.Type === 'Episode' ? epTitle(fullItem) : fullItem.Name}</p>
      </div>
    {:else}
      <p class="text-white font-bold text-center break-words">{fullItem?.Name}</p>
    {/if}
  </ShareDialog>
{/if}

{#if subtitleSearchOpen && fullItem}
  <SubtitleSearch item={fullItem} initialLang={subtitleSearchLang} onClose={closeSubtitleSearch} onDownloaded={awaitNewSubtitle} />
{/if}

<!-- Add to collection / playlist (shared component) -->
<AddToPicker mode={pickerMode} item={fullItem} {selectedUser}
  onCreated={onLibChanged} onClose={() => pickerMode = null} />

<style>
  /* Deliberately NO scroll-snap on the rows: on D-pad devices only the focus scrolls
     (scrollIntoView) — proximity snapping pulled its position back phase-dependently
     and cut off the scaled border of the edge card (webOS/B4). */
</style>
