#!/usr/bin/env node
// Chromium differential check, REPORT-ONLY. It compares two copies of the scanner (the base and this change) with
// Chromium on the same marked pages, per rule, source line and count, for two rules:
//   button-name-missing  reference = accessibility tree: a button that is not ignored and has no name
//   list-item-orphan     reference = DOM structure: a visible HTML <li> whose parent element is not ul/ol/menu/dir.
//                        This is NOT an accessibility-tree test; an <li> inside an inert subtree still counts.
// A scanner regression exits 0. The job fails only when the measurement itself cannot be trusted.
// Limits: synthetic pages; two rules; scripts off; two targets of one rule on one line cannot be told apart; an <li>
// inside a closed shadow root is not seen; a tag-like string inside a comment, script or attribute value gets a marker too.
//   node tools/differential/check.mjs --base <repo root> --head <repo root> [--pages <module>] [--expect <n>] [--summary <file>]
// Chromium comes from $CHROME (default google-chrome). No dependency: Node 22 (global WebSocket) and the browser's own port.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RULES, readScan, markers, drift, unreliable } from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const here = dirname(fileURLToPath(import.meta.url));
const roots = { base: resolve(arg('--base', '.')), head: resolve(arg('--head', '.')) };
const pages = (await import(pathToFileURL(resolve(arg('--pages', join(here, 'pages.mjs')))).href)).default;
const summary = arg('--summary', process.env.GITHUB_STEP_SUMMARY);
const expect = arg('--expect');
const tmp = mkdtempSync(join(tmpdir(), 'beacon-diff-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [B, L] = RULES;

let done = false;
const chrome = spawn(process.env.CHROME || 'google-chrome', ['--headless', '--no-sandbox', '--disable-gpu',
  '--host-resolver-rules=MAP * ~NOTFOUND', '--remote-debugging-port=0', `--user-data-dir=${join(tmp, 'profile')}`, 'about:blank'], { stdio: 'ignore' });
const fail = (msg) => { console.error(`differential check failed: ${msg}`); done = true; chrome.kill(); process.exit(1); };
chrome.on('error', (e) => fail(`could not start Chromium: ${e.message}`));
chrome.on('exit', () => { if (!done) fail('Chromium exited before the run finished'); });
if (expect !== undefined && pages.length !== Number(expect)) fail(`expected ${expect} pages, got ${pages.length}`);

// Port 0 plus the port file in our own profile: we can only ever attach to the browser we started.
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  await sleep(500);
  try {
    const port = Number(readFileSync(join(tmp, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    const l = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    ws = new WebSocket(l.find((x) => x.type === 'page').webSocketDebuggerUrl);
  } catch { /* not up yet */ }
}
if (!ws) fail('Chromium did not open its debugging port');
await new Promise((r) => { ws.onopen = r; });
let id = 0, loaded; const wait = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.method === 'Page.loadEventFired') return loaded?.();
  const w = wait.get(d.id); if (!w) return; // a reply that arrives after its timeout is dropped
  wait.delete(d.id); d.error ? w.no(new Error(d.error.message)) : w.yes(d.result);
};
const send = (method, params = {}) => new Promise((yes, no) => {
  const n = ++id; wait.set(n, { yes, no }); ws.send(JSON.stringify({ id: n, method, params }));
  setTimeout(() => { if (wait.delete(n)) no(new Error(`${method} timed out`)); }, 20000);
});
// Setup the comparison depends on. If the browser refuses any of it, no page may be scored.
let version;
try {
  for (const d of ['Page', 'DOM', 'Accessibility']) await send(`${d}.enable`);
  await send('Emulation.setScriptExecutionDisabled', { value: true });
  version = (await send('Browser.getVersion')).product;
} catch (e) { fail(`browser setup refused: ${e.message}`); }

const probe = `(()=>{const all=[];const walk=(r)=>{for(const e of r.querySelectorAll('*')){all.push(e);if(e.shadowRoot)walk(e.shadowRoot);}};walk(document);
return JSON.stringify({href:location.href,ready:document.readyState,li:all.filter(e=>e.localName==='li'&&e.namespaceURI==='http://www.w3.org/1999/xhtml'&&e.checkVisibility({visibilityProperty:true})&&e.parentNode.nodeType===1&&!/^(UL|OL|MENU|DIR)$/.test(e.parentNode.nodeName)).map(e=>e.getAttribute('data-bdiff-n'))})})()`;

// Asks the browser about one page. Throws unless it is provably this page, fully loaded, with a DOM and an AX root.
async function reference(url, count, lineOf) {
  const p = new Promise((r) => { loaded = r; });
  const nav = await send('Page.navigate', { url });
  if (nav.errorText) throw new Error('navigation');
  if (!await Promise.race([p.then(() => 1), sleep(10000)])) throw new Error('load');
  const seen = JSON.parse((await send('Runtime.evaluate', { expression: probe, returnByValue: true })).result.value);
  const doc = (await send('DOM.getDocument', { depth: -1, pierce: true })).root;
  const ax = (await send('Accessibility.getFullAXTree', { frameId: nav.frameId })).nodes; // this navigation's frame only
  if (seen.href !== url || seen.ready !== 'complete' || doc.documentURL !== url) throw new Error('identity');
  if (!doc.children?.length || !ax.some((x) => !x.ignored && x.role?.value === 'RootWebArea')) throw new Error('empty tree');
  const mark = markers(doc, count);
  const line = (k) => { if (!/^\d+$/.test(k) || +k >= count) throw new Error('bad marker'); return lineOf[+k]; };
  const unnamed = ax.filter((x) => !x.ignored && x.role?.value === 'button' && !(x.name?.value || '').trim());
  return {
    [B]: unnamed.filter((x) => mark.has(x.backendDOMNodeId)).map((x) => lineOf[mark.get(x.backendDOMNodeId)]),
    [L]: seen.li.filter((k) => k !== null).map(line),
    // An unnamed button with no marker (a role=button div, say) or an orphan <li> without one cannot be placed on a line.
    unmapped: unnamed.some((x) => !mark.has(x.backendDOMNodeId)) || seen.li.includes(null),
  };
}

const T = { pages: 0, scored: 0, aside: 0, unverified: 0, base: 0, head: 0, gained: 0, lost: 0, miss: { base: 0, head: 0 }, extra: { base: 0, head: 0 },
  missNew: 0, missGone: 0, extraNew: 0, extraGone: 0,
  asideWhy: { marker: 0, reference: 0, base: 0, head: 0 }, unverifiedWhy: { browser: 0, base: 0, head: 0 } };
const lostPages = []; const corpus = createHash('sha256');
for (const [name, raw] of pages) {
  T.pages++; corpus.update(`${name}\0${raw}\0`);
  // The marker must not already mean something to the page (a selector on it would change what is measured).
  if (/data-bdiff-n/i.test(raw)) { T.aside++; T.asideWhy.marker++; continue; }
  let k = 0; const lineOf = [];
  // The same marked bytes go to the browser and to both scanners, so a marker cannot favour one side.
  // Marked: button, li, input, and any element whose role attribute mentions button (a div made into a button is
  // a button to the browser, and without a marker it could not be placed on a line).
  const html = raw.replace(/<(?:(?:button|li|input)(?=[\s>\/])|[a-z][\w:-]*(?=\s[^<>]*?\brole\s*=\s*["']?[^"'<>]*button))/gi, (m, at) => { lineOf[k] = raw.slice(0, at).split('\n').length; return `${m} data-bdiff-n="${k++}"`; });
  const lineCount = html.split('\n').length;
  const dir = join(tmp, `p${T.pages}`); // one directory per page, so no URL is ever reused
  for (const v of Object.keys(roots)) { mkdirSync(join(dir, v), { recursive: true }); writeFileSync(join(dir, v, 'page.html'), html); }
  let truth;
  try { truth = await reference(pathToFileURL(join(dir, 'base', 'page.html')).href, k, lineOf); } catch { truth = null; }
  const res = {};
  for (const v of Object.keys(roots)) {
    const proc = spawnSync(process.execPath, [join(roots[v], 'core', 'scripts', 'static-audit.mjs'), 'page.html'], { cwd: join(dir, v), encoding: 'utf8', timeout: 120000 });
    let text = ''; try { text = readFileSync(join(dir, v, 'audit-results.json'), 'utf8'); } catch { /* readScan reports it */ }
    res[v] = readScan(proc, text, lineCount);
  }
  rmSync(dir, { recursive: true, force: true });
  // A failure outranks a set-aside, and a page that failed on several sides is still one unverified page.
  if (!truth || !res.base.ok || !res.head.ok) {
    T.unverified++; T.unverifiedWhy.browser += !truth; T.unverifiedWhy.base += !res.base.ok; T.unverifiedWhy.head += !res.head.ok; continue;
  }
  if (truth.unmapped || res.base.aside || res.head.aside) {
    T.aside++; T.asideWhy.reference += truth.unmapped; T.asideWhy.base += res.base.aside; T.asideWhy.head += res.head.aside; continue;
  }
  T.scored++;
  const d = drift(truth, res.base, res.head); const exact = (x) => !x.miss && !x.extra;
  for (const v of ['base', 'head']) { T[v] += exact(d[v]); T.miss[v] += d[v].miss; T.extra[v] += d[v].extra; }
  for (const q of ['missNew', 'missGone', 'extraNew', 'extraGone']) T[q] += d[q];
  T.gained += !exact(d.base) && exact(d.head);
  if (exact(d.base) && !exact(d.head)) { T.lost++; lostPages.push(name); }
}
done = true;
// Wait for the browser to go before removing its profile, and never let cleanup decide the result.
await new Promise((r) => { chrome.once('exit', r); chrome.kill(); setTimeout(r, 10000); });
try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { console.error('could not remove the temporary directory'); }
if (T.pages !== T.scored + T.aside + T.unverified) fail('page counts do not add up');

const rev = (root) => spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout?.trim() || 'unknown';
const md = [
  '## Chromium differential check (report-only)', '',
  `Pages: ${T.pages} synthetic, ${T.scored} scored, ${T.aside} set aside, ${T.unverified} unverified.`,
  `Set aside because of: marker text already in the page ${T.asideWhy.marker}, a browser target with no marker ${T.asideWhy.reference}, a grouped or review-level finding on base ${T.asideWhy.base}, on this change ${T.asideWhy.head}. A page can have more than one reason.`,
  `Unverified because of: browser ${T.unverifiedWhy.browser}, base scanner ${T.unverifiedWhy.base}, this change's scanner ${T.unverifiedWhy.head}.`, '',
  '| | base | this change |', '|---|---|---|',
  `| Pages matching Chromium on rule, line and count | ${T.base} | ${T.head} |`,
  `| Findings Chromium has and the scanner lacks | ${T.miss.base} | ${T.miss.head} |`,
  `| Findings the scanner has and Chromium lacks | ${T.extra.base} | ${T.extra.head} |`, '',
  `Pages that started matching: ${T.gained}. Pages that stopped matching: ${T.lost}.`,
  `By rule and line, this change adds ${T.missNew} missed and ${T.extraNew} extra findings, and removes ${T.missGone} missed and ${T.extraGone} extra.`,
  lostPages.length ? `Stopped matching: ${lostPages.slice(0, 20).join(', ')}${lostPages.length > 20 ? ', ...' : ''}` : '', '',
  `The button rule is compared with the accessibility tree. The list rule is compared with DOM structure and visibility, not with the accessibility tree.`,
  `Base ${rev(roots.base)}, this change ${rev(roots.head)}, Node ${process.version}, ${version}, SEED ${process.env.SEED ?? 'default'}, pages sha256 ${corpus.digest('hex').slice(0, 16)}.`, '',
  'This job does not gate a merge. It measures synthetic pages only, so it cannot say how often a shape occurs on real sites.',
].join('\n');
console.log(md); console.log(JSON.stringify(T));
if (summary) appendFileSync(summary, md + '\n');
// Report-only: a scanner regression exits 0. Only a broken measurement fails the job.
if (unreliable(T)) fail('too few pages could be measured to trust the numbers above');
process.exit(0);
