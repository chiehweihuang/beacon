// Beacon · improvement gate: the pure verdict rules, plus one end-to-end run without the suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { diffFindings, compareParity, verdictOf, passes, loadGuard, judge, writeOut, compareGuard, checkPages, run, STEPS, TIMEOUT } from '../tools/improvement/gate.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const f = (key, location, check) => ({ key, location, ...(check ? { check } : {}) });

test('findings diff: added, removed, changed, and duplicates at one location', () => {
  const d = diffFindings(
    [f('a', 'x.html:1'), f('b', 'x.html:2'), f('c', 'x.html:3', 'review'), f('d', 'x.html:4'), f('d', 'x.html:4')],
    [f('a', 'x.html:1', 'review'), f('c', 'x.html:3'), f('d', 'x.html:4'), f('styles-not-read', 'y.html', 'review')],
  );
  assert.deepEqual([d.added, d.removed, d.changed], [1, 2, 2]);
  assert.deepEqual(d.byKey, {
    a: { 'fail->review': 1 }, b: { 'fail->none': 1 }, c: { 'review->fail': 1 },
    d: { 'fail->none': 1 }, 'styles-not-read': { 'none->review': 1 },
  });
  assert.deepEqual(d.lost.map((l) => l.key).sort(), ['a', 'b', 'd']);
  assert.deepEqual(d.stylesNotReadGained, ['y.html']);
});

test('lost: fails and reviews block; a review that becomes a fail is not a loss', () => {
  assert.equal(diffFindings([f('a', 'x:1', 'review')], []).lost.length, 1);
  assert.equal(diffFindings([f('a', 'x:1', 'review')], [f('a', 'x:1')]).lost.length, 0);
  assert.equal(diffFindings([f('a', 'x:1')], [f('a', 'x:1', 'review')]).lost.length, 1);
  assert.equal(diffFindings([], [f('a', 'x:1')]).lost.length, 0);
});

test('allow list: bound to data set, path, key, line, direction and count', () => {
  const base = [f('a', 'h.html:2'), f('a', 'h.html:2'), f('a', 'n.html:2'), f('r', 'n.html:3', 'review')];
  const entry = (extra) => ({ dataset: '/d1', path: 'h.html', key: 'a', line: 2, change: 'fail->gone', count: 2, ...extra });
  const lost = (allow, dataset = '/d1') => diffFindings(base, [], allow, dataset);
  const one = lost([entry()]);
  assert.deepEqual([one.allowed, one.lost.map((l) => l.location)], [2, ['n.html:2', 'n.html:3']]);
  assert.deepEqual(one.allowances.map((a) => [a.used, a.count]), [[2, 2]]);
  for (const wrong of [{ path: 'n.html', line: 3 }, { key: 'b' }, { line: 3 }, { change: 'fail->review' }, { change: 'review->gone' }]) {
    assert.equal(lost([entry(wrong)]).allowed, 0, JSON.stringify(wrong));
  }
  assert.equal(lost([entry()], '/d2').allowed, 0);
  const over = lost([entry({ count: 1 })]);
  assert.deepEqual([over.overused.length, over.allowed, over.lost.length], [1, 1, 3]);
  const report = { metadata: { audit_methods: ['Static scan of 1 UI-like file(s)'] }, summary: {}, findings: base };
  assert.equal(checkPages(report, { ...report, findings: base.slice(1) }, [entry({ count: 1 })], '/d1').ok, true);
  assert.equal(checkPages(report, { ...report, findings: [] }, [entry({ count: 1 })], '/d1').ok, false);
});

test('pages step: allowances are per directory, unused ones are reported, nothing located is incomplete', (t) => {
  const one = temp(t), two = temp(t);
  writeFileSync(join(one, 'hidden.html'), BUTTON);
  writeFileSync(join(two, 'nested-change.html'), BUTTON);
  const deaf = fake(t, `writeFileSync(out, JSON.stringify({ metadata: { audit_methods: ['Static scan of 1'] }, summary: {}, findings: [] }));`);
  const loud = fake(t, `writeFileSync(out, JSON.stringify({ metadata: { audit_methods: ['Static scan of 1'] }, summary: {}, findings: [{ key: 'b', check: 'review', location: (statSync('hidden.html', { throwIfNoEntry: false }) ? 'hidden' : 'nested-change') + '.html:2' }] }));`);
  const allow = [{ dataset: two, path: 'nested-change.html', key: 'b', line: 2, change: 'review->gone', count: 1 },
    { dataset: two, path: 'other.html', key: 'b', line: 2, change: 'review->gone', count: 1 }];
  const step = STEPS.pages({ base: loud, candidate: deaf, pages: [one, two], allow, tmp: temp(t) });
  assert.equal(step.ok, false);
  assert.deepEqual(step.detail.map((d) => d.ok), [false, true]);
  assert.deepEqual(step.unused_allowances.map((a) => a.path), ['other.html']);
  const silent = STEPS.pages({ base: deaf, candidate: deaf, pages: [one], allow: [], tmp: temp(t) });
  assert.deepEqual([silent.ok, silent.detail[0].no_findings], [null, true]);
  assert.equal(STEPS.pages({ base: deaf, candidate: deaf, pages: [one], allow: [], tmp: temp(t) }).ok, null);
});

test('--allow entries must be complete', (t) => {
  const pages = temp(t), file = join(temp(t), 'allow.json');
  writeFileSync(file, JSON.stringify([{ key: 'a', location: 'x.html:1' }]));
  const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), '--base', REPO, '--candidate', REPO, '--pages', pages, '--allow', file, '--skip-suite'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(p.status, 2);
  assert.match(JSON.parse(p.stdout).error, /--allow/);
});

test('parity: a new H fails, a new V does not, an inherited H does not', () => {
  const base = { p: 'match', q: 'match', r: 'H' };
  assert.equal(compareParity(base, { p: 'H', q: 'match', r: 'H' }).ok, false);
  const v = compareParity(base, { p: 'V', q: 'unsure', r: 'H' });
  assert.equal(v.ok, true);
  assert.deepEqual(v.candidate, { match: 0, unsure: 1, H: 1, V: 1, error: 0 });
  assert.equal(compareParity(base, { p: 'error', q: 'match', r: 'H' }).ok, false);
  assert.equal(compareParity({ ...base, p: 'error' }, { p: 'match', q: 'match', r: 'H' }).ok, false);
  assert.equal(compareParity({}, {}).ok, false);
});

test('verdict: pass, fail, incomplete', () => {
  assert.equal(verdictOf([{ ok: true }, { ok: true }]), 'pass');
  assert.equal(verdictOf([{ ok: true }, { ok: false }, { ok: null, skipped: true }]), 'fail');
  assert.equal(verdictOf([{ ok: true }, { ok: null, skipped: true }]), 'incomplete');
  assert.equal(verdictOf([]), 'incomplete');
});

test('end to end with --skip-suite: identical checkouts give zero differences and "incomplete"', (t) => {
  const pages = mkdtempSync(join(tmpdir(), 'improve-gate-'));
  t.after(() => rmSync(pages, { recursive: true, force: true }));
  writeFileSync(join(pages, 'a.html'), '<!DOCTYPE html><title>a</title><img src="x.png">');
  writeFileSync(join(pages, 'b.html'), '<!DOCTYPE html><html lang="en"><title>b</title><button></button>');
  const cases = join(pages, 'cases.json');
  writeFileSync(cases, JSON.stringify([
    { id: 'shown', element: '0', chromium: 'visible', html: '<button data-n=0>x</button>' },
    { id: 'gone', element: '0', chromium: 'hidden', html: '<button data-n=0 hidden>x</button>' },
    { id: 'wrong', element: '0', chromium: 'visible', html: '<button data-n=0 hidden>x</button>' },
  ]));
  const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/cli.mjs'), 'gate', '--base', REPO, '--candidate', REPO, '--pages', pages, '--parity', cases, '--skip-suite'], { encoding: 'utf8', timeout: 120000 });
  const out = JSON.parse(p.stdout);
  assert.equal(p.status, 1);
  assert.equal(out.verdict, 'incomplete');
  const step = out.steps.find((s) => s.name === 'pages');
  assert.equal(step.ok, true);
  const [d] = step.detail;
  assert.deepEqual([d.files, d.added, d.removed, d.changed, d.summary_equal], [2, 0, 0, 0, true]);
  assert.ok(d.findings > 0);
  const parity = out.steps.find((s) => s.name === 'parity');
  assert.equal(parity.ok, true);
  assert.deepEqual(parity.detail.candidate, { match: 2, unsure: 0, H: 1, V: 0, error: 0 });
});

const SHIPPED = { guard: 43, selectors: 814, captcha: 11 };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const BUTTON = '<!DOCTYPE html><html lang="en"><title>t</title>\n<button></button>'; // nameless button on line 2
const CASE = {
  guard: { html: BUTTON, expect: { anyOf: { 'button-name-missing': ['fix'] } } },
  selectors: { html: BUTTON, key: 'button-name-missing', expectedFix: 2 },
  captcha: { html: '<!DOCTYPE html><html lang="en"><title>t</title>\n<img src="/captcha.png" alt="Type the letters shown">', key: 'auth-text-captcha', expectedFix: 2 },
};
// Writes the three files and returns their --guard-hash flags.
function guardDir(dir, edit = (name, cases) => cases) {
  return Object.entries(SHIPPED).flatMap(([name, n]) => {
    const text = JSON.stringify(edit(name, Array.from({ length: n }, (_, i) => ({ id: `${name}-${i}`, ...CASE[name] }))));
    writeFileSync(join(dir, `${name}.json`), text);
    return ['--guard-hash', `${name}=${sha(text)}`];
  });
}
const temp = (t) => {
  const d = mkdtempSync(join(tmpdir(), 'improve-gate-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

test('guard case rules: anyOf, noFix, expected fix line', () => {
  const button = (line, check, file = 'x.html') => ({ key: 'b', location: `${file}:${line}`, ...(check ? { check } : {}) });
  const any = { expect: { anyOf: { b: ['fix'], c: ['verify'] } } };
  assert.equal(passes(any, [button(2)]), true);
  assert.equal(passes(any, [button(2, 'review')]), false);
  assert.equal(passes(any, [{ key: 'c', location: 'x.html', check: 'review' }]), true);
  const none = { expect: { noFix: ['b'] } };
  assert.equal(passes(none, [button(2, 'review')]), true);
  assert.equal(passes(none, [button(2)]), false);
  const one = { id: 'x', key: 'b', expectedFix: 2 };
  assert.equal(passes(one, [button(2)]), true);
  assert.equal(passes(one, [button(2), button(1, 'review')]), true);
  assert.equal(passes(one, [button(2), button(3)]), false); // over-reporting is a failure
  assert.equal(passes(one, [button(2, undefined, 'y.html')]), false);
  assert.equal(passes(one, [button(2), button(2)]), false);
  assert.equal(passes(one, [button(3)]), false);
  assert.equal(passes({ key: 'b', expectedFix: 0 }, [button(9, 'review')]), true);
  assert.equal(passes({ key: 'b', expectedFix: 0 }, [button(9)]), false);
  assert.throws(() => passes({}, []));
});

test('guard files: wrong hash, missing file, short count and duplicate id are refused', (t) => {
  const dir = temp(t);
  const hashes = (flags) => Object.fromEntries(flags.filter((x) => x.includes('=')).map((x) => x.split('=')));
  assert.equal(loadGuard(dir, hashes(guardDir(dir))).selectors.length, 814);
  assert.throws(() => loadGuard(dir, {}), /sha256/);
  assert.throws(() => loadGuard(dir, hashes(guardDir(dir, (n, c) => (n === 'captcha' ? c.slice(1) : c)))), /captcha.*10 cases/);
  assert.throws(() => loadGuard(dir, hashes(guardDir(dir, (n, c) => (n === 'guard' ? [...c, c[0]] : c)))), /duplicate/);
  const flags = guardDir(dir);
  rmSync(join(dir, 'guard.json'));
  assert.throws(() => loadGuard(dir, hashes(flags)), /guard\.json is missing/);
});

test('guard step end to end: same checkout passes, a scanner that reports nothing fails', (t) => {
  const dir = temp(t), deaf = temp(t), pages = temp(t);
  const flags = guardDir(dir);
  writeFileSync(join(pages, 'a.html'), BUTTON);
  mkdirSync(join(deaf, 'core', 'scripts'), { recursive: true });
  writeFileSync(join(deaf, 'core/scripts/generate-report.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[6], JSON.stringify({ items: [] }));\n");
  writeFileSync(join(deaf, 'core/scripts/static-audit.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[3], JSON.stringify({ metadata: { audit_methods: ['Static scan of 1'] }, summary: {}, findings: [] }));\n");
  const gateRun = (candidate) => {
    const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), '--base', REPO, '--candidate', candidate, '--pages', pages, '--slow', pages, '--guard', dir, ...flags, '--skip-suite'], { encoding: 'utf8', timeout: 300000 });
    return Object.fromEntries(JSON.parse(p.stdout).steps.map((s) => [s.name, s]));
  };
  const same = gateRun(REPO);
  assert.equal(same.guard.ok, true);
  assert.deepEqual(same.guard.detail.map((d) => [d.total, d.base_failing, d.newly_failing.length]), [[43, 0, 0], [814, 0, 0], [11, 0, 0]]);
  assert.ok(same.slow.detail.slowest[0].cpu_ms > 0);
  const bad = gateRun(deaf);
  assert.equal(bad.guard.ok, false);
  assert.deepEqual(bad.guard.detail.map((d) => d.newly_failing.length), [43, 814, 11]);
});

const verdict = (c, got) => { const { fail, disagree } = judge(c, got); return { fail, disagree }; };

test('guard judge: findings and agent task instances must both meet the case and agree', () => {
  const c = { id: 'x', key: 'b', expectedFix: 2 };
  const findings = [{ key: 'b', location: 'x.html:2' }];
  const task = (status, location = 'x.html:2', key = 'b') => ({ items: [{ key, status, instances: [{ location }], instances_omitted: 0 }] });
  assert.deepEqual(verdict(c, { findings, task: task('fix') }), { fail: false, disagree: false });
  assert.deepEqual(verdict(c, { findings, task: task('verify') }), { fail: true, disagree: true });
  assert.deepEqual(verdict(c, { findings, task: { items: [] } }), { fail: true, disagree: true });
  assert.deepEqual(verdict(c, { findings, task: task('fix', 'x.html:3') }), { fail: true, disagree: true });
  assert.equal(judge(c, { findings: [], task: task('fix') }).fail, true);
  // keys the case does not name are not compared
  const extra = { items: [...task('fix').items, ...task('optional', 'x.html:1', 'other').items] };
  assert.equal(judge(c, { findings, task: extra }).fail, false);
  assert.deepEqual(verdict(c, 'TypeError'), { fail: true, disagree: false });
  assert.equal(judge(c, 'TypeError').error, true);
});

test('--out is refused inside any input, through a symlinked parent, and on --allow or --parity', (t) => {
  const root = temp(t);
  const dir = (n) => { mkdirSync(join(root, n)); return join(root, n); };
  const [base, cand, pages, pages2, guard, slow, elsewhere] = ['base', 'cand', 'pages', 'pages2', 'guard', 'slow', 'elsewhere'].map(dir);
  const allow = join(elsewhere, 'allow.json'), parity = join(elsewhere, 'parity.json');
  writeFileSync(allow, '[]');
  writeFileSync(parity, '[]');
  writeFileSync(join(pages, 'a.html'), BUTTON);
  symlinkSync(pages, join(root, 'alias'));
  symlinkSync(join(pages, 'a.html'), join(root, 'filelink'));
  const args = ['--base', base, '--candidate', cand, '--pages', pages, '--pages', pages2, '--guard', guard, '--slow', slow, '--allow', allow, '--parity', parity, '--skip-suite'];
  const refused = [join(base, 'o.json'), join(cand, 'new', 'deep.json'), join(pages, 'a.html'), join(pages2, 'o.json'),
    join(guard, 'guard.json'), join(slow, 'o.json'), join(root, 'alias', 'a.html'), join(root, 'alias', 'n', 'o.json'), join(root, 'filelink'), allow, parity];
  for (const out of refused) {
    const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), ...args, '--out', out], { encoding: 'utf8', timeout: 60000 });
    assert.equal(p.status, 2, out);
    assert.match(JSON.parse(p.stdout).error, /--out/, out);
  }
  assert.equal(readFileSync(join(pages, 'a.html'), 'utf8'), BUTTON);
  assert.equal(readFileSync(allow, 'utf8'), '[]');
});

test('--out creates a new file and never replaces one', (t) => {
  const dir = temp(t), out = join(dir, 'new', 'rec.json');
  assert.throws(() => writeOut(out, undefined));
  writeOut(out, 'first');
  assert.throws(() => writeOut(out, 'second'), /EEXIST/);
  assert.equal(readFileSync(out, 'utf8'), 'first');
  assert.deepEqual(readdirSync(dirname(out)), ['rec.json']);
});

// ---- the gate passes only on positive evidence --------------------------------

const CASES = [{ id: 'x', key: 'b', expectedFix: 2 }, { id: 'y', key: 'b', expectedFix: 0 }];
const at = (id, line, check) => ({ key: 'b', location: `${id}.html:${line}`, ...(check ? { check } : {}) });
const side = (findings, taskFindings = findings) => ({ findings, task: { items: taskFindings.map((f) => ({ key: f.key, status: f.check === 'review' ? 'verify' : 'fix', instances: [{ location: f.location }] })) } });
const right = { x: side([at('x', 2)]), y: side([]) };

test('guard: an errored case never passes; base-only is incomplete, candidate is fail', () => {
  assert.equal(compareGuard('g', CASES, right, right).ok, true);
  const broken = { x: 'TypeError', y: 'TypeError' };
  const both = compareGuard('g', CASES, broken, broken);
  assert.equal(both.ok, false);
  assert.deepEqual([both.base_errors, both.candidate_errors, both.failing_in_both, both.fixed.length], [2, 2, 0, 0]);
  const baseOnly = compareGuard('g', CASES, { ...right, y: 'TypeError' }, { x: side([at('x', 2)]), y: side([at('y', 5)]) });
  assert.equal(baseOnly.ok, null); // the candidate is wrong on y, but nothing to compare it with
  assert.deepEqual([baseOnly.base_errors, baseOnly.candidate_errors, baseOnly.fixed.length], [1, 0, 0]);
  assert.equal(compareGuard('g', CASES, right, { ...right, y: 'TypeError' }).ok, false);
  assert.equal(compareGuard('g', CASES, right, { x: right.x }).ok, false); // a result that never arrived
});

test('guard: a new finding/task disagreement and a moved wrong answer both block', () => {
  const wrong = { ...right, y: side([at('y', 5)]) };
  const same = compareGuard('g', CASES, wrong, wrong);
  assert.equal(same.ok, true);
  assert.deepEqual(same.where.y.base, ['finding b y.html:5 fix', 'task b y.html:5 fix']);
  const lostTask = compareGuard('g', CASES, wrong, { ...right, y: side([at('y', 5)], []) });
  assert.equal(lostTask.ok, false);
  assert.deepEqual([lostTask.newly_failing, lostTask.newly_disagreeing], [[], ['y']]);
  const moved = compareGuard('g', CASES, wrong, { ...right, y: side([at('y', 6)]) });
  assert.equal(moved.ok, false);
  assert.deepEqual(moved.changed_wrong, ['y']);
});

test('guard: a side that never reports any finding the cases name has compared nothing', () => {
  const deaf = { x: side([]), y: side([]) };
  assert.equal(compareGuard('g', CASES, deaf, deaf).ok, false);
  assert.equal(compareGuard('g', [], {}, {}).ok, false);
});

test('pages: zero files, unequal file counts and no per-file findings are not ok', () => {
  const report = (files, findings) => ({ metadata: { audit_methods: [`Static scan of ${files} UI-like file(s)`] }, summary: {}, findings });
  const good = report(1, [f('a', 'x.html:1')]);
  assert.equal(checkPages(good, good).ok, true);
  const site = report(1, [f('contrast-not-verified', 'site-wide (static scan only)', 'review')]);
  for (const [a, b] of [[report(0, good.findings), report(0, good.findings)], [good, report(2, good.findings)], [good, report(1, [])], [report(1, []), report(2, [])]]) {
    assert.equal(checkPages(a, b).ok, false);
  }
  assert.deepEqual([checkPages(site, site).ok, checkPages(site, site).no_findings], [true, true]);
  assert.equal(checkPages(report(1, []), { ...report(1, []), summary: { n: 1 } }).ok, false);
  assert.throws(() => checkPages({}, {}));
});

test('parity: nothing decided, or fewer cases on one side, is not ok', () => {
  assert.equal(compareParity({ a: 'unsure' }, { a: 'unsure' }).ok, false);
  assert.equal(compareParity({ a: 'error' }, { a: 'error' }).ok, false);
  assert.equal(compareParity({ a: 'match' }, { a: 'unsure' }).ok, false);
  assert.equal(compareParity({ a: 'match', b: 'match' }, { a: 'match' }).ok, false);
});

// A checkout whose scanner is the given body; it gets `file`, `out` and the fs functions.
function fake(t, scanner, extra = {}) {
  const dir = temp(t);
  mkdirSync(join(dir, 'core', 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'core/scripts/static-audit.mjs'), `import { writeFileSync, readFileSync, statSync } from 'node:fs';\nconst [out, file] = [process.argv[3], process.argv[4]];\n${scanner}\n`);
  for (const [name, text] of Object.entries(extra)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

test('child steps: timeout, silent exit, bad JSON and empty inputs are not ok', (t) => {
  const tmp = temp(t), inputs = temp(t), empty = temp(t);
  writeFileSync(join(inputs, 'a.html'), BUTTON);
  const dead = run(['-e', 'setTimeout(() => {}, 60000)'], { timeout: 300 });
  assert.deepEqual([dead.ok, dead.timedOut], [false, true]);

  const silent = fake(t, '', { 'build.mjs': '' });
  const garbage = fake(t, "writeFileSync(out, '{');");
  const nothing = fake(t, "writeFileSync(out, JSON.stringify({ metadata: { audit_methods: ['Static scan of 0'] }, findings: [] }));");
  assert.equal(STEPS.build({ candidate: silent }).ok, false);
  for (const candidate of [silent, garbage]) assert.throws(() => STEPS.pages({ base: REPO, candidate, pages: [inputs], allow: [], tmp: temp(t) }));
  for (const candidate of [silent, garbage]) assert.throws(() => STEPS.slow({ candidate, slow: inputs, tmp: temp(t) }));
  assert.equal(STEPS.slow({ candidate: nothing, slow: inputs, tmp: temp(t) }).ok, false); // a file the scanner skips
  assert.equal(STEPS.slow({ candidate: REPO, slow: empty, tmp }).ok, false);

  const cases = join(tmp, 'cases.json');
  for (const bad of [[], 'text', [{ id: 'a', element: '0', html: BUTTON }]]) {
    writeFileSync(cases, JSON.stringify(bad));
    assert.equal(STEPS.parity({ base: REPO, candidate: REPO, parity: cases }).ok, false, JSON.stringify(bad));
  }
});

test('suite: no tests, only skipped tests, or a test file the base has and the candidate lacks', (t) => {
  const one = "import { test } from 'node:test';\ntest('a', () => {});\n";
  const base = fake(t, '', { 'test/a.test.mjs': one, 'test/b.test.mjs': one });
  assert.equal(STEPS.suite({ base, candidate: base }).ok, true);
  const hollow = STEPS.suite({ base, candidate: fake(t, '', { 'test/a.test.mjs': one, 'test/b.test.mjs': '' }) });
  assert.deepEqual([hollow.ok, hollow.detail.empty_files], [false, ['test/b.test.mjs']]);
  assert.equal(STEPS.suite({ base, candidate: fake(t, '', { 'test/none.txt': '' }) }).ok, false);
  assert.equal(STEPS.suite({ base, candidate: fake(t, '', { 'test/a.test.mjs': one.replace("'a',", "'a', { skip: true },"), 'test/b.test.mjs': '' }) }).ok, false);
  const fewer = STEPS.suite({ base, candidate: fake(t, '', { 'test/a.test.mjs': one }) });
  assert.deepEqual([fewer.ok, fewer.detail.missing_files], [false, ['test/b.test.mjs']]);
});

test('guard step: every audit throwing fails, a timeout is never ok', (t) => {
  const throwing = fake(t, "throw new Error('x');", { 'core/scripts/generate-report.mjs': '' });
  const guardCases = { guard: [{ id: 'x', key: 'b', expectedFix: 2, html: BUTTON }] };
  const step = STEPS.guard({ base: throwing, candidate: throwing, guardCases, tmp: temp(t) });
  assert.equal(step.ok, false);
  assert.deepEqual([step.detail[0].base_errors, step.detail[0].candidate_errors], [1, 1]);
  const limit = TIMEOUT.guard;
  t.after(() => { TIMEOUT.guard = limit; });
  TIMEOUT.guard = 500;
  const hang = fake(t, 'await new Promise((r) => setTimeout(r, 60000));');
  assert.equal(STEPS.guard({ base: REPO, candidate: hang, guardCases, tmp: temp(t) }).ok, false);
});

test('the same checkout on both sides, or a missing directory, can never pass', (t) => {
  const pages = temp(t);
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const gateRun = (args) => {
    const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), ...args, '--skip-suite'], { encoding: 'utf8', timeout: 120000 });
    return { status: p.status, out: JSON.parse(p.stdout) };
  };
  const same = gateRun(['--base', REPO, '--candidate', `${REPO}/.`, '--pages', pages]);
  assert.equal(same.out.steps.find((s) => s.name === 'distinct').ok, null);
  for (const flag of ['--base', '--candidate', '--pages', '--slow', '--guard']) {
    const args = ['--base', REPO, '--candidate', REPO, '--pages', pages, flag, join(pages, 'nope')];
    const r = gateRun(args);
    assert.notEqual(r.status, 0, flag);
    assert.equal(r.out.ok, false, flag);
  }
});

test('guard quick subset counts base errors apart from wrong answers', () => {
  const quick = CASES.map((c) => ({ ...c, quick: true }));
  const d = compareGuard('g', quick, { ...right, y: 'TypeError' }, right);
  assert.deepEqual([d.quick.base_errors, d.quick.base_failing], [1, 0]);
});

test('suite: a failing test in a subdirectory is found, as CI finds it', (t) => {
  const one = "import { test } from 'node:test';\ntest('a', () => {});\n";
  const base = fake(t, '', { 'test/a.test.mjs': one });
  const nested = fake(t, '', { 'test/a.test.mjs': one, 'test/nested/negative.test.mjs': "import { test } from 'node:test';\ntest('no', () => { throw new Error('x'); });\n" });
  const r = STEPS.suite({ base, candidate: nested });
  assert.deepEqual([r.ok, r.detail.files, r.detail.files_run, r.detail.failing], [false, 2, 2, ['no']]);
  // missing and empty files are seen in subdirectories too
  const deep = fake(t, '', { 'test/a.test.mjs': one, 'test/n/b.test.mjs': one });
  assert.deepEqual(STEPS.suite({ base: deep, candidate: base }).detail.missing_files, ['test/n/b.test.mjs']);
  assert.deepEqual(STEPS.suite({ base, candidate: fake(t, '', { 'test/a.test.mjs': one, 'test/n/e.mjs': '' }) }).detail.empty_files, ['test/n/e.mjs']);
  // discovered but not run: a file in a hidden directory the runner does not enter
  const hidden = fake(t, '', { 'test/a.test.mjs': one, 'test/.h/c.test.mjs': one });
  const h = STEPS.suite({ base, candidate: hidden });
  assert.equal(h.ok, h.detail.files === h.detail.files_run);
});

test('parity: a duplicate, absent or omitted element is an error, never a match', (t) => {
  const file = join(temp(t), 'cases.json');
  const c = (id, extra, html = BUTTON.replace('<button', '<button data-n="p"')) => ({ id, element: 'p', chromium: 'visible', html, ...extra });
  writeFileSync(file, JSON.stringify([c('ok'), c('twice', {}, '<button data-n="p" hidden></button><button data-n="p"></button>'),
    c('absent', { element: 'q' }), c('omitted', { element: undefined }), c('empty', { element: '' }), c('number', { element: 0 }),
    c('unmarked', { element: undefined }, BUTTON)]));
  const r = STEPS.parity({ base: REPO, candidate: REPO, parity: file });
  assert.equal(r.ok, false);
  assert.deepEqual([r.detail.candidate.match, r.detail.candidate.error, r.detail.base.error], [1, 6, 6]);
});

test('suite: totals come from runner events, not from text a test can print', (t) => {
  const file = (body) => `import { test, describe } from 'node:test';\n${body}\n`;
  const step = (body) => {
    const dir = fake(t, '', { 'test/a.test.mjs': file(body) });
    return STEPS.suite({ base: dir, candidate: dir });
  };
  const forged = step("console.log('pass 1');\ntest.skip('no usable tests', () => {});");
  assert.deepEqual([forged.ok, forged.detail.pass, forged.detail.skipped], [false, 0, 1]);
  const printed = step("test('healthy', () => console.log('pass 0'));");
  assert.deepEqual([printed.ok, printed.detail.pass], [true, 1]);
  // neither an empty suite, a todo nor a skip inside a suite is a passing test
  const none = step("describe('empty', () => {});\ndescribe('s', () => { test.todo('later'); test('x', (t) => t.skip('')); });");
  assert.deepEqual([none.ok, none.detail.pass, none.detail.fail], [false, 0, 0]);
  const nested = step("describe('s', () => { test('a', () => {}); test('b', () => { throw new Error('no'); }); });");
  assert.deepEqual([nested.ok, nested.detail.pass, nested.detail.fail], [false, 1, 1]);
});

test('suite: a test named after its own file is not an empty file, and an empty file is not a pass', (t) => {
  const named = "import { test } from 'node:test';\ntest('test/a.test.mjs', () => {});\n";
  const dir = fake(t, '', { 'test/a.test.mjs': named });
  const r = STEPS.suite({ base: dir, candidate: dir });
  assert.deepEqual([r.ok, r.detail.pass, r.detail.empty_files], [true, 1, []]);
  const mixed = fake(t, '', { 'test/a.test.mjs': named, 'test/e.test.mjs': '' });
  const m = STEPS.suite({ base: mixed, candidate: mixed });
  assert.deepEqual([m.ok, m.detail.pass, m.detail.empty_files], [false, 1, ['test/e.test.mjs']]);
});

const gateCli = (args) => {
  const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), ...args, '--skip-suite'], { encoding: 'utf8', timeout: 300000 });
  return { status: p.status, out: JSON.parse(p.stdout) };
};

test('--pages: the same directory twice is refused', (t) => {
  const pages = temp(t);
  const r = gateCli(['--base', REPO, '--candidate', REPO, '--pages', pages, '--pages', `${pages}/.`]);
  assert.equal(r.status, 2);
  assert.match(r.out.error, /--pages/);
});

test('--pages: a symlink to a directory already given is refused', { skip: process.platform === 'win32' && 'symlinks need privileges on Windows' }, (t) => {
  const pages = temp(t), alias = join(temp(t), 'alias');
  symlinkSync(pages, alias);
  const r = gateCli(['--base', REPO, '--candidate', REPO, '--pages', pages, '--pages', alias]);
  assert.equal(r.status, 2);
  assert.match(r.out.error, /--pages/);
});

test('--allow: two rows for the same finding are refused', (t) => {
  const pages = temp(t), file = join(temp(t), 'allow.json');
  const row = { dataset: pages, path: 'a.html', key: 'a', line: 2, change: 'fail->gone', count: 1 };
  for (const second of [row, { ...row, dataset: `${pages}/.`, count: 2 }]) {
    writeFileSync(file, JSON.stringify([row, second]));
    const r = gateCli(['--base', REPO, '--candidate', REPO, '--pages', pages, '--allow', file]);
    assert.equal(r.status, 2);
    assert.match(r.out.error, /--allow.*duplicate/);
  }
});

const EXTRA = [{ id: 'nameless', html: BUTTON, expect: { anyOf: { 'button-name-missing': ['fix'] } } }];

test('--guard-extra: any case count, repeatable, sha256 recorded, a newly failing case fails', (t) => {
  const pages = temp(t), one = temp(t), two = temp(t);
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const text = JSON.stringify(EXTRA);
  for (const d of [one, two]) writeFileSync(join(d, 'guard.json'), text);
  const deaf = fake(t, "writeFileSync(out, JSON.stringify({ metadata: { audit_methods: ['Static scan of 1'] }, summary: {}, findings: [] }));",
    { 'core/scripts/generate-report.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[6], JSON.stringify({ items: [] }));\n" });
  const step = (candidate) => gateCli(['--base', REPO, '--candidate', candidate, '--pages', pages, '--guard-extra', one, '--guard-extra', two]).out.steps.find((s) => s.name === 'guard');
  const same = step(REPO);
  assert.equal(same.ok, null); // the pinned set did not run: never a pass
  assert.deepEqual(same.detail.map((d) => [d.ok, d.total, d.file, d.sha256]), [one, two].map((d) => [true, 1, join(d, 'guard.json'), sha(text)]));
  const bad = step(deaf);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.detail.map((d) => d.newly_failing), [['nameless'], ['nameless']]);
});

test('--guard-extra: a missing, empty or malformed set is refused, and --out may not overwrite it', (t) => {
  const pages = temp(t), dir = temp(t);
  const args = ['--base', REPO, '--candidate', REPO, '--pages', pages, '--guard-extra', dir];
  const refused = (more = []) => {
    const r = gateCli([...args, ...more]);
    assert.equal(r.status, 2, JSON.stringify(r.out));
    return r.out.error;
  };
  assert.match(refused(), /guard\.json/);
  const [c] = EXTRA;
  for (const bad of ['{', [], {}, [null], [{ ...c, id: '../x' }], [{ ...c, html: 1 }], [c, c], [{ ...c, expect: {} }],
    [{ ...c, expect: { anyOf: {} } }], [{ ...c, expect: { anyOf: { b: 'fix' } } }], [{ ...c, expect: { anyOf: { b: ['fail'] } } }], [{ ...c, expect: { noFix: [] } }]]) {
    writeFileSync(join(dir, 'guard.json'), typeof bad === 'string' ? bad : JSON.stringify(bad));
    assert.match(refused(), /guard\.json/, JSON.stringify(bad));
  }
  writeFileSync(join(dir, 'guard.json'), JSON.stringify(EXTRA));
  assert.match(refused(['--out', join(dir, 'guard.json')]), /--out/);
});

test('--out may not reach a guard file through its symlink', { skip: process.platform === 'win32' && 'symlinks need privileges on Windows' }, (t) => {
  const pages = temp(t), dir = temp(t), target = join(temp(t), 'scratch.json');
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const text = JSON.stringify(EXTRA);
  writeFileSync(target, text);
  // an extra set, then each pinned file
  for (const [flag, name] of [['--guard-extra', 'guard'], ['--guard', 'guard'], ['--guard', 'selectors'], ['--guard', 'captcha']]) {
    const link = join(dir, `${name}.json`);
    rmSync(link, { force: true });
    symlinkSync(target, link);
    const r = gateCli(['--base', REPO, '--candidate', REPO, '--pages', pages, flag, dir, '--out', target]);
    assert.equal(r.status, 2, `${flag} ${name}`);
    assert.match(r.out.error, /--out/, `${flag} ${name}`);
    assert.equal(readFileSync(target, 'utf8'), text);
  }
});

test('--guard-extra: a case states exactly one well-formed expectation', (t) => {
  const pages = temp(t), dir = temp(t);
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const anyOf = { 'button-name-missing': ['fix'] };
  for (const expect of [{ anyOf, noFix: ['button-name-missing'] }, { anyOf, noFix: 42 }, { anyOf, other: 1 }, { anyOf: [['fix']] },
    { anyOf: { ' ': ['fix'] } }, { noFix: [''] }, { noFix: ['  '] }, { noFix: 'b' }]) {
    writeFileSync(join(dir, 'guard.json'), JSON.stringify([{ ...EXTRA[0], expect }]));
    const r = gateCli(['--base', REPO, '--candidate', REPO, '--pages', pages, '--guard-extra', dir]);
    assert.equal(r.status, 2, JSON.stringify(expect));
    assert.match(r.out.error, /guard\.json: bad case/, JSON.stringify(expect));
  }
});

test('--out must be new: nothing that exists is replaced, however an input reaches it', (t) => {
  const root = temp(t), pages = temp(t), slow = temp(t), candidate = temp(t);
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const run = (out) => gateCli(['--base', REPO, '--candidate', candidate, '--pages', pages, '--slow', slow, '--out', out]);
  const refused = (out, keep) => {
    const r = run(out);
    assert.equal(r.status, 2, out);
    assert.match(r.out.error, /--out/);
    assert.equal(readFileSync(keep, 'utf8'), BUTTON, out);
  };
  const plain = join(root, 'plain.json');
  writeFileSync(plain, BUTTON);
  refused(plain, plain);
  if (process.platform === 'win32') return t.diagnostic('symlink cases not run: symlinks need privileges on Windows');
  for (const [i, dir] of [pages, slow, candidate].entries()) {
    const target = join(root, `outside-${i}.html`);
    writeFileSync(target, BUTTON);
    symlinkSync(target, join(dir, 'normal.html'));
    refused(target, target);
    rmSync(join(dir, 'normal.html'));
  }
  const live = join(root, 'live'), dangling = join(root, 'dangling');
  symlinkSync(plain, live);
  symlinkSync(join(root, 'not-there'), dangling);
  refused(live, plain);
  refused(dangling, plain);
});

// A checkout that satisfies every step, so a run of two of them can reach "pass".
function whole(t) {
  return fake(t, `const dir = statSync(file).isDirectory();
const key = !dir && readFileSync(file, 'utf8').includes('captcha') ? 'auth-text-captcha' : 'button-name-missing';
writeFileSync(out, JSON.stringify({ metadata: { audit_methods: ['Static scan of 1'] }, summary: {}, findings: [{ key, check: 'fail', location: (dir ? 'a.html' : file) + ':2' }] }));`, {
    'build.mjs': "console.log('all 1 outputs match');\n",
    'test/a.test.mjs': "import { test } from 'node:test';\ntest('a', () => {});\n",
    'core/scripts/generate-report.mjs': `import { readFileSync, writeFileSync } from 'node:fs';
const { findings } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
writeFileSync(process.argv[6], JSON.stringify({ items: findings.map(({ key, location }) => ({ key, status: 'fix', instances: [{ location }], instances_omitted: 0 })) }));\n`,
  });
}
function overridden(t, edit) {
  const pages = temp(t), guard = temp(t), out = join(temp(t), 'rec.json');
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const flags = guardDir(guard, edit);
  const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), '--base', whole(t), '--candidate', whole(t), '--pages', pages, '--guard', guard, ...flags, '--out', out], { encoding: 'utf8', timeout: 300000 });
  return { status: p.status, out: JSON.parse(p.stdout), flags, guard, file: out };
}

test('--guard-hash: a substituted set can never pass, and the record names it and what was read', (t) => {
  const r = overridden(t);
  const record = JSON.parse(readFileSync(r.file, 'utf8'));
  assert.deepEqual(record.steps.map((s) => [s.name, s.ok]), ['distinct', 'build', 'suite', 'pages', 'guard'].map((n) => [n, true]));
  assert.deepEqual([r.status, record.verdict], [1, 'incomplete']);
  const given = r.flags.filter((x) => x.includes('=')).map((x) => x.split('='));
  assert.deepEqual(record.guard_hash_overrides, given.map(([set, hash]) => ({ set, sha256: hash })));
  assert.deepEqual(record.set_files, given.map(([set, hash]) => ({ file: join(r.guard, `${set}.json`), sha256: hash })));
});

test('--guard-hash: a substituted guard case still states exactly one expectation', (t) => {
  const r = overridden(t, (name, cases) => (name === 'guard' ? cases.map((c) => ({ ...c, expect: { ...c.expect, noFix: ['button-name-missing'] } })) : cases));
  assert.equal(r.status, 2, JSON.stringify(r.out));
  assert.match(r.out.error, /guard\.json: bad case/);
});

test('round 17: a child is started without the inherited NODE_ and GIT_ variables, and keeps the ones asked for', (t) => {
  const vars = { NODE_OPTIONS: '--no-warnings', NODE_PATH: '/nowhere', NODE_V8_COVERAGE: temp(t), Node_Mixed: '1', GIT_DIR: '/nowhere', git_work_tree: '/nowhere' };
  t.after(() => { for (const k of Object.keys(vars)) delete process.env[k]; });
  Object.assign(process.env, vars);
  const r = run(['-e', 'console.log(JSON.stringify(Object.keys(process.env).filter((k) => /^(node|git)_/i.test(k) && process.env[k]).map((k) => [k, process.env[k]])))'], { timeout: 60000, env: { NODE_OPTIONS: '--max-old-space-size=256' } });
  assert.deepEqual(JSON.parse(r.stdout), [['NODE_OPTIONS', '--no-global-search-paths --max-old-space-size=256']]);
});

test('round 17 mutant G2: a task that omits instances of a named key disagrees', () => {
  const location = 'x.html:2';
  const got = { findings: [{ key: 'b', location }], task: { items: [{ key: 'b', status: 'fix', instances: [{ location }], instances_omitted: 1 }] } };
  assert.equal(judge({ id: 'x', key: 'b', expectedFix: 2 }, got).disagree, true);
});

test('round 17 mutant G3: a guard case id that is not a plain name is refused', (t) => {
  const dir = temp(t);
  const flags = guardDir(dir, (n, c) => (n === 'guard' ? [{ ...c[0], id: '../out' }, ...c.slice(1)] : c));
  const hashes = Object.fromEntries(flags.filter((x) => x.includes('=')).map((x) => x.split('=')));
  assert.throws(() => loadGuard(dir, hashes), /bad id or html/);
});

test('round 17 mutant G4: a page whose styles were not read counts as unsure', (t) => {
  const checkout = fake(t, '', { 'core/scripts/page-model.mjs': "export const parsePage = () => ({ stylesUnread: true, elements: [{ attrs: new Map([['data-n', 'p']]), hidden: false }] });\n", 'cases.json': JSON.stringify([{ id: 'a', element: 'p', chromium: 'visible', html: '<p>' }]) });
  const step = STEPS.parity({ base: checkout, candidate: checkout, parity: join(checkout, 'cases.json') });
  assert.deepEqual([step.detail.candidate.unsure, step.detail.candidate.match], [1, 0]);
});

test('round 17 mutant G5: a base run that reports nothing still lists the base test files', (t) => {
  const limit = TIMEOUT.suite;
  t.after(() => { TIMEOUT.suite = limit; });
  TIMEOUT.suite = 1;
  const dir = fake(t, '', { 'test/a.test.mjs': "import { test } from 'node:test';\ntest('a', () => {});\n" });
  assert.deepEqual(STEPS.suite({ base: dir, candidate: dir, testNames: true }).detail.tests.base.files, ['test/a.test.mjs']);
});

test('round 17 mutant G6: a step that throws is a failure', (t) => {
  const pages = temp(t);
  writeFileSync(join(pages, 'a.html'), BUTTON);
  const p = spawnSync(process.execPath, [join(REPO, 'tools/improvement/gate.mjs'), '--base', REPO, '--candidate', temp(t), '--pages', pages, '--skip-suite'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(JSON.parse(p.stdout).steps.find((s) => s.name === 'pages').ok, false);
});

// Append to test/improvement-gate.test.mjs; no external page, Git or browser required.
for (const file of ['gate.mjs','cli.mjs']) {
  test('entry path: '+file+' must run or reject when reached via a symlinked directory',
    {skip:process.platform==='win32' && 'Windows directory symlinks require a separate run'}, async t=>{
      const dir=mkdtempSync(join(tmpdir(),'gate-entry-'));
      t.after(()=>rmSync(dir,{recursive:true,force:true}));
      const {realpathSync}=await import('node:fs');
      const src=realpathSync(join(REPO,'tools/improvement'));
      const alias=join(realpathSync(dir),'tools');
      symlinkSync(src,alias,'dir');
      const args=[...(file==='cli.mjs'?['gate']:[]),'--base',REPO,'--candidate',REPO,'--pages',join(dir,'absent')];
      for (const root of [src,alias]) {
        const p=spawnSync(process.execPath,[join(root,file),...args],{encoding:'utf8',timeout:15000});
        assert.equal(p.status,2,'missing pages must not exit successfully');
        assert.equal(JSON.parse(p.stdout).ok,false);
      }
    });
}

test('round 17: cli.mjs and gate.mjs run when the file itself is reached through a link', { skip: process.platform === 'win32' && 'file symlinks need a privilege on Windows' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, ...args] of [['gate.mjs'], ['cli.mjs', 'gate']]) {
    symlinkSync(join(REPO, 'tools', 'improvement', file), join(dir, file));
    const p = spawnSync(process.execPath, [join(dir, file), ...args, '--base', REPO, '--candidate', REPO, '--pages', join(dir, 'absent')], { encoding: 'utf8', timeout: 15000 });
    assert.equal(p.status, 2, file);
  }
});
