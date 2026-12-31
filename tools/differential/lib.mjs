// Pure parts of the Chromium differential check, kept apart so they can be tested without a browser.
export const RULES = ['button-name-missing', 'list-item-orphan'];

// Lines are bags, not sets: two findings on one line are two findings.
export const minus = (a, b) => { const left = [...b]; return a.filter((x) => { const i = left.indexOf(x); if (i < 0) return true; left.splice(i, 1); return false; }); };

// Turns one scanner run into per-rule line bags, or says why the run cannot be trusted. A run that cannot be
// trusted must never be scored and must never be mistaken for a page that is legitimately set aside.
export function readScan(proc, text, lineCount, file = 'page.html') {
  if (proc.error || proc.signal || proc.status !== 0) return { ok: false, why: 'exit' };
  let doc;
  try { doc = JSON.parse(text); } catch { return { ok: false, why: 'json' }; }
  const findings = doc?.findings;
  if (!Array.isArray(findings)) return { ok: false, why: 'shape' };
  // The report must be about this one file and must be whole: one file scanned, as many findings as it says.
  if (doc.summary?.total_findings !== findings.length) return { ok: false, why: 'count' };
  const scans = Array.isArray(doc.metadata?.audit_methods) ? doc.metadata.audit_methods.filter((m) => typeof m === 'string' && /^Static scan of \d+ UI-like file/.test(m)) : [];
  if (scans.length !== 1 || !scans[0].startsWith('Static scan of 1 UI-like file(s)')) return { ok: false, why: 'files' };
  const out = { ok: true, aside: false, [RULES[0]]: [], [RULES[1]]: [] };
  for (const f of findings) {
    if (!f || typeof f.key !== 'string') return { ok: false, why: 'shape' };
    if (!RULES.includes(f.key)) continue;
    // Validate first, sort after: a finding that is not a well-formed verdict on this file is a broken report,
    // never a reason to set the page aside.
    const fails = f.check === 'fail' && f.action === 'direct-fix';
    if (!fails && !(f.check === 'review' && f.action === 'human-verify')) return { ok: false, why: 'verdict' };
    const more = f.more_count === undefined ? 0 : f.more_count; // only an absent count means none
    if (!Number.isSafeInteger(more) || more < 0) return { ok: false, why: 'shape' };
    if (typeof f.location !== 'string') return { ok: false, why: 'location' };
    const loc = f.location;
    const line = loc.startsWith(`${file}:`) && /^[1-9]\d*$/.test(loc.slice(file.length + 1)) ? Number(loc.slice(file.length + 1)) : NaN;
    if (!(line <= lineCount)) return { ok: false, why: 'location' };
    // A grouped finding names one line for several nodes and a review-level finding is not a verdict.
    if (more || !fails) out.aside = true; else out[f.key].push(line);
  }
  return out;
}

// backendNodeId -> marker index, from a DOM.getDocument tree. Attribute lists alternate name, value, so only
// even positions are names. Throws when a marker is malformed, out of range or used twice.
export function markers(root, count) {
  const map = new Map(); const seen = new Set();
  const walk = (n) => {
    const a = n.attributes || [];
    for (let i = 0; i < a.length; i += 2) {
      if (a[i] !== 'data-bdiff-n') continue;
      const k = Number(a[i + 1]);
      if (!/^\d+$/.test(a[i + 1]) || k >= count || seen.has(k)) throw new Error('bad marker');
      seen.add(k); map.set(n.backendNodeId, k);
    }
    for (const c of [...(n.children || []), ...(n.shadowRoots || []), ...(n.contentDocument ? [n.contentDocument] : [])]) walk(c);
  };
  walk(root);
  return map;
}

// What changed between base and head against the browser, per rule and line. A miss that moves to another line
// or another rule counts as one gone and one new instead of cancelling out.
export function drift(truth, base, head) {
  const d = { missNew: 0, missGone: 0, extraNew: 0, extraGone: 0, base: { miss: 0, extra: 0 }, head: { miss: 0, extra: 0 } };
  for (const r of RULES) {
    const mb = minus(truth[r], base[r]), mh = minus(truth[r], head[r]), eb = minus(base[r], truth[r]), eh = minus(head[r], truth[r]);
    d.base.miss += mb.length; d.head.miss += mh.length; d.base.extra += eb.length; d.head.extra += eh.length;
    d.missNew += minus(mh, mb).length; d.missGone += minus(mb, mh).length;
    d.extraNew += minus(eh, eb).length; d.extraGone += minus(eb, eh).length;
  }
  return d;
}

// Report-only, but a measurement that mostly failed must not look like a result.
export const unreliable = (T) => !T.scored || 10 * T.unverified > T.pages;
