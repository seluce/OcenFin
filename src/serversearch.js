// ============================================================
// FINDING A SERVER — the search in the home network, and what a typed address means (CODE-HEALTH §274).
// No state in here: Login.svelte shows what comes back.
// ============================================================
import { dlog } from './utils.js';

// /System/Info/Public with a short timeout; returns Jellyfin's answer, read — null for anything else. Another service on
// that port (a router's page, a NAS) may answer 200 with a page of its own (§260).
async function probeServer(url, ms) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(`${url}/System/Info/Public`, { signal: ctrl.signal });
    const info = r.ok ? await r.json() : null;
    return info?.Id ? info : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

// ── The search ──────────────────────────────────────────────

// The TV's own addresses, cable and Wi-Fi, from LG's connection manager (public on every webOS version). Only private
// ones: around a public address the search would knock on strangers' doors. A browser cannot say — Chromium hides the
// address from WebRTC behind a random name — so there it stays with the usual home networks below.
function ownAddresses() {
  if (!window.PalmServiceBridge) return Promise.resolve([]);
  return new Promise((resolve) => {
    let call = window.webOS.service.request('luna://com.palm.connectionmanager', {
      method: 'getStatus',
      onSuccess: (r) => resolve([r.wired, r.wifi].filter(c => c?.state === 'connected').map(c => c.ipAddress)
        .filter(ip => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip))),
      onFailure: () => resolve([]),
    });
    setTimeout(() => { call = null; resolve([]); }, 1500);   // `call` is held until then: LG warns that it may be collected
  });
}

const USUAL_NETS  = ['192.168.0', '192.168.1', '192.168.2', '192.168.178', '10.0.0', '10.0.1'];
const USUAL_HOSTS = [1, 2, 10, 20, 50, 100, 101];
const AT_ONCE     = 80;   // an address nobody has keeps its socket for some seconds; Chromium has 256 of them

/** Asks every address of the TV's own network for a Jellyfin server; onFound({ url, name }) as each one answers, a
 *  server reached under two addresses once. Goes on while wanted() says so, and resolves to whether all have been asked:
 *  about 6 s. */
export async function searchNetwork(onFound, wanted) {
  const own   = await ownAddresses();
  const nets  = own.length ? [...new Set(own.map(ip => ip.replace(/\.\d+$/, '')))] : USUAL_NETS;
  const hosts = own.length ? Array.from({ length: 254 }, (_, i) => i + 1) : USUAL_HOSTS;
  const urls  = ['http://jellyfin.local:8096', 'https://jellyfin.local:8920', 'http://localhost:8096',
    ...nets.flatMap(net => hosts.map(h => `${net}.${h}`)).filter(ip => !own.includes(ip)).map(ip => `http://${ip}:8096`)];
  const seen = new Set(), t0 = performance.now();
  let next = 0;
  const ask = async () => {
    while (next < urls.length && wanted()) {
      const url = urls[next++], info = await probeServer(url, 1500);
      if (!info || seen.has(info.Id) || !wanted()) continue;
      seen.add(info.Id);
      onFound({ url, name: info.ServerName || 'Jellyfin Server' });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, ask));
  dlog(`[search] ${own.length ? 'own network' : 'usual networks'} ${nets.join(' ')}: ${next} of ${urls.length} asked, ${seen.size} found, ${Math.round(performance.now() - t0)} ms`);
  return next >= urls.length;
}

// ── A typed address ─────────────────────────────────────────

// What to try for an address without a scheme, in order of preference. Jellyfin almost never sits on 443/80, so
// appending a scheme alone would probe the two ports it is least likely to answer on. Whatever the user DID supply always
// wins: an explicit port is used verbatim.
//   host:port  → exactly that
//   1.2.3.4    → 8920 (Jellyfin https), 8096 (Jellyfin http); an IP rarely has a proxy
//   my.domain  → 443 first (a reverse proxy on a real domain is the common case), then 8920, then the plain ports — a
//                domain is the one case where 443/80 are plausible
//   …/path     → a base path stays behind the port (§260); an IP with one is tried like a domain
function schemeCandidates(input) {
  const [, host, path] = input.match(/^([^/]*)(.*)$/);
  if (/:\d+$/.test(host))                             return { https: [`https://${input}`], http: [`http://${input}`] };
  if (!path && /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return { https: [`https://${host}:8920`], http: [`http://${host}:8096`] };
  return { https: [`https://${input}`, `https://${host}:8920${path}`],
           http:  [`http://${host}:8096${path}`, `http://${input}`] };
}

// The https counterparts of an http address that was found, or typed with the scheme by habit: the same port (a proxy
// that serves both; typed without one, 443) and 8920 (Jellyfin's own). The same port wins, being what was asked for.
function httpsOf(url) {
  const [, host, port] = url.match(/^http:\/\/([^/:]+)(?::(\d+))?$/i) || [];
  if (!host) return [];
  return [`https://${host}${port ? `:${port}` : ''}`, ...(port === '8920' ? [] : [`https://${host}:8920`])];
}

// Typed with the scheme but without a port: Jellyfin's own, should nothing answer on the scheme's (§286).
const withPort = (url, port) => /^https?:\/\/([^/:]+|\[[^\]]*\])(\/|$)/i.test(url) ? [url.replace(/^(\w+:\/\/[^/]*)/, `$1:${port}`)] : [];

// The first of them that answers, asked in PARALLEL so the wait is one timeout; the list's order decides between several,
// and once the preferred one is there nobody waits for the others.
async function firstReachable(urls, ms) {
  const asked = urls.map(url => probeServer(url, ms).then(info => info && { url, info }));
  for (const answer of asked) { const hit = await answer; if (hit) return hit; }
  return null;
}

/** The server behind what was typed or found: { url, info }, or null when nothing there is Jellyfin. HTTPS wins wherever
 *  the server offers it, so the encrypted way does not depend on anybody typing "https://"; a typed https:// is never
 *  given up for http. Both are asked at once: a wrong address is known after one timeout, not after two. */
export async function resolveServer(input) {
  if (/^https:/i.test(input)) return firstReachable([input, ...withPort(input, 8920)], 4000);
  const { https, http } = /^http:/i.test(input) ? { https: httpsOf(input), http: [input, ...withPort(input, 8096)] } : schemeCandidates(input);
  const plain = firstReachable(http, 4000);
  return (await firstReachable(https, 3000)) || plain;
}

/** Is this server in the home network? For the note in the password form (§277): http:// is common there, but over the
 *  internet anybody on the way reads along. Private addresses, a VPN's (100.64/10 — Tailscale), names without a dot and the
 *  endings routers give out. A domain of one's own that only leads home reads as the internet: nothing here can tell. */
export function isHomeAddress(url) {
  let host; try { host = new URL(url).hostname.toLowerCase(); } catch { return true; }
  if (host.startsWith('[')) return /^\[(::1\]|f[cd]|fe[89ab])/.test(host);
  if (/^\d+(\.\d+){3}$/.test(host)) return /^(10|127|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
  return !host.includes('.') || /\.(local|localhost|localdomain|lan|home|internal|intranet|home\.arpa|fritz\.box|ts\.net)$|^fritz\.box$/.test(host);
}

/** An address as typed, or copied out of a browser: without spaces, a slash at the end, the web client's own path. Scheme and
 *  host in small letters: "Http://…" was saved as another server, and without its note about the open line (§278). An IPv6
 *  address gets the brackets it needs: its last part was read as a port. */
export const cleanAddress = (typed) => typed.trim().replace(/([^/])\/web(\/(index\.html)?([?#].*)?)?$/i, '$1').replace(/\/+$/, '')
  .replace(/^(https?:\/\/)?[^/]*/i, (start) => start.toLowerCase()).replace(/^(https?:\/\/)?([\da-f]*:[\da-f]*:[\da-f:]*)(?=\/|$)/, '$1[$2]');
