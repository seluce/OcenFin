// ============================================================
// PlaybackInfo / transcoding
// Based on the device profile, the server decides whether a title can be
// played directly (Direct Play / Direct Stream) or has to be transcoded
// (e.g. 10-bit H.264 "Hi10P", or a subtitle that has to be burned into the picture
// — which ones those are is computed below from the prefs and server capabilities).
// ============================================================

import { sending, titleChanged, noteMarks } from './marks.js';
import { session } from './session.svelte.js';
import { dlog, authHeaders, GRAPHIC_SUB_CODECS, CLIENT_SUB_CODECS, tvDecodes, soundForced, clockMark, ageOf } from './utils.js';

// ---- When OcenFin itself asks for a transcode ------------------------------------------------
// ONE rule for the Player's start and Details' media info (which shows the outcome before Play). The server
// still has the last word — its answer names further reasons (TranscodeReasons) — but these are OCENFIN's.
export const DIRECT_MAX_BITRATE    = 120000000;   // 120 Mbit/s (local network) — limit for Direct Play
// When transcoding (e.g. burning forced ASS subtitles into the picture) the source bitrate is often too high
// (HEVC remuxes ~100+ Mbit/s) → a real-time transcode stutters (fragLoadTimeOut/bufferStalled). So the
// transcode target is capped; Direct Play stays unlimited (the B4 decodes natively).
export const TRANSCODE_MAX_BITRATE = 20000000;    // 20 Mbit/s — high 1080p quality, transcodes well

// The file's default audio track: IsDefault, else the first; -1 when there is none.
export function defaultAudioIndex(streams) {
  const audio = (streams || []).filter(s => s.Type === 'Audio');
  return (audio.find(s => s.IsDefault) || audio[0])?.Index ?? -1;
}
// PGS/VobSub are drawn by libbitsub when the profile wants that and burn-in is off.
export const drawsGraphicSubs = (prefs) => !!(prefs?.pgsRendering && !prefs?.burnSubtitles);
// Is this subtitle track burned into the picture? Text tracks only with burn-in on; bitmap ones
// whenever libbitsub does not draw them (switched off, or a codec it cannot draw — DVB).
export function subtitleBurns(stream, prefs) {
  if (prefs?.burnSubtitles) return true;
  const codec = (stream?.Codec || '').toLowerCase();
  return GRAPHIC_SUB_CODECS.includes(codec) && !(drawsGraphicSubs(prefs) && CLIENT_SUB_CODECS.includes(codec));
}
// ---- Another audio track, switched by the TV itself (§191) ----
// webOS plays the file's other audio tracks through the element's own list (HTMLMediaElement.audioTracks), as
// Jellyfin's web client does there — tried on the B4 (2026-12-01): Direct Play stays, a seek keeps the track, the sound
// drops out for up to a second at the switch. Desktop Chromium has the list only behind a flag (AudioVideoTracks),
// Firefox not at all: there another track stays a transcode, as before.
export const tvSwitchesAudio = typeof HTMLMediaElement !== 'undefined' && 'audioTracks' in HTMLMediaElement.prototype;
// The audio codecs the profile plays directly in this container — the DirectPlayProfiles below, matched as the server
// matches them (any of the source's names). Container unknown: Matroska's list, which is MP4's too.
function directAudioCodecs(container) {
  const names = String(container || 'mkv').toLowerCase().split(',');
  const video = buildDeviceProfile().DirectPlayProfiles.filter(p => p.Type === 'Video');
  const hit = video.find(p => p.Container.split(',').some(c => names.includes(c))) || video.find(p => p.Container === 'mkv');
  return hit.AudioCodec.split(',');
}
// The source's audio streams inside the file, and those of them in a codec the profile plays in its container. The
// TV's audioTracks list holds one of the two, in the file's order (Jellyfin's web client maps by the second) — the
// Player takes whichever has the list's length.
export function fileAudioStreams(ms) {
  const all = (ms?.MediaStreams || []).filter(s => s.Type === 'Audio' && !s.IsExternal);
  const codecs = directAudioCodecs(ms?.Container);
  return { all, playable: all.filter(s => codecs.includes(String(s.Codec || '').toLowerCase())) };
}
// Does this audio track turn Direct Play off? The file's default never does. Another one does — the server then
// outputs the chosen track — unless the TV switches to it itself: a track inside the file (an external audio file is
// not in it), in a codec the profile plays in this container. `tv` false = the TV cannot (the Player's own fallback).
export function audioTranscodes(streams, index, container, tv = tvSwitchesAudio) {
  const def = defaultAudioIndex(streams);
  if (index === -1 || def === -1 || index === def) return false;
  if (!tv) return true;
  const s = (streams || []).find(x => x.Index === index && x.Type === 'Audio');
  return !s || !!s.IsExternal || !directAudioCodecs(container).includes(String(s.Codec || '').toLowerCase());
}
// Does the server convert this track's sound whoever picked it — a codec the profile does not play in this container? For
// Details' marks, the file's default included: audioTranscodes() leaves that one to the server (§260). -1 = the default.
export function soundConverts(streams, index, container) {
  const at = index === -1 ? defaultAudioIndex(streams) : index;
  const codec = (streams || []).find(s => s.Index === at && s.Type === 'Audio')?.Codec;
  return !!codec && !directAudioCodecs(container).includes(codec.toLowerCase());
}

// What to ask the server for. A track other than the file's default turns audio copy off, so a transcode outputs the
// CHOSEN track instead of copying the default one — and Direct Play with it, unless the TV switches to that track
// itself (`tvAudio`, above). A burned-in subtitle turns Direct Play off. Audio counts as chosen only when the default is
// KNOWN (no streams → Direct Play). `container` = the source's, for the codec check; `tv` as in audioTranscodes().
// `copyPicture` false = the set could not decode the file's picture: the server makes it anew (the Player's fallback, §260).
export function playbackPlan(streams, audioIndex, subtitleIndex, prefs, forceTranscode = false, { container, tv = tvSwitchesAudio, copyPicture = true } = {}) {
  const defAudio = defaultAudioIndex(streams);
  const otherAudio = audioIndex !== -1 && defAudio !== -1 && audioIndex !== defAudio;
  const explicitAudio = otherAudio && audioTranscodes(streams, audioIndex, container, tv);
  const sub = subtitleIndex !== -1 ? (streams || []).find(s => s.Index === subtitleIndex && s.Type === 'Subtitle') : null;
  const subBurns = subtitleIndex !== -1 && subtitleBurns(sub, prefs);
  const direct = !explicitAudio && !subBurns && !forceTranscode;
  // The cap above is for an ENCODE. On the TV a transcode for the sound alone copies an H.264/HEVC picture (§232) —
  // there the cap would force the encode it exists to tame (a 4K film with another DTS track on a set without DTS).
  // A PC keeps the cap, as before.
  const video = (streams || []).find(s => s.Type === 'Video');
  const copiesPicture = copyPicture && !subBurns && onWebOS() && !!video
    && buildDeviceProfile().TranscodingProfiles[0].VideoCodec.split(',').includes(String(video.Codec || '').toLowerCase());
  return {
    explicitAudio, tvAudio: otherAudio && !explicitAudio, subBurns,
    enableDirectPlay: direct, enableDirectStream: direct, allowAudioStreamCopy: !otherAudio, allowVideoStreamCopy: copyPicture,
    maxBitrate: direct || copiesPicture ? DIRECT_MAX_BITRATE : TRANSCODE_MAX_BITRATE,
    burnSubtitles: prefs?.burnSubtitles, clientGraphicSubs: drawsGraphicSubs(prefs),
  };
}
// How the server's answer plays, and how the app names it (the Player's info overlay, Details' media info).
export const playMethodOf = (ms) => ms?.TranscodingUrl ? 'Transcode'
  : (ms?.SupportsDirectStream && !ms.SupportsDirectPlay ? 'DirectStream' : 'DirectPlay');
export const PLAY_METHODS = {
  DirectPlay:   { label: 'Direct Play',   color: 'text-green-400' },
  DirectStream: { label: 'Direct Stream', color: 'text-sky-400' },
  Transcode:    { label: 'Transcode',     color: 'text-amber-400' },
};
// What a transcode sends instead of the file's picture and sound — read from the server's answer, never assumed (the
// target differs between TV and PC, §192): the reasons, and the TranscodingUrl's codecs and channel limit, whose FIRST
// codec is the server's target. A track the URL names alone (or within the list, copy allowed, within the limit) is
// passed on: null. `video`/`audio` = the source's streams, `plan` = playbackPlan()'s answer (copy, burn-in).
// Details' media info and the Player's info overlay.
export function transcodeTargets(ms, video, audio, plan = {}) {
  const raw = ms?.TranscodeReasons;
  const reasons = (Array.isArray(raw) ? raw : String(raw || '').split(',')).map(r => r.trim()).filter(Boolean);
  if (playMethodOf(ms) !== 'Transcode') return { reasons, video: null, audio: null };
  const q = new URLSearchParams((ms.TranscodingUrl || '').split('?')[1] || '');
  const param = (k) => { for (const [n, v] of q) if (n.toLowerCase() === k) return v.toLowerCase(); return ''; };
  const vc = param('videocodec'), ac = param('audiocodec');
  const maxCh = Number(param('transcodingmaxaudiochannels') || param('maxaudiochannels')) || 0;
  const videoNew = !!plan.subBurns || plan.allowVideoStreamCopy === false || reasons.some(r => /^(Video|RefFrames|Anamorphic|Interlaced|UnknownVideo|ContainerBitrate)/.test(r))
    || (!!vc && !!video?.Codec && !vc.split(',').includes(video.Codec.toLowerCase()));
  const audioNew = !!audio && (plan.allowAudioStreamCopy === false || reasons.some(r => /^(Audio|UnknownAudio|SecondaryAudio)/.test(r))
    || (!!ac && !ac.split(',').includes((audio.Codec || '').toLowerCase())) || (maxCh > 0 && audio.Channels > maxCh));
  return {
    reasons,
    video: videoNew ? { Codec: vc.split(',')[0] || 'h264' } : null,
    audio: audioNew ? { Codec: ac.split(',')[0] || 'aac', Channels: Math.min(audio.Channels || 2, maxCh || 2) } : null,
  };
}
// Does the TV get an HDR picture (§189)? The source's video is HDR — HDR10, HDR10+, HLG, Dolby Vision — and is not
// re-encoded: an encode's target is H.264 (the profile below), which the server tone-maps to SDR. A transcode that only
// converts the sound copies the picture on the TV (§232) — `sent` is transcodeTargets()' answer, whose `video` says
// whether the picture is made anew; without it a transcode counts as re-encoded.
export function hdrPicture(ms, method = playMethodOf(ms), sent = null) {
  const v = ms?.MediaStreams?.find(s => s.Type === 'Video');
  const hdr = v?.VideoRange === 'HDR' || /^(HDR|HLG|DOVI)/.test(v?.VideoRangeType || '');
  return hdr && (method !== 'Transcode' || (!!sent && !sent.video));
}

// Is the app running on the TV (webOS)? The profile's TV-only additions and the transcode cap's exception ask it.
const onWebOS = () => (typeof window !== 'undefined' && !!window.webOSSystem)
  || (typeof navigator !== 'undefined' && /web0s|webos/i.test(navigator.userAgent || ''));

// Device profile for the LG B4 (webOS, Chromium-based <video> player).
// Deliberate choices:
//  • Direct Play broadly allowed: the B4 decodes HEVC, VP9, AV1, H.264 natively.
//  • Hi10P (10-bit H.264) is blocked via a CodecProfile → the server transcodes.
//    (Practically no hardware can decode 10-bit H.264, not even high-end TVs.)
//  • DTS / MP2 in Direct Play only on real webOS: a desktop browser would play the
//    video without sound, so there the server transcodes the audio (light, audio only). DTS only where the TV says
//    it decodes it (§232), or where the DTS switch says so; TrueHD only by its switch, ALAC nowhere: the B4 plays
//    both without sound (§233, §241).
//  • Transcode target: HLS (TS/H.264) — the B4 plays it with its own HLS player, a PC through hls.js. Sound: on the
//    TV Dolby Digital up to 5.1 (DD/DD+ copied), on a PC AAC stereo. On the TV an HEVC picture is copied when only
//    the sound needs converting.
//  • Subtitles: text tracks delivered externally (VTT overlay; ASS via libass/JASSUB), PGS/VobSub
//    rendered client-side via libbitsub where possible — burned in only when the prefs force it
//    (see textSub/graphicSub below).
export function buildDeviceProfile(maxBitrate = DIRECT_MAX_BITRATE, burnSubtitles = false, clientGraphicSubs = false) {
  // Text subtitles (SubRip/ASS): with burnSubtitles=true burn into the picture (with styling, but
  // transcode + hard switch), otherwise deliver externally as VTT → our own overlay renderer
  // (no styling, but Direct Play + soft switch).
  const textSub = burnSubtitles ? 'Encode' : 'External';
  // Graphic subtitles are rendered client-side via libbitsub (when enabled) → deliver as
  // External → no transcode, Direct Play stays. Otherwise burn in. PGS comes as .sup, VobSub/DVD as
  // the .mks the server extracts (Jellyfin 12, PR #16552) — served as a raw file since 12.2
  // (jellyfin#18168), which is why 12.2 is the minimum.
  const graphicSub = clientGraphicSubs ? 'External' : 'Encode';

  // Is the app running on the real TV (webOS)? There MP2 (European DVB/TS content) and — where the TV decodes it, below —
  // DTS go in Direct Play, so the server does NOT transcode them. In a desktop browser (dev) it stays with safely
  // decodable codecs (otherwise picture without sound).
  const isWebOS = onWebOS();
  // DTS only where the TV itself says it decodes it (§232, issue #46): LG left DTS out of its 2020–2022 sets and again
  // out of the 2025 ones — a G5 played such a track without sound. Measured: the G5 says no, the B4 (2024) yes. A set
  // that plays DTS but answers no gets the sound converted (it plays, the server works); claimed blindly, the failure
  // was silence. No TrueHD and no ALAC: the B4 plays both in Matroska without sound, over its speakers and over a
  // soundbar, TrueHD from a real Blu-ray track too (§233, a test file per format) — the server converts them.
  // A wrong "no" is not the end of it (§241, issue #49): Settings → Playback → Audio claims DTS without asking and TrueHD
  // at all, for a rooted set with a decoder the browser engine cannot see. Off = the rule above.
  const dts = soundForced('dts') || tvDecodes('dts');
  const tvAudio  = isWebOS ? `${dts ? ',dts' : ''}${soundForced('truehd') ? ',truehd' : ''},mp2` : '';
  const baseAudio = `aac,mp3,ac3,eac3,flac,opus,vorbis,pcm${tvAudio}`;
  const tsAudio   = `aac,mp3,ac3,eac3${tvAudio}`;

  return {
    MaxStreamingBitrate: maxBitrate,
    MaxStaticBitrate: maxBitrate,
    MusicStreamingTranscodingBitrate: 384000,

    DirectPlayProfiles: [
      // Video — the B4 decodes H.264, HEVC (incl. HDR10/HLG/HDR10+/Dolby Vision),
      // VP9 and AV1 in hardware. AC3/EAC3/FLAC/PCM everywhere; MP2 only on the TV, DTS and TrueHD as decided above.
      { Container: 'mp4,m4v,mov',     Type: 'Video', VideoCodec: 'h264,hevc,vp9,av1', AudioCodec: baseAudio },
      { Container: 'mkv',             Type: 'Video', VideoCodec: 'h264,hevc,vp9,av1', AudioCodec: baseAudio },
      { Container: 'ts,m2ts,mpegts',  Type: 'Video', VideoCodec: 'h264,hevc',        AudioCodec: tsAudio },
      { Container: 'webm',            Type: 'Video', VideoCodec: 'vp9,av1',          AudioCodec: 'opus,vorbis' },
      { Container: 'mp3', Type: 'Audio' },
      { Container: 'aac', Type: 'Audio' },
      { Container: 'flac', Type: 'Audio' },
      { Container: 'opus', Type: 'Audio' },
    ],

    TranscodingProfiles: [
      {
        // Fallback when Direct Play doesn't work. On a PC audio ONLY AAC stereo — Chromium/MSE (hls.js) often can't
        // decode AC3/EAC3 in HLS → this was the likely cause of failing / silent HEVC playback there. The TV plays a
        // transcode with its OWN HLS player (§191), and LG lists Dolby Digital (+) in .ts: there the server copies
        // DD/DD+ (Atmos in DD+ included) and turns everything else into Dolby Digital up to 5.1 — the first codec of
        // the list is its target, and Dolby Digital passes through any ARC soundbar (§192).
        // Picture: an encode is H.264 (the first codec is the target), but on the TV an HEVC source is COPIED when only
        // the sound needs converting (§232) — DTS on a set without DTS re-encoded the whole picture, 4K HDR tone-mapped
        // to SDR. Jellyfin's own app lists hevc for TS on webOS too. A PC keeps H.264, as before.
        Container: 'ts', Type: 'Video', VideoCodec: isWebOS ? 'h264,hevc' : 'h264', AudioCodec: isWebOS ? 'ac3,eac3,aac' : 'aac',
        Protocol: 'hls', Context: 'Streaming',
        MaxAudioChannels: isWebOS ? '6' : '2', MinSegments: 1,   // a number in the schema (MaxAudioChannels is a string there)
      },
      { Container: 'aac', Type: 'Audio', AudioCodec: 'aac', Protocol: 'http', Context: 'Streaming', MaxAudioChannels: '2' },
    ],

    CodecProfiles: [
      {
        Type: 'Video', Codec: 'h264',
        Conditions: [
          // Block Hi10P (10-bit H.264) → forces transcode
          { Condition: 'NotEquals',      Property: 'VideoProfile',        Value: 'high 10', IsRequired: false },
          { Condition: 'LessThanEqual',  Property: 'VideoLevel',          Value: '52',      IsRequired: false },
          { Condition: 'EqualsAny',      Property: 'VideoRangeType',      Value: 'SDR|HDR10|HLG', IsRequired: false },
        ],
      },
      {
        // That transcode in 8 bit: the server reads no target out of a NotEquals, took the source's own 10 bit as asked
        // for and copied the picture (§260). For Hi10P only — nothing else leaves Direct Play by it.
        Type: 'Video', Codec: 'h264',
        ApplyConditions: [{ Condition: 'Equals', Property: 'VideoProfile', Value: 'high 10', IsRequired: true }],
        Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false }],
      },
    ],

    SubtitleProfiles: [
      { Format: 'vtt',      Method: textSub },
      { Format: 'webvtt',   Method: textSub },
      { Format: 'srt',      Method: textSub },
      { Format: 'subrip',   Method: textSub },
      { Format: 'mov_text', Method: textSub },
      { Format: 'ass',      Method: textSub },   // styled: External → overlay without styling, Encode → burned in with styling
      { Format: 'ssa',      Method: textSub },
      { Format: 'pgssub',   Method: graphicSub }, // Blu-ray graphic subtitles → libbitsub renders client-side (External) or burn in
      // DVD/VobSub → the same, delivered as .mks. `Container: 'mks'` is the server's contract for it
      // (StreamBuilder.IsVobSubMksDeliveryProfile, as in jellyfin-web): only an embedded track or an
      // .mks file goes External; an .idx/.sub pair, which the server cannot hand over raw, is burned in
      // instead of arriving as a request that fails.
      { Format: 'dvdsub',   Method: graphicSub, Container: 'mks' },
      { Format: 'vobsub',   Method: graphicSub, Container: 'mks' },
      { Format: 'pgs',      Method: graphicSub },
    ],
  };
}

// Calls /Items/{id}/PlaybackInfo and returns the server's decision (DirectPlay, or a ready
// TranscodingUrl). AutoOpenLiveStream only matters for live sources, which the app does not play.
export async function getPlaybackInfo({
  serverUrl, userId, token, itemId,
  audioStreamIndex = null, subtitleStreamIndex = null,
  maxBitrate = DIRECT_MAX_BITRATE, startTicks = 0,
  enableDirectPlay = true, enableDirectStream = true, allowAudioStreamCopy = true, allowVideoStreamCopy = true,
  burnSubtitles = false, mediaSourceId = null, clientGraphicSubs = false,
}) {
  // The same values go in the query string AND the body. Jellyfin 12 marks every one of these query
  // parameters deprecated and takes the body's value wherever the query leaves one out (the
  // controller does `param ??= dto.X`), so the body alone would do today. The query stays because a
  // server once ignored the body's AudioStreamIndex — the chosen audio track played as the default
  // one. Drop it when a server release removes the deprecated parameters, and check with
  // urlAudioStreamIndex in the log below that an audio switch still arrives (CODE-HEALTH §39).
  // Written once, sent twice (§243 — it was two lists kept in step by hand).
  const fields = {
    UserId: userId,
    StartTimeTicks: startTicks,
    MaxStreamingBitrate: maxBitrate,
    EnableDirectPlay: enableDirectPlay,
    EnableDirectStream: enableDirectStream,
    EnableTranscoding: true,
    AllowVideoStreamCopy: allowVideoStreamCopy,
    AllowAudioStreamCopy: allowAudioStreamCopy,
    AutoOpenLiveStream: true,
  };
  if (audioStreamIndex !== null && audioStreamIndex !== -1)       fields.AudioStreamIndex = audioStreamIndex;
  // -1 (none) is said too: left out, the server goes by its own default subtitle, and one it can only burn in cost Direct
  // Play though nothing was to be shown (§260).
  if (subtitleStreamIndex !== null) fields.SubtitleStreamIndex = subtitleStreamIndex;
  if (mediaSourceId) fields.MediaSourceId = mediaSourceId;   // force the chosen version
  const qs = new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)]));
  // Body: DeviceProfile (required) + the same fields — the form Jellyfin 12 documents.
  const body = { ...fields, DeviceProfile: buildDeviceProfile(maxBitrate, burnSubtitles, clientGraphicSubs) };
  dlog('[OcenFin] PlaybackInfo request:', { audioStreamIndex, subtitleStreamIndex, enableDirectPlay, enableDirectStream, allowAudioStreamCopy });

  const res = await fetch(`${serverUrl}/Items/${itemId}/PlaybackInfo?${qs.toString()}`, {
    method: 'POST',
    headers: authHeaders(token),   // one auth scheme, one source (utils)
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    console.error(`[OcenFin] PlaybackInfo HTTP ${res.status}:`, txt.slice(0, 300));
    // A no is an answer too (§286): 403 = the profile is not let in just now (a child outside its hours), 404 = the title is
    // gone, or hidden from it, 401 = the sign-in is over. Without a code the Player fell back to the file's own address,
    // which the server hands out to anybody — and the film ran all the same.
    throw Object.assign(new Error(`PlaybackInfo HTTP ${res.status}`), { code: { 401: 'SignedOut', 403: 'AccountRefused', 404: 'NotFound' }[res.status] });
  }
  const data = await res.json();
  // The server can answer 200 and still refuse: NotAllowed (the profile may not play it),
  // NoCompatibleStream, RateLimitExceeded. Read as a normal answer this ended as a direct-play attempt
  // and a generic "playback failed". The Player names the reason instead.
  if (data.ErrorCode) {
    const err = new Error(`PlaybackInfo refused: ${data.ErrorCode}`);
    err.code = data.ErrorCode;
    throw err;
  }
  const ms = (mediaSourceId && data.MediaSources?.find(s => s.Id === mediaSourceId)) || data.MediaSources?.[0] || null;
  const vStream = ms?.MediaStreams?.find(s => s.Type === 'Video');
  const aStream = ms?.MediaStreams?.find(s => s.Type === 'Audio' && (audioStreamIndex == null || audioStreamIndex < 0 || s.Index === audioStreamIndex));
  // Which audio track did the SERVER actually choose (read from the transcoding URL)?
  const urlAudioIdx = ms?.TranscodingUrl?.match(/AudioStreamIndex=(-?\d+)/)?.[1] ?? null;
  const urlSubIdx   = ms?.TranscodingUrl?.match(/SubtitleStreamIndex=(-?\d+)/)?.[1] ?? null;
  // Detailed diagnostics — show EXACTLY why/how the server plays.
  dlog('[OcenFin] PlaybackInfo:', {
    method: playMethodOf(ms),
    transcoding: !!ms?.TranscodingUrl,
    subProtocol: ms?.TranscodingSubProtocol,
    container: ms?.Container,
    transcodeReasons: ms?.TranscodeReasons,        // e.g. ["VideoCodecNotSupported"] / ["SubtitleCodecNotSupported"]
    sourceVideo: vStream ? `${vStream.Codec} ${vStream.VideoRange || ''} ${vStream.Profile || ''} ${vStream.BitDepth || 8}bit`.trim() : null,
    sourceAudio: aStream ? `${aStream.Codec} ${aStream.Channels}ch` : null,
    urlAudioStreamIndex: urlAudioIdx,              // audio track actually chosen in the transcode
    urlSubtitleStreamIndex: urlSubIdx,
    audioStreams: (ms?.MediaStreams || []).filter(s => s.Type === 'Audio').map(s => `#${s.Index} ${s.Language || '?'} ${s.Codec}`),
    subtitleStreams: (ms?.MediaStreams || []).filter(s => s.Type === 'Subtitle').map(s => `#${s.Index} ${s.Language || '?'} ${s.Codec} (${s.DeliveryMethod || '-'})`),
  });
  // Logged flat (visible without expanding): which track the server REALLY takes + full URL.
  dlog(`[OcenFin] → server chose AudioStreamIndex=${urlAudioIdx} SubtitleStreamIndex=${urlSubIdx} | requested Audio=${audioStreamIndex}`);
  if (ms?.TranscodingUrl) dlog('[OcenFin] TranscodingUrl:', ms.TranscodingUrl);
  return { mediaSource: ms, playSessionId: data.PlaySessionId || null };
}

// The server's reason in words (a key of the locales), for the Player's error page and the title page's media info.
export const refusalText = (code) => ({ NotAllowed: 'playbackNotAllowed', NoCompatibleStream: 'playbackNoStream',
  RateLimitExceeded: 'playbackRateLimit', AccountRefused: 'errAccountRefused' })[code];

// What a start asks the server for — ONE spelling, `plan` = playbackPlan()'s: the Player's start and its next episode, the
// title page's media info and its Play (§259). An answer asked ahead is taken only where all of it is the same.
export const startParams = ({ userId, itemId, audio, subtitle, mediaSourceId = null, plan }) => ({
  serverUrl: session.serverUrl, token: session.token, userId, itemId, mediaSourceId,
  audioStreamIndex: audio, subtitleStreamIndex: subtitle, startTicks: 0,   // resume happens client-side (seekToResume)
  maxBitrate: plan.maxBitrate, burnSubtitles: plan.burnSubtitles, clientGraphicSubs: plan.clientGraphicSubs,
  enableDirectPlay: plan.enableDirectPlay, enableDirectStream: plan.enableDirectStream, allowAudioStreamCopy: plan.allowAudioStreamCopy,
  allowVideoStreamCopy: plan.allowVideoStreamCopy,
});

// ---- PlaybackInfo asked ahead: the next episode, a title page's Play ---------------------------
// Fetches the PlaybackInfo in advance and caches the promise, so the start saves the network round-trip. NO video
// pre-buffering (that would open a second session on transcode) — only metadata/stream URL. Applies only when the
// parameters match, otherwise a normal fetch (safe fallback).
const _pfCache = new Map();   // itemId → { ts, key, promise, life }
const _PF_TTL  = 25000;       // valid ~25 s (a transcode session also stays open that long) …
const _PF_FILE = 300000;      // … the file as it is: nothing on the server hangs on it, and a plot takes longer to read (§259)
const _PF_MAX  = 6;
const _pfFresh = (e, key = e?.key) => !!e && e.key === key && ageOf(e.ts) < e.life;

function _pfKey(p) {
  // Every parameter that changes the server's decision must be part of the key — a prefetch made
  // with the default flags must never satisfy a request that needs a transcode (explicit audio
  // track, burn-in, capped bitrate). Defaults mirror getPlaybackInfo's signature, since the
  // prefetch call site omits the flags.
  // userId too: a profile switch within the TTL must not hand one profile's PlaybackInfo (its play
  // session, its user data) to the next.
  return [p.itemId, p.userId || '', p.audioStreamIndex ?? -1, p.subtitleStreamIndex ?? -1, !!p.burnSubtitles,
          p.mediaSourceId || '', !!p.clientGraphicSubs,
          p.enableDirectPlay ?? true, p.enableDirectStream ?? true, p.allowAudioStreamCopy ?? true, p.allowVideoStreamCopy ?? true,
          p.maxBitrate ?? DIRECT_MAX_BITRATE, soundForced('dts'), soundForced('truehd')].join('|');   // the profile's sound (§241)
}

export function prefetchPlaybackInfo(params) {
  if (!params?.itemId) return;
  const key = _pfKey(params);
  const existing = _pfCache.get(params.itemId);
  if (_pfFresh(existing, key) && !existing.error) return;  // already freshly loaded (or on its way)
  // Entries only leave when a start takes them; a prefetch nobody used (the countdown cancelled, the
  // player left) stayed for good — days of a running TV. Expired ones go here.
  for (const [id, e] of _pfCache) if (!_pfFresh(e)) _pfCache.delete(id);
  if (_pfCache.size >= _PF_MAX) _pfCache.delete(_pfCache.keys().next().value);
  const entry = { ts: clockMark(), key, promise: null, error: null, life: _PF_TTL };   // a mark: the TV's clock may jump (§245)
  entry.promise = getPlaybackInfo(params).then((info) => {
    if (playMethodOf(info.mediaSource) !== 'Transcode') entry.life = _PF_FILE;
    return info;
  }).catch((e) => { entry.error = e; return null; });
  _pfCache.set(params.itemId, entry);
}

export async function getPlaybackInfoFast(params) {
  const entry = _pfCache.get(params.itemId);
  if (_pfFresh(entry, _pfKey(params))) {
    _pfCache.delete(params.itemId);
    const info = await entry.promise;
    if (info) { dlog('[OcenFin] PlaybackInfo taken from prefetch'); return info; }
    if (entry.error?.name === 'TimeoutError') throw entry.error;   // no answer in 30 s — asking again doubled the wait
  }
  return getPlaybackInfo(params);
}

// The answer a start with these parameters will get — asked through the prefetch cache, so a Play within the
// TTL takes it instead of asking again (Details' media info). Left in the cache; a refusal throws as in
// getPlaybackInfo(), with its code.
export async function peekPlaybackInfo(params) {
  prefetchPlaybackInfo(params);
  const entry = _pfCache.get(params.itemId);
  const info = await entry.promise;
  if (info) return info;
  throw entry.error || new Error('PlaybackInfo failed');
}

// Builds the final playback URL + metadata from the server's decision.
// Returns: { url, isHls, method, mediaSource }
export function resolveStream({ serverUrl, token, itemId, mediaSource, audioStreamIndex = -1, subtitleStreamIndex = -1 }) {
  // Transcoding: the server provides a (relative) TranscodingUrl, usually HLS.
  if (mediaSource?.TranscodingUrl) {
    let url = mediaSource.TranscodingUrl.startsWith('http')
      ? mediaSource.TranscodingUrl
      : `${serverUrl}${mediaSource.TranscodingUrl}`;

    // IMPORTANT: in the generated TranscodingUrl Jellyfin ignores our desired
    // indices and stubbornly inserts the profile's default language (e.g. Audio=1, Subtitle=3).
    // The actual transcoding, however, is only triggered on the master.m3u8 fetch based on the
    // URL query — so we overwrite the parameters here directly.
    const setParam = (u, key, val) =>
      u.includes(`${key}=`)
        ? u.replace(new RegExp(`${key}=-?\\d+`), `${key}=${val}`)
        : `${u}&${key}=${val}`;

    if (audioStreamIndex !== null && audioStreamIndex !== -1) {
      url = setParam(url, 'AudioStreamIndex', audioStreamIndex);
    }
    // Subtitles: force the desired track – or explicitly -1 to remove a subtitle
    // stubbornly burned in (forced) by the server.
    url = setParam(url, 'SubtitleStreamIndex', subtitleStreamIndex === null ? -1 : subtitleStreamIndex);

    const isHls = (mediaSource.TranscodingSubProtocol || '').toLowerCase() === 'hls' || url.includes('.m3u8');
    dlog('[OcenFin] TranscodingUrl patched →', { audioStreamIndex, subtitleStreamIndex });
    return { url, isHls, method: 'Transcode', mediaSource };
  }
  // Direct Play / Direct Stream: complete, byte-seekable file (container unchanged;
  // server-side audio track selection isn't possible here, so no index parameters — the TV switches it, §191).
  const msId = mediaSource?.Id || itemId;
  const url = `${serverUrl}/Videos/${itemId}/stream?static=true&mediaSourceId=${msId}&ApiKey=${token}`;
  return { url, isHls: false, method: playMethodOf(mediaSource), mediaSource };
}

// Returns the external VTT subtitle URL for a track (if DeliveryMethod = External).
export function externalSubtitleUrl({ serverUrl, itemId, mediaSourceId, stream, token }) {
  if (!stream) return null;
  // ALWAYS request WebVTT: our overlay renderer only parses VTT, and stream.DeliveryUrl
  // often points at the source format (.subrip/.srt). Jellyfin converts on-the-fly here.
  return `${serverUrl}/Videos/${itemId}/${mediaSourceId}/Subtitles/${stream.Index}/0/Stream.vtt?ApiKey=${token}`;
}

// Returns the original ASS/SSA URL for libass (client-side rendering with full styling).
// Deliberately ALWAYS Stream.ass: delivers the original format including styles instead of the VTT
// conversion, which discards positioning/typesetting (SSA is converted to ASS by the server).
export function assSubtitleUrl({ serverUrl, itemId, mediaSourceId, stream, token }) {
  if (!stream) return null;
  return `${serverUrl}/Videos/${itemId}/${mediaSourceId}/Subtitles/${stream.Index}/0/Stream.ass?ApiKey=${token}`;
}

// Returns the raw graphic-subtitle URL for libbitsub: the DeliveryUrl the server computes for an
// External subtitle (PGS=.sup, VobSub=.mks; Jellyfin 12 always sends one). Without it there is
// nothing to fetch — the generic Stream.sup endpoint it used to fall back to answered 400 — and the
// caller logs that and shows no subtitle.
export function graphicSubtitleUrl({ serverUrl, stream, token }) {
  const u = stream?.DeliveryUrl;
  if (!u) return null;
  if (/^https?:/i.test(u)) return u;
  return `${serverUrl}${u}${u.includes('ApiKey') ? '' : (u.includes('?') ? '&' : '?') + 'ApiKey=' + token}`;
}


// Build a flat playback queue from a list of items, expanding Series/Season into their episodes
// (air order; specials skipped for a whole series). Shared by the collection and playlist "Play all" and both shuffles.
// The series are asked QUEUE_ASKS at a time, the queue keeps the list's order (§176): one after another, a watchlist of
// fifteen series waited for fifteen round trips before the first title started. Not all at once: the fetch wrapper's
// 30 s run from the call (§157), and what the browser queues behind its six connections would spend them waiting.
// null when a series could not be listed — the caller says so. It used to be dropped from the queue without a word, and
// the rest played as if it were the whole list.
// A collection, playlist or folder among them is left out (§260): there is no file behind it to play.
const QUEUE_ASKS = 4;
export const isContainer = (it) => ['BoxSet', 'Playlist', 'Folder'].includes(it.Type);
export async function buildPlayQueue(items, { serverUrl, userId, headers }) {
  const list  = (items || []).filter(it => !isContainer(it));
  const parts = list.map(it => it.Type === 'Series' || it.Type === 'Season' ? null : [it]);
  const todo  = parts.flatMap((part, i) => part ? [] : [i]);
  let failed = false;
  async function ask() {
    while (todo.length && !failed) {
      const i = todo.shift(), it = list[i];
      // IsMissing=false: a placeholder for an episode the library does not have (a metadata plugin
      // or the profile's "display missing episodes" creates them) has no file to play. ImageTypeLimit=1: a whole
      // series, and each episode would carry every backdrop of the series (§160).
      const url = `${serverUrl}/Items?UserId=${userId}&ParentId=${it.Id}`
        + `&IncludeItemTypes=Episode${it.Type === 'Series' ? '&Recursive=true' : ''}`
        + `&SortBy=ParentIndexNumber,IndexNumber&IsMissing=false&ImageTypeLimit=1&EnableTotalRecordCount=false`;
      try {
        const res = await fetch(url, { headers });
        if (!res.ok) { console.warn('buildPlayQueue: HTTP', res.status, 'for', it.Id); failed = true; return; }
        let eps = ((await res.json()).Items || []).filter(e => e.Type === 'Episode');
        if (it.Type === 'Series') eps = eps.filter(e => e.ParentIndexNumber !== 0);
        parts[i] = eps;
      } catch (e) { console.error('buildPlayQueue:', e); failed = true; return; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(QUEUE_ASKS, todo.length) }, ask));
  return failed ? null : parts.flat();
}

// Where "play" starts on a series or a season when there is no Next Up to follow. Specials stay out,
// as in buildPlayQueue: sorted by number, season 0 comes FIRST, so a fully watched series with
// specials used to start at S00E01. A specials season opened on its own still plays its specials.
const regularFirst = (eps) => eps.find(e => e.ParentIndexNumber !== 0) || eps[0] || null;

// The first episode of a season — with unwatchedOnly the first one not yet watched. A season lists
// few episodes, so all of them come back and the special check runs here: specials shown inside a
// season carry season 0 and would otherwise sort ahead of its episode 1.
// null = none; a request that failed throws, here and below: playableFor() must not take it for "none" (§260).
export async function firstEpisodeInSeason(seasonId, { serverUrl, userId, headers, unwatchedOnly = false }) {
  const res = await fetch(`${serverUrl}/Items?UserId=${userId}&ParentId=${seasonId}&IncludeItemTypes=Episode`
    + `${unwatchedOnly ? '&Filters=IsUnplayed' : ''}&IsMissing=false&SortBy=ParentIndexNumber,IndexNumber&ImageTypeLimit=1&EnableTotalRecordCount=false`, { headers });
  if (!res.ok) throw new Error(`episodes: HTTP ${res.status}`);
  return regularFirst((await res.json()).Items || []);
}

// The first episode of a series: its first regular season, then that season's first episode. Two
// light requests instead of listing every episode of a long series only to skip the specials.
export async function firstEpisodeOfSeries(seriesId, { serverUrl, userId, headers }) {
  const res = await fetch(`${serverUrl}/Shows/${seriesId}/Seasons?UserId=${userId}&IsSpecialSeason=false&IsMissing=false&EnableImages=false`, { headers });
  if (!res.ok) throw new Error(`seasons: HTTP ${res.status}`);
  const seasons = ((await res.json()).Items || []).sort((a, b) => (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0));
  for (const season of seasons) {   // a season can be empty (everything in it missing) — take the next
    const ep = await firstEpisodeInSeason(season.Id, { serverUrl, userId, headers });
    if (ep) return ep;
  }
  return null;
}

// "Mark earlier episodes as watched" — for someone who starts a series in the middle or watched part
// of it elsewhere. Earlier = every regular episode before this one (or before this season), across
// seasons; specials (season 0) and placeholders for missing episodes stay out, as everywhere else.
// Offered only where something can come before: not on S1E1, season 1 or a special.
export function hasEarlierEpisodes(it) {
  if (!it?.SeriesId) return false;
  if (it.Type === 'Season') return it.IndexNumber > 1;
  if (it.Type === 'Episode') return it.ParentIndexNumber >= 1 && it.IndexNumber >= 1 && (it.ParentIndexNumber > 1 || it.IndexNumber > 1);
  return false;
}

// Marks them, returns the IDs the server took and how many there were to mark. Jellyfin has no bulk
// call, so one POST per episode, four at a time — and only for the ones not watched yet, so a title
// already watched keeps its date and count. A season POST would be fewer requests but may also mark
// the specials a profile shows inside that season. Throws when the episode list cannot be fetched.
export async function markEarlierPlayed(it, { serverUrl, userId, headers }) {
  const { token } = session;
  const S = it.Type === 'Season' ? it.IndexNumber : it.ParentIndexNumber;
  const E = it.Type === 'Season' ? 0 : it.IndexNumber;
  const res = await fetch(`${serverUrl}/Items?UserId=${userId}&ParentId=${it.SeriesId}&IncludeItemTypes=Episode&Recursive=true`
    + `&Filters=IsUnplayed&IsMissing=false&EnableImages=false&EnableTotalRecordCount=false`, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const todo = ((await res.json()).Items || []).filter(e => e.Type === 'Episode' && e.ParentIndexNumber >= 1
    && e.IndexNumber != null && (e.ParentIndexNumber < S || (e.ParentIndexNumber === S && e.IndexNumber < E)));
  const done = [];
  await sending(async () => {
    for (let i = 0; i < todo.length; i += 4) {
      const batch = todo.slice(i, i + 4);
      const ok = await Promise.all(batch.map(e =>
        fetch(`${serverUrl}/UserPlayedItems/${e.Id}?UserId=${userId}`, { method: 'POST', headers }).then(r => r.ok, () => false)));
      batch.forEach((e, k) => { if (ok[k]) done.push(e.Id); });
    }
    if (done.length && token === session.token) {   // else the cards are another profile's by now (§260)
      titleChanged(it, userId, true);
      noteMarks(done, { Played: true, PlaybackPositionTicks: 0 });
    }
  });
  if (done.length < todo.length) console.warn('markEarlierPlayed:', todo.length - done.length, 'of', todo.length, 'not taken');
  return { found: todo.length, done };
}

// What "play" means for a title: a series → its Next Up, else its first episode; a season → its
// first unwatched episode, else its first; anything else → itself. One rule for the details page,
// the home screen's banner, a card's menu and the watchlist's stand-in episode. null when a series
// or season has nothing to play — or one of the requests failed: with Next Up unanswered it played the
// first episode instead of the next one, and its progress went to the wrong episode (§260).
export async function playableFor(item, { serverUrl, userId, headers }) {
  const ctx = { serverUrl, userId, headers };
  try {
    if (item?.Type === 'Series') {
      const res = await fetch(`${serverUrl}/Shows/NextUp?SeriesId=${item.Id}&UserId=${userId}&Limit=1&EnableTotalRecordCount=false`, { headers });
      if (!res.ok) throw new Error(`next up: HTTP ${res.status}`);
      return ((await res.json()).Items || [])[0] || await firstEpisodeOfSeries(item.Id, ctx);
    }
    if (item?.Type === 'Season') {
      return await firstEpisodeInSeason(item.Id, { ...ctx, unwatchedOnly: true }) || await firstEpisodeInSeason(item.Id, ctx);
    }
  } catch (e) { console.warn('[play] what to play is not known:', e?.message || e); return null; }
  return item || null;
}
