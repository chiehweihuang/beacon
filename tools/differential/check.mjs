#!/usr/bin/env node
// Chromium differential check, REPORT-ONLY. For each page it asks Chromium which buttons have no accessible name and
// which list items sit outside a list, then compares, per source line and count, with what two copies of the scanner
// report (the base branch and this branch). It says whether a change moved the scanner toward or away from the browser.
// Limits: synthetic pages only; two rules only; scripts off; a page with a grouped or review-level finding is set aside.
//   node tools/differential/check.mjs --base <repo root> --head <repo root> [--pages <module>] [--summary <file>]
// Chromium comes from $CHROME (default google-chrome). No dependency: Node 22 (global WebSocket) and the browser's own port.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const here = dirname(fileURLToPath(import.meta.url));
const roots = { base: resolve(arg('--base', '.')), head: resolve(arg('--head', '.')) };
const pages = (await import(pathToFileURL(resolve(arg('--pages', join(here, 'pages.mjs')))).href)).default;
const summary = arg('--summary', process.env.GITHUB_STEP_SUMMARY);
const port = Number(arg('--port', 9391));
const tmp = mkdtempSync(join(tmpdir(), 'beacon-diff-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(process.env.CHROME || 'google-chrome', ['--headless', '--no-sandbox', '--disable-gpu',
  '--host-resolver-rules=MAP * ~NOTFOUND', `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmp, 'profile')}`, 'about:blank'], { stdio: 'ignore' });
const fail = (msg) => { console.error(msg); chrome.kill(); process.exit(1); };
chrome.on('error', (e) => fail(`could not start Chromium: ${e.message}`));
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  await sleep(500);
  try { const l = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); ws = new WebSocket(l.find((x) => x.type === 'page').webSocketDebuggerUrl); } catch { /* not up yet */ }
}
if (!ws) fail('Chromium did not open its debugging port');
await new Promise((r) => { ws.onopen = r; });
let id = 0, loaded; const wait = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) wait.get(d.id)?.(d.result || d); else if (d.method === 'Page.loadEventFired') loaded?.(); };
const send = (method, params = {}) => Promise.race([new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); }), sleep(20000).then(() => ({}))]);
for (const d of ['Page', 'DOM', 'Accessibility']) await send(`${d}.enable`);
await send('Emulation.setScriptExecutionDisabled', { value: true });

const orphanProbe = `(()=>{const all=[];const walk=(r)=>{for(const e of r.querySelectorAll('*')){all.push(e);if(e.shadowRoot)walk(e.shadowRoot);}};walk(document);
return all.filter(e=>e.localName==='li'&&e.namespaceURI==='http://www.w3.org/1999/xhtml'&&e.checkVisibility({visibilityProperty:true})&&e.parentNode.nodeType===1&&!/^(UL|OL|MENU|DIR)$/.test(e.parentNode.nodeName)).map(e=>e.getAttribute('data-n'))})()`;
// Lines are bags, not sets: two findings on one line are two findings.
const minus = (a, b) => { const left = [...b]; return a.filter((x) => { const i = left.indexOf(x); if (i < 0) return true; left.splice(i, 1); return false; }); };
const RULES = ['button-name-missing', 'list-item-orphan'];

const T = { pages: 0, unverified: 0, aside: 0, scored: 0, base: 0, head: 0, gained: 0, lost: 0, miss: { base: 0, head: 0 }, extra: { base: 0, head: 0 }, newMiss: 0, newExtra: 0 };
const lostPages = [];
for (const [name, raw] of pages) {
  T.pages++;
  let k = 0; const lineOf = [];
  // The same marked bytes go to the browser and to both scanners, so a marker cannot favour one side.
  const html = raw.replace(/<(button|li)(?=[\s>\/])/gi, (m, t, at) => { lineOf[k] = raw.slice(0, at).split('\n').length; return `${m} data-n="${k++}"`; });
  const dir = join(tmp, 'page');
  for (const v of Object.keys(roots)) { mkdirSync(join(dir, v), { recursive: true }); writeFileSync(join(dir, v, 'page.html'), html); rmSync(join(dir, v, 'audit-results.json'), { force: true }); }
  const p = new Promise((r) => { loaded = r; });
  await send('Page.navigate', { url: pathToFileURL(join(dir, 'base', 'page.html')).href });
  const ok = await Promise.race([p.then(() => 1), sleep(10000)]);
  const li = (await send('Runtime.evaluate', { expression: orphanProbe, returnByValue: true })).result?.value;
  const doc = (await send('DOM.getDocument', { depth: -1, pierce: true })).root;
  const ax = (await send('Accessibility.getFullAXTree')).nodes;
  if (!ok || !ax || !li || !doc) { T.unverified++; continue; }
  const mark = new Map();
  const walk = (n) => { const a = n.attributes || []; const i = a.indexOf('data-n'); if (i >= 0) mark.set(n.backendNodeId, +a[i + 1]); for (const c of n.children || []) walk(c); for (const c of n.shadowRoots || []) walk(c); };
  walk(doc);
  const unnamed = ax.filter((x) => !x.ignored && x.role?.value === 'button' && !(x.name?.value || '').trim());
  const truth = { b: unnamed.filter((x) => mark.has(x.backendDOMNodeId)).map((x) => lineOf[mark.get(x.backendDOMNodeId)]), l: li.filter((x) => x !== null).map((x) => lineOf[+x]) };
  const res = {};
  for (const v of Object.keys(roots)) {
    spawnSync(process.execPath, [join(roots[v], 'core', 'scripts', 'static-audit.mjs'), 'page.html'], { cwd: join(dir, v), encoding: 'utf8', timeout: 120000 });
    try {
      const f = JSON.parse(readFileSync(join(dir, v, 'audit-results.json'), 'utf8')).findings.filter((x) => RULES.includes(x.key));
      const lines = (q) => f.filter((x) => x.key === q && x.check === 'fail').flatMap((x) => Array(1 + (x.more_count || 0)).fill(+String(x.location || '').split(':').pop()));
      res[v] = { b: lines(RULES[0]), l: lines(RULES[1]), aside: f.some((x) => x.more_count || x.check !== 'fail') };
    } catch { res[v] = null; }
  }
  // A grouped finding names one line for several nodes and a review-level finding is not a verdict: neither can be scored per line.
  if (!res.base || !res.head || res.base.aside || res.head.aside || unnamed.some((x) => !mark.has(x.backendDOMNodeId))) { T.aside++; continue; }
  T.scored++;
  const cmp = (r) => ({ miss: minus(truth.b, r.b).length + minus(truth.l, r.l).length, extra: minus(r.b, truth.b).length + minus(r.l, truth.l).length });
  const c = { base: cmp(res.base), head: cmp(res.head) }; const exact = (x) => !x.miss && !x.extra;
  for (const v of ['base', 'head']) { T[v] += exact(c[v]); T.miss[v] += c[v].miss; T.extra[v] += c[v].extra; }
  T.gained += !exact(c.base) && exact(c.head);
  if (exact(c.base) && !exact(c.head)) { T.lost++; lostPages.push(name); }
  T.newMiss += Math.max(0, c.head.miss - c.base.miss); T.newExtra += Math.max(0, c.head.extra - c.base.extra);
}
chrome.kill();
rmSync(tmp, { recursive: true, force: true });

const md = [
  '## Chromium differential check (report-only)', '',
  `Pages: ${T.pages} synthetic, ${T.scored} scored, ${T.aside} set aside, ${T.unverified} unverified. Rules: ${RULES.join(', ')}.`, '',
  '| | base | this change |', '|---|---|---|',
  `| Pages matching Chromium on line and count | ${T.base} | ${T.head} |`,
  `| Findings Chromium has and the scanner lacks | ${T.miss.base} | ${T.miss.head} |`,
  `| Findings the scanner has and Chromium lacks | ${T.extra.base} | ${T.extra.head} |`, '',
  `Pages that started matching: ${T.gained}. Pages that stopped matching: ${T.lost}. On pages that got worse: ${T.newMiss} more missed, ${T.newExtra} more extra.`,
  lostPages.length ? `Stopped matching: ${lostPages.slice(0, 20).join(', ')}${lostPages.length > 20 ? ', ...' : ''}` : '',
  '', 'This job does not gate a merge. It measures synthetic pages only, so it cannot say how often a shape occurs on real sites.',
].join('\n');
console.log(md); console.log(JSON.stringify(T));
if (summary) appendFileSync(summary, md + '\n');
// Report-only: a scanner regression exits 0. Only a broken measurement fails the job.
if (!T.scored || T.unverified > T.pages / 10) fail('the measurement itself is unreliable: too few pages could be scored');
process.exit(0);
