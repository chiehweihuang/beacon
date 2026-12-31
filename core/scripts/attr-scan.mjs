// Shared start-tag attribute lookup for Beacon's regex-based Tier-1 detectors.
//
// Fourth appearance of the same bug class (2026-08): a detector checks for an
// attribute by testing whether a NAME SUBSTRING appears anywhere in the tag,
// so it false-matches a DIFFERENT attribute that merely contains the target
// name (data-reactid contains "id=", an attribute containing "onclick",
// data-title matching /title=/, and — the instance that forced this file —
// jsonld-missing assuming type="application/ld+json" is the LAST attribute on
// the tag, so a trailing data-gatsby-head="true" hid it). One tokenizer,
// exact attribute-name lookup, order irrelevant, quoting agnostic.

const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]*)))?/g;

// Parses a start tag (e.g. `<script type="application/ld+json" data-x="y">`)
// into a Map<lowercase attribute name, string value>. Boolean attributes
// (present, no `=`) and explicitly empty values (`title=""`, `title=''`) both
// map to '' — callers distinguish "absent" from "present-empty" via has().
// The tag name itself (first token) is dropped.
export function parseStartTag(startTag) {
  const body = String(startTag)
    .replace(/^<\s*[^\s"'>/=]+/, '')   // strip "<tagname"
    .replace(/\/?>\s*$/, '');          // strip trailing "/>" or ">"
  const attrs = new Map();
  for (const m of body.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    if (!name) continue;
    attrs.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

// Reports whether `name` is absent, present with an empty value (boolean
// attribute or explicit ""/''), or present with a real value — an EXACT
// tokenized attribute-name match, never a substring match.
export function attrState(startTag, name) {
  const attrs = parseStartTag(startTag);
  const lc = String(name).toLowerCase();
  if (!attrs.has(lc)) return { state: 'absent' };
  const value = attrs.get(lc);
  return value === '' ? { state: 'present-empty', value: '' } : { state: 'present-value', value };
}

// ---------------------------------------------------------------------------------------
// Linear-time stand-ins for two regex shapes the Tier-1 detectors scan whole pages with
// (perf audit 2026-10-04, P5 and P8). Both return exactly what the regex would; they only
// stop the engine from rescanning the same tail of the document once per candidate.

// Blocks shaped OPEN([\s\S]*?)CLOSE, in the order and extent of text.matchAll(/OPEN…CLOSE/gi).
// `openRe` (global) matches the start of OPEN; with `untilGt` the open tag runs on to the
// first `>` (the `<tag\b[^>]*>` shape). The regex retried every later OPEN to EOF once no
// CLOSE was left (quadratic on a truncated page); an OPEN with no CLOSE after it can end the
// scan instead, because every later OPEN ends no earlier and so has no CLOSE either.
// Requires OPEN's end to never move backwards as its start moves forwards (true for a fixed
// literal and for `untilGt`). Returns { index, bodyStart, bodyEnd, end } per block.
export function lazyBlocks(text, openRe, closeRe, { untilGt = false } = {}) {
  const blocks = [];
  for (let cursor = 0; ;) {
    openRe.lastIndex = cursor;
    const open = openRe.exec(text);
    if (!open) break;
    let bodyStart = open.index + open[0].length;
    if (untilGt) {
      const gt = text.indexOf('>', bodyStart);
      if (gt === -1) break;
      bodyStart = gt + 1;
    }
    closeRe.lastIndex = bodyStart;
    const close = closeRe.exec(text);
    if (!close) break;
    const end = close.index + close[0].length;
    blocks.push({ index: open.index, bodyStart, bodyEnd: close.index, end });
    cursor = end;
  }
  return blocks;
}

// text.replace(/OPEN[\s\S]*?CLOSE/gi, …) over blocks from lazyBlocks; `replace` maps the
// whole block text to its replacement.
export function replaceBlocks(text, blocks, replace) {
  let out = '', last = 0;
  for (const b of blocks) {
    out += text.slice(last, b.index) + replace(text.slice(b.index, b.end));
    last = b.end;
  }
  return last === 0 ? text : out + text.slice(last);
}

// text.matchAll(re) for a start-tag pattern `<tag\b[^>]*X…` whose success at a start depends
// only on WHAT FOLLOWS that start (no negative lookahead into the tag): `startRe` (global)
// finds the `<tag\b` candidates and `re` (sticky, same flags otherwise) is the full pattern.
// When a candidate fails, every later candidate before the same `>` sees a suffix of that
// candidate's tag text and fails too, so the scan jumps to that `>` (or stops when none is
// left) instead of rescanning one long run once per `<tag` inside it. `limit` stops early
// for a leftmost-match test.
export function tagMatchAll(text, startRe, re, limit = Infinity) {
  const matches = [];
  for (let cursor = 0; matches.length < limit;) {
    startRe.lastIndex = cursor;
    const start = startRe.exec(text);
    if (!start) break;
    re.lastIndex = start.index;
    const m = re.exec(text);
    if (m) {
      matches.push(m);
      cursor = m.index + Math.max(m[0].length, 1);
      continue;
    }
    const gt = text.indexOf('>', start.index);
    if (gt === -1) break;
    cursor = gt;
  }
  return matches;
}

// ---------------------------------------------------------------------------------------
// Start/end-tag scanner that follows the HTML tokenizer states (tag name, before/after
// attribute name, before attribute value, quoted / unquoted value, after quoted value), so
// mangled attribute sequences resolve the way a browser resolves them: a `"`, `'`, `<` or a
// later `=` inside an attribute NAME belongs to the name, `>` ends the tag except inside a
// quoted value, and an unterminated tag at EOF is dropped. The quote-pairing regexes the
// detectors use elsewhere desynchronise on such input and swallow the following openers.
// Yields { index, end, close, rawTag, attrs: Map<lowercase name, value>, selfClosing }.
// Comments, doctype, `<?` and `</` + non-letter are skipped without producing a token; raw-text
// element bodies are NOT special-cased (callers mask script/style/etc. themselves).
const WS = /[\t\n\f\r ]/;
// Offset just past the comment whose `<!--` starts at `open`, per the tokenizer: `<!-->` and
// `<!--->` are complete empty comments, otherwise the first `-->` or `--!>` ends it (or EOF).
export function commentEnd(text, open) {
  const body = open + 4;
  if (text[body] === '>') return body + 1;
  if (text[body] === '-' && text[body + 1] === '>') return body + 2;
  const m = /--!?>/g;
  m.lastIndex = body;
  const hit = m.exec(text);
  return hit ? hit.index + hit[0].length : text.length;
}
// Elements whose content is raw text / RCDATA in HTML content: no tags are tokenized inside.
const RAW_TEXT = new Set(['textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'script', 'style', 'plaintext']);
// `skipRanges` (sorted [start, end) pairs, e.g. script/style/comment bodies) are jumped over so
// markup-looking text inside them never opens a tag that would run on to EOF.
//
// A caller that builds a tree passes `reader` and answers what only the tree knows:
//   foreign()    is the insertion point inside svg/math content?
//   raw          set after each start tag: did it open a raw-text element?
//   comments     also yield { comment: true, index, end } for comments, doctypes and `<?…>`
//   braces       JSX/Svelte: `{…}` is an attribute value, or an attribute on its own (a spread)
//                A value that holds markup is listed in `fragments`: [start, end) inside its braces
//   end          set to the offset of an unterminated tag, which is dropped with what follows
export function* scanTags(text, skipRanges = [], reader = null) {
  const n = text.length;
  let braces = !!(reader && reader.braces);
  const braceEnd = (open) => { // offset past the matching `}`; an unbalanced one turns braces off
    const re = /[{}]/g;
    re.lastIndex = open;
    for (let depth = 0, m = re.exec(text); m; m = re.exec(text)) {
      depth += m[0] === '{' ? 1 : -1;
      if (depth === 0) return m.index + 1;
    }
    braces = false;
    return -1;
  };
  let i = 0, r = 0, foreign = 0, htmlIn = 0; // htmlIn: open foreignObject (an HTML integration point) // foreign: open svg/math depth, where CDATA sections are text
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt === -1) return;
    while (r < skipRanges.length && skipRanges[r][1] <= lt) r++;
    if (r < skipRanges.length && skipRanges[r][0] <= lt) { i = skipRanges[r][1]; continue; }
    const close = text[lt + 1] === '/';
    const nameAt = lt + (close ? 2 : 1);
    if (!/[a-zA-Z]/.test(text[nameAt] || '')) {
      // not a tag: a comment/doctype/bogus comment ends at its own `>` (comments at `-->`)
      const cdata = reader ? reader.foreign() : foreign > 0;
      if (text.startsWith('<!--', lt)) i = commentEnd(text, lt);
      else if (cdata && text.startsWith('<![CDATA[', lt)) { const e = text.indexOf(']]>', lt + 9); i = e === -1 ? n : e + 3; continue; }
      else if (close || text[lt + 1] === '!' || text[lt + 1] === '?') { const e = text.indexOf('>', lt + 1); i = e === -1 ? n : e + 1; }
      else { i = lt + 1; continue; }
      if (reader && reader.comments) yield { comment: true, index: lt, end: i };
      continue;
    }
    let p = nameAt;
    // In component code the name stops at the first character no tag name holds, so `<a<a<a` is not rescanned to the end each time.
    const code = reader && reader.braces && !close;
    while (p < n && !WS.test(text[p]) && text[p] !== '/' && text[p] !== '>' && !(code && NOT_IN_TAG_NAME.test(text[p]))) p++;
    const rawTag = text.slice(nameAt, p);
    if (code && ((p < n && NOT_IN_TAG_NAME.test(text[p])) || isComparison(text, p))) { i = nameAt; continue; }
    const attrs = new Map();
    let selfClosing = false, ended = false, fragments = null;
    const noteMarkup = (from, to) => { if (/<[a-zA-Z]/.test(text.slice(from, to))) (fragments ||= []).push([from + 1, to - 1]); };
    while (p < n && !ended) {
      while (p < n && WS.test(text[p])) p++; // before attribute name
      if (p >= n) break;
      const c = text[p];
      if (c === '>') { p++; ended = true; break; }
      if (c === '/') { p++; if (text[p] === '>') { selfClosing = true; p++; ended = true; } continue; }
      let s = p;
      if (braces && c === '{') {
        const e = braceEnd(p);
        if (e !== -1) { attrs.set(text.slice(p, e), ''); noteMarkup(p, e); p = e; continue; }
      }
      p++; // the first char is part of the name even when it is `=`
      while (p < n && !WS.test(text[p]) && text[p] !== '/' && text[p] !== '>' && text[p] !== '=') p++;
      const name = text.slice(s, p).toLowerCase();
      while (p < n && WS.test(text[p])) p++; // after attribute name
      let value = '';
      if (text[p] === '=') {
        p++;
        while (p < n && WS.test(text[p])) p++; // before attribute value
        const q = text[p];
        const e = braces && q === '{' ? braceEnd(p) : -1;
        if (e !== -1) {
          value = text.slice(p, e);
          noteMarkup(p, e);
          p = e;
        } else if (q === '"' || q === "'") {
          const e = text.indexOf(q, p + 1);
          if (e === -1) { p = n; break; }
          value = text.slice(p + 1, e);
          p = e + 1; // after attribute value (quoted): the next char is re-examined as a name start
        } else if (q !== '>') {
          s = p;
          while (p < n && !WS.test(text[p]) && text[p] !== '>') p++;
          value = text.slice(s, p);
        }
      }
      if (!attrs.has(name)) attrs.set(name, value);
    }
    if (!ended) { // EOF inside a tag: dropped
      if (reader) reader.end = lt;
      return;
    }
    yield { index: lt, end: p, close, rawTag, attrs, selfClosing, fragments };
    i = p;
    const lc = rawTag.toLowerCase();
    if (reader) {
      if (reader.raw) i = rawTextEnd(text, lc, p);
    } else if (lc === 'svg' || lc === 'math') foreign = close ? Math.max(0, foreign - 1) : selfClosing ? foreign : foreign + 1;
    else if (lc === 'foreignobject' && foreign > 0) htmlIn = close ? Math.max(0, htmlIn - 1) : selfClosing ? htmlIn : htmlIn + 1;
    else if (!close && (foreign === 0 || htmlIn > 0) && RAW_TEXT.has(lc)) {
      i = rawTextEnd(text, lc, p);
    }
  }
}
// `i<n;i++`, `i<n - 1` or `a<b && c` in component code: what follows `<` cannot be a tag.
const NOT_IN_TAG_NAME = /[;,(){}[\]=&|+*?!"'`<]/;
function isComparison(text, from) {
  let p = from;
  while (p < text.length && WS.test(text[p])) p++;
  return p > from && /^(?:[&|=?,;+^%!)\]*-]|\/(?!\s*>|[/*]))/.test(text.slice(p, p + 20));
}
// Raw text runs to the matching end tag (or EOF): `</name` followed by whitespace, `/` or `>`.
function rawTextEnd(text, tag, from) {
  const re = new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])`, 'gi');
  re.lastIndex = from;
  const e = re.exec(text);
  return tag === 'plaintext' || !e ? text.length : e.index;
}
