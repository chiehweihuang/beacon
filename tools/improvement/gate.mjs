#!/usr/bin/env node
// Beacon · improvement loop gate: one command that turns a candidate checkout into evidence and a
// verdict (build, suite, real pages, small-case guard, Chromium parity, slow inputs). Never edits either checkout,
// never launches a browser, and never prints page content: keys, counts and file names only.
//
// Usage: node tools/improvement/gate.mjs --base DIR --candidate DIR --pages DIR [--pages DIR...]
//   [--guard DIR] [--guard-hash name=sha...] [--guard-extra DIR...] [--allow FILE] [--parity FILE]
//   [--slow DIR] [--out FILE] [--skip-suite] [--test-names]
//   --test-names: the suite also runs on base, and the record lists every test of both sides.
//   Without --guard, with --skip-suite or with any --guard-hash the verdict is at best "incomplete".
//   --out must name a file that does not exist.
//   --guard-extra: another DIR/guard.json (any case count, expect.anyOf or expect.noFix), sha256 recorded.
// A child gets only the environment variables listed at childEnv below.
// A test registered through a helper in another file is counted under its entry file only from Node
// 24.20 (the runner's entryFile); older Node counts it under the helper, and release-check then leaves
// the tests condition undecided.
// One JSON object on stdout. Exit: 0 verdict pass, 1 fail or incomplete, 2 invalid input.

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { ImproveError, readJson, sha256 } from './state.mjs';
import { scannerOf } from './reproduce.mjs';

export const TIMEOUT = { build: 60000, suite: 1800000, pages: 600000, parity: 120000, guard: 600000, slowWall: 120000 };
const SLOW_CPU_MS = 20000; // CPU, not the clock: a busy machine must not fail a candidate
// name -> [sha256, minimum case count] of the published guard files
const GUARD = {
  guard: ['93be5c4cf12a97ad3e7b99f5662ab331381acdd2c3a890492299c12f6c957ebc', 43],
  selectors: ['80807b20f3e2c90d417b549a93b5d7c048cacef512280e12600cdb6d245cd5ea', 814],
  captcha: ['0e76d0162eebaf21e7f82ac08a8e30c7d917e6bfe25a48ee91b77b43c56d4f04', 11],
};

// What a child inherits, the checkout's own tests included: these names and no others. Anything else
// could change what runs or what it reports (NODE_OPTIONS filters tests, NODE_PATH swaps a
// dependency, GIT_DIR points git elsewhere). The last two are the ones the scanner documents.
const KEPT = /^(PATH|PATHEXT|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TMPDIR|TMP|TEMP|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PROGRAMFILES|PROGRAMDATA|LANG|LANGUAGE|LC_\w+|TZ|PLAYWRIGHT_MODULE_PATH|BEACON_CHROME)$/i;
export const keptNames = () => Object.keys(process.env).filter((k) => KEPT.test(k)).sort();

export function childEnv(env = {}) {
  return {
    ...Object.fromEntries(keptNames().map((k) => [k, process.env[k]])),
    // set empty, not left out: node adds it again to a child that has no such key
    NODE_V8_COVERAGE: '',
    ...env,
    // or $HOME/.node_modules would stand in for a package the checkout does not have
    NODE_OPTIONS: ['--no-global-search-paths', env.NODE_OPTIONS].filter(Boolean).join(' '),
  };
}

// Real paths on both sides: through a link or an alias the two spellings differ, and a tool that then
// runs nothing exits 0.
export function isMain(url) {
  const main = process.argv[1];
  return !!main && existsSync(main) && realpathSync.native(main) === realpathSync.native(fileURLToPath(url));
}

// shortcut: a timeout kills the direct child only; use a process group if hung grandchildren show up.
export function run(args, { cwd, timeout, env = {} }) {
  const t = Date.now();
  const p = spawnSync(process.execPath, args, { cwd, env: childEnv(env), timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const timedOut = p.error?.code === 'ETIMEDOUT';
  return { ok: !p.error && p.status === 0, exit: p.status, timedOut, ms: Date.now() - t, stdout: p.stdout ?? '', stderr: p.stderr ?? '' };
}
const why = (r) => (r.timedOut ? 'timeout' : `exit ${r.exit}`);

// ---- pure rules ------------------------------------------------------------

// allow entries: { dataset (pages directory), path, key, line (null if none), change, count }
export function diffFindings(base, cand, allow = [], dataset) {
  const group = (list) => list.reduce((m, f) => {
    const id = JSON.stringify([f.key, f.location]);
    return m.set(id, [...(m.get(id) ?? []), f.check ?? 'fail']);
  }, new Map());
  const a = group(base), b = group(cand);
  const allowances = allow.filter((x) => x.dataset === dataset).map((x) => ({ ...x, used: 0 }));
  const out = { added: 0, removed: 0, changed: 0, byKey: {}, lost: [], allowed: 0, allowances, stylesNotReadGained: [] };
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const [key, location] = JSON.parse(id);
    const from = [...(a.get(id) ?? [])], to = [];
    for (const check of b.get(id) ?? []) {
      const i = from.indexOf(check);
      if (i < 0) to.push(check); else from.splice(i, 1);
    }
    if (key === 'styles-not-read' && !a.has(id)) out.stylesNotReadGained.push(location);
    // fails first, so that a lost one is paired with what replaced it
    from.sort((x, y) => (y === 'fail') - (x === 'fail'));
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
      const was = from[i] ?? 'none', now = to[i] ?? 'none';
      out[was === 'none' ? 'added' : now === 'none' ? 'removed' : 'changed']++;
      const dir = `${was}->${now}`;
      (out.byKey[key] ??= {})[dir] = (out.byKey[key][dir] ?? 0) + 1;
      // a fail that stops being one, or a review that disappears; review->fail is no loss
      if (was === 'none' || now === 'fail' || (was !== 'fail' && now === was)) continue;
      const [, path, line] = /^(.*?)(?::(\d+))?$/.exec(location);
      const change = `${was}->${now === 'none' ? 'gone' : now}`;
      const hits = allowances.filter((x) => x.key === key && x.path === path && x.line === (line ? Number(line) : null) && x.change === change);
      const free = hits.find((x) => x.used < x.count);
      if (hits.length) (free ?? hits[0]).used++;
      if (free) out.allowed++; else out.lost.push({ key, location, to: now });
    }
  }
  out.overused = allowances.filter((x) => x.used > x.count);
  return out;
}

// Per-case states: match | unsure | H (Chromium shows, Beacon hides) | V (the opposite) | error
// (the case does not point at exactly one element).
export function compareParity(base, cand) {
  const tally = (s) => Object.values(s).reduce((n, v) => ({ ...n, [v]: n[v] + 1 }), { match: 0, unsure: 0, H: 0, V: 0, error: 0 });
  const ids = (state) => Object.keys(cand).filter((id) => cand[id] === state);
  const fresh = (state) => ids(state).filter((id) => base[id] !== state);
  const newH = fresh('H'), errors = { base: Object.keys(base).filter((id) => base[id] === 'error'), candidate: ids('error') };
  const decided = (s) => Object.values(s).some((v) => v !== 'unsure' && v !== 'error');
  return {
    ok: decided(base) && decided(cand) && isDeepStrictEqual(Object.keys(base), Object.keys(cand)) && newH.length === 0 && errors.base.length === 0 && errors.candidate.length === 0,
    cases: Object.keys(cand).length, base: tally(base), candidate: tally(cand),
    candidate_H: ids('H'), candidate_V: ids('V'), new_H: newH, new_V: fresh('V'), new_unsure: fresh('unsure'), errors,
  };
}

const scanned = (report) => Number(/Static scan of (\d+)/.exec(report.metadata.audit_methods[0])?.[1] ?? 0);

// ok only if both sides scanned the same, non-zero number of files. With no located finding on either
// side there is nothing to compare but the summaries, so they must match.
export function checkPages(a, b, allow = [], dataset) {
  const d = diffFindings(a.findings, b.findings, allow, dataset);
  const files = scanned(b), baseFiles = scanned(a);
  const inFiles = [a, b].map((r) => r.findings.filter((f) => /:\d+$/.test(f.location)).length);
  const nothing = inFiles[0] === 0 && inFiles[1] === 0;
  const summaryEqual = isDeepStrictEqual(a.summary, b.summary);
  return {
    ok: files > 0 && files === baseFiles && d.lost.length === 0 && d.overused.length === 0 && (!nothing || summaryEqual),
    files, base_files: baseFiles, findings: b.findings.length, findings_in_files: { base: inFiles[0], candidate: inFiles[1] },
    no_findings: nothing,
    added: d.added, removed: d.removed, changed: d.changed, by_key: d.byKey,
    lost_count: d.lost.length, lost: d.lost, allowed: d.allowed, allowances: d.allowances, overused: d.overused,
    summary_equal: summaryEqual,
    styles_not_read_gained: d.stylesNotReadGained,
  };
}

export function verdictOf(steps) {
  if (steps.some((s) => s.ok === false)) return 'fail';
  return steps.length && steps.every((s) => s.ok === true) ? 'pass' : 'incomplete';
}

// One guard case against its findings. A finding without `check` is a fix; `review` is a verify.
export function passes(c, findings) {
  const fix = (f) => f.check !== 'review';
  if (c.expect?.anyOf) return findings.some((f) => c.expect.anyOf[f.key]?.includes(fix(f) ? 'fix' : 'verify'));
  if (c.expect?.noFix) return !findings.some((f) => fix(f) && c.expect.noFix.includes(f.key));
  if (typeof c.key !== 'string' || !Number.isInteger(c.expectedFix)) throw new ImproveError(`case ${c.id}: unknown expectation`);
  const fixes = findings.filter((f) => f.key === c.key && fix(f));
  // expectedFix is the 1-based line that must carry the only fix of that key; 0 means no fix at all
  return c.expectedFix ? fixes.length === 1 && fixes[0].location === `${c.id}.html:${c.expectedFix}` : fixes.length === 0;
}

// The agent task exists only in the report generator's output (--agent-output), not in the audit JSON.
const TASK_CHECK = { fix: 'fail', verify: 'review' };

// One side of one case. `got` is { findings, task }, or an error name if the audit or report threw.
export function judge(c, got) {
  if (!got?.findings) return { fail: true, error: true, disagree: false, seen: [] };
  const items = got.task.items.filter((i) => TASK_CHECK[i.status]);
  const tasks = items.flatMap((i) => i.instances.map((n) => ({ key: i.key, location: n.location, check: TASK_CHECK[i.status] })));
  const named = new Set(c.expect ? [...Object.keys(c.expect.anyOf ?? {}), ...(c.expect.noFix ?? [])] : [c.key]);
  const set = (list) => list.filter((f) => named.has(f.key)).map((f) => JSON.stringify([f.key, f.location, f.check === 'review'])).sort();
  const disagree = !isDeepStrictEqual(set(got.findings), set(tasks)) || items.some((i) => named.has(i.key) && i.instances_omitted > 0);
  const where = (from, list) => list.filter((f) => named.has(f.key)).map((f) => `${from} ${f.key} ${f.location} ${f.check === 'review' ? 'verify' : 'fix'}`);
  const seen = [...where('finding', got.findings), ...where('task', tasks)].sort();
  return { fail: disagree || !passes(c, got.findings) || !passes(c, tasks), disagree, seen };
}

// One guard file. ok: false blocks; null means the base could not be judged; true needs both sides
// to have answered every case and to have reported at least one of the findings the cases are about.
export function compareGuard(file, cases, a, b) {
  const rows = cases.map((c) => ({ id: c.id, quick: c.quick === true, was: judge(c, a[c.id]), now: judge(c, b[c.id]) }));
  const ids = (keep) => rows.filter(keep).map((r) => r.id);
  const judged = (r) => !r.was.error && !r.now.error;
  const newly = ids((r) => judged(r) && !r.was.fail && r.now.fail);
  const newlyDisagreeing = ids((r) => judged(r) && !r.was.disagree && r.now.disagree);
  // wrong on both sides, but not in the same way: the wrong answer moved
  const changed = ids((r) => judged(r) && r.was.fail && r.now.fail && !isDeepStrictEqual(r.was.seen, r.now.seen));
  const baseErrors = ids((r) => r.was.error).length, candidateErrors = ids((r) => r.now.error).length;
  const observed = [ids((r) => r.was.seen.length).length, ids((r) => r.now.seen.length).length];
  const blocked = candidateErrors || newly.length || newlyDisagreeing.length || changed.length
    || (!baseErrors && observed.includes(0));
  const quick = (keep) => rows.filter((r) => r.quick && keep(r)).length;
  return {
    file, ok: blocked ? false : baseErrors ? null : true, total: rows.length,
    base_errors: baseErrors, candidate_errors: candidateErrors,
    base_failing: ids((r) => !r.was.error && r.was.fail).length, candidate_failing: ids((r) => !r.now.error && r.now.fail).length,
    failing_in_both: ids((r) => judged(r) && r.was.fail && r.now.fail).length,
    base_disagree: ids((r) => r.was.disagree).length, candidate_disagree: ids((r) => r.now.disagree).length,
    observed: { base: observed[0], candidate: observed[1] },
    ...(rows.some((r) => r.quick) ? { quick: { total: quick(() => true), base_errors: quick((r) => r.was.error), base_failing: quick((r) => !r.was.error && r.was.fail), newly_failing: quick((r) => newly.includes(r.id)) } } : {}),
    newly_failing: newly, newly_disagreeing: newlyDisagreeing, changed_wrong: changed,
    fixed: ids((r) => judged(r) && r.was.fail && !r.now.fail),
    where: Object.fromEntries(rows.filter((r) => judged(r) && (r.was.fail || r.now.fail)).map((r) => [r.id, { base: r.was.seen, candidate: r.now.seen }])),
  };
}

// Where `path` really points: the nearest existing ancestor is resolved, the rest is appended.
export function real(path) {
  return existsSync(path) ? realpathSync(path) : join(real(dirname(path)), basename(path));
}

// Nothing that exists is ever written over, so only a new file inside an input is left to refuse.
function refuseOut(o) {
  if (!o.out) return;
  if (lstatSync(o.out, { throwIfNoEntry: false })) throw new ImproveError(`--out must name a new file: ${o.out}`);
  const target = real(o.out);
  const dirs = [o.base, o.candidate, ...o.pages, o.guard, ...o.extra, o.slow].filter(Boolean).map(real);
  if (dirs.some((d) => target.startsWith(d + sep))) throw new ImproveError(`--out would write into an input: ${o.out}`);
}

export function writeOut(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data, { flag: 'wx' });
}

// A guard case states exactly one of anyOf and noFix: judging would silently prefer anyOf.
function oneExpectation(e) {
  const list = (v) => Array.isArray(v) && v.length > 0;
  const key = (k) => typeof k === 'string' && k.trim() !== '';
  const anyOf = (v) => typeof v === 'object' && v !== null && !Array.isArray(v) && list(Object.keys(v))
    && Object.entries(v).every(([k, states]) => key(k) && list(states) && states.every((x) => x === 'fix' || x === 'verify'));
  return Object.keys(e ?? {}).length === 1 && (anyOf(e.anyOf) || (list(e.noFix) && e.noFix.every(key)));
}

// `read` collects what was actually read, for the record.
export function loadGuard(dir, hashes = {}, read = []) {
  return Object.fromEntries(Object.entries(GUARD).map(([name, [sha, min]]) => {
    let data;
    try { data = readFileSync(join(dir, `${name}.json`)); } catch { throw new ImproveError(`${name}.json is missing from --guard`); }
    const hash = sha256(data);
    read.push({ file: join(dir, `${name}.json`), sha256: hash });
    if (hash !== (hashes[name] ?? sha)) throw new ImproveError(`${name}.json: sha256 mismatch`);
    const cases = JSON.parse(data);
    if (!Array.isArray(cases) || cases.length < min) throw new ImproveError(`${name}.json: ${cases.length} cases, need ${min}`);
    // the id becomes a file name
    if (cases.some((c) => !/^[\w-]+$/.test(c.id) || typeof c.html !== 'string')) throw new ImproveError(`${name}.json: bad id or html`);
    if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new ImproveError(`${name}.json: duplicate id`);
    if (name === 'guard' && !cases.every((c) => oneExpectation(c.expect))) throw new ImproveError(`${name}.json: bad case`);
    return [name, cases];
  }));
}

// A later round's case set: no pinned hash or count, so the record says which file ran.
export function loadExtra(dir, i) {
  const file = join(dir, 'guard.json');
  const bad = (what) => new ImproveError(`${file}: ${what}`);
  let data, cases;
  try { data = readFileSync(file); cases = JSON.parse(data); } catch { throw bad('missing or not JSON'); }
  const good = (c) => typeof c?.id === 'string' && /^[\w-]+$/.test(c.id) && typeof c.html === 'string' && oneExpectation(c.expect);
  if (!Array.isArray(cases) || !cases.length || !cases.every(good)) throw bad('bad case');
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw bad('duplicate id');
  return { name: `extra-${i}`, file, sha256: sha256(data), cases };
}

// ---- steps -----------------------------------------------------------------

function build({ candidate }) {
  const r = run(['build.mjs', '--check'], { cwd: candidate, timeout: TIMEOUT.build });
  const tail = `${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-5);
  const outputs = Number(/all (\d+) outputs match/.exec(r.stdout)?.[1] ?? 0); // exit 0 alone proves nothing
  return { ok: r.ok && outputs > 0, detail: { result: why(r), tail } };
}

// What bare `node --test` picks up: anything under a test/ directory, and *.test.* style names.
export const inTestDir = (path) => path.split('/').slice(0, -1).includes('test');

export function testFiles(root, under = '') {
  return readdirSync(join(root, under), { withFileTypes: true }).flatMap((e) => {
    const path = under ? `${under}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.git' ? [] : testFiles(root, path);
    const test = /\.[cm]?[jt]s$/.test(e.name) && (inTestDir(path) || /(^test|^test-.*|[._-]test)\.[cm]?[jt]s$/.test(e.name));
    return test ? [path] : [];
  }).sort();
}

// The runner's own result events: counts never come from text that a test can print.
const SUITE_REPORTER = `export default async function* (source) {
  for await (const { type, data } of source) {
    if (type === 'test:summary' && data.file === undefined) yield JSON.stringify({ total: data.counts }) + '\\n';
    if (type === 'test:start') yield JSON.stringify({ start: true, name: data.name, nesting: data.nesting }) + '\\n';
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const { file, entryFile, name, nesting, line, column, skip, todo, details } = data;
    yield JSON.stringify({ file, entryFile, name, nesting, line, column, ok: type === 'test:pass', suite: details.type === 'suite', skip: skip !== undefined, todo: todo !== undefined }) + '\\n';
  }
}
`;

// Every test as entry file and full name: a start event names the parents of the results that follow
// it. One stack, because files run one at a time and a helper's test is declared in another file.
function namedTests(lines, rel, placeholder) {
  let open = [];
  const tests = [];
  for (const x of lines.filter((l) => !l.total)) {
    const test = [...open.slice(0, x.nesting), x.name];
    if (x.start) open = test;
    else if ((!x.suite || x.skip || x.todo) && !(x.ok && placeholder(x))) tests.push({ file: rel(x.entryFile ?? x.file), test, state: !x.ok ? 'fail' : x.skip ? 'skip' : x.todo ? 'todo' : 'pass' });
  }
  return tests;
}

// The same command as CI, one file at a time, so discovery is the runner's own.
function runTests(checkout, reporter, seen) {
  const r = run(['--test', '--test-concurrency=1', `--test-reporter=${pathToFileURL(reporter).href}`, `--test-reporter-destination=${seen}`],
    { cwd: checkout, timeout: TIMEOUT.suite });
  const lines = existsSync(seen) ? readFileSync(seen, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const root = realpathSync(checkout);
  const rel = (file) => relative(root, file).split(sep).join('/');
  // node reports a file that registers no test as a test named after the file
  // (at 1:1, which tells it from a real test that happens to carry that name)
  const placeholder = (x) => x.nesting === 0 && resolve(root, x.name) === x.file && (x.line ?? 1) === 1 && (x.column ?? 1) === 1;
  return { r, lines, rel, placeholder };
}

function suite({ base, candidate, testNames }) {
  const files = testFiles(candidate);
  const missing = testFiles(base).filter((n) => !files.includes(n));
  if (!files.length) return { ok: false, detail: { files: 0, missing_files: missing } };
  const dir = mkdtempSync(join(tmpdir(), 'beacon-gate-suite-'));
  try {
    const reporter = join(dir, 'results.mjs');
    writeFileSync(reporter, SUITE_REPORTER);
    const { r, lines, rel, placeholder } = runTests(candidate, reporter, join(dir, 'seen.ndjson'));
    const total = lines.find((x) => x.total)?.total; // the run's own sum; not every Node version sends it
    const results = lines.filter((x) => !x.total && !x.start);
    const tests = results.filter((x) => !x.suite && !(x.ok && placeholder(x)));
    const failing = [...new Set(results.filter((x) => !x.ok).map((x) => x.name))];
    // by entry file, as namedTests does: a helper's top-level test is declared elsewhere
    const ran = [...new Set(results.filter((x) => x.nesting === 0).map((x) => rel(x.entryFile ?? x.file)))].sort();
    const blank = results.filter((x) => x.ok && placeholder(x));
    const empty = [...new Set(blank.map((x) => rel(x.file)))];
    const count = (keep) => tests.filter(keep).length;
    const detail = { result: why(r), files: files.length, files_run: ran.length, not_run: files.filter((f) => !ran.includes(f)), pass: total ? total.passed - blank.length : count((x) => x.ok && !x.skip && !x.todo), fail: total?.failed ?? count((x) => !x.ok && !x.todo), skipped: total?.skipped ?? count((x) => x.skip), failing, missing_files: missing, empty_files: empty };
    if (testNames) {
      const was = runTests(base, reporter, join(dir, 'base.ndjson'));
      // every file the base's suite starts from, one with no test in it included
      const entries = [...new Set([...testFiles(base), ...was.lines.filter((x) => x.file && !x.start).map((x) => was.rel(x.entryFile ?? x.file))])].sort();
      // without entryFile, a result declared outside the test files cannot be put under its entry file
      const offFile = (ls, at, root) => { const known = new Set(testFiles(root)); return ls.some((x) => x.file && !x.start && !x.entryFile && !known.has(at(x.file))); };
      detail.tests = {
        unattributed: offFile(was.lines, was.rel, base) || offFile(lines, rel, candidate),
        base: { result: why(was.r), files: entries, tests: namedTests(was.lines, was.rel, was.placeholder) },
        candidate: { result: why(r), tests: namedTests(lines, rel, placeholder) },
      };
    }
    return { ok: r.ok && detail.pass > 0 && detail.fail === 0 && isDeepStrictEqual(ran, files) && !missing.length && !empty.length, detail };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function audit(checkout, cwd, target, out, options) {
  const r = run([scannerOf(checkout), '--output', out, target], { cwd, ...options });
  return { ...r, report: r.ok ? readJson(out) : null };
}

function pages({ base, candidate, pages: dirs, allow, tmp }) {
  const bound = allow.map((x) => ({ ...x, dataset: real(resolve(x.dataset)) }));
  const detail = dirs.map((dir, i) => {
    const [a, b] = [base, candidate].map((c, j) => audit(c, dir, '.', join(tmp, `pages-${i}-${j}.json`), { timeout: TIMEOUT.pages }));
    if (!a.ok || !b.ok) return { dir, ok: false, base: why(a), candidate: why(b) }; // stderr may quote a page
    return { dir, ...checkPages(a.report, b.report, bound, real(dir)) };
  });
  const used = detail.flatMap((d) => d.allowances ?? []);
  const unused = bound.filter((x) => !used.some((u) => u.used >= u.count && isDeepStrictEqual({ ...u, used: 0 }, { ...x, used: 0 })));
  const ok = !detail.every((d) => d.ok) ? false : detail.every((d) => d.no_findings) ? null : true;
  return { ok, detail, unused_allowances: unused };
}

const PARITY_CHILD = `
import { readFileSync } from 'node:fs';
const [model, file] = process.argv.slice(1);
const { parsePage } = await import(model);
const out = {};
const cases = JSON.parse(readFileSync(file, 'utf8'));
if (!Array.isArray(cases)) throw new Error('cases must be an array');
for (const c of cases) {
  if (!c.id || c.id in out || typeof c.html !== 'string' || !['hidden', 'visible'].includes(c.chromium)) throw new Error('bad case');
  const page = parsePage(c.html);
  const named = typeof c.element === 'string' && c.element !== '';
  const hits = named ? page.elements.filter((x) => x.attrs.get('data-n') === c.element) : [];
  const [e] = hits;
  out[c.id] = hits.length !== 1 ? 'error' : page.stylesUnread || e.unsure ? 'unsure'
    : e.hidden === (c.chromium === 'hidden') ? 'match' : e.hidden ? 'H' : 'V';
}
console.log(JSON.stringify(out));
`;

// The scanner and the report generator run on import, so a fresh `?case=N` import handles one file
// like the CLI does, without a process per case.
const GUARD_CHILD = `
import { readFileSync, writeFileSync } from 'node:fs';
const [scanner, reporter, outDir, ...ids] = process.argv.slice(1);
const log = console.log;
console.log = () => {};
const results = {};
for (const [i, id] of ids.entries()) {
  const out = outDir + '/' + i + '.json', task = outDir + '/' + i + '.task.json';
  const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  try {
    process.argv = [process.execPath, scanner, '--output', out, id + '.html'];
    await import(scanner + '?case=' + i);
    process.argv = [process.execPath, reporter, out, '--output', outDir + '/' + i + '.report.html', '--agent-output', task];
    await import(new URL(reporter + '?case=' + i, 'file:'));
    results[id] = {
      findings: read(out).findings.map(({ key, location, check }) => ({ key, location, check })),
      task: { items: read(task).items.map(({ key, status, instances, instances_omitted }) => ({ key, status, instances_omitted, instances: instances.map(({ location }) => ({ location })) })) },
    };
  } catch (e) { results[id] = e.name; }
}
writeFileSync(outDir + '/results.json', JSON.stringify(results));
`;

function guard({ base, candidate, guardCases, extra = [], tmp }) {
  const pinned = Object.entries(guardCases ?? {}).map(([name, cases]) => ({ name, cases }));
  const detail = [...pinned, ...extra].map(({ name, cases, file, sha256: hash }) => {
    const id = file ? { file, sha256: hash } : { file: name };
    const dir = join(tmp, `guard-${name}`);
    mkdirSync(dir);
    for (const c of cases) writeFileSync(join(dir, `${c.id}.html`), c.html);
    const [a, b] = [base, candidate].map((checkout, j) => {
      const out = join(tmp, `guard-${name}-${j}`);
      mkdirSync(out);
      const scanner = scannerOf(checkout);
      const r = run(['--input-type=module', '-e', GUARD_CHILD, pathToFileURL(scanner).href,
        pathToFileURL(join(dirname(scanner), 'generate-report.mjs')).href, out, ...cases.map((c) => c.id)],
        { cwd: dir, timeout: TIMEOUT.guard, env: { NODE_OPTIONS: '--max-old-space-size=4096' } });
      return r.ok ? { results: readJson(join(out, 'results.json')) } : { error: why(r) };
    });
    if (a.error || b.error) return { ...id, ok: b.error ? false : null, base: a.error ?? 'ran', candidate: b.error ?? 'ran' };
    return { ...compareGuard(name, cases, a.results, b.results), ...id };
  });
  // extra sets alone can fail a candidate but never pass it
  const ok = !detail.length || detail.some((d) => d.ok === false) ? false : pinned.length && detail.every((d) => d.ok === true) ? true : null;
  return { ok, detail };
}

// Runs the scanner and records its own CPU use on the way out.
const SLOW_CHILD = `
import { writeFileSync } from 'node:fs';
const [usage, scanner, out, file] = process.argv.slice(1);
process.on('exit', () => { const u = process.resourceUsage(); writeFileSync(usage, String(Math.round((u.userCPUTime + u.systemCPUTime) / 1000))); });
process.argv = [process.execPath, scanner, '--output', out, file];
await import(scanner);
`;

function parity({ base, candidate, parity: file }) {
  const [a, b] = [base, candidate].map((c) => run(['--input-type=module', '-e', PARITY_CHILD,
    pathToFileURL(join(c, 'core', 'scripts', 'page-model.mjs')).href, file], { timeout: TIMEOUT.parity }));
  if (!a.ok || !b.ok) return { ok: false, detail: { base: why(a), candidate: why(b) } };
  const { ok, ...detail } = compareParity(JSON.parse(a.stdout), JSON.parse(b.stdout));
  return { ok, detail };
}

function slow({ candidate, slow: dir, tmp }) {
  const files = readdirSync(dir).filter((n) => statSync(join(dir, n)).isFile()).sort();
  const rows = files.map((file, i) => {
    const usage = join(tmp, `slow-${i}.cpu`);
    const r = run(['--input-type=module', '-e', SLOW_CHILD, usage, pathToFileURL(scannerOf(candidate)).href, join(tmp, `slow-${i}.json`), file],
      { cwd: dir, timeout: TIMEOUT.slowWall, env: { NODE_OPTIONS: '--max-old-space-size=2048' } });
    const cpu_ms = r.ok ? Number(readFileSync(usage, 'utf8')) : null; // a killed child leaves no record
    const over = cpu_ms > SLOW_CPU_MS;
    // exit 0 is not enough: the report must say it read the file
    const read = r.ok && scanned(readJson(join(tmp, `slow-${i}.json`))) > 0;
    return { file, cpu_ms, ms: r.ms, result: over ? 'cpu limit' : r.ok && !read ? 'not scanned' : why(r), ok: read && !over };
  });
  const failed = rows.filter((r) => !r.ok).map(({ file, result }) => ({ file, result }));
  const slowest = [...rows].sort((x, y) => (y.cpu_ms ?? Infinity) - (x.cpu_ms ?? Infinity)).slice(0, 3).map(({ file, cpu_ms, ms }) => ({ file, cpu_ms, ms }));
  return { ok: rows.length > 0 && failed.length === 0, detail: { files: rows.length, failed, slowest } };
}

export const STEPS = { build, suite, pages, guard, parity, slow };

// ---- command ---------------------------------------------------------------

function parse(argv) {
  const o = { pages: [], extra: [], hashes: {} };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].slice(2);
    if (argv[i] === '--skip-suite') { o.skipSuite = true; continue; }
    if (argv[i] === '--test-names') { o.testNames = true; continue; }
    if (!argv[i].startsWith('--') || !['base', 'candidate', 'guard', 'guard-hash', 'guard-extra', 'pages', 'allow', 'parity', 'slow', 'out'].includes(k)) throw new ImproveError(`unexpected argument ${argv[i]}`);
    const v = argv[++i];
    if (v === undefined) throw new ImproveError(`--${k} needs a value`);
    if (k === 'guard-hash') {
      const [name, sha] = v.split('=');
      if (!GUARD[name] || !sha) throw new ImproveError('--guard-hash needs guard|selectors|captcha=<sha256>');
      o.hashes[name] = sha;
    } else if (k === 'guard-extra') o.extra.push(resolve(v));
    else if (k === 'pages') o.pages.push(resolve(v)); else o[k] = resolve(v);
  }
  if (!o.base || !o.candidate || !o.pages.length) throw new ImproveError('--base, --candidate and --pages are required');
  for (const d of [o.base, o.candidate, ...o.pages, ...(o.slow ? [o.slow] : [])]) {
    if (!statSync(d, { throwIfNoEntry: false })?.isDirectory()) throw new ImproveError(`not a directory: ${d}`);
  }
  // the same pages twice would let one allowance be used once per copy
  if (new Set(o.pages.map(real)).size !== o.pages.length) throw new ImproveError('--pages names the same directory twice');
  refuseOut(o); // before any child process runs
  return o;
}

export function gate(argv) {
  let tmp = null;
  try {
    const o = parse(argv);
    const allow = o.allow ? readJson(o.allow) : [];
    const complete = (x) => [x?.dataset, x?.path, x?.key].every((v) => typeof v === 'string' && v) && (x.line === null || Number.isInteger(x.line))
      && ['fail->review', 'fail->gone', 'review->gone'].includes(x.change) && Number.isInteger(x.count) && x.count > 0;
    if (!Array.isArray(allow) || !allow.every(complete)) throw new ImproveError('--allow must hold an array of {dataset, path, key, line, change, count}');
    const rows = new Set(allow.map((x) => JSON.stringify([real(resolve(x.dataset)), x.path, x.key, x.line, x.change])));
    if (rows.size !== allow.length) throw new ImproveError('--allow holds duplicate rows');
    tmp = mkdtempSync(join(tmpdir(), 'beacon-gate-'));
    const read = [];
    const guardCases = o.guard ? loadGuard(o.guard, o.hashes, read) : null; // bad guard files stop the run
    const extra = o.extra.map(loadExtra);
    const setFiles = [...read, ...extra.map(({ file, sha256: hash }) => ({ file, sha256: hash }))];
    const overrides = Object.entries(o.hashes).map(([set, hash]) => ({ set, sha256: hash }));
    const ctx = { ...o, allow, tmp, guardCases, extra };
    const planned = [['build', build], ['suite', o.skipSuite ? null : suite], ['pages', pages], ['guard', o.guard || o.extra.length ? guard : null],
      ...(o.parity ? [['parity', parity]] : []), ...(o.slow ? [['slow', slow]] : [])];
    // the same directory on both sides compares a thing with itself: never a pass
    const same = real(o.base) === real(o.candidate);
    const distinct = { name: 'distinct', ok: same ? null : true, detail: same ? 'base and candidate are the same directory' : 'ok', ms: 0 };
    const steps = [distinct, ...planned.map(([name, fn]) => {
      if (!fn) return { name, ok: null, skipped: true, detail: name === 'suite' ? 'skipped by --skip-suite' : 'no --guard', ms: 0 };
      const t = Date.now();
      let r;
      // a parse error can quote its input, so only the error type is recorded
      try { r = fn(ctx); } catch (e) { r = { ok: false, detail: { error: e.code ?? e.name } }; }
      return { name, ...r, ms: Date.now() - t };
    })];
    // only the built-in pins lead to "pass": the caller cannot approve its own sets
    const found = verdictOf(steps);
    const verdict = found === 'pass' && overrides.length ? 'incomplete' : found;
    const record = { ok: true, command: 'gate', verdict, at: new Date().toISOString(), base: o.base, candidate: o.candidate, guard_hash_overrides: overrides, set_files: setFiles, steps };
    if (o.out) writeOut(o.out, `${JSON.stringify(record, null, 2)}\n`);
    console.log(JSON.stringify(o.out ? { ok: true, command: 'gate', verdict, out: o.out } : record, null, 2));
    return verdict === 'pass' ? 0 : 1;
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e.message }, null, 2));
    return e instanceof ImproveError ? e.exit : 1;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exitCode = gate(process.argv.slice(2));
