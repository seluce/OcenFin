import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const appinfo = JSON.parse(
  readFileSync(new URL('./public/appinfo.json', import.meta.url), 'utf-8')
);

// JASSUB (ASS subtitles) ships libass twice: "modern" (relaxed SIMD + mimalloc) and plain. It picks at
// runtime, but every `new URL(…)` reference gets bundled — 2 MB per WASM. webOS 25's Chromium 120 has
// relaxed SIMD (since 114; the B4 logged "SIMD build"), so the plain references point at the modern
// files and only those ship. Since 2.5.36 each build has its OWN Emscripten glue (the glue fetches its
// own WASM), and JASSUB takes the plain pair when navigator.deviceMemory ≤ 2 — so both halves of the
// plain pair are swapped, WASM and glue: one would load the other build's WASM into the wrong glue.
// The B4 stays on the build it has run since 2.5.x; measured, the plain one is as fast on a desktop
// and needs ~13 MB less heap with a 20 000-line script (CODE-HEALTH §78). Warns if a JASSUB update
// renames a reference, so the saving cannot vanish unnoticed.
// Its import of rvfc-polyfill goes out as well: the package is GPL-3.0, OcenFin ships under MIT, and it only fills in a
// requestVideoFrameCallback that is MISSING — every Chromium the app runs on has one (webOS' silent one is the
// Player's business, ensureVideoFrameCallback()) (CODE-HEALTH §260).
// libbitsub (PGS/VobSub) brings a second build as well, for engines without WASM SIMD (Chromium < 91): its four references
// point at the first one (CODE-HEALTH §266).
function simdOnly() {
  const swaps = {
    '/node_modules/jassub/dist/jassub.js': [
      ["new URL('./wasm/jassub-worker.wasm', import.meta.url)", "new URL('./wasm/jassub-worker-modern.wasm', import.meta.url)"],
      ["new URL('./wasm/jassub-worker.js', import.meta.url)", "new URL('./wasm/jassub-worker-modern.js', import.meta.url)"],
      ["import 'rvfc-polyfill';", ''],
    ],
    '/node_modules/libbitsub/dist/ts/wasm.js': [['../../pkg-compat/', '../../pkg/']],
  };
  return {
    name: 'simd-only',
    transform(code, id) {
      const file = Object.keys(swaps).find(f => id.replace(/\\/g, '/').endsWith(f));
      if (!file) return null;
      for (const [plain, simd] of swaps[file]) {
        if (!code.includes(plain)) { this.warn(`${file} changed, no "${plain}" in it: the plain build (JASSUB: and rvfc-polyfill, GPL) is bundled again`); return null; }
        code = code.replaceAll(plain, simd);
      }
      return { code, map: null };
    },
  };
}

// Every locale but en ships as a function that parses its JSON when the app first asks for that language
// (i18n.svelte.js). As object literals V8 built all twenty at start, a quarter of the main chunk's run time; a JSON
// string costs only its scan until it is used, and JSON.parse is quicker than an object literal (CODE-HEALTH §128).
// The source files stay plain objects — the i18n check imports them as they are. A file JSON cannot carry 1:1 (a
// function, a date, an undefined value) ships unchanged instead, with a warning: the transform never alters a text.
// Only the VALUES ship, in en's order: the 569 keys stood in every locale once more, 160 kB of the main chunk (§266). In the
// build only — in dev an edited en.js would shift the texts of the locales Vite had transformed before it.
function localesOnDemand() {
  return {
    name: 'locales-on-demand',
    apply: 'build',
    async transform(code, id) {
      const file = id.split('?')[0].replace(/\\/g, '/');
      if (!/\/src\/locales\/[^/]+\.js$/.test(file) || file.endsWith('/en.js')) return null;
      const load = async (path) => (await import(`${pathToFileURL(path).href}?t=${Date.now()}`)).default;
      const locale = await load(file), keys = Object.keys(await load(file.replace(/[^/]+$/, 'en.js')));
      const json = JSON.stringify(keys.map(key => locale?.[key] ?? null));   // null = left to en, as pt-BR does with most
      const filled = (values) => Object.fromEntries(keys.map((key, i) => [key, values[i]]).filter(([, text]) => text !== null));
      if (!isDeepStrictEqual(filled(JSON.parse(json)), locale)) {
        this.warn(`${file}: not plain JSON data, or a key en.js does not have — shipped as it is`);
        return null;
      }
      return { code: `import en from './en.js';
export default () => { const values = JSON.parse(${JSON.stringify(json)});
  return Object.fromEntries(Object.keys(en).map((key, i) => [key, values[i]]).filter(([, text]) => text !== null)); };`, map: null };
    },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appinfo.version),
  },
  base: './',
  plugins: [
    tailwindcss(),
    svelte(),
    simdOnly(),
    localesOnDemand(),
  ],
  // Workers are bundled separately and do not see the plugins above: JASSUB's glue lives in its worker.
  worker: { plugins: () => [simdOnly()] },
})
