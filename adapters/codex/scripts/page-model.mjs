// One reading of a page for the static detectors: a tokenizer (attr-scan.mjs) plus the
// tree-construction rules that decide who contains whom, which elements are inert or hidden,
// and whether an element has an accessible name. Detectors ask this model instead of matching
// tag-shaped text, so comments, script strings, <template>, <textarea> and quoted attribute
// text are never mistaken for elements.
//
// Everything is iterative and linear in the input: nodes sit in one array in document order,
// so a forward loop is top-down and a backward loop is bottom-up.
//
// Dynamic values. In .html files, server and client template expressions (<?php ?>, <% %>,
// {{ }}, {% %}) are replaced, length for length, by a noncharacter before parsing. It is not
// whitespace, so an expression always reads as "has content". Component files (JSX, Vue,
// Svelte) keep `{…}` as the attribute value, with the same effect.

import { scanTags } from './attr-scan.mjs';

const DYNAMIC = '\uFDD0';
const words = (s) => s.split(' ');
const HTML_WS = /[\t\n\f\r ]+/;
const HTML_BLANK = /^[\t\n\f\r ]*$/;
export const htmlTokens = (value) => (value || '').split(HTML_WS).filter(Boolean);
export const isBlank = (value) => !value || value.trim() === '';
// Icon-font characters (private use) say nothing to a listener, so they are not words.
const ICONS = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFD}]/gu;
const isIconOnly = (value) => !isBlank(value) && isBlank(value.replace(ICONS, ''));

// ---- character references ------------------------------------------------------------

// Latin-1 names in code point order from U+00A0; these are also valid without a semicolon.
const LATIN1 = words('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml');
const LEGACY = new Map([...LATIN1.map((name, i) => [name, String.fromCharCode(160 + i)]),
  ['amp', '&'], ['AMP', '&'], ['lt', '<'], ['LT', '<'], ['gt', '>'], ['GT', '>'], ['quot', '"'], ['QUOT', '"']]);
// The names that can change a verdict: whitespace, and the ASCII characters that can appear in
// an id, a language tag or a viewport value. Any other name stays as text, which is non-blank.
const NAMED = new Map([...LEGACY, ['Tab', '\t'], ['NewLine', '\n'], ['ensp', '\u2002'], ['emsp', '\u2003'],
  ['emsp13', '\u2004'], ['emsp14', '\u2005'], ['numsp', '\u2007'], ['puncsp', '\u2008'], ['thinsp', '\u2009'], ['hairsp', '\u200A'], ['MediumSpace', '\u205F'],
  ['excl', '!'], ['num', '#'], ['dollar', '$'], ['percnt', '%'], ['apos', "'"], ['lpar', '('], ['rpar', ')'], ['ast', '*'], ['plus', '+'],
  ['comma', ','], ['period', '.'], ['sol', '/'], ['colon', ':'], ['semi', ';'], ['equals', '='], ['quest', '?'], ['commat', '@'],
  ['lsqb', '['], ['bsol', '\\'], ['rsqb', ']'], ['lowbar', '_'], ['lcub', '{'], ['verbar', '|'], ['rcub', '}']]);

export function decodeCommonEntities(value, inAttribute = false) {
  if (!value.includes('&')) return value;
  return value.replace(/&(?:#x([0-9a-f]+);?|#(\d+);?|([a-z][a-z0-9]*)(;?))/gi, (whole, hex, dec, name, semi, at) => {
    if (name) {
      if (semi) return NAMED.get(name) ?? whole;
      return inAttribute && value[at + whole.length] === '=' ? whole : LEGACY.get(name) ?? whole;
    }
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code > 0 && code <= 0x10FFFF && (code < 0xD800 || code > 0xDFFF) ? String.fromCodePoint(code) : '\uFFFD';
  });
}

// ---- template expressions in .html files ---------------------------------------------

const EXPRESSION_CLOSE = { '<?': '?>', '<%': '%>', '{{': '}}', '{%': '%}' };
const BRACE_EXPRESSION_MAX = 1000; // `{{` also occurs in prose and scripts: keep the match local
function maskExpressions(text) {
  const openRe = /<\?(?:php\b|=)|<%|\{\{|\{%/gi;
  const nextClose = {};
  let out = '', last = 0;
  for (let m = openRe.exec(text); m; m = openRe.exec(text)) {
    const kind = m[0].slice(0, 2), closer = EXPRESSION_CLOSE[kind];
    if (nextClose[kind] === undefined || (nextClose[kind] !== -1 && nextClose[kind] < m.index + 2)) nextClose[kind] = text.indexOf(closer, m.index + 2);
    const close = nextClose[kind];
    if (close === -1) continue;
    if (kind[0] === '{') {
      if (close - m.index > BRACE_EXPRESSION_MAX) continue;
      const tag = text.slice(m.index, close).lastIndexOf('</'); // an expression does not span an end tag
      if (tag !== -1) { openRe.lastIndex = m.index + tag; continue; }
    }
    const end = close + closer.length;
    out += text.slice(last, m.index) + DYNAMIC.repeat(end - m.index);
    last = openRe.lastIndex = end;
  }
  return last ? out + text.slice(last) : text;
}

// ---- same-file CSS: display, visibility and ::before/::after content ------------------

const SCREEN = /^(?:(?:only\s+)?(?:all|screen))?$/i;
function widthQuery(query) {
  if (query.length > 160) return false;
  const terms = query.replace(/^(?:only\s+)?(?:all|screen)\s+and\s+/i, '').split(/\s+and\s+/i);
  return terms.length <= 2 && terms.every((s) => /^\(\s*(?:min|max)-width\s*:\s*(?:\d*\.)?\d+(?:px|em|rem)\s*\)$/i.test(s));
}
const mediaState = (query) => {
  const parts = query.split(',').map((q) => q.trim());
  if (parts.some((q) => SCREEN.test(q) || /^not\s+print$/i.test(q))) return 'on';
  return parts.every((q) => /^(?:only\s+)?(?:print|speech)\b/i.test(q)) ? 'off' : 'maybe';
};
const weaker = (a, b) => (a === 'off' || b === 'off' ? 'off' : a === 'maybe' || b === 'maybe' ? 'maybe' : 'on');

// What a `content` value adds to the accessible name: words, only an icon-font character, or
// nothing. The part after `/` is the alternative text and replaces the rest. With
// no words but attr(), the attribute names are given, which resolveHiding looks up. Chromium
// leaves counters out; var() mostly holds an icon and cannot be read here.
const CONTENT_MAX = 200; // characters read from one value
const NOTHING = 0, WORDS = 1, ICON = 2, UNSURE = 3; // UNSURE: words or an icon that may not be there
function generatedText(value) {
  const strings = [];
  const css = value.slice(0, CONTENT_MAX).replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, ' ')
    .replace(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g, (_, a, b) => `@${strings.push(unescapeCss(a ?? b)) - 1};`);
  const used = (css.includes('/') ? css.slice(css.indexOf('/') + 1) : css).replace(/\bcounters?\([^)]*\)/gi, ' ');
  const text = [...used.matchAll(/@(\d+);/g)].map((m) => strings[m[1]]).join('');
  const attributes = [...used.matchAll(/\battr\(\s*([\w-]+)/gi)].map((m) => m[1].toLowerCase());
  if (attributes.length && (isBlank(text) || isIconOnly(text))) return attributes;
  if (isBlank(text) ? /\bvar\(/i.test(used) : isIconOnly(text)) return ICON;
  return isBlank(text) ? NOTHING : WORDS;
}
const unescapeCss = (text) => text.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\n]))/gi, (_, hex, char) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xFFFD, 0x10FFFF)) : char));

// One declaration -> { prop, value, important }, or null when it changes neither hiding nor names.
function readDeclaration(source) {
  const m = /^\s*(display|visibility)\s*:\s*([\w-]+)[^!]*(!\s*important)?/i.exec(source);
  if (m) {
    const value = m[2].toLowerCase();
    // `display: none foo` is invalid, so the browser drops it.
    if (/^(?:none|hidden|collapse)$/.test(value) && !/^[^:]*:\s*[\w-]+\s*(?:!\s*important\s*)?$/i.test(source)) return null;
    return { prop: m[1].toLowerCase(), value, important: !!m[3] };
  }
  const content = /^\s*content\s*:/i.exec(source);
  return content && { prop: 'content', value: generatedText(source.slice(content[0].length)), important: /!\s*important\s*$/i.test(source) };
}

const MAX_COMPOUNDS = 8;
const MAX_SELECTOR = 1000; // characters
// A hex escape takes every digit it can (six at most), and only one ASCII space ends it (CRLF counts as one; a no-break space is a name character), so a name reads one way only and a failed match does not retry each split.
const NAME = String.raw`(?:[\w-]|[^\x00-\x7F]|\\(?:[0-9a-f]{6}|[0-9a-f]{1,5}(?![0-9a-f]))(?:\r\n|[ \t\r\n\f])?|\\[^\n0-9a-f])+`;
// CSS whitespace is ASCII only. `\s` and trim() also take no-break and ideographic spaces, which are name characters.
const SPACE = String.raw`[ \t\r\n\f]`;
const isCssSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f';
const trimCss = (text) => { // by index: a regex ending in `+$` retries at every space of a long run
  let from = 0, to = text.length;
  while (from < to && isCssSpace(text[from])) from++;
  while (to > from && isCssSpace(text[to - 1])) to--;
  let slashes = 0;
  while (to - slashes > from && text[to - slashes - 1] === '\\') slashes++;
  return text.slice(from, slashes % 2 && to < text.length ? to + 1 : to); // an odd run escapes the space after it: `.a\ ` keeps it, `.a\\ ` does not
};
const SELECTOR_TOKEN = new RegExp(String.raw`(${SPACE}*[>+~]${SPACE}*|${SPACE}+)|([*&])|([.#]?)(${NAME})|\[${SPACE}*(${NAME})${SPACE}*(\]|[~|^$*]?=)|(::?)([\w-]+)(\(?)`, 'iy');
const ATTRIBUTE_REST = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'])*\]/y;
// A selector list with a pseudo class or element the browser does not know is dropped as a whole.
const PSEUDO_CLASSES = new Set(words('active any-link autofill checked default defined dir disabled empty enabled first-child first-of-type focus focus-visible focus-within fullscreen has host host-context hover in-range indeterminate invalid is lang last-child last-of-type link modal muted not nth-child nth-last-child nth-last-of-type nth-of-type only-child only-of-type open optional out-of-range paused picture-in-picture placeholder-shown playing popover-open read-only read-write required root scope state target user-invalid user-valid valid visited where -webkit-any -webkit-any-link -webkit-autofill -webkit-full-screen'));
const PSEUDO_ELEMENTS = new Set(words('backdrop checkmark column cue details-content file-selector-button first-letter first-line grammar-error highlight marker part picker picker-icon placeholder scroll-button scroll-marker scroll-marker-group search-text selection slotted spelling-error target-text view-transition view-transition-group view-transition-image-pair view-transition-new view-transition-old'));
// Classes and attributes that a script sets or removes while the page loads.
const LOAD_STATE = /^(?:(?:.*[-_:])?(?:cloak|no-?js|fouc|loaded|ready|initiali[sz]ed|rendered|enabled)|js|js-disabled|unresolved|preload|(?:is-|js-|pre|page-|site-|app-|body-)?loading|lazy(?:load)?|wf-active|wow|elementor-invisible)$/i;
// Upper bound for the specificity of selector text that is not read further.
const roughWeight = (text) => (Math.min(255, (text.match(/#/g) || []).length) * 256 + Math.min(255, (text.match(/[.[:]/g) || []).length)) * 256 + Math.min(255, (text.match(/[\w-]+/g) || []).length);

// Offset past the `)` that closes the `(` before `from`, or -1.
function closeParen(text, from) {
  for (let i = from, depth = 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"' || text[i] === "'") { i = text.indexOf(text[i], i + 1); if (i === -1) return -1; } else if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

// Reads a selector into what the tree can answer: type, class, id, attribute present, descendant
// and child. Everything else (pseudo classes, attribute values, siblings, :not(), names that
// change while the page loads) is left out and makes the selector `loose`: it then fits at least
// the elements the browser would pick, and buildCascade lets it show content but never hide it.
// A trailing ::before/::after is kept apart. null: styles only some other pseudo-element.
function parseSelector(text) {
  const source = trimCss(text);
  const blank = (child = false) => ({ tag: null, id: null, classes: [], attrs: [], child });
  const unreadable = { compounds: [blank()], hasChild: false, pseudo: '', weight: roughWeight(source.slice(0, MAX_SELECTOR)), loose: true, invalid: true };
  if (!source || source.length > MAX_SELECTOR) return unreadable;
  let compounds = [], current = blank(), pseudo = '', weight = 0, loose = false, invalid = false, loading = false;
  for (let i = 0; i < source.length;) {
    SELECTOR_TOKEN.lastIndex = i;
    const m = SELECTOR_TOKEN.exec(source);
    if (!m || pseudo) return unreadable;
    i = SELECTOR_TOKEN.lastIndex;
    const [, combinator, , kind, rawName, rawAttr, operator, colons, pseudoName, paren] = m;
    if (combinator) {
      if (/[+~]/.test(combinator)) { loose = true; current = blank(current.child); continue; } // a sibling shares the parent
      compounds.push(current);
      current = blank(combinator.includes('>'));
    } else if (rawName) {
      const name = unescapeCss(rawName);
      weight += kind === '#' ? 65536 : kind ? 256 : 1;
      if (kind === '#') current.id = name;
      else if (!kind) current.tag = name.toLowerCase();
      else if (LOAD_STATE.test(name)) loose = loading = true;
      else current.classes.push(name);
    } else if (rawAttr) {
      const name = unescapeCss(rawAttr).toLowerCase();
      weight += 256;
      if (LOAD_STATE.test(name)) loose = loading = true; else current.attrs.push(name);
      if (operator !== ']') {
        loose = true;
        ATTRIBUTE_REST.lastIndex = i;
        if (!ATTRIBUTE_REST.test(source)) return unreadable;
        i = ATTRIBUTE_REST.lastIndex;
      }
    } else if (colons) {
      const name = pseudoName.toLowerCase();
      if (/^(?:before|after)$/.test(name)) { pseudo = name; weight += 1; continue; }
      if (colons === '::' || /^first-(?:line|letter)$/.test(name)) {
        if (name.startsWith('-webkit-') || PSEUDO_ELEMENTS.has(name)) return null;
        return unreadable;
      }
      loose = true;
      if (!PSEUDO_CLASSES.has(name)) invalid = true;
      const end = paren ? closeParen(source, i) : i;
      if (end === -1) return unreadable;
      if (name !== 'where') weight += /^(?:is|not|has|-webkit-any)$/.test(name) ? roughWeight(source.slice(i, end)) : 256 + (paren ? roughWeight(source.slice(i, end)) : 0);
      i = end;
    }
  }
  compounds.push(current);
  if (compounds.length > MAX_COMPOUNDS) { compounds = compounds.slice(-MAX_COMPOUNDS); loose = true; }
  return { compounds, hasChild: compounds.some((x) => x.child), pseudo, weight, loose, invalid, loading };
}

function splitSelectors(prelude) {
  if (!prelude.includes('(')) return prelude.split(',');
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < prelude.length; i++) {
    if (prelude[i] === '(') depth++;
    else if (prelude[i] === ')') depth--;
    else if (prelude[i] === ',' && depth === 0) { parts.push(prelude.slice(start, i)); start = i + 1; }
  }
  return [...parts, prelude.slice(start)];
}

// Only a simple class on a span and a complete display declaration can prove a swap.
const CAPTION_SELECTOR = new RegExp(String.raw`^(?:button${SPACE}*>${SPACE}*)?(?:span)?\.[a-z_][\w-]*$`, 'i');
const REVEAL = new RegExp(`^${SPACE}*display${SPACE}*:${SPACE}*(?:inline|block|inline-block)${SPACE}*(?:!${SPACE}*important${SPACE}*)?$`, 'i');

// Appends the hiding-related rules of one stylesheet to `rules`, in source order.
function readStylesheet(css, state, rules) {
  const token = /[{};"'\\]|\/\*|\burl\((?!\s*["'])[^()"']*\)/gi; // an unquoted url() may hold `;`
  const stack = [{ rule: null, state, layered: false }];
  let segment = '', from = 0;
  const declare = (frame) => {
    const d = frame.rule && frame.state !== 'off' && readDeclaration(segment);
    if (d) {
      if (frame.width && d.prop === 'display' && REVEAL.test(segment)) d.reveal = (frame.caption ??= CAPTION_SELECTOR.test(frame.rule));
      rules.push({ prelude: frame.rule, state: frame.state, layered: frame.layered, block: frame, ...d });
    }
  };
  for (let m = token.exec(css); m; m = token.exec(css)) {
    const frame = stack[stack.length - 1];
    const ch = m[0];
    if (ch.length > 2) continue;
    if (ch === '\\') { token.lastIndex++; continue; }
    if (ch === '/*') {
      segment += css.slice(from, m.index);
      const end = css.indexOf('*/', m.index + 2);
      from = token.lastIndex = end === -1 ? css.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let end = css.indexOf(ch, m.index + 1);
      while (end !== -1 && css[end - 1] === '\\') end = css.indexOf(ch, end + 1);
      token.lastIndex = end === -1 ? css.length : end + 1;
      continue;
    }
    segment += css.slice(from, m.index);
    from = m.index + 1;
    // A stray brace, or a semicolon after a rule: the browser drops the next rule.
    if (ch === '}' ? stack.length === 1 : ch === ';' && !frame.rule && !/^\s*(?:<!--\s*)?@/.test(segment)) { segment = ch; continue; }
    if (ch === '{') {
      const prelude = trimCss(segment);
      const { rule, state, layered } = frame;
      if (!prelude || /^[};]/.test(prelude)) stack.push({ rule: null, state: 'off', layered });
      // Inside another rule a selector is relative to it. That link is not followed, so the rule may only show.
      else if (prelude[0] !== '@') stack.push({ rule: prelude, state: rule ? weaker(state, 'maybe') : state, layered, width: !rule && frame.width });
      else if (/^@media\b/i.test(prelude)) {
        const query = prelude.slice(6).trim();
        // A shared identity lets two captions switch in the same block without guessing interval coverage.
        stack.push({ rule, state: weaker(state, mediaState(query)), layered, width: !rule && state === 'on' && widthQuery(query) && Symbol() });
      } else if (/^@layer\b/i.test(prelude)) stack.push({ rule, state, layered: true });
      else stack.push({ rule, state: /^@(?:supports|container|scope)\b/i.test(prelude) ? weaker(state, 'maybe') : 'off', layered });
    } else {
      declare(frame);
      if (ch === '}' && stack.length > 1) stack.pop();
    }
    segment = '';
  }
  segment += css.slice(from);
  declare(stack[stack.length - 1]); // the end of the sheet closes an open rule
}

const NOT_RENDERED = /^(?:none|table-column(?:-group)?)$/; // a column box renders none of its content
const HIDES = /^(?:none|table-column(?:-group)?|hidden|collapse)$/;
const IMPORTANT = 2 ** 40, INLINE = 2 ** 39, LAYER_IMPORTANT = 2 ** 42;

// shortcut: matching work is capped so hostile stylesheets stay linear; past the cap the whole
// stylesheet counts as unread. A step stands for one comparison or lookup, and longer work is
// charged as more. Real pages reach 9e7 steps (a 3.7 MB saved page with 11,925 elements);
// raise the base if one needs more.
const MATCH_STEPS_PER_NODE = 50;
const MATCH_STEPS_BASE = 1e8;
// A matched rule costs many times a step (measured about 1 µs on a slow runner), so matches have
// their own cap. The 3.7 MB page has 2e5; the next heaviest saved page far fewer.
const MAX_MATCHED = 2e6;
// Entries one page may store (one per selector per kept declaration). Real pages need a few
// thousand (the heaviest of 160 measured: 5,172). A stylesheet above the cap is not used at all:
// half of it would hide, show or name elements the rest undoes. The page then says so (TOO_LARGE).
const MAX_CASCADE_ENTRIES = 200000;
// (declaration, selector) pairs looked at, stored or not: many selectors before many declarations
// multiply even when nothing is stored. Above this the stylesheet is not used either.
const MAX_CASCADE_PAIRS = 2e6;
const TOO_LARGE = Symbol('stylesheet too large');
// Within one declaration block an exact repeat of a declaration adds nothing, so thousands of
// repeats cost one entry. Only consecutive declarations of the same `{...}` merge: the same selector under another
// condition, after a nested block or in another stylesheet is another rule.
function lastDeclarations(rules) {
  const out = [];
  let run = null, first = null;
  // One at a time: a block may hold more declarations than a call takes arguments.
  const flush = () => { if (run) for (const rule of run.values()) out.push(rule); };
  for (const rule of rules) {
    if (!first || rule.block !== first.block) { flush(); run = new Map(); first = rule; }
    // The value is part of the key: a later value may be invalid and dropped by the browser, so
    // only exact repeats merge and differing values are all kept, as before.
    // JSON keeps the type: the number 1 (words) and the attribute list ["1"] must not collide.
    const key = JSON.stringify([rule.prop, rule.important, rule.value]);
    run.delete(key);
    run.set(key, rule);
  }
  flush();
  return out;
}
// `lim` holds the page's counters: every cascade of one page (its own and one per shadow tree) draws on them.
function buildCascade(sheets, lim) {
  const rules = [];
  for (const { css, media } of sheets) {
    const state = mediaState(media.trim());
    if (state !== 'off') readStylesheet(css, state, rules);
  }
  const index = new Map(); // '#id' | '.class' | 'tag' | '*' -> selectors whose last compound needs it
  // A skipped hide can defeat a replacement label. Save only its lookup key.
  // When the shared cap fills, stop clearing reviews, without dropping other rules.
  const uncertain = new Set();
  const parsed = new Map(); // prelude -> its selectors; a list the browser may drop is loose as a whole
  const selectorsOf = (prelude) => {
    if (!parsed.has(prelude)) {
      const list = splitSelectors(prelude).map(parseSelector).filter(Boolean);
      parsed.set(prelude, list.some((x) => x.invalid) ? list.map((x) => ({ ...x, loose: true })) : list);
    }
    return parsed.get(prelude);
  };
  for (const { prelude, layered, block, ...declaration } of lastDeclarations(rules)) {
    for (const selector of selectorsOf(prelude)) {
      if (++lim.pairs > MAX_CASCADE_PAIRS) return TOO_LARGE;
      const isContent = declaration.prop === 'content';
      if (isContent && !selector.pseudo) continue;
      // shortcut: layers are not ordered. A layered rule loses to any rule outside a layer, and
      // among layered rules showing wins; order them when real pages hide much content in layers.
      const shows = !isContent && !HIDES.test(declaration.value);
      const state = selector.loose || (layered && shows) ? 'maybe' : declaration.state;
      // Keep a width-dependent display:none only as name evidence. It never hides the element.
      const width = !layered && !selector.loose && !selector.pseudo && declaration.prop === 'display' && block.width;
      const widthHide = declaration.value === 'none' && width;
      const weight = !layered ? selector.weight : shows && declaration.important ? LAYER_IMPORTANT : -0.5;
      const { id, classes, tag, attrs } = selector.compounds[selector.compounds.length - 1];
      if (isContent && selector.loose && id === null && !classes.length && !tag && !attrs.length) continue; // nothing ties it to an element
      const key = id !== null ? `#${id}` : classes.length ? `.${classes[0]}` : tag || '*';
      if (state === 'maybe' && !isContent && !shows && (!selector.pseudo || selector.loading) && !widthHide) {
        if (lim.doubts < MAX_CASCADE_ENTRIES && !uncertain.has(key)) { uncertain.add(key); lim.doubts++; }
        continue;
      }
      if (lim.order >= MAX_CASCADE_ENTRIES) return TOO_LARGE; // counted where an entry is really stored
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ ...declaration, ...selector, state, weight, widthHide, reveal: declaration.reveal && width, order: lim.order++ });
    }
  }
  const fits = (el, c) => {
    // Comparing a long id or tag name costs as much as it is long.
    lim.budget -= 1 + c.classes.length + c.attrs.length + (c.long ??= ((c.id?.length || 0) + (c.tag?.length || 0) + c.classes.join('').length + c.attrs.join('').length) >>> 5);
    return lim.budget > 0 && (!c.tag || c.tag === el.tag) && (c.id === null || el.attrs.get('id') === c.id)
      && c.attrs.every((a) => el.attrs.has(a)) && c.classes.every((k) => classesOf(el).has(k));
  };
  const classesOf = (el) => (el.classes ??= new Set(htmlTokens(el.attrs.get('class'))));
  // `el` fits compound i; do its ancestors fit the ones before it? Recursion depth <= MAX_COMPOUNDS.
  const contextFits = (el, { compounds, hasChild }, i) => {
    if (i === 0) return true;
    for (let up = el.parent; up && lim.budget > 0; up = up.parent) {
      if (up.root === up) return false; // the root of a shadow tree: a selector does not cross it
      if (fits(up, compounds[i - 1])) {
        if (contextFits(up, { compounds, hasChild }, i - 1)) return true;
        if (!hasChild) return false; // the nearest fit leaves the most ancestors: a farther one cannot do better
      }
      if (compounds[i].child) return false;
    }
    return false;
  };
  if (index.size === 0) return null;
  const match = (el) => {
    const found = [];
    // shortcut: expand beyond direct button text when other controls reproduce this loss.
    const caption = el.text && !el.foreign && el.parent?.tag === 'button' && !el.parent.foreign && !el.parent.attrs.has('role');
    const id = el.attrs.get('id');
    for (const key of [id && `#${id}`, ...[...classesOf(el)].map((k) => `.${k}`), el.tag, '*']) {
      if (caption && (lim.doubts >= MAX_CASCADE_ENTRIES || uncertain.has(key))) found.uncertain = true;
      for (const rule of (key && index.get(key)) || []) {
        const last = rule.compounds.length - 1;
        if (rule.widthHide && !caption) lim.budget--;
        else if (fits(el, rule.compounds[last]) && contextFits(el, rule, last)) {
          found.push(rule);
          lim.budget -= 4; // a match is sorted and applied, which a miss is not
          if (++lim.matched > MAX_MATCHED) lim.budget = 0;
          if (Array.isArray(rule.value)) lim.budget -= 2 * rule.value.length; // two passes of one lookup per attr() name
        }
        if (lim.budget <= 0) return []; // a rule that shows the element may be among the unread ones
      }
    }
    return found.sort((x, y) => x.order - y.order);
  };
  match.spent = () => lim.budget <= 0;
  return match;
}

// Winning display/visibility for one element, and what its pseudo-elements add to a name.
// `hidden` acts like the browser's own stylesheet: any author display value overrides it. A rule
// that may or may not apply (state 'maybe': a width query, @supports, a loose selector) counts
// only when it would SHOW the element: hidden means hidden in every known state, so
// `class="hidden md:block"` stays visible. For a name that is the unsafe side, so `unsure` says
// that a 'maybe' rule could decide otherwise: text in there is no certain name.
const slot = (value) => ({ weight: -1, value, shown: -2, hid: -2 });
const box = () => ({ display: slot(''), visibility: slot(''), content: slot(NOTHING), maybeText: false });
const isGone = (b) => NOT_RENDERED.test(b.display.value) && b.display.shown < b.display.weight;
const visibilityOf = ({ visibility: v }) => (v.shown >= 0 && v.shown >= v.weight ? 'visible' : v.value);
const isHiddenValue = (value) => /^(?:hidden|collapse)$/.test(value);
const isUnsure = (b) => (NOT_RENDERED.test(b.display.value) ? !isGone(b) : b.display.hid >= b.display.weight)
  || (isHiddenValue(b.visibility.value) ? visibilityOf(b) === 'visible' : b.visibility.hid >= b.visibility.weight);
function generatedBy(b) {
  if (isGone(b) || isHiddenValue(visibilityOf(b))) return NOTHING;
  const { value, weight, hid } = b.content;
  // An icon that is there without the uncertain rules: they only swap or hide it.
  if (value === ICON && !NOT_RENDERED.test(b.display.value) && !isHiddenValue(b.visibility.value)) return ICON;
  if (value !== NOTHING && (isUnsure(b) || hid >= weight)) return UNSURE;
  return value !== WORDS && b.maybeText ? UNSURE : value;
}
// What attr(name) gives on this element. Read once: every matching rule asks, and a value may be long.
function kindOf(el, name) {
  // Only for an attribute the element has: a page may ask every element for a thousand absent names.
  if (!el.attrs.has(name)) return hasValue(el, name) ? WORDS : hasIconValue(el, name) ? ICON : NOTHING;
  el.kinds ||= new Map();
  if (!el.kinds.has(name)) el.kinds.set(name, hasValue(el, name) ? WORDS : hasIconValue(el, name) ? ICON : NOTHING);
  return el.kinds.get(name);
}

function resolveHiding(el, cascade, hiddenAttribute) {
  const boxes = { '': box(), before: box(), after: box() };
  let widthHide = -2, hideAt, revealAt, ambiguous = false;
  if (hiddenAttribute) boxes[''].display.value = 'none';
  const apply = (d, base, target) => {
    const weight = base + (d.important && base > -1 && base < LAYER_IMPORTANT ? IMPORTANT : 0);
    if (d.widthHide) {
      // More than one hiding condition cannot be covered by a single switch.
      if (hideAt && hideAt !== d.widthHide) ambiguous = true;
      hideAt = d.widthHide;
      widthHide = Math.max(widthHide, weight);
      return;
    }
    if (target === boxes['']) {
      if (d.reveal && !revealAt && weight >= target.display.weight) revealAt = d.reveal;
      else if (d.prop !== 'display' || d.state === 'maybe' || d.value !== 'none' || revealAt) ambiguous = true;
      if (d.prop === 'display' && d.state !== 'maybe' && weight >= widthHide) widthHide = -2;
    }
    const best = target[d.prop];
    const value = !Array.isArray(d.value) ? d.value : d.value.some((name) => kindOf(el, name) === WORDS) ? WORDS : d.value.some((name) => kindOf(el, name) === ICON) ? ICON : NOTHING;
    if (d.state !== 'maybe') { if (weight >= best.weight) Object.assign(best, { weight, value }); } else if (d.prop === 'content' ? value === NOTHING : HIDES.test(value)) best.hid = Math.max(best.hid, weight);
    else if (d.prop === 'content') target.maybeText = true;
    else best.shown = Math.max(best.shown, weight);
  };
  const matches = cascade && cascade(el);
  if (matches) for (const rule of matches) apply(rule, rule.weight, boxes[rule.pseudo]);
  const style = el.attrs.get('style');
  if (style) for (const source of style.split(';')) { const d = readDeclaration(source); if (d && d.prop !== 'content') apply(d, INLINE, boxes['']); }
  const own = boxes[''];
  // Only the simple two-state case can clear a review. Unread or conflicting
  // rules on either caption leave the width warning in place.
  const canSwap = !ambiguous && !matches?.uncertain;
  return {
    generated: [boxes.before, boxes.after].map(generatedBy),
    gone: isGone(own),
    unsure: isUnsure(own),
    conditionalText: widthHide >= own.display.weight && (canSwap && !revealAt && !own.display.value ? hideAt : true),
    replacement: canSwap && !hideAt && own.display.value === 'none' && revealAt,
    byCss: isGone(own) && own.display.weight > -1,
    visibility: visibilityOf(own),
  };
}

// ---- tree construction ---------------------------------------------------------------

const VOID = new Set(words('area base br col embed hr img input link meta param source track wbr'));
const RAW = new Set(words('textarea title xmp iframe noembed noframes script style plaintext noscript')); // noscript: scripting is on
const INERT = new Set(words('script style noscript template'));
const NO_FALLBACK = new Set(words('iframe noembed noframes object video audio datalist')); // fallback content is not rendered
const SVG_UNRENDERED = new Set(words('desc metadata defs symbol'));
// The HTML "special" category, the stop set for li/dd and close-tag walks.
const SPECIAL = new Set(words('address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp'));
const SCOPE = words('applet caption html table td th marquee object template foreignobject');
const P_CLOSERS = new Set(words('address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p pre search section summary table ul'));
const CLOSE_SCOPED = new Set(words('address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section summary ul dd dt form'));
const TABLE_PARTS = new Set(words('td th tr tbody thead tfoot caption table colgroup'));
const TABLE_LEVELS = new Set(words('table tbody thead tfoot tr'));
const TABLE_CONTENT = new Set([...TABLE_PARTS, ...words('col style script template form')]);
const HEADINGS = words('h1 h2 h3 h4 h5 h6');
const SHADOW_HOSTS = new Set(words('article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span'));
const FORM_END = new Set(words('dd dt li optgroup option p rb rp rt rtc'));
const ROOT_TAGS = new Set(words('html head body'));
const FORMATTING = new Set(words('a b big code em font i nobr s small strike strong tt u'));
const BREAKOUT = new Set(words('b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var')); // leave svg/math
const TEXT_INTEGRATION = new Set(words('foreignobject desc title mi mo mn ms mtext annotation-xml'));
const LABELABLE = new Set(words('button input meter output progress select textarea'));
// Start tags that end an open element of the listed names, unless a boundary element is nearer.
// An open <caption> or <colgroup> ends at the next table part.
const IN_TABLE = ['table', 'template'], TABLE_TOP = ['caption', 'colgroup'];
const CELL = { ends: ['td', 'th'], within: IN_TABLE };
const ROW_GROUP = { ends: ['tbody', 'thead', 'tfoot'], within: IN_TABLE };
const IMPLIED_END = new Map(Object.entries({
  td: CELL, th: CELL, tr: { ends: ['tr'], within: IN_TABLE }, tbody: ROW_GROUP, thead: ROW_GROUP, tfoot: ROW_GROUP,
  option: { ends: ['option'], within: ['select', 'datalist', 'template'] }, optgroup: { ends: ['optgroup'], within: ['select', 'template'] },
  button: { ends: ['button'], within: SCOPE }, body: { ends: ['head'], within: ['template'] },
}));

const isComponentName = (raw) => /^[A-Z]|\./.test(raw);

// Stack of open elements with O(1) "nearest open X" lookups, so no tag walks a deep stack.
function openElements() {
  const stack = [], at = new Map(), specials = [], hardSpecials = [];
  const nearest = (tag) => { const list = at.get(tag); return list && list.length ? list[list.length - 1] : -1; };
  const top = (list) => (list.length ? list[list.length - 1] : -1);
  return {
    stack, nearest,
    current: () => stack[stack.length - 1] || null,
    nearestOf: (tags) => tags.reduce((best, tag) => Math.max(best, nearest(tag)), -1),
    nearestSpecial: () => top(specials),
    nearestHardSpecial: () => top(hardSpecials), // special other than address, div and p
    push(el) {
      const i = stack.push(el) - 1;
      if (!at.has(el.tag)) at.set(el.tag, []);
      at.get(el.tag).push(i);
      if (!SPECIAL.has(el.tag)) return;
      specials.push(i);
      if (el.tag !== 'address' && el.tag !== 'div' && el.tag !== 'p') hardSpecials.push(i);
    },
    // Takes one element off the stack and leaves those opened inside it.
    remove(i) { const rest = stack.slice(i + 1); this.popTo(i); for (const el of rest) this.push(el); },
    popTo(i) {
      while (stack.length > i) {
        at.get(stack.pop().tag).pop();
        if (top(specials) === stack.length) specials.pop();
        if (top(hardSpecials) === stack.length) hardSpecials.pop();
      }
    },
  };
}

// Index of the open element an end tag closes, or -1 when the tag is stray.
function endTagTarget(open, tag) {
  if (TABLE_PARTS.has(tag)) { const i = open.nearest(tag); return i >= open.nearestOf(tag === 'table' ? ['html', 'template'] : ['html', 'table', 'template']) ? i : -1; }
  if (tag === 'template' || FORMATTING.has(tag)) return open.nearest(tag);
  const inScope = (i, extra = []) => (i >= 0 && i >= open.nearestOf([...SCOPE, ...extra]) ? i : -1);
  if (CLOSE_SCOPED.has(tag)) return inScope(open.nearest(tag));
  if (tag === 'li') return inScope(open.nearest('li'), ['ol', 'ul']);
  if (tag === 'p') return inScope(open.nearest('p'), ['button']);
  if (HEADINGS.includes(tag)) return inScope(open.nearestOf(HEADINGS));
  const i = open.nearest(tag);
  return i >= open.nearestSpecial() ? i : -1;
}

// Closes whatever a start tag implicitly ends (<li> after an open <li>, a block inside <p>, …).
function closeImplied(open, tag, plain) {
  if (tag === 'li' || tag === 'dd' || tag === 'dt') {
    const i = open.nearestOf(tag === 'li' ? ['li'] : ['dd', 'dt']);
    if (i >= 0 && i === open.nearestHardSpecial()) open.popTo(i);
  }
  if (P_CLOSERS.has(tag)) { const i = endTagTarget(open, 'p'); if (i >= 0) open.popTo(i); }
  if (tag === 'a' || tag === 'nobr') { // neither nests in itself
    const i = open.nearest(tag);
    if (i < 0 || open.stack[i].foreign) return;
    if (i > open.nearestSpecial()) open.popTo(i);
    else if (plain && i > 0 && i > open.nearestOf(SCOPE)) {
      // Blocks are open inside the old <a>: the parser ends the <a>, moves the blocks out of it
      // one under the other, and drops the inline elements between them.
      // shortcut: the copies of the <a> it puts around each block's earlier content are left out.
      const blocks = open.stack.slice(i + 1).filter((el) => SPECIAL.has(el.tag));
      let parent = open.stack[i - 1];
      open.popTo(i);
      for (const block of blocks) { block.parent = parent; open.push(block); parent = block; }
    }
  }
  if (tag === 'caption' || tag === 'colgroup' || (tag === 'col' && open.current()?.tag !== 'colgroup')) { // they belong to the table itself
    const table = open.nearest('table');
    if (table >= 0 && table > open.nearest('template')) open.popTo(table + 1);
  }
  if (TABLE_PARTS.has(tag) && tag !== 'table') { const i = open.nearestOf(TABLE_TOP); if (i >= 0 && i > open.nearestOf(IN_TABLE)) open.popTo(i); }
  const rule = IMPLIED_END.get(tag);
  if (rule) { const i = open.nearestOf(rule.ends); if (i >= 0 && i > open.nearestOf(rule.within)) open.popTo(i); }
}

const BOUND_NAME = /^(?::|v-bind:|x-bind:|ng-attr-|bind:|\[(?:attr\.)?|\{\s*)([\w-]+)(?:\.[\w.]+)?\s*[\]}]?$/;
const BOUND_CONTENT = /^(?:v-html|v-text|v-t|bind:(?:textcontent|innerhtml|innertext)|x-html|x-text|ng-bind(?:-html|-template)?|data-bind|dangerouslysetinnerhtml|\[(?:innerhtml|innertext|textcontent)\])$/;
// Decodes the attributes and notes what is bound to an expression: el.bound (attribute names),
// el.spread (any attribute may be set), el.dynamicContent (text is filled in at run time).
function readAttributes(el, components) {
  for (const [name, raw] of el.attrs) {
    let value = decodeCommonEntities(raw, true);
    if (components && value[0] === '{') {
      const literal = /^\{\s*(?:(["'`])([^"'`{}$]*)\1|(true|false))\s*\}$/.exec(value); // {"x"} and {true} are static
      if (literal?.[3] === 'false') { el.attrs.delete(name); continue; }
      if (literal) value = literal[2] ?? literal[3];
    }
    if (value !== raw) el.attrs.set(name, value);
    const bound = BOUND_NAME.exec(name);
    if (BOUND_CONTENT.test(name) || (components && name === 'children')) el.dynamicContent = true;
    else if (bound) (el.bound ||= new Set()).add(bound[1]);
    else if (name[0] === '{' || name.includes(DYNAMIC) || name === 'v-bind' || name === 'x-bind') el.spread = true;
  }
}

// shortcut: markup inside a `{…}` value is read as a fragment of its own, this many levels deep,
// so nested values stay linear. Raise it if real components nest deeper.
const MAX_FRAGMENT_DEPTH = 8;

// Start tags that sit in <head>, so they do not start the body.
const BEFORE_BODY = new Set(words('html head body frameset title style meta link script base noscript template'));
const ROW_GROUPS = new Set(words('tbody thead tfoot'));

// `host` is the element whose attribute value holds this fragment ({ el, label, depth }).

function buildTree(source, components, tree = { nodes: [], sheets: [], labels: [], html: null, title: null, body: null, impliedHtml: null }, base = 0, host = null) {
  const { nodes, sheets, labels } = tree;
  const open = openElements();
  // The HTML parser adds <html>, <body>, <tbody> and <tr> where their tags are left out, and selectors
  // match that tree. Only a whole .html file is read this way, not a component or an attribute's markup.
  // shortcut: no implied <head> or <colgroup>, and text alone does not start the body; add them if a rule comes to depend on them.
  const implies = !components && !host;
  const newElement = (tag, rawTag, component, attrs, from, to, parent, inForeign) => ({
    tag, rawTag, component, attrs, index: from, end: to, parent, foreign: inForeign, math: false,
    tpl: parent ? (parent.tag === 'template' && !parent.foreign ? parent : parent.tpl) : null, // the nearest HTML <template> around it
    inTemplate: !!parent && parent.inTemplate, inert: !!parent && parent.inert, root: parent ? parent.root : null,
    text: 0, icons: 0, generated: 0, unsureText: 0, textAt: -1, host: parent ? null : host && host.el, blankText: tag === 'br' ? 1 : 0, closed: false, label: null, control: null,
    bound: null, kinds: null, spread: false, dynamicContent: false, dynText: 0, dyn: 0, wholeDyn: 0, classes: null,
    gone: false, unrendered: false, byCss: false, invisible: false, hidden: false, unsure: false, unsureIn: null, names: 0, plain: 0, whole: 0, blanks: 0, unusable: 0,
  });
  const imply = (tag, at) => { const el = newElement(tag, tag, false, new Map(), at, at, open.current(), false); el.implied = true; nodes.push(el); open.push(el); return el; };
  const written = (el, attrs) => {
    const extra = { attrs };
    readAttributes(extra, components);
    for (const [k, v] of extra.attrs) if (!el.attrs.has(k)) el.attrs.set(k, v);
    if (extra.spread) el.spread = true;
    if (extra.dynamicContent) el.dynamicContent = true;
    for (const name of extra.bound || []) (el.bound ||= new Set()).add(name);
  };
  // The first tag outside <head> starts the body, and <html> before it.
  const startBody = (tag, at) => {
    if (!open.stack.length && tag !== 'html' && !tree.html && !tree.impliedHtml) tree.impliedHtml = imply('html', at);
    if (tree.body || BEFORE_BODY.has(tag) || !open.stack.length) return;
    const head = open.nearest('head');
    if (head >= 0) open.popTo(head);
    tree.body = imply('body', at);
    if (head >= 0) tree.body.written = true; // a page with a written <head> is no partial
  };
  const foreign = () => { const el = open.current(); return !!el && el.foreign && !TEXT_INTEGRATION.has(el.tag); };
  const reader = { comments: true, braces: components, end: source.length, raw: false, foreign };
  // Stray content directly inside table markup is moved out, in front of the table.
  const parentFor = (tag) => {
    const el = open.current();
    if (components || !el || el.foreign || !TABLE_LEVELS.has(el.tag) || TABLE_CONTENT.has(tag)) return el;
    const table = open.nearest('table');
    return table > open.nearest('template') ? open.stack[table].parent : el;
  };
  const wrappingLabel = () => { const i = open.nearest('label'); return i >= 0 ? open.stack[i] : host && host.label; };
  const addText = (from, to) => {
    let el = open.current();
    if (to <= from) return;
    // Text outside <head> starts the body as a tag does.
    if (implies && !tree.body && (!el || ((el.tag === 'html' || el.tag === 'head') && !el.foreign)) && !isBlank(decodeCommonEntities(source.slice(from, to)))) { startBody('', base + from); el = open.current(); }
    if (!el) return;
    if (el.tag === 'style' && !el.math && (!el.tpl || el.tpl.root === el.tpl)) sheets.push({ root: el.root, css: source.slice(from, to), media: el.attrs.get('media') || '', type: el.attrs.get('type') || '' });
    if (el.inert) return;
    const text = decodeCommonEntities(source.slice(from, to));
    if (isBlank(text)) {
      if (!HTML_BLANK.test(text)) el.blankText = 1;
      return;
    }
    el = parentFor('');
    if (!el) return;
    if (isIconOnly(text)) el.icons += 1; else el.text += 1;
    if (isExpression(text)) el.dynText += 1;
    if (el.textAt === -1 && !components && !text.includes(DYNAMIC)) el.textAt = base + from;
  };
  let last = 0, form = null; // the one open <form> outside templates: the parser ignores another until </form>
  for (const tok of scanTags(source, [], reader)) {
    addText(last, tok.index);
    last = tok.end;
    reader.raw = false;
    if (tok.comment) continue;
    const { close, rawTag, attrs, selfClosing, index, end, fragments } = tok;
    // A <Label> component is taken for the label it almost always renders.
    const component = components && isComponentName(rawTag) && rawTag !== 'Label';
    let tag = component ? rawTag : rawTag.toLowerCase();
    if (close) {
      const label = tag === 'label' ? open.nearest('label') : -1;
      if (label >= 0) open.stack[label].closed = true; // written, even where the parser defers it past a block
      if (implies && (tag === 'body' || tag === 'html') && !foreign()) { if (open.nearest('template') < 0) { startBody('', base + index); if (tree.body) tree.body.written = true; } continue; } // and its end tag makes the file a page // both stay open: what follows still lands in the body. shortcut: a misnested <a> or <nobr> left open before </body> stays open, handle it when formatting elements are reparented
      const target = endTagTarget(open, tag);
      // </form> closes only the form: what is still open inside it stays open.
      if (tag === 'form' && !components && open.nearest('template') < 0) {
        const at = form && endTagTarget(open, 'form') >= 0 ? open.stack.lastIndexOf(form) : -1;
        form = null;
        if (at >= 0 && at >= open.nearestOf(SCOPE)) {
          while (FORM_END.has(open.current().tag)) open.popTo(open.stack.length - 1);
          if (at < open.stack.length) open.remove(at);
        }
      } else if (target >= 0) open.popTo(target);
      continue;
    }
    if (foreign() && BREAKOUT.has(tag)) while (foreign()) open.popTo(open.stack.length - 1);
    const inside = foreign();
    const inForeign = inside || tag === 'svg' || tag === 'math';
    if (inForeign && !inside && implies && !open.current()?.inert) startBody(tag, base + index); // an <svg> starts the body too
    if (!inForeign) {
      if (tag === 'image' && !components) tag = 'img';
      if (tag === 'html' && tree.html && !open.current()?.inert) { // a second <html> only adds missing attributes
        written(tree.html, attrs);
        continue;
      }
      // Table parts outside a table are dropped (a component may well start at <tr>).
      if (!components && tag !== 'table' && (TABLE_PARTS.has(tag) || tag === 'col') && open.nearest('table') < 0 && open.nearest('template') < 0) { if (implies && !open.current()?.inert) startBody('', base + index); continue; }
      if (implies && ROOT_TAGS.has(tag) && open.nearest('template') >= 0) continue; // ignored inside any template
      if (!components && tag === 'form' && form && open.nearest('template') < 0) continue;
      if (implies && !open.current()?.inert) {
        // A tag written after its element was implied only adds its attributes.
        if (tag === 'html' && tree.impliedHtml && !tree.html) { written(tree.impliedHtml, attrs); tree.html = tree.impliedHtml; continue; }
        if (tag === 'body' && tree.body) { written(tree.body, attrs); tree.body.written = true; continue; }
        if (tag === 'head' && (tree.body || tree.head)) { if (tree.body) tree.body.written = true; continue; } // the parser ignores a second <head>, and any once the body has started
        startBody(tag, base + index);
      }
      closeImplied(open, tag, !components);
      if (!components && HEADINGS.includes(tag) && HEADINGS.includes(open.current()?.tag)) open.popTo(open.stack.length - 1); // a heading does not nest in a heading
      if (implies && (tag === 'tr' || tag === 'td' || tag === 'th')) {
        if (open.current()?.tag === 'table') imply('tbody', base + index);
        if (tag !== 'tr' && ROW_GROUPS.has(open.current()?.tag)) imply('tr', base + index);
      }
    }
    const parent = parentFor(tag);
    const el = newElement(tag, rawTag, component, attrs, base + index, base + end, parent, inForeign);
    el.math = inside ? !!parent?.math : tag === 'math'; // the namespace changes only where foreign content starts
    readAttributes(el, components);
    if (tag === 'template' && !inForeign) {
      el.inTemplate = true;
      // A component's <template> is its markup, and a declarative shadow root is rendered.
      // Only the first such <template> of an element that may host a shadow tree becomes one.
      const hosted = !!parent && !parent.shadow && !inForeign && (SHADOW_HOSTS.has(parent.tag) || parent.tag.includes('-'));
      if (!components && !(hosted && /^(?:open|closed)$/i.test(attrs.get('shadowrootmode') || ''))) el.inert = true;
      else if (!components) { el.root = el; parent.shadow = true; } // its own <style> elements apply inside it, the page's do not
    } else if (INERT.has(tag) && !(tag === 'template' && el.math)) el.inert = true; // MathML shows what its `template` holds, svg does not
    if (!el.inert && !inForeign) {
      if (tag === 'html') tree.html ||= el;
      if (tag === 'body') tree.body ||= el;
      if (tag === 'head') tree.head ||= el;
      if (tag === 'title') tree.title ||= el;
      if (tag === 'label') labels.push(el);
      const label = wrappingLabel();
      if (label && (component || tag === 'slot' || tag === 'component' || tag.includes('-'))) label.mayHoldText = true;
      if (label && LABELABLE.has(tag)) {
        el.label = label;
        if (!el.label.attrs.has('for') && !(tag === 'input' && /^hidden$/i.test(attrs.get('type') || ''))) el.label.control ||= el;
      }
    }
    nodes.push(el);
    const depth = host ? host.depth + 1 : 1;
    if (fragments && depth <= MAX_FRAGMENT_DEPTH) {
      for (const [from, to] of fragments) buildTree(source.slice(from, to), components, tree, base + from, { el, label: wrappingLabel(), depth });
    }
    if (inForeign ? selfClosing : VOID.has(tag) || (components && selfClosing)) continue;
    if (!components && !inForeign && tag === 'form' && open.nearest('template') < 0) {
      form = el;
      if (TABLE_LEVELS.has(open.current()?.tag)) continue; // a <form> directly in table markup holds nothing
    }
    open.push(el);
    reader.raw = !inForeign && RAW.has(tag);
  }
  addText(last, reader.end);
  return tree;
}

// ---- hiding and names ----------------------------------------------------------------

const isAriaHidden = (el) => (el.attrs.get('aria-hidden') || '').trim().toLowerCase() === 'true';

const isJudgedKind = (el) => (/^(?:button|textarea|select|img|iframe|ul|ol)$/.test(el.tag) || (el.tag === 'a' && el.attrs.has('href'))
  || (el.tag === 'input' && !/^hidden$/i.test(el.attrs.get('type') || '')) || /^(?:button|link)$/.test(roleOf(el))) && !el.foreign && !el.inert;

// One cascade for the page and one for each shadow tree that has a <style> of its own.
function scopedCascade(css, nodeCount) {
  const byRoot = new Map();
  for (const sheet of css) { if (!byRoot.has(sheet.root)) byRoot.set(sheet.root, []); byRoot.get(sheet.root).push(sheet); }
  const lim = { order: 0, pairs: 0, matched: 0, doubts: 0, budget: MATCH_STEPS_BASE + nodeCount * MATCH_STEPS_PER_NODE };
  const built = new Map();
  for (const [root, list] of byRoot) {
    const one = buildCascade(list, lim);
    if (one === TOO_LARGE) return TOO_LARGE;
    if (one) built.set(root, one);
  }
  if (!built.size) return null;
  // The <template> that declares a shadow tree is no element of it: no rule matches it.
  const match = (el) => { const one = el.root !== el && built.get(el.root); return one ? one(el) : []; };
  match.spent = () => lim.budget <= 0;
  return match;
}

function markHidden(nodes, sheets, components) {
  // `hidden={busy}` in a component may be either, so it hides nothing.
  const isSet = (el, name) => el.attrs.has(name) && !(components && el.attrs.get(name)[0] === '{');
  // A component's classes are usually toggled at run time, so only its inline state counts.
  const css = components ? [] : sheets.filter((s) => !s.type || /^\s*text\/css\s*$/i.test(s.type));
  const built = css.length ? scopedCascade(css, nodes.length) : null;
  if (built && built !== TOO_LARGE && resolveAll(nodes, built, false, isSet, components)) return false;
  // Too large to index, or matching ran out of steps part way: read the page again without the stylesheet.
  resolveAll(nodes, null, !!built, isSet, components);
  return !!built;
}

// false: the cascade ran out of steps, and what it marked so far covers only part of the page.
function resolveAll(nodes, cascade, unread, isSet, components) {
  const counted = [];
  for (const el of nodes) {
    const up = el.parent || el.host;
    // With the stylesheet unread, `hidden` proves nothing: one of its rules may show the element.
    const own = resolveHiding(el, cascade, isSet(el, 'hidden') && !unread);
    if (cascade && cascade.spent()) { // take back the generated content counted so far
      for (const [seen, kind] of counted) if (kind === ICON) seen.icons -= 1; else if (kind === UNSURE) seen.unsureText -= 1; else { seen.text -= 1; seen.generated -= 1; }
      return false;
    }
    // A page that hides its whole <html> or <body> shows it again from a script.
    if ((el.tag === 'html' || el.tag === 'body') && !el.foreign && !el.attrs.has('hidden')) { own.gone = own.byCss = false; own.visibility = ''; }
    el.unrendered = (!!up && up.unrendered) || own.gone
      || (el.tag === 'title' && !el.foreign); // never rendered, though document.title reads it
    el.gone = (!!up && up.gone) || el.unrendered || isSet(el, 'inert') || isAriaHidden(el);
    el.invisible = own.visibility && own.visibility !== 'inherit' ? isHiddenValue(own.visibility) : !!up && up.invisible;
    el.byCss = own.byCss || (!!up && up.byCss);
    el.hidden = el.gone || el.invisible;
    el.conditionalText = own.conditionalText;
    // shortcut: only a sibling span with literal text can take over. Extend with evidence for other sources.
    if (own.replacement && el.tag === 'span' && el.parent?.tag === 'button' && !el.foreign && !el.inert && !el.hidden
      && el.text > el.dynText && !el.attrs.has('hidden') && !el.attrs.has('role') && !el.attrs.has('aria-labelledby') && !el.attrs.has('aria-label')) {
      el.parent.replacement = own.replacement;
    }
    el.unsure = own.unsure || (components && ['hidden', 'inert'].some((name) => el.attrs.has(name) && !isSet(el, name)));
    el.unsureIn = el.unsure ? el : up && up.unsureIn;
    if (VOID.has(el.tag) || RAW.has(el.tag) || el.tag === 'select' || el.foreign) continue;
    for (const kind of own.generated) {
      if (kind === ICON) el.icons += 1; else if (kind === UNSURE) el.unsureText += 1; else if (kind === WORDS) { el.text += 1; el.generated += 1; } else continue;
      counted.push([el, kind]);
    }
  }
  return true;
}

const ROLES = new Set(words('alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img image insertion link list listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript suggestion superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem'));
// The first role a browser recognises, '' when there is none.
export const roleOf = (el) => (el.attrs.has('role') && htmlTokens(el.attrs.get('role')).map((r) => r.toLowerCase()).find((r) => ROLES.has(r))) || '';

// role=none/presentation, unless focus or an ARIA attribute makes the browser ignore it.
export function isPresentational(el) {
  if (!/^(?:none|presentation)$/.test(roleOf(el)) || el.attrs.has('tabindex')) return false;
  for (const name of el.attrs.keys()) if (name.startsWith('aria-') && name !== 'aria-hidden') return false;
  return true;
}

// The attribute holds words, or is bound to an expression.
const hasIconValue = (el, name) => el.attrs.has(name) && isIconOnly(el.attrs.get(name));
export const hasValue = (el, name) => (!isBlank(el.attrs.get(name)) && !hasIconValue(el, name)) || !!(el.bound && el.bound.has(name));

// Name sources that only an expression fills in: they may give a name, but nothing here proves it.
const EXPRESSIONS = new RegExp(`${DYNAMIC}+|\\{\\{[^{}]*\\}\\}|\\{[^{}]*\\}`, 'g');
// Braces nest (`{format({ label })}`), so the innermost pairs go first. shortcut: four levels, deeper nesting counts as words.
const withoutExpressions = (value) => { let out = value; for (let i = 0; i < 4 && out.includes('{'); i++) out = out.replace(EXPRESSIONS, ''); return out.replace(EXPRESSIONS, ''); };
const isExpression = (value) => !!value && /[{\uFDD0]/.test(value) && isBlank(withoutExpressions(value));
const NAME_SOURCES = ['aria-label', 'aria-labelledby', 'title', 'alt', 'value'];
const dynamicSources = (el) => NAME_SOURCES.filter((name) => (el.bound && el.bound.has(name)) || isExpression(el.attrs.get(name))).length
  + (el.dynamicContent ? 1 : 0) + el.dynText;

// How many name sources the element itself holds: label, tooltip, image alternative, text, value.
function ownSources(el) {
  const label = hasValue(el, 'aria-label') ? 1 : 0;
  if (el.tag === 'img' && !el.foreign) {
    if (isPresentational(el)) return label;
    if (hasValue(el, 'alt')) return label + 1;
    return label + (!el.attrs.has('alt') && hasValue(el, 'title') ? 1 : 0);
  }
  const type = el.tag === 'input' ? (el.attrs.get('type') || '').toLowerCase() : null;
  const value = type !== null && !/^(?:checkbox|radio|hidden|image|password)$/.test(type) && hasValue(el, 'value') ? 1 : 0;
  const alt = type === 'image' && hasValue(el, 'alt') ? 1 : 0;
  const text = !NO_FALLBACK.has(el.tag) ? el.text + (el.dynamicContent ? 1 : 0) : 0;
  return label + (hasValue(el, 'title') ? 1 : 0) + value + alt + text;
}

// Sources that are there but give no usable name: icon-font characters, the tooltip of an image
// whose alt is empty, and text that may not be there (generated, in an element that may be
// hidden, or in the markup a component gets as a property).
const isUnsureName = (el) => el.unsure || (!el.parent && !!el.host);
const NAME_ATTRIBUTES = ['aria-label', 'title', 'alt'];
const unusableSources = (el) => el.icons + el.unsureText + (isUnsureName(el) && el.plain > 0 ? 1 : 0) + NAME_ATTRIBUTES.filter((name) => hasIconValue(el, name)).length
  + (el.tag === 'img' && el.attrs.has('alt') && !hasValue(el, 'alt') && hasValue(el, 'title') ? 1 : 0);

// Where a name from content stops, probed in Chromium: these containers keep their text to
// themselves (their own label still counts), a tooltip on an inner element with no role of its
// own is not exposed, and an <svg> gives its label, tooltip or direct <title>, not its drawn
// text. An aria-labelledby reference to any of them still reads everything.
const NAME_STOP_TAGS = new Set(words('article aside blockquote dialog fieldset figure form header hgroup main nav output search'));
const NAME_STOP_ROLES = new Set(words('alert alertdialog application article banner blockquote complementary contentinfo dialog document feed figure grid group image img list listbox log main marquee menu menubar navigation note radiogroup row rowgroup scrollbar search separator status table tablist timer toolbar tree treegrid'));
const NO_ROLE_TAGS = new Set(words('a b bdi bdo big center cite code data del dfn div em font i ins kbd mark nobr p picture pre s samp small span strike strong sub sup time tt u var'));
const labelSources = (el) => (hasValue(el, 'aria-label') ? 1 : 0) + (hasValue(el, 'title') ? 1 : 0);
const stopsName = (el) => el.tag !== 'img' && (roleOf(el) ? NAME_STOP_ROLES.has(roleOf(el)) : NAME_STOP_TAGS.has(el.tag));
function givesParent(el, referenced) {
  // Two captions may alternate across widths. Only question a sole source, keeping plain for review.
  if (el.conditionalText && el.parent.plain === 1) {
    if (el.tag !== 'span' || el.text <= el.dynText || el.conditionalText !== el.parent.replacement) return 0;
  }
  if (el.foreign) return el.parent.tag === 'svg' && el.parent.foreign && el.tag !== 'title' ? 0 : el.names;
  const role = roleOf(el);
  if (stopsName(el)) return labelSources(el) + (referenced(el) ? 1 : 0);
  const noRole = /^(?:|none|presentation|generic)$/.test(role) && NO_ROLE_TAGS.has(el.tag) && !el.attrs.has('tabindex') && !(el.tag === 'a' && el.attrs.has('href'));
  return el.names - (noRole && hasValue(el, 'title') ? 1 : 0);
}

// Name evidence per element, counted bottom-up. Three counts, because aria-labelledby does not
// chain and may point at hidden content:
//   whole: everything in the subtree, hidden or not (a hidden element that is referenced), but
//     no generated text: a box that is not rendered has none
//   plain: exposed content, own references ignored (an exposed element that is referenced)
//   names: exposed content, with the aria-labelledby of descendants followed; in component files
//     every descendant source counts, since what the markup becomes is not known
//   blanks: exposed &nbsp;-like text, <br> and icon characters, which the browser reads as content
//   unusable: exposed sources that give no usable name
// What is in an element that may be hidden counts for that element, not for the ones around it.
function countNames(nodes, referenced, components) {
  const reachesParent = (el) => el.parent && !el.inert && !(el.foreign && SVG_UNRENDERED.has(el.tag)) && !NO_FALLBACK.has(el.parent.tag);
  const sure = (count) => (el) => (isUnsureName(el) ? 0 : count(el));
  const addUp = (key, own, given = (el) => el[key]) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const el = nodes[i];
      el[key] += own(el);
      if (reachesParent(el)) el.parent[key] += given(el);
      else if (key === 'unusable' && !el.parent && el.host?.component) el.host[key] += given(el);
    }
  };
  addUp('whole', (el) => (el.inert ? 0 : ownSources(el) - el.generated));
  addUp('plain', (el) => (el.inert || el.hidden ? 0 : ownSources(el)), sure((el) => el.plain));
  addUp('names', (el) => (el.inert || el.hidden ? 0 : ownSources(el) + (referenced(el) ? 1 : 0)),
    sure(components ? (el) => el.names : (el) => (el.inert || el.hidden ? 0 : givesParent(el, referenced))));
  if (!components) addUp('blanks', (el) => (el.inert || el.hidden ? 0 : el.blankText + el.icons), (el) => (el.foreign || stopsName(el) ? 0 : el.blanks));
  addUp('unusable', (el) => (el.inert || el.hidden ? 0 : unusableSources(el)));
  addUp('dyn', (el) => (el.inert || el.hidden ? 0 : dynamicSources(el)));
  addUp('wholeDyn', (el) => (el.inert ? 0 : dynamicSources(el)));
}

/**
 * Parses a page. `components` selects JSX/Vue/Svelte reading: `{…}` values, self-closing tags,
 * capitalised tags as components, <template> as live markup, no stylesheet resolution.
 * Every element: { tag, rawTag, component, attrs, index, end, parent, foreign, inert, hidden,
 * text, textAt }; `index`/`end` are the start tag's offsets in `text`.
 */
export function parsePage(text, { components = false } = {}) {
  const { nodes, sheets, labels, html, title } = buildTree(components ? text : maskExpressions(text), components);
  const stylesUnread = markHidden(nodes, sheets, components);
  // An id names an element of its own tree: the page, or one shadow tree.
  const idMaps = new Map(), NO_IDS = new Map();
  const idsOf = (el) => idMaps.get(el.root) || NO_IDS;
  for (const el of nodes) {
    const id = el.attrs.get('id');
    if (!id || el.inert || el.root === el) continue; // the <template> that declares a shadow tree is in no tree
    if (!idMaps.has(el.root)) idMaps.set(el.root, new Map());
    if (!idMaps.get(el.root).has(id)) idMaps.get(el.root).set(id, el);
  }
  // true: a reference gives a name. null: it cannot be resolved in this file. false: it gives none.
  const referenced = (el) => {
    if (el.bound && el.bound.has('aria-labelledby')) return true;
    const value = el.attrs.get('aria-labelledby');
    if (!value) return false;
    let unresolved = false;
    for (const id of htmlTokens(value)) {
      const target = idsOf(el).get(id);
      if (target ? (target.hidden ? target.whole : target.unsureIn ? Math.min(target.whole, target.plain) : target.plain) > 0 : id.includes(DYNAMIC)) return true;
      if (!target && components) unresolved = true;
    }
    return unresolved ? null : false;
  };
  countNames(nodes, referenced, components);
  // The referenced element holds words of its own, not only an expression.
  const provenReference = (el) => htmlTokens(el.attrs.get('aria-labelledby')).some((id) => { const t = idsOf(el).get(id); return !!t && (t.hidden ? t.whole > t.wholeDyn : t.plain > t.dyn); });

  // A label names a control of its own tree, as an id does.
  const labelMaps = new Map(), NO_LABELS = new Map();
  const labelsOf = (el) => labelMaps.get(el.root) || NO_LABELS;
  for (const label of labels) {
    const labelsFor = labelMaps.get(label.root) || labelMaps.set(label.root, new Map()).get(label.root);
    const target = label.attrs.get('for') ?? (components ? label.attrs.get('htmlfor') : undefined);
    if (!target) continue;
    if (!labelsFor.has(target)) labelsFor.set(target, []);
    labelsFor.get(target).push(label);
  }
  // Name evidence in a label, without what the labelled control itself contributes. A label on
  // screen still names its control from inside an aria-hidden or inert container (Chromium).
  const labelEvidence = (label) => (label.hidden && !label.unrendered && !label.invisible && !isAriaHidden(label) ? 'whole' : 'names');
  const labelNames = (label, control) => {
    if (label.unsureIn && label.unsureIn !== control.unsureIn) return false; // may be hidden while the control shows
    const key = labelEvidence(label);
    return label[key] - (control.label === label ? control[key] : 0) > 0;
  };
  const forTarget = (label) => label.attrs.get('for') ?? (components ? label.attrs.get('htmlfor') : undefined);
  // The control's own wrapping label, and whether labels point at its id. In a component file
  // every control with one id may belong to every label for it.
  const wrapping = (el) => (el.label && el.label.closed && (components || el.label.control === el) ? el.label : null);
  const pointing = (el) => { const id = el.attrs.get('id'); return id && (components || idsOf(el).get(id) === el) && labelsOf(el).has(id) ? id : null; };
  // Asking every control about every label of its id is quadratic, so each question is answered
  // once per id: up to two labels that say yes, for any control or for one unsure region. Two,
  // because one of them may be the asking control's own wrapping label, which is judged apart.
  const answers = new Map();
  const indexed = new Set(labels);
  const answerFor = (question, el, id, test) => {
    let byRoot = answers.get(question);
    if (!byRoot) answers.set(question, (byRoot = new Map()));
    let byId = byRoot.get(el.root);
    if (!byId) byRoot.set(el.root, (byId = new Map()));
    let found = byId.get(id);
    if (!found) {
      byId.set(id, (found = new Map()));
      for (const label of labelsOf(el).get(id)) {
        const region = test(label);
        if (region === false) continue;
        const list = found.get(region) || found.set(region, []).get(region);
        if (list.length < 2) list.push(label);
      }
    }
    return found;
  };
  // Does some label of `el` satisfy `holds`? `test(label)` is the same question without a control:
  // false, or the unsure region a control must be in (null: any control).
  const someLabel = (el, question, holds, test) => {
    const own = wrapping(el);
    if (own && holds(own)) return true;
    const id = pointing(el);
    if (!id) return false;
    // Only a label that is in the index: a wrapping label inside MathML or SVG labels nothing.
    if (el.label && indexed.has(el.label) && forTarget(el.label) === id && holds(el.label)) return true;
    const found = answerFor(question, el, id, test);
    const other = (label) => label !== el.label;
    return !!found.get(null)?.some(other) || (!!el.unsureIn && !!found.get(el.unsureIn)?.some(other));
  };
  const namesFrom = (label) => label[labelEvidence(label)] > 0 && (label.unsureIn || null);
  // In a component the label's text may come from a component or a spread.
  const mayHold = (l) => components && (l.mayHoldText || l.spread || l.rawTag === 'Label');
  const hasLabel = (el) => someLabel(el, 'has', (l) => mayHold(l) || labelNames(l, el), (l) => (mayHold(l) ? null : namesFrom(l)));
  const provenByLabel = (el) => someLabel(el, 'proven', (l) => labelNames(l, el) && l.names > l.dyn, (l) => l.names > l.dyn && namesFrom(l));
  const countLabels = (el) => !!wrapping(el) || pointing(el) !== null;
  const unsureLabel = (l) => l.unusable > 0 || (!!l.unsureIn && l.names > 0);

  return {
    html, title,
    elements: nodes.filter((el) => !el.inert),
    exposed: nodes.filter((el) => !el.inert && !el.hidden && !el.component),
    hasLabel,
    /** A <label> belongs to the control but holds no name. Chromium then ignores title and placeholder. */
    hasEmptyLabel: (el) => countLabels(el) && !hasLabel(el),
    /** true, false, or null when an expression this file does not resolve may supply the name. */
    isNamed(el) {
      const reference = referenced(el);
      // Blank content comes before the tooltip, so a title is no name then (Chromium).
      const unusedTitle = el.blanks > 0 && hasValue(el, 'title') && !hasValue(el, 'aria-label') ? 1 : 0;
      if (reference || el.names > unusedTitle || (el.tag === 'button' && hasLabel(el))) return true;
      return reference === null || el.spread ? null : false;
    },
    /** The name is in the file itself. A name that only an expression can supply is no finding, and no pass either. */
    isNameProven(el) {
      if (this.isNamed(el) !== true) return false;
      return el.names - (referenced(el) === true && !provenReference(el) ? 1 : 0) > el.dyn || (el.tag === 'button' && provenByLabel(el));
    },
    isLabelProven(el) {
      const own = ['aria-label', 'aria-labelledby'].some((name) => !isBlank(el.attrs.get(name)) && !isExpression(el.attrs.get(name)) && (name === 'aria-label' || provenReference(el)));
      return own || provenByLabel(el);
    },
    isExpression,
    /** For a nameless element: it does hold text or a tooltip, which gives no usable name. */
    hasUnusedText: (el) => el.plain > 0 || el.unusable > 0
      || htmlTokens(el.attrs.get('aria-labelledby')).some((id) => idsOf(el).has(id) && idsOf(el).get(id).unusable > 0),
    /** The control's label holds only icon-font characters or text that may not be there. */
    hasUnsureLabel: (el) => someLabel(el, 'unsure', unsureLabel, (l) => unsureLabel(l) && null),
    /** Links, buttons, fields, images, frames and lists that CSS in this file hides. */
    /** The stylesheet was too large to use: what it hides, shows or names is unknown. */
    stylesUnread,
    hiddenByCss: nodes.filter((el) => (el.byCss || el.invisible) && isJudgedKind(el)).length,
    isNamedByAria: (el) => (hasValue(el, 'aria-label') ? true : referenced(el)),
    isDynamic: (value) => !!value && (value.includes(DYNAMIC) || (components && value.includes('{'))),
  };
}
