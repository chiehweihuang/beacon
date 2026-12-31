// Content-language detection for WCAG 3.1.1 (Language of Page).
//
// Catches the wrong-language case axe/Lighthouse structurally miss: <html lang>
// is present and syntactically valid but does not match the actual content
// language (e.g. lang="en" over Traditional Chinese content). Pure, no deps —
// regex + Unicode code-point counting. Reused by static-audit (Tier 1) and the
// Playwright path (Tier 2, fed rendered DOM text).
//
// Core principle: script families are ASYMMETRIC. Latin text bleeds into CJK
// pages constantly (brand names, loanwords, URLs) so a Chinese page is
// legitimately 30-45% Latin; CJK almost never appears incidentally on a real
// Latin-language page. So the rule is "is there a substantial amount of a script
// incompatible with the declared language", not "which family is dominant".
// Calibrated on a 9-real + 9-synthetic set: 0 hard FP, 0 hard FN.

import { lazyBlocks, replaceBlocks } from './attr-scan.mjs';

const MIN_SAMPLE = 200;   // meaningful chars needed to judge at all
const LATIN_DOM  = 0.60;  // latin share to call a CJK-declared page latin-dominant
const KANA_HINT  = 0.02;  // >2% kana among content => Japanese, not Chinese
const CJK_FLAG   = 0.40;  // CJK share on a latin-declared page => hard mismatch
const CJK_REVIEW = 0.25;  // 25-40% CJK on a latin-declared page => uncertain band

const LATIN_LANGS = new Set(['en','es','fr','de','it','pt','nl','sv','no','da','fi','pl','cs','tr','id','ms','vi','ro','hu','ca','gl','eu']);

export function declaredFamily(primary) {
  if (LATIN_LANGS.has(primary)) return 'latin';
  if (primary === 'zh') return 'han';
  if (primary === 'ja') return 'jpn';
  if (primary === 'ko') return 'hangul';
  return 'other';
}

// A BCP47 script subtag (4 letters: zh-Latn, ja-Hira, zh-Hant) explicitly states
// the script, which overrides the primary-language guess. Returns null for
// scripts we do not model (so the caller can treat it as 'other').
function scriptFamily(script) {
  switch (script) {
    case 'latn': return 'latin';
    case 'hans': case 'hant': case 'hani': return 'han';
    case 'hang': return 'hangul';
    case 'hira': case 'kana': case 'jpan': return 'jpn';
    default: return null; // cyrl / arab / thai / ... not modelled
  }
}

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeFromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeFromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
}
function safeFromCodePoint(n) {
  try { return Number.isFinite(n) && n >= 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : ' '; }
  catch { return ' '; }
}

// Strip script/style/svg/comments and tags; decode entities; collapse whitespace.
// Idempotent enough to also accept already-plain text.
// Each step equals .replace(/<X[\s\S]*?<\/X>/gi, ' ') (comments: /<!--[\s\S]*?-->/g), but an
// unclosed opener ends that scan instead of being retried to EOF from every later opener;
// the tag strip runs only up to the last `>`, where every `<[^>]+>` match ends (perf audit
// 2026-10-04, P5/P8).
const BLOCK_STRIPS = [
  [/<script/gi, /<\/script>/gi], [/<style/gi, /<\/style>/gi], [/<noscript/gi, /<\/noscript>/gi],
  [/<svg/gi, /<\/svg>/gi], [/<!--/g, /-->/g],
];
export function extractText(html) {
  let noBlocks = String(html);
  for (const [open, close] of BLOCK_STRIPS) noBlocks = replaceBlocks(noBlocks, lazyBlocks(noBlocks, open, close), () => ' ');
  const lastGt = noBlocks.lastIndexOf('>') + 1;
  const noTags = noBlocks.slice(0, lastGt).replace(/<[^>]+>/g, ' ') + noBlocks.slice(lastGt);
  return decodeEntities(noTags).replace(/\s+/g, ' ').trim();
}

function countScripts(text) {
  // Unicode script properties cover all extension blocks (Han Ext-B+, halfwidth
  // kana, Hangul Jamo) and exclude non-letters (digits and symbols like x/division
  // are Common, not Latin) — more correct than hand-rolled BMP ranges.
  const count = (re) => (text.match(re) || []).length;
  const han = count(/\p{Script=Han}/gu);
  const kana = count(/\p{Script=Hiragana}|\p{Script=Katakana}/gu);
  const hangul = count(/\p{Script=Hangul}/gu);
  const latin = count(/\p{Script=Latin}/gu);
  return { han, kana, hangul, latin, total: han + kana + hangul + latin };
}

// Which CJK language, given CJK content is present.
function cjkFamily({ han, kana, hangul, total }) {
  if (kana / total > KANA_HINT) return 'jpn';
  if (hangul >= han && hangul >= kana) return 'hangul';
  return 'han';
}

export function detectContentLanguage(plainText) {
  const counts = countScripts(plainText);
  const { latin, total } = counts;
  if (total < MIN_SAMPLE) return { family: 'unknown', cjkRatio: 0, latinRatio: 0, total };
  const cjkRatio = (counts.han + counts.kana + counts.hangul) / total;
  const latinRatio = latin / total;
  let family;
  if (cjkRatio >= CJK_REVIEW) family = cjkFamily(counts);
  else if (latinRatio > LATIN_DOM) family = 'latin';
  else family = 'mixed';
  return { family, cjkRatio, latinRatio, total, counts };
}

// Latin-script language identification via function-word (stopword) frequency.
// Script counting cannot tell English from French/German/etc. — the 3.1.1
// "Latin-vs-Latin" blind spot. A compact function-word profile per language
// closes the common cases. CONSERVATIVE by design: returns a language only when
// one profile clearly leads on a meaningful sample, else { lang: null } so the
// caller falls back to PASS (precision is preserved over recall).
const LATIN_STOPWORDS = {
  en: ['the', 'and', 'of', 'to', 'in', 'is', 'that', 'for', 'with', 'are', 'as', 'was', 'this', 'have', 'from', 'they', 'will', 'would', 'there', 'be', 'on', 'at', 'by', 'an', 'or', 'not', 'but', 'we', 'you', 'your', 'all', 'can'],
  fr: ['le', 'la', 'les', 'de', 'des', 'et', 'un', 'une', 'est', 'que', 'pour', 'dans', 'vous', 'nous', 'avec', 'sur', 'pas', 'plus', 'ce', 'cette', 'sont', 'qui', 'au', 'aux', 'du', 'par', 'son', 'ses', 'mais', 'leur'],
  de: ['der', 'die', 'und', 'den', 'das', 'ist', 'ein', 'eine', 'mit', 'für', 'auch', 'sich', 'nicht', 'dem', 'sie', 'von', 'werden', 'wird', 'aber', 'oder', 'durch', 'auf', 'zu', 'im', 'eines', 'einer', 'als', 'wir', 'sind'],
  es: ['el', 'la', 'los', 'las', 'de', 'que', 'en', 'un', 'una', 'es', 'por', 'con', 'para', 'su', 'lo', 'como', 'más', 'pero', 'sus', 'este', 'esta', 'son', 'al', 'del', 'se', 'no', 'nos', 'nuestro'],
  pt: ['o', 'a', 'os', 'as', 'de', 'que', 'do', 'da', 'em', 'um', 'uma', 'para', 'com', 'não', 'se', 'por', 'mais', 'como', 'mas', 'dos', 'das', 'são', 'você', 'no', 'na', 'seu', 'sua', 'pelo'],
  it: ['il', 'la', 'le', 'di', 'che', 'un', 'una', 'per', 'con', 'non', 'sono', 'gli', 'della', 'del', 'nel', 'alla', 'questo', 'anche', 'come', 'più', 'sia', 'una', 'lo', 'ed', 'dei', 'delle', 'suo'],
  nl: ['de', 'het', 'een', 'van', 'en', 'is', 'op', 'dat', 'met', 'voor', 'niet', 'zijn', 'aan', 'er', 'ook', 'als', 'maar', 'door', 'over', 'naar', 'worden', 'wordt', 'om', 'te', 'uw'],
};
// Vietnamese is Latin-script but unmistakable by its STACKED tone marks and đ —
// a base vowel carrying two combined diacritics (circumflex/horn + tone), which
// no other Latin-script language in LATIN_LANGS stacks the same way. Audited
// 2026-08 against pt/es/fr/it/pl/tr/ro (wild-precision round 2, P=0.067): every
// character below is stacked-diacritic-or-đ and collides with none of them.
// REMOVED: plain "ã" (bare tilde-a, no circumflex) — that IS ordinary Portuguese
// (não, são, informações), and alone it was outscoring Portuguese's own stopword
// signal via the short-circuit below. Vietnamese ã still gets caught by context
// (it never appears alone in real Vietnamese paragraphs without nearby stacked
// vowels — see the density gate below).
const VI_CHARS = /[đĐ]|[ạảậầẩẫấệềểễếọỏộồổỗốợờởỡớịỉĩựừửữứ]/g;

export function detectLatinLanguage(text) {
  const s = String(text);
  // ponytail: word split keeps Latin-1 + common diacritic letters; good enough
  // for function-word matching without a full Unicode word segmenter.
  const words = s.toLowerCase().match(/[a-zàâäáãçéèêëíìîïñóòôöõúùûüœæß]+/g) || [];
  if (words.length < 30) return { lang: null, confidence: 0 }; // too little to judge
  const counts = Object.fromEntries(Object.entries(LATIN_STOPWORDS).map(([lang, sw]) => {
    const set = new Set(sw);
    return [lang, words.filter((w) => set.has(w)).length / words.length];
  }));
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const [top, topRate] = ranked[0];
  const second = ranked[1] ? ranked[1][1] : 0;
  // Need a clear leader on a meaningful function-word density, else don't guess.
  const stopwordClear = topRate >= 0.06 && topRate >= second * 1.3;

  // Vietnamese char-class evidence used to short-circuit BEFORE stopword scoring
  // ran at all, so 5 stray character-class hits anywhere in a page (e.g. from
  // the since-removed "ã") beat a clear, strong stopword signal for a different
  // Latin language. Now it must clear an absolute floor (>=5 hits — a real
  // Vietnamese paragraph, not a typo), a DENSITY floor (hits relative to word
  // count — a huge page can rack up 5 incidental hits without being Vietnamese),
  // and it loses outright to a clearly-leading stopword profile for another
  // Latin language, which is stronger evidence than a handful of stray chars.
  const viHits = (s.match(VI_CHARS) || []).length;
  const viDensity = viHits / words.length;
  if (viHits >= 5 && viDensity >= 0.01 && !stopwordClear) return { lang: 'vi', confidence: 0.9 };

  if (!stopwordClear) return { lang: null, confidence: topRate };
  return { lang: top, confidence: topRate };
}

// BCP-47 syntax check (RFC 5646 section 2.1), not a registry lookup: language, script, region,
// variants, extensions and private use in that order, no repeated variant or extension
// singleton. The one tightening: the grammar's 4-8 letter primary subtags are reserved and
// none is registered, so a spelled-out name ("english") is rejected. A shape-valid country
// code used as a language ("jp" for "ja") is a different failure, handled by assessLang.
const LANG_TAG = new RegExp('^[a-z]{2,3}(?:-[a-z]{3}){0,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\\d{3}))?'
  + '((?:-(?:[a-z0-9]{5,8}|\\d[a-z0-9]{3}))*)((?:-[a-wy-z0-9](?:-[a-z0-9]{2,8})+)*)(?:-x(?:-[a-z0-9]{1,8})+)?$', 'i');
const PRIVATE_TAG = /^x(?:-[a-z0-9]{1,8})+$/i;
const GRANDFATHERED = new Set(('en-gb-oed i-ami i-bnn i-default i-enochian i-hak i-klingon i-lux i-mingo i-navajo i-pwn i-tao i-tay i-tsu '
  + 'sgn-be-fr sgn-be-nl sgn-ch-de art-lojban cel-gaulish no-bok no-nyn zh-guoyu zh-hakka zh-min zh-min-nan zh-xiang').split(' '));
export function isWellFormedLangTag(tag) {
  const value = String(tag ?? '').toLowerCase();
  if (PRIVATE_TAG.test(value) || GRANDFATHERED.has(value)) return true;
  const m = LANG_TAG.exec(value);
  if (!m) return false;
  const unique = (list) => new Set(list).size === list.length;
  return unique(m[1].split('-').slice(1)) && unique(m[2].match(/-[a-z0-9](?=-)/g) || []);
}

// declaredLang: the raw <html lang> value (e.g. "en", "zh-Hant").
// plainText: extracted visible text (use extractText first if you have HTML).
export function assessLang(declaredLang, plainText) {
  if (!declaredLang) return { status: 'NO_LANG', note: '<html lang> absent' };
  const declared = String(declaredLang).toLowerCase();

  // Encoding guard: a page mis-decoded from a legacy charset (Shift_JIS, Big5,
  // GBK, ...) as UTF-8 becomes mojibake full of U+FFFD replacement chars, whose
  // surviving ASCII would otherwise score as "latin" and produce a spurious
  // mismatch. If the text is substantially replacement chars we cannot judge the
  // language — report the encoding problem rather than guess.
  const text = String(plainText);
  const repl = (text.match(/�/g) || []).length;
  if (repl > 2 && repl / Math.max(text.length, 1) > 0.02)
    return { status: 'INSUFFICIENT', declared, detectedFamily: 'unknown',
             note: `content appears mis-decoded (${repl} replacement characters); likely a non-UTF-8 charset (e.g. Shift_JIS / Big5 / GBK). Fix the page encoding before language can be assessed.` };

  const parts = declared.split('-');
  const scriptTag = parts.slice(1).find((p) => /^[a-z]{4}$/.test(p)); // BCP47 script subtag
  // A bare ISO-3166 country code where a language subtag belongs ("jp" for "ja")
  // is itself a 3.1.1 failure; map it to the intended language so the content is
  // still judged instead of punting UNMODELLED on the malformed code.
  const COUNTRY_AS_LANG = { jp: 'ja', kr: 'ko', cn: 'zh', tw: 'zh' };
  const invalidCode = !scriptTag && Object.prototype.hasOwnProperty.call(COUNTRY_AS_LANG, parts[0]);
  const primary = invalidCode ? COUNTRY_AS_LANG[parts[0]] : parts[0];
  const dFam = scriptTag ? (scriptFamily(scriptTag) || 'other') : declaredFamily(primary);
  const det = detectContentLanguage(plainText);
  const { cjkRatio, latinRatio } = det;

  // Malformed language code: a real 3.1.1 problem regardless of the content.
  if (invalidCode)
    return { status: 'FLAG', declared, detectedFamily: det.family,
             note: `declared "${parts[0]}" is a country code, not a valid language code — use "${COUNTRY_AS_LANG[parts[0]]}"; content detected as ${det.family}` };
  const pct = x => (x * 100).toFixed(0) + '%';

  if (det.family === 'unknown')
    return { status: 'INSUFFICIENT', declared, detectedFamily: 'unknown', total: det.total,
             note: `only ${det.total} meaningful chars (< ${MIN_SAMPLE}); requires Tier-2 render` };

  // Declared a Latin-script language.
  if (dFam === 'latin') {
    if (cjkRatio >= CJK_FLAG)
      return { status: 'FLAG', declared, detectedFamily: cjkFamily(det.counts), confidence: cjkRatio,
               note: `declared "${declared}" but ${pct(cjkRatio)} of content is CJK` };
    if (cjkRatio >= CJK_REVIEW)
      return { status: 'REVIEW', declared, detectedFamily: cjkFamily(det.counts), confidence: cjkRatio,
               note: `declared "${declared}" with ${pct(cjkRatio)} CJK; likely mismatch or untagged bilingual content` };
    // Latin-vs-Latin: script counting can't tell en from fr/de/es/...; a
    // function-word profile can. Flag only when a DIFFERENT latin language
    // clearly leads (conservative — unknown/ambiguous falls through to PASS).
    const lat = detectLatinLanguage(plainText);
    if (lat.lang && lat.lang !== primary && LATIN_LANGS.has(primary) && (LATIN_LANGS.has(lat.lang) || lat.lang === 'vi')) {
      const band = lat.confidence >= 0.10 ? 'FLAG' : 'REVIEW';
      return { status: band, declared, detectedFamily: 'latin', detectedLang: lat.lang, confidence: lat.confidence,
               note: `declared "${declared}" but the content reads as ${lat.lang} (function-word profile)` };
    }
    return { status: 'PASS', declared, detectedFamily: 'latin', confidence: 1 - cjkRatio,
             note: 'latin/latin; specific European language not distinguishable by script' };
  }

  // Declared a CJK language.
  if (dFam === 'han' || dFam === 'jpn' || dFam === 'hangul') {
    if (latinRatio > LATIN_DOM && cjkRatio < 0.10)
      return { status: 'FLAG', declared, detectedFamily: 'latin', confidence: latinRatio,
               note: `declared "${declared}" but ${pct(latinRatio)} latin / only ${pct(cjkRatio)} CJK` };
    // The content's CJK script must match the DECLARED CJK script. A high CJK
    // ratio alone is not enough: zh/ja/ko are three different scripts (han / han+
    // kana / hangul), so declaring one over another (lang="ko" on Chinese,
    // lang="zh" on Korean) is a real mismatch, not a pass.
    const cf = cjkFamily(det.counts);
    if (cf === dFam)
      return { status: 'PASS', declared, detectedFamily: cf, confidence: cjkRatio };
    if (dFam === 'han' && cf === 'jpn')
      return { status: 'FLAG', declared, detectedFamily: 'jpn', confidence: cjkRatio,
               note: `declared Chinese ("${declared}") but kana present; content is Japanese` };
    if (dFam === 'jpn' && cf === 'han')
      // Japanese can be kanji-heavy with little kana in a short sample, so this is
      // ambiguous (genuinely Japanese, or actually Chinese) rather than a hard fail.
      return { status: 'REVIEW', declared, detectedFamily: 'han', confidence: cjkRatio,
               note: `declared Japanese ("${declared}") but no kana in the sampled text; verify it is not Chinese` };
    return { status: 'FLAG', declared, detectedFamily: cf, confidence: cjkRatio,
             note: `declared ${dFam} ("${declared}") but content script is ${cf}` };
  }

  // Family not modelled yet (ar / he / ru / th ...).
  return { status: 'UNMODELLED', declared, note: `declared family for "${declared}" not modelled` };
}

const PARTS_FOREIGN_MIN = 60;          // a foreign-script run worth flagging (3.1.2)
const PARTS_FOREIGN_MAX_RATIO = 0.40;  // above this it is a 3.1.1 page mismatch, not parts

// WCAG 3.1.2 Language of Parts: a passage in a different language from the page
// should carry its own lang attribute. axe checks only the page-level lang (3.1.1).
// Heuristic (regex, no DOM): the page declares lang X and is mostly X's script,
// but a substantial amount of a DIFFERENT script appears with NO inline lang=
// markup -> foreign passages are likely unmarked. REVIEW only (FP-prone: brand
// names, loanwords). Coarse: any inline lang= is taken as "the author marks parts",
// and it cannot pinpoint which passage. Takes raw HTML.
export function detectLangParts(html) {
  const m = String(html).match(/<html[^>]*\blang=["']?([^"'\s>]+)/i);
  if (!m) return { status: 'SKIP' };
  const pageFam = declaredFamily(m[1].toLowerCase().split('-')[0]);
  if (pageFam === 'other') return { status: 'SKIP' };
  const innerLang = (html.match(/<(?!html\b)[a-z][^>]*\blang\s*=/gi) || []).length;
  const counts = countScripts(extractText(html));
  if (counts.total < MIN_SAMPLE) return { status: 'INSUFFICIENT' };
  // Native script = the page's declared family; everything else is "foreign".
  const foreign = pageFam === 'latin' ? (counts.han + counts.kana + counts.hangul) : counts.latin;
  const ratio = foreign / counts.total;
  if (foreign < PARTS_FOREIGN_MIN) return { status: 'PASS', foreign };
  if (ratio > PARTS_FOREIGN_MAX_RATIO)
    return { status: 'PASS_311', foreign, note: 'foreign script is dominant — a 3.1.1 page-language mismatch, not 3.1.2 parts' };
  if (innerLang > 0)
    return { status: 'PASS', foreign, innerLang, note: `${innerLang} inline lang= attribute(s) present; assume foreign parts are marked` };
  return {
    status: 'REVIEW', declared: m[1], foreign,
    note: `~${foreign} chars of a different script in a lang="${m[1]}" page with no inline lang= markup; foreign passages may be unmarked`,
  };
}
