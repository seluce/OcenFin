// Runes-native i18n. `lang` is $state, `i18n.t` a
// reactive getter on the translation table — components read `i18n.t.key` or `i18n.lang`
// and re-render automatically on language change, exactly following the pattern of session.svelte.js.

// Translations live per language in /locales. en is the reference (complete key list);
// every other language falls back PER KEY to en in case a string is ever missing there.
import en from './locales/en.js';
import de from './locales/de.js';
import fr from './locales/fr.js';
import nl from './locales/nl.js';
import es from './locales/es.js';
import it from './locales/it.js';
import pt from './locales/pt.js';
import ptBR from './locales/pt-BR.js';
import ro from './locales/ro.js';
import pl from './locales/pl.js';
import cs from './locales/cs.js';
import hu from './locales/hu.js';
import sv from './locales/sv.js';
import da from './locales/da.js';
import nb from './locales/nb.js';
import fi from './locales/fi.js';
import tr from './locales/tr.js';
import uk from './locales/uk.js';
import ru from './locales/ru.js';
import ko from './locales/ko.js';

// Each language layered over en → missing keys automatically inherit the English text (never undefined).
const withFallback = (lang) => ({ ...en, ...lang });
// The app shows ONE language, and building all twenty at start was a quarter of the main chunk's run time (~36 ms
// on a 4× throttled CPU, CODE-HEALTH §128). So in the build every locale but en arrives as a function that parses
// its texts and puts en's keys to them (vite.config.js, localesOnDemand), and a language is put together the first
// time it is asked for, then kept. Tools that import a locale file directly (.claude/i18n), and the dev server, get
// the plain object — hence data().
const data = (m) => (typeof m === 'function' ? m() : m);
const made = {};
const lazy = (makers) => Object.defineProperties({ en }, Object.fromEntries(Object.entries(makers).map(([k, make]) =>
  [k, { enumerable: true, get: () => (made[k] ??= make()) }])));

export const translations = lazy({
  de: () => withFallback(data(de)),
  fr: () => withFallback(data(fr)),
  nl: () => withFallback(data(nl)),
  es: () => withFallback(data(es)),
  it: () => withFallback(data(it)),
  pt: () => withFallback(data(pt)),
  // A regional variant holds only what it says differently and lies over its base, then en.
  'pt-BR': () => withFallback({ ...data(pt), ...data(ptBR) }),
  ro: () => withFallback(data(ro)),
  pl: () => withFallback(data(pl)),
  cs: () => withFallback(data(cs)),
  hu: () => withFallback(data(hu)),
  sv: () => withFallback(data(sv)),
  da: () => withFallback(data(da)),
  nb: () => withFallback(data(nb)),
  fi: () => withFallback(data(fi)),
  tr: () => withFallback(data(tr)),
  uk: () => withFallback(data(uk)),
  ru: () => withFallback(data(ru)),
  ko: () => withFallback(data(ko)),
});

// Selection list for the language menu. `codes` maps 2-/3-letter language codes (e.g. "ger"/"deu"/"de")
// to the internal key so device detection works. codes[0] must be the ISO 639-2/B code (cze, not ces):
// the subtitle search sends it to Jellyfin, and the track preference matches streams by all of them.
// Ordered by each language's OWN name, Latin, then Cyrillic, then Hangul, the way TVs and phones list them — every
// list built from it (app language, audio/subtitle preference, subtitle search) shows the same order.
export const LANGUAGES = [
  { key: 'cs', name: 'Čeština',     flag: '🇨🇿', codes: ['cze', 'ces', 'cs'] },
  { key: 'da', name: 'Dansk',       flag: '🇩🇰', codes: ['dan', 'da'] },
  { key: 'de', name: 'Deutsch',     flag: '🇩🇪', codes: ['ger', 'deu', 'de'] },
  { key: 'en', name: 'English',     flag: '🇬🇧', codes: ['eng', 'en'] },
  { key: 'es', name: 'Español',     flag: '🇪🇸', codes: ['spa', 'es'] },
  { key: 'fr', name: 'Français',    flag: '🇫🇷', codes: ['fre', 'fra', 'fr'] },
  { key: 'it', name: 'Italiano',    flag: '🇮🇹', codes: ['ita', 'it'] },
  { key: 'hu', name: 'Magyar',      flag: '🇭🇺', codes: ['hun', 'hu'] },
  { key: 'nl', name: 'Nederlands',  flag: '🇳🇱', codes: ['dut', 'nld', 'nl'] },
  // Bokmål. TVs report nb, no or nn; streams are tagged nor, nob or nno — all of them land here.
  { key: 'nb', name: 'Norsk',       flag: '🇳🇴', codes: ['nor', 'nob', 'nno', 'nb', 'no', 'nn'] },
  { key: 'pl', name: 'Polski',      flag: '🇵🇱', codes: ['pol', 'pl'] },
  { key: 'pt', name: 'Português',   flag: '🇵🇹', codes: ['por', 'pt'] },
  { key: 'ro', name: 'Română',      flag: '🇷🇴', codes: ['rum', 'ron', 'ro'] },
  { key: 'fi', name: 'Suomi',       flag: '🇫🇮', codes: ['fin', 'fi'] },
  { key: 'sv', name: 'Svenska',     flag: '🇸🇪', codes: ['swe', 'sv'] },
  { key: 'tr', name: 'Türkçe',      flag: '🇹🇷', codes: ['tur', 'tr'] },
  { key: 'ru', name: 'Русский',     flag: '🇷🇺', codes: ['rus', 'ru'] },
  { key: 'uk', name: 'Українська',  flag: '🇺🇦', codes: ['ukr', 'uk'] },
  { key: 'ko', name: '한국어',      flag: '🇰🇷', codes: ['kor', 'ko'] },
];

// Interface variants of a language listed above — a second text, not a second language. Audio and
// subtitle preferences and the subtitle search stay on LANGUAGES: a stream tagged "por" is Portuguese
// either way. Only the app-language menu lists these, right after their base, which is also where the
// own-name order puts them ("Português" < "Português (Brasil)").
const VARIANTS = [
  { key: 'pt-BR', base: 'pt', name: 'Português (Brasil)', flag: '🇧🇷' },
];
export const UI_LANGUAGES = LANGUAGES.flatMap(l => [l, ...VARIANTS.filter(v => v.base === l.key)]);

// The LANGUAGES key an interface language belongs to: "pt-BR" → "pt", "de" → "de". For anything that
// looks the app language up in LANGUAGES (subtitle search, trailer choice).
export const baseLang = (code) => VARIANTS.find(v => v.key === code)?.base ?? code;

// Detects the UI language at startup: last chosen language → otherwise the device language of the
// TV/browser (a variant by its full tag, "pt-BR"; else the base, "de-DE" → "de") → otherwise English. Matched against the EXISTING
// translations (Object.keys(translations)) so newly added languages take effect automatically
// and anything unknown falls back cleanly to English.
export function detectUiLang() {
  const supported = Object.keys(translations);
  try {
    const saved = localStorage.getItem('app_language');
    if (saved && supported.includes(saved)) return saved;
  } catch {}
  const navLangs = (typeof navigator !== 'undefined')
    ? (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language])
    : [];
  for (const raw of navLangs) {
    if (!raw) continue;
    const tag = String(raw).toLowerCase();
    const exact = supported.find(k => k.toLowerCase() === tag);   // "pt-BR" -> the variant
    if (exact) return exact;
    const sub = tag.split('-')[0];                                // "de-DE" -> "de"
    if (supported.includes(sub)) return sub;                      // direct hit (2 letters)
    const viaCode = LANGUAGES.find(l => l.codes.includes(sub));   // map 3-letter codes (ger/eng ...)
    if (viaCode && supported.includes(viaCode.key)) return viaCode.key;
  }
  return supported.includes('en') ? 'en' : supported[0];          // fallback: English
}

// --- Reactive state (runes) ---
let lang = $state(detectUiLang());

// Keep the DOCUMENT's language declaration in step with the interface. Nothing in the app reads it,
// but the browser does — text handling (hyphenation, quotes, font fallback) follows what the
// document declares, and index.html's static <html lang="en"> would otherwise stay put while the
// interface is German or Polish. Set once at startup and on every change; this module is loaded
// from a deferred module script, so documentElement exists by the time it runs.
function syncDocumentLang() {
  try { document.documentElement.lang = lang; } catch { /* no DOM (never on the TV) */ }
}
syncDocumentLang();

// Reactive access for components: i18n.t.key (translation) and i18n.lang (current code).
// Both getters read `lang` ($state) → reads in templates/$effects are automatically reactive.
export const i18n = {
  get lang() { return lang; },
  get t()    { return translations[lang] || translations.en; },
};

// Counted text in the language's own plural form: plural('episodeCount', 3) → "3 episodes". Such a
// key holds { one, few, many, other } — only the forms that language has, `other` always. Intl knows
// the rules: 2–4 differ from 5+ in Polish and Czech, Turkish has one form. Never "{n} " + a heading
// word instead — "1 Episodes" was the result. One rules object per language, made on first use.
const pluralRules = {};
export function plural(key, n) {
  const forms = translations[lang]?.[key] ?? en[key];
  const rule = (pluralRules[lang] ||= new Intl.PluralRules(lang));
  return (forms[rule.select(n)] ?? forms.other).replace('{n}', n);
}

// Change language (validated against existing translations; persistence happens in the caller).
export function setLang(code) {
  if (translations[code]) { lang = code; syncDocumentLang(); }
}
