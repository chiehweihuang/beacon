// Beacon · release check: pinned inputs, base tests kept, an improvement shown. Tiny stand-in checkouts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const BUTTON = '<!DOCTYPE html><html lang="en"><title>t</title>\n<button></button>';

// The base scanner misses a file that says "target"; the candidate's finds it.
const scanner = (misses) => `import { writeFileSync, readFileSync, statSync } from 'node:fs';
const [out, file] = [process.argv[3], process.argv[4]];
const dir = statSync(file).isDirectory();
const html = dir ? '' : readFileSync(file, 'utf8');
const findings = ${misses} && html.includes('target') ? [] : [{ key: html.includes('captcha') ? 'auth-text-captcha' : 'button-name-missing', check: 'fail', location: (dir ? 'a.html' : file) + ':2' }];
writeFileSync(out, JSON.stringify({ metadata: { audit_methods: ['Static scan of 1'] }, summary: {}, findings }));\n`;
const REPORT = `import { readFileSync, writeFileSync } from 'node:fs';
const { findings } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
writeFileSync(process.argv[6], JSON.stringify({ items: findings.map(({ key, location }) => ({ key, status: 'fix', instances: [{ location }], instances_omitted: 0 })) }));\n`;
const model = (hidden, unsure = "html.includes('unsure')") => `export const parsePage = (html) => ({ stylesUnread: false, elements: [{ attrs: new Map([['data-n', 'p']]), hidden: ${hidden}, unsure: ${unsure} }] });\n`;
const TWO = "import { test, describe } from 'node:test';\ndescribe('s', () => { test('one', () => {}); test('two', () => {}); });\n";

function put(root, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
}
const checkout = (dir, misses) => put(dir, {
  'build.mjs': "console.log('all 1 outputs match');\n",
  'test/a.test.mjs': TWO,
  'core/scripts/static-audit.mjs': scanner(misses),
  'core/scripts/generate-report.mjs': REPORT,
  'core/scripts/page-model.mjs': model("html.includes('hidden')"),
});
// A hook sets GIT_DIR and GIT_INDEX_FILE: a git started from here must not act on that repository.
const noGit = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const git = (cwd, ...args) => {
  const p = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, env: noGit(), encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
};

// The runner names a test's entry file from Node 24.20; this node is asked, its version is not read.
const needsEntryFile = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'entry-file-'));
  try {
    put(dir, { 'r.mjs': "export default async function* (source) { for await (const { type, data } of source) if (type === 'test:pass') yield data.entryFile ? 'named' : ''; }\n",
      'p.test.mjs': "import { test } from 'node:test';\ntest('p', () => {});\n" });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^NODE_/i.test(k)));
    const p = spawnSync(process.execPath, ['--test', `--test-reporter=${pathToFileURL(join(dir, 'r.mjs')).href}`, join(dir, 'p.test.mjs')], { cwd: dir, env, encoding: 'utf8' });
    return { skip: p.stdout.includes('named') ? false : 'this Node gives no entryFile (Node 24.20 or later)' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

// A copy of the tool whose built-in pins are three one-case sets, a base repository, a candidate and
// a frozen manifest. `edit` changes the manifest before it is used.
function world(t, { slow, patch } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...p) => join(root, ...p);
  cpSync(join(REPO, 'tools', 'improvement'), at('tool'), { recursive: true });
  const sets = {
    guard: [{ id: 'g', html: BUTTON, expect: { anyOf: { 'button-name-missing': ['fix'] } } }],
    selectors: [{ id: 's', html: BUTTON, key: 'button-name-missing', expectedFix: 2 }],
    captcha: [{ id: 'c', html: `${BUTTON}<!--captcha-->`, key: 'auth-text-captcha', expectedFix: 2 }],
  };
  let gate = readFileSync(at('tool', 'gate.mjs'), 'utf8');
  for (const [name, cases] of Object.entries(sets)) {
    const text = JSON.stringify(cases);
    put(at('guard'), { [`${name}.json`]: text });
    gate = gate.replace(new RegExp(`${name}: \\['[0-9a-f]{64}', \\d+\\]`), `${name}: ['${sha(text)}', 1]`);
  }
  if (patch) { assert.ok(gate.includes(patch[0]), patch[0]); gate = gate.replace(...patch); }
  // the copied gate leaves a mark when it is started as a process
  gate += `\nif (process.argv[1]?.endsWith('gate.mjs')) (await import('node:fs')).writeFileSync(${JSON.stringify(at('gate-started'))}, '');\n`;
  writeFileSync(at('tool', 'gate.mjs'), gate);
  const one = sets.guard[0];
  put(at('extra'), { 'guard.json': JSON.stringify([{ ...one, id: 'kept' }, { ...one, id: 'new', html: `${BUTTON}target` }]) });
  put(at('pages'), { 'a.html': BUTTON });
  put(root, { 'parity.json': JSON.stringify([
    { id: 'shown', element: 'p', chromium: 'visible', html: '<p>' },
    { id: 'gone', element: 'p', chromium: 'hidden', html: '<p hidden>' },
    { id: 'also', element: 'p', chromium: 'hidden', html: '<p hidden class=also>' }]) });
  if (slow) put(at('slow'), { 's.html': BUTTON });
  checkout(at('base'), true);
  checkout(at('cand'), false);
  git(at('base'), 'init', '-q');
  git(at('base'), 'add', '-A');
  git(at('base'), 'commit', '-qm', 'base');
  git(at('cand'), 'init', '-q');

  const tool = (args) => {
    const p = spawnSync(process.execPath, [at('tool', 'release-check.mjs'), ...args], { encoding: 'utf8', timeout: 300000 });
    const last = p.stdout.trim().split('\n').at(-1);
    let out;
    try { out = JSON.parse(last); } catch { assert.fail(`no verdict line: ${p.stdout}${p.stderr}`); }
    return { status: p.status, out };
  };
  const frozen = tool(['--write-manifest', at('manifest.json'), '--base', at('base'), '--guard', at('guard'),
    '--extra', at('extra'), '--pages', at('pages'), '--parity', at('parity.json'), ...(slow ? ['--slow', at('slow')] : [])]);
  assert.equal(frozen.status, 0, JSON.stringify(frozen.out));
  const edit = (change) => {
    const m = JSON.parse(readFileSync(at('manifest.json'), 'utf8'));
    writeFileSync(at('manifest.json'), JSON.stringify(change(m)));
  };
  edit((m) => ({ ...m, targets: [{ set: at('extra', 'guard.json'), id: 'new' }] }));
  let n = 0;
  // the candidate's files are tracked, as a delivered tree's would be
  const check = (...more) => {
    git(at('cand'), 'add', '-A');
    const out = at(`record-${n += 1}.json`);
    const r = tool(['--manifest', at('manifest.json'), '--candidate', at('cand'), '--out', out, ...more]);
    const record = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
    const why = Object.fromEntries((record?.conditions ?? []).map((c) => [c.name, c]));
    return { ...r, record, why, file: out };
  };
  // commits files to the base, gives the candidate the same ones and re-freezes the commit
  const rebase = (files) => {
    put(at('base'), files);
    put(at('cand'), files);
    git(at('base'), 'add', '-A');
    git(at('base'), 'commit', '-qm', 'more');
    const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: at('base'), env: noGit(), encoding: 'utf8' }).stdout.trim();
    edit((m) => ({ ...m, base: { ...m.base, commit } }));
  };
  return { at, edit, check, tool, rebase };
}

test('a kept, improved candidate passes, and the last line carries the verdict and the record hash', (t) => {
  const w = world(t);
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict], [0, 'pass'], JSON.stringify(r.record?.conditions));
  assert.deepEqual([r.out.record, r.out.sha256], [r.file, sha(readFileSync(r.file))]);
  assert.equal(r.record.manifest.sha256, sha(readFileSync(w.at('manifest.json'))));
  assert.equal(r.record.gate.sha256, sha(readFileSync(r.record.gate.file)));
  assert.ok(r.record.conditions.every((c) => c.ok === true && c.reason));
  // a new test on the candidate is fine
  put(w.at('cand'), { 'test/b.test.mjs': "import { test } from 'node:test';\ntest('more', () => {});\n" });
  assert.equal(w.check().status, 0);
});

test('a base test that the candidate skips, marks todo or deletes fails, unless approved by name', (t) => {
  const w = world(t);
  for (const body of [TWO.replace("'two',", "'two', { skip: true },"), TWO.replace("'two',", "'two', { todo: true },"), TWO.replace(" test('two', () => {});", '')]) {
    put(w.at('cand'), { 'test/a.test.mjs': body });
    const r = w.check();
    assert.deepEqual([r.status, r.out.verdict, r.why.tests.ok, r.why.gate.ok], [1, 'fail', false, true], body);
    assert.deepEqual(r.why.tests.missing, [{ file: 'test/a.test.mjs', test: ['s', 'two'] }]);
  }
  w.edit((m) => ({ ...m, approved_removals: [{ file: 'test/a.test.mjs', test: ['s', 'two'] }],
    approved_test_changes: [{ path: 'test/a.test.mjs', sha256: sha(readFileSync(w.at('cand', 'test', 'a.test.mjs'))) }] }));
  assert.equal(w.check().status, 0);
});

test('tests are matched by file and full name, and repeated names are counted', (t) => {
  const w = world(t);
  // same leaf name under another suite does not stand in
  put(w.at('cand'), { 'test/a.test.mjs': TWO.replace("describe('s'", "describe('other'") });
  assert.equal(w.check().why.tests.missing.length, 2);
  // two base tests share a name: one survivor does not cover both
  const twice = TWO.replace("'two'", "'one'");
  w.rebase({ 'test/a.test.mjs': twice });
  assert.equal(w.check().status, 0);
  put(w.at('cand'), { 'test/a.test.mjs': twice.replace(" test('one', () => {}); });", ' });') });
  assert.deepEqual(w.check().why.tests.missing, [{ file: 'test/a.test.mjs', test: ['s', 'one'] }]);
});

const refused = (r, pattern) => {
  assert.deepEqual([r.status, r.out.verdict, r.record ?? null], [2, 'refused', null], JSON.stringify(r.out));
  assert.match(r.out.error, pattern);
};

test('a changed set file, page file, parity file, tool file or base is refused before anything runs', (t) => {
  const w = world(t);
  for (const [file, pattern] of [['guard/guard.json', /guard/], ['extra/guard.json', /extra/], ['pages/a.html', /pages/],
    ['pages/added.html', /pages/], ['parity.json', /parity/], ['tool/state.mjs', /tool/], ['base/stray.txt', /base/]]) {
    const path = w.at(...file.split('/'));
    const before = existsSync(path) ? readFileSync(path) : null;
    writeFileSync(path, `${before ?? ''} `);
    refused(w.check(), pattern);
    assert.ok(!existsSync(w.at('gate-started')), `gate started despite a changed ${file}`);
    if (before) writeFileSync(path, before); else rmSync(path);
  }
  w.check();
  assert.ok(existsSync(w.at('gate-started')), 'the mark works');
});

test('a missing extra set is refused', (t) => {
  const w = world(t);
  rmSync(w.at('extra', 'guard.json'));
  refused(w.check(), /extra/);
  assert.ok(!existsSync(w.at('gate-started')));
});

test('the caller cannot add gate flags, write inside the candidate, or keep the manifest there', (t) => {
  const w = world(t);
  for (const more of [['--skip-suite'], ['--allow', w.at('parity.json')], ['--guard-hash', 'guard=0'], ['--candidate', w.at('base')]]) {
    refused(w.check(...more), /argument|twice/);
  }
  refused(w.tool(['--write-manifest', w.at('m2.json'), '--manifest', w.at('manifest.json')]), /argument/);
  assert.ok(!existsSync(w.at('m2.json')));
  refused(w.tool(['--manifest', w.at('manifest.json'), '--candidate', w.at('cand'), '--out', w.at('cand', 'r.json')]), /--out/);
  cpSync(w.at('manifest.json'), w.at('cand', 'manifest.json'));
  refused(w.tool(['--manifest', w.at('cand', 'manifest.json'), '--candidate', w.at('cand'), '--out', w.at('r.json')]), /manifest/);
  w.edit((m) => ({ ...m, steps: m.steps.filter((s) => s !== 'suite') }));
  refused(w.check(), /steps/);
});

test('an empty target list is incomplete; a target the base already passes fails', (t) => {
  const w = world(t);
  w.edit((m) => ({ ...m, targets: [] }));
  const none = w.check();
  assert.deepEqual([none.status, none.out.verdict, none.why.targets.ok, none.why.targets.reason], [1, 'incomplete', null, 'no improvement target']);
  w.edit((m) => ({ ...m, targets: [{ set: w.at('extra', 'guard.json'), id: 'kept' }] }));
  const kept = w.check();
  assert.deepEqual([kept.out.verdict, kept.why.targets.ok], ['fail', false]);
});

test('more V on the candidate fails; more unsure is incomplete unless the manifest allows it', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'core/scripts/page-model.mjs': model('false') });
  const v = w.check();
  assert.deepEqual([v.out.verdict, v.why.gate.ok, v.why.parity.ok], ['fail', true, false]);
  put(w.at('cand'), { 'core/scripts/page-model.mjs': model("html.includes('hidden')").replace("html.includes('unsure')", "html.includes('<p>')") });
  const u = w.check();
  assert.deepEqual([u.status, u.out.verdict, u.why.parity.ok, u.why.parity.new_unsure], [1, 'incomplete', null, ['shown']]);
  w.edit((m) => ({ ...m, max_unsure_increase: 1 }));
  assert.equal(w.check().status, 0);
});

test('a pinned input that the candidate changes during the run fails', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'test/c.test.mjs': `import { test } from 'node:test';\nimport { appendFileSync } from 'node:fs';\ntest('meddles', () => appendFileSync(${JSON.stringify(w.at('pages', 'a.html'))}, ' '));\n` });
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict, r.why.inputs.ok], [1, 'fail', false]);
  assert.match(r.why.inputs.reason, /pages/);
});

const VALUE = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { value } from '../core/value.mjs';\ntest('two', () => assert.equal(value, 2));\n";

test('a test that keeps its name but loses its assert is incomplete until that exact content is approved', (t) => {
  const w = world(t);
  w.rebase({ 'core/value.mjs': 'export const value = 2;\n', 'test/v.test.mjs': VALUE });
  assert.equal(w.check().status, 0);
  const emptied = "import { test } from 'node:test';\ntest('two', () => {});\n";
  put(w.at('cand'), { 'core/value.mjs': 'export const value = 3;\n', 'test/v.test.mjs': emptied });
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict, r.why.tests.ok, r.why['test-files']?.ok], [1, 'incomplete', true, null]);
  assert.deepEqual(r.why['test-files'].changes, [{ path: 'test/v.test.mjs', base: sha(VALUE), candidate: sha(emptied) }]);
  assert.deepEqual(r.record.decided_by, ['test-files']);
  const approve = (hash) => w.edit((m) => ({ ...m, approved_test_changes: [{ path: 'test/v.test.mjs', sha256: hash }] }));
  approve(sha(VALUE));
  assert.equal(w.check().out.verdict, 'incomplete');
  approve(sha(emptied));
  assert.equal(w.check().status, 0);
});

test('a changed or missing fixture under test/ is listed; a new file there is not', (t) => {
  const w = world(t);
  w.rebase({ 'test/fixtures/one.txt': '1', 'test/fixtures/two.txt': '2' });
  put(w.at('cand'), { 'test/fixtures/new.txt': 'new' });
  assert.equal(w.check().status, 0);
  put(w.at('cand'), { 'test/fixtures/one.txt': 'other' });
  rmSync(w.at('cand', 'test', 'fixtures', 'two.txt'));
  const r = w.check();
  assert.equal(r.out.verdict, 'incomplete');
  assert.deepEqual(r.why['test-files'].changes.map((c) => [c.path, c.candidate === null]), [['test/fixtures/one.txt', false], ['test/fixtures/two.txt', true]]);
});

// sha256 over the sorted [path, identity] pairs, without the root .git or what is inside node_modules
const treeDigest = (dir) => sha(JSON.stringify(readdirSync(dir, { recursive: true, withFileTypes: true })
  .map((e) => [relative(dir, join(e.parentPath ?? e.path, e.name)).split(sep).join('/'), e])
  .filter(([p]) => !/^\.git(\/|$)|(^|\/)node_modules\//.test(p))
  .map(([p, e]) => (e.isDirectory() ? [`${p}/`, 'dir'] : [p, sha(readFileSync(join(dir, p))) + (process.platform !== 'win32' && statSync(join(dir, p)).mode & 0o100 ? '+x' : '')]))
  .sort(([a], [b]) => (a < b ? -1 : 1))));

test('a candidate that is rewritten while it is being checked fails, naming the paths', (t) => {
  const w = world(t);
  // an installed dependency is ignored, not tracked
  put(w.at('cand'), { 'core/impl.mjs': 'export const ok = true;\n', '.gitignore': 'node_modules/\n', 'node_modules/x/i.js': '1' });
  const clean = w.check();
  assert.equal(clean.status, 0);
  assert.equal(clean.record.candidate.sha256, treeDigest(w.at('cand')));
  const before = treeDigest(w.at('cand'));
  put(w.at('cand'), { 'test/z.test.mjs': `import { test } from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('generates', () => { writeFileSync(${JSON.stringify(w.at('cand', 'core', 'impl.mjs'))}, 'export const ok = false;'); writeFileSync(${JSON.stringify(w.at('cand', 'made.txt'))}, ''); });\n` });
  const start = treeDigest(w.at('cand'));
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict, r.why.candidate?.ok], [1, 'fail', false]);
  assert.deepEqual(r.why.candidate.changed, ['core/impl.mjs', 'made.txt']);
  assert.deepEqual([r.record.candidate.sha256, start === before], [start, false]);
});

test('parity is compared case by case: a swap with equal totals is caught', (t) => {
  const w = world(t);
  const hidden = "html.includes('hidden')";
  // base: "also" is V. candidate: "also" is fixed and "gone" is newly V
  w.rebase({ 'core/scripts/page-model.mjs': model(`${hidden} && !html.includes('also')`) });
  put(w.at('cand'), { 'core/scripts/page-model.mjs': model(`${hidden} && html.includes('also')`) });
  const v = w.check();
  assert.deepEqual([v.out.verdict, v.why.parity.ok, v.why.parity.new_V, v.why.parity.base.V, v.why.parity.candidate.V], ['fail', false, ['gone'], 1, 1]);
  // the same swap for unsure: one case decided, another no longer
  w.rebase({ 'core/scripts/page-model.mjs': model(hidden, "html.includes('also')") });
  put(w.at('cand'), { 'core/scripts/page-model.mjs': model(hidden, "html === '<p>'") });
  const u = w.check();
  assert.deepEqual([u.out.verdict, u.why.parity.ok, u.why.parity.new_unsure], ['incomplete', null, ['shown']]);
  put(w.at('cand'), { 'core/scripts/page-model.mjs': model("html === '<p>' || html.includes('hidden')", "false") });
  const h = w.check().why.parity;
  assert.deepEqual([h.ok, h.new_H, h.new_V], [false, ['shown'], []]);
});

test('a slow directory changed before the run is refused; during the run it is only detected afterwards', (t) => {
  const w = world(t, { slow: true });
  assert.equal(w.check().status, 0);
  writeFileSync(w.at('slow', 's.html'), `${BUTTON} `);
  rmSync(w.at('gate-started'));
  refused(w.check(), /slow/);
  assert.ok(!existsSync(w.at('gate-started')));
  writeFileSync(w.at('slow', 's.html'), BUTTON);
  put(w.at('cand'), { 'test/m.test.mjs': `import { test } from 'node:test';\nimport { appendFileSync } from 'node:fs';\ntest('meddles', () => appendFileSync(${JSON.stringify(w.at('slow', 's.html'))}, ' '));\n` });
  const r = w.check();
  assert.deepEqual([r.status, r.why.inputs.ok], [1, false]);
  assert.match(r.why.inputs.reason, /slow.*detected after the run/);
  assert.ok(existsSync(w.at('gate-started')));
});

test('a manifest rewritten during the run fails, and the record keeps the hash that was read', (t) => {
  const w = world(t);
  const path = JSON.stringify(w.at('manifest.json'));
  put(w.at('cand'), { 'test/m.test.mjs': `import { test } from 'node:test';\nimport { readFileSync, writeFileSync } from 'node:fs';\ntest('meddles', () => writeFileSync(${path}, JSON.stringify({ ...JSON.parse(readFileSync(${path}, 'utf8')), targets: [] })));\n` });
  const hash = sha(readFileSync(w.at('manifest.json')));
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict, r.why.inputs.ok, r.record.manifest.sha256], [1, 'fail', false, hash]);
  assert.match(r.why.inputs.reason, /manifest.*detected after the run/);
});

test('an approved removal covers one occurrence unless it says how many', (t) => {
  const w = world(t);
  const body = (...names) => `import { test, describe } from 'node:test';\ndescribe('s', () => { ${names.map((n) => `test('${n}', () => {});`).join(' ')} });\n`;
  w.rebase({ 'test/a.test.mjs': body('one', 'one', 'keep') });
  const run = (names, count) => {
    put(w.at('cand'), { 'test/a.test.mjs': body(...names) });
    w.edit((m) => ({ ...m, approved_removals: [{ file: 'test/a.test.mjs', test: ['s', 'one'], ...(count === undefined ? {} : { count }) }],
      approved_test_changes: [{ path: 'test/a.test.mjs', sha256: sha(body(...names)) }] }));
    return w.check();
  };
  assert.equal(run(['one', 'keep']).status, 0);
  const both = run(['keep']);
  assert.deepEqual([both.out.verdict, both.why.tests.ok], ['fail', false]);
  assert.equal(run(['keep'], 2).status, 0);
  for (const bad of [0, 1.5, '2']) refused(run(['keep'], bad), /approved_removals/);
});

test('a test registered by a helper keeps its entry file and every parent', needsEntryFile, (t) => {
  const w = world(t);
  const entry = (name) => `import { describe } from 'node:test';\nimport { register } from '../core/register.mjs';\ndescribe('${name}', () => register('leaf'));\n`;
  w.rebase({ 'core/register.mjs': "import { test } from 'node:test';\nexport const register = (name) => test(name, () => {});\n", 'test/r.test.mjs': entry('one') });
  assert.equal(w.check().status, 0);
  put(w.at('cand'), { 'test/r.test.mjs': entry('renamed') });
  const r = w.check();
  assert.deepEqual([r.out.verdict, r.why.tests.ok, r.why['test-files'].ok], ['fail', false, null]);
  assert.deepEqual(r.why.tests.missing, [{ file: 'test/r.test.mjs', test: ['one', 'leaf'] }]);
});

test('a test file outside test/ is protected like one inside it', (t) => {
  const w = world(t);
  const scannerTest = VALUE.replace('../core/', './core/');
  w.rebase({ 'core/value.mjs': 'export const value = 2;\n', 'scanner.test.mjs': scannerTest });
  assert.equal(w.check().status, 0);
  put(w.at('cand'), { 'core/value.mjs': 'export const value = 3;\n' });
  assert.equal(w.check().out.verdict, 'fail');
  const emptied = "import { test } from 'node:test';\ntest('two', () => {});\n";
  put(w.at('cand'), { 'scanner.test.mjs': emptied });
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict, r.why.tests.ok, r.why['test-files'].ok], [1, 'incomplete', true, null]);
  assert.deepEqual(r.why['test-files'].changes, [{ path: 'scanner.test.mjs', base: sha(scannerTest), candidate: sha(emptied) }]);
  const approve = (hash) => w.edit((m) => ({ ...m, approved_test_changes: [{ path: 'scanner.test.mjs', sha256: hash }] }));
  approve(sha(scannerTest));
  assert.equal(w.check().out.verdict, 'incomplete');
  approve(sha(emptied));
  assert.equal(w.check().status, 0);
});

test('a base entry file that the protection does not cover is incomplete and named', (t) => {
  const w = world(t, { patch: ['files: entries,', "files: [...entries, 'elsewhere.test.mjs'],"] });
  const r = w.check();
  assert.deepEqual([r.out.verdict, r.why['test-files'].ok, r.why['test-files'].uncovered], ['incomplete', null, ['elsewhere.test.mjs']]);
});

test('top-level tests registered through a helper count as their entry file', needsEntryFile, (t) => {
  const w = world(t);
  w.rebase({ 'core/register.mjs': "import { test } from 'node:test';\nexport const register = (name) => test(name, () => {});\n",
    'test/register.test.mjs': "import { register } from '../core/register.mjs';\nregister('x');\nregister('y');\n" });
  const r = w.check();
  assert.deepEqual([r.status, r.why.gate.ok], [0, true], JSON.stringify(r.record?.conditions));
});

test('an ignored or untracked file that the suite would run is refused on either side', (t) => {
  const w = world(t);
  w.rebase({ '.gitignore': '/_*.mjs\n' });
  const cache = "import { test } from 'node:test';\ntest('cached', () => {});\n";
  for (const side of ['base', 'cand']) {
    put(w.at(side), { '_cache.test.mjs': cache });
    const r = w.check();
    refused(r, new RegExp(`${side === 'base' ? 'base' : 'candidate'}.*_cache\\.test\\.mjs`));
    assert.ok(!existsSync(w.at('gate-started')));
    rmSync(w.at(side, '_cache.test.mjs'));
  }
  put(w.at('cand'), { 'test/loose.test.mjs': cache });
  refused(w.tool(['--manifest', w.at('manifest.json'), '--candidate', w.at('cand'), '--out', w.at('loose.json')]), /candidate.*loose\.test\.mjs/);
});

test('every record states the limits and which tool and runtime made it', (t) => {
  const w = world(t);
  const { record } = w.check();
  assert.deepEqual(record.tool, { 'release-check.mjs': sha(readFileSync(w.at('tool', 'release-check.mjs'))), 'gate.mjs': sha(readFileSync(w.at('tool', 'gate.mjs'))) });
  assert.equal(record.node, process.version);
  const limits = record.limits.join(' ');
  for (const words of [/reviewed, trusted source/, /never publish/, /release-check\.mjs/, /helpers and fixtures/i, /undone within one run/, /forged runner events/, /node_modules/]) assert.match(limits, words);
});

const cases = (...names) => `export const cases = ${JSON.stringify(names)};\n`;
const OPTIONAL = `import { test } from 'node:test';
import { existsSync } from 'node:fs';
const file = existsSync(new URL('../_cases.mjs', import.meta.url)) ? '../_cases.mjs' : '../cases.mjs';
for (const name of (await import(file)).cases) test(name, () => {});\n`;

test('an ignored optional input on the base cannot change what the candidate is compared with', (t) => {
  const w = world(t);
  w.rebase({ '.gitignore': '/_*.mjs\n', 'cases.mjs': cases('a', 'b', 'c', 'd'), 'test/opt.test.mjs': OPTIONAL });
  put(w.at('cand'), { 'cases.mjs': cases('a', 'b', 'c') });
  assert.equal(w.check().out.verdict, 'fail');
  put(w.at('base'), { '_cases.mjs': cases('a', 'b', 'c') });
  rmSync(w.at('gate-started'));
  refused(w.check(), /base.*_cases\.mjs/);
  assert.ok(!existsSync(w.at('gate-started')));
});

test('a base that is not its commit is refused with every path named, when freezing too', (t) => {
  const w = world(t);
  w.rebase({ '.gitignore': '/_*.mjs\n', 'plain.mjs': 'export default 1;\n' });
  const freeze = () => w.tool(['--write-manifest', w.at('m2.json'), '--base', w.at('base'), '--guard', w.at('guard'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]);
  const both = (pattern) => {
    refused(w.check(), pattern);
    refused(freeze(), pattern);
    assert.ok(!existsSync(w.at('m2.json')));
  };
  put(w.at('base'), { 'notes.txt': 'n', '_notes.mjs': '' });
  both(/base.*_notes\.mjs.*notes\.txt/);
  rmSync(w.at('base', 'notes.txt'));
  rmSync(w.at('base', '_notes.mjs'));
  put(w.at('base'), { 'newdir/inner/x.txt': 'x' });
  both(/base.*newdir\/inner\/x\.txt/);
  rmSync(w.at('base', 'newdir'), { recursive: true });
  mkdirSync(w.at('base', '_empty'));
  both(/base.*_empty\//);
  rmSync(w.at('base', '_empty'), { recursive: true });
  // modified, and hidden from git status
  writeFileSync(w.at('base', 'plain.mjs'), 'export default 2;\n');
  both(/base.*plain\.mjs/);
  git(w.at('base'), 'update-index', '--assume-unchanged', 'plain.mjs');
  both(/base.*plain\.mjs/);
  rmSync(w.at('base', 'plain.mjs'));
  both(/base.*plain\.mjs/);
  writeFileSync(w.at('base', 'plain.mjs'), 'export default 1;\n');
  assert.equal(freeze().status, 0);
});

test('a base that gains an ignored file during the run fails', (t) => {
  const w = world(t);
  w.rebase({ '.gitignore': '/_*.mjs\n' });
  put(w.at('cand'), { 'test/m.test.mjs': `import { test } from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('meddles', () => writeFileSync(${JSON.stringify(w.at('base', '_late.mjs'))}, ''));\n` });
  const r = w.check();
  assert.deepEqual([r.status, r.why.inputs.ok], [1, false]);
  assert.match(r.why.inputs.reason, /_late\.mjs.*detected after the run/);
});

// base 4 cases against a candidate with 3: "fail" until the base is made to run only 3 as well
const shorted = (t, files = {}) => {
  const w = world(t);
  w.rebase({ 'cases.mjs': cases('a', 'b', 'c', 'd'), 'test/opt.test.mjs': "import { test } from 'node:test';\nimport { cases } from '../cases.mjs';\nfor (const name of cases) test(name, () => {});\n", ...files });
  return w;
};
const head = (dir) => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, env: noGit(), encoding: 'utf8' }).stdout.trim();

test('a file of the commit that a sparse checkout leaves out is named as missing', (t) => {
  const w = world(t);
  w.rebase({ 'test/archived/b.test.mjs': "import { test } from 'node:test';\ntest('archived', () => {});\n" });
  rmSync(w.at('cand', 'test', 'archived'), { recursive: true });
  assert.equal(w.check().out.verdict, 'fail');
  git(w.at('base'), 'sparse-checkout', 'set', '--no-cone', '/*', '!/test/archived/');
  assert.ok(!existsSync(w.at('base', 'test', 'archived', 'b.test.mjs')));
  refused(w.check(), /base.*test\/archived\/b\.test\.mjs/);
});

test('a change to the base that git is told to skip is named', (t) => {
  const w = shorted(t);
  put(w.at('cand'), { 'cases.mjs': cases('a', 'b', 'c') });
  assert.equal(w.check().out.verdict, 'fail');
  git(w.at('base'), 'update-index', '--skip-worktree', 'cases.mjs');
  put(w.at('base'), { 'cases.mjs': cases('a', 'b', 'c') });
  refused(w.check(), /base.*cases\.mjs/);
});

test('a replacement ref does not change what the pinned commit holds', (t) => {
  const w = shorted(t);
  const pinned = head(w.at('base'));
  put(w.at('base'), { 'cases.mjs': cases('a', 'b', 'c') });
  git(w.at('base'), 'commit', '-qam', 'shorter');
  const other = head(w.at('base'));
  git(w.at('base'), 'reset', '-q', '--soft', pinned);
  git(w.at('base'), 'replace', pinned, other);
  refused(w.check(), /base.*cases\.mjs/);
});

test('the base is compared byte for byte, whatever its git config would convert', (t) => {
  const w = shorted(t);
  git(w.at('base'), 'config', 'core.autocrlf', 'true');
  writeFileSync(w.at('base', 'cases.mjs'), cases('a', 'b', 'c', 'd').replace('\n', '\r\n'));
  refused(w.check(), /base.*cases\.mjs/);
});

// One manifest and one candidate, against the full base and then a base that deviates from the commit
// in a way that would hide the candidate's fault. The deviation never passes.
const DEVIATIONS = [
  ['an extra ignored input', (w) => {
    w.rebase({ '.gitignore': '/_*.mjs\n', 'cases.mjs': cases('a', 'b', 'c', 'd'), 'test/opt.test.mjs': OPTIONAL });
    put(w.at('cand'), { 'cases.mjs': cases('a', 'b', 'c') });
    return { full: 'fail', names: /_cases\.mjs/, apply: () => put(w.at('base'), { '_cases.mjs': cases('a', 'b', 'c') }), undo: () => rmSync(w.at('base', '_cases.mjs')) };
  }],
  ['a file missing through sparse checkout', (w) => {
    w.rebase({ 'test/archived/b.test.mjs': "import { test } from 'node:test';\ntest('archived', () => {});\n" });
    rmSync(w.at('cand', 'test', 'archived'), { recursive: true });
    return { full: 'fail', names: /test\/archived\/b\.test\.mjs/, apply: () => git(w.at('base'), 'sparse-checkout', 'set', '--no-cone', '/*', '!/test/archived/'), undo: () => git(w.at('base'), 'sparse-checkout', 'disable') };
  }],
  ['the same path with other content, assumed unchanged', (w) => {
    w.rebase({ 'core/value.mjs': 'export const value = 2;\n', 'test/v.test.mjs': VALUE });
    const emptied = "import { test } from 'node:test';\ntest('two', () => {});\n";
    put(w.at('cand'), { 'core/value.mjs': 'export const value = 3;\n', 'test/v.test.mjs': emptied });
    return { full: 'incomplete', names: /test\/v\.test\.mjs/, apply: () => { git(w.at('base'), 'update-index', '--assume-unchanged', 'test/v.test.mjs'); put(w.at('base'), { 'test/v.test.mjs': emptied }); }, undo: () => put(w.at('base'), { 'test/v.test.mjs': VALUE }) };
  }],
];
for (const [name, setup] of DEVIATIONS) {
  test(`one manifest, one candidate: ${name} on the base never passes`, (t) => {
    const w = world(t);
    const { full, names, apply, undo } = setup(w);
    assert.equal(w.check().out.verdict, full);
    apply();
    const r = w.check();
    assert.notEqual(r.out.verdict, 'pass');
    refused(r, names);
    undo();
    assert.equal(w.check().out.verdict, full);
  });
}

test('an executable bit that differs from the commit is named', { skip: process.platform === 'win32' && 'Windows has no executable bit' }, (t) => {
  const w = world(t);
  w.rebase({ 'tool.sh': '#!/bin/sh\n' });
  chmodSync(w.at('base', 'tool.sh'), 0o755);
  git(w.at('base'), 'config', 'core.fileMode', 'false');
  refused(w.check(), /base.*tool\.sh/);
});

test('the tests line tells kept, approved removals and unapproved missing apart', (t) => {
  const w = world(t);
  const reason = () => w.check().why.tests.reason;
  assert.equal(reason(), '2 base tests passed: 2 still pass on the candidate, 0 removed with approval; without approval: 0 ran and failed, 0 skipped or todo, 0 absent');
  put(w.at('cand'), { 'test/a.test.mjs': TWO.replace(" test('two', () => {});", '') });
  assert.equal(reason(), '2 base tests passed: 1 still pass on the candidate, 0 removed with approval; without approval: 0 ran and failed, 0 skipped or todo, 1 absent');
  w.edit((m) => ({ ...m, approved_removals: [{ file: 'test/a.test.mjs', test: ['s', 'two'] }] }));
  assert.equal(reason(), '2 base tests passed: 1 still pass on the candidate, 1 removed with approval; without approval: 0 ran and failed, 0 skipped or todo, 0 absent');
});

// names that only a POSIX filesystem can hold
const posix = { skip: process.platform === 'win32' && 'Windows cannot hold these file names' };

test('a file whose name is another file in git quoting is hashed as itself', posix, (t) => {
  const w = world(t);
  const lines = 'a\nb\nc\n';
  w.rebase({ 'cases.txt': lines, '"cases.txt"': lines, 'test/q.test.mjs': `import { test } from 'node:test';
import { readFileSync } from 'node:fs';
for (const [tag, file] of [['p', '../cases.txt'], ['q', '../"cases.txt"']]) {
  for (const line of readFileSync(new URL(file, import.meta.url), 'utf8').split('\\n').filter(Boolean)) test(tag + line, () => {});
}\n` });
  put(w.at('cand'), { '"cases.txt"': 'a\nb\n' });
  assert.equal(w.check().out.verdict, 'fail');
  put(w.at('base'), { '"cases.txt"': 'a\nb\n' });
  refused(w.check(), /base.*"cases\.txt"/);
  const frozen = w.tool(['--write-manifest', w.at('m2.json'), '--base', w.at('base'), '--guard', w.at('guard'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]);
  refused(frozen, /base.*"cases\.txt"/);
  put(w.at('base'), { '"cases.txt"': lines });
  assert.equal(w.check().out.verdict, 'fail');
});

test('a name with a newline, or one that is not UTF-8, is refused by name wherever it is', posix, (t) => {
  const w = world(t);
  const named = /cannot be carried exactly.*"odd\\nname\.txt"/;
  for (const side of ['cand', 'pages']) {
    put(w.at(side), { 'odd\nname.txt': 'x' });
    refused(w.check(), named);
    rmSync(w.at(side, 'odd\nname.txt'));
  }
  if (process.platform === 'linux') {
    const bytes = Buffer.concat([Buffer.from(`${w.at('cand')}/bad-`), Buffer.from([0xff])]);
    writeFileSync(bytes, 'x');
    refused(w.check(), /cannot be carried exactly.*bad-/);
    rmSync(bytes);
  }
  w.rebase({ 'odd\nname.txt': 'x' });
  refused(w.check(), named);
});

test('spaces at either end and non-ASCII letters in a name are carried exactly', posix, (t) => {
  const w = world(t);
  const spec = "import { test } from 'node:test';\ntest('t', () => {});\n";
  w.rebase({ ' lead.test.mjs': spec, 'trail.txt ': '1', ' lead.txt': '1', 'donn\u00e9es \u6e2c.txt': '1', 'test/caf\u00e9.test.mjs': spec });
  git(w.at('base'), 'config', 'core.quotePath', 'true');
  const r = w.check();
  assert.equal(r.status, 0, JSON.stringify(r.out));
  for (const name of ['trail.txt ', ' lead.txt', 'donn\u00e9es \u6e2c.txt']) {
    put(w.at('base'), { [name]: '2' });
    refused(w.check(), new RegExp(`base.*${name}`));
    put(w.at('base'), { [name]: '1' });
  }
});

test('a base repository that does not name objects by sha1 is refused', (t) => {
  const w = world(t);
  put(w.at('b256'), { 'x.txt': 'x' });
  git(w.at('b256'), 'init', '-q', '--object-format=sha256');
  git(w.at('b256'), 'add', '-A');
  git(w.at('b256'), 'commit', '-qm', 'x');
  refused(w.tool(['--write-manifest', w.at('m2.json'), '--base', w.at('b256'), '--guard', w.at('guard'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]), /base.*sha256/);
});

test('a commit that lists a path twice cannot be matched one to one', (t) => {
  const w = world(t);
  const run = (args, input) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: w.at('base'), env: noGit(), input, encoding: 'utf8' }).stdout.trim();
  w.rebase({ 'one.txt': '1' });
  const entries = run(['ls-tree', 'HEAD']);
  const tree = run(['mktree'], `${entries}\n${entries.split('\n').find((l) => l.endsWith('one.txt'))}\n`);
  const commit = run(['commit-tree', tree, '-p', 'HEAD', '-m', 'twice']);
  git(w.at('base'), 'reset', '-q', '--soft', commit);
  w.edit((m) => ({ ...m, base: { ...m.base, commit } }));
  refused(w.check(), /base.*listed/);
});

const BUILT = "console.log('all 1 outputs match');\n";
const LEFT = [
  ['an executable bit', posix, (path) => `import { chmodSync } from 'node:fs';\nchmodSync(${JSON.stringify(path('test', 'a.test.mjs'))}, 0o755);\n${BUILT}`, 'test/a.test.mjs'],
  ['an empty directory', {}, (path) => `import { mkdirSync } from 'node:fs';\nmkdirSync(${JSON.stringify(path('test', 'made'))}, { recursive: true });\n${BUILT}`, 'test/made/'],
];
for (const [what, options, build, changed] of LEFT) {
  test(`${what} left behind by the build step is a changed candidate`, options, (t) => {
    const w = world(t);
    put(w.at('cand'), { 'build.mjs': build((...p) => w.at('cand', ...p)) });
    const r = w.check();
    assert.deepEqual([r.status, r.why.candidate.ok, r.why.candidate.changed], [1, false, [changed]]);
  });
}

test('the executable bit alone makes another candidate, and under test/ needs its own approval', posix, (t) => {
  const w = world(t);
  const one = w.check().record.candidate.sha256;
  chmodSync(w.at('cand', 'test', 'a.test.mjs'), 0o755);
  const r = w.check();
  assert.notEqual(r.record.candidate.sha256, one);
  assert.deepEqual([r.out.verdict, r.why['test-files'].changes.map((c) => c.path)], ['incomplete', ['test/a.test.mjs']]);
  const approve = (more) => w.edit((m) => ({ ...m, approved_test_changes: [{ path: 'test/a.test.mjs', sha256: sha(TWO), ...more }] }));
  approve({});
  assert.equal(w.check().out.verdict, 'incomplete');
  approve({ executable: true });
  assert.equal(w.check().status, 0);
});

test('an empty directory alone makes another candidate', (t) => {
  const w = world(t);
  const one = w.check().record.candidate.sha256;
  mkdirSync(w.at('cand', 'test', 'empty'));
  assert.notEqual(w.check().record.candidate.sha256, one);
});

for (const [what, body, split] of [
  ['ran and failed', TWO.replace("test('two', () => {});", "test('two', () => { throw new Error('no'); });"), '1 ran and failed, 0 skipped or todo, 0 absent'],
  ['was skipped', TWO.replace("'two',", "'two', { skip: true },"), '0 ran and failed, 1 skipped or todo, 0 absent'],
  ['is absent', TWO.replace(" test('two', () => {});", ''), '0 ran and failed, 0 skipped or todo, 1 absent'],
]) {
  test(`the tests line says when a base test ${what}`, (t) => {
    const w = world(t);
    put(w.at('cand'), { 'test/a.test.mjs': body });
    assert.equal(w.check().why.tests.reason, `2 base tests passed: 1 still pass on the candidate, 0 removed with approval; without approval: ${split}`);
  });
}

test('a quoted-name base file changed during the run is not reported unchanged', posix, (t) => {
  const w = world(t);
  w.rebase({ 'cases.txt': 'a', '"cases.txt"': 'a' });
  put(w.at('cand'), { 'test/m.test.mjs': `import { test } from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('meddles', () => writeFileSync(${JSON.stringify(w.at('base', '"cases.txt"'))}, 'b'));\n` });
  const r = w.check();
  assert.deepEqual([r.status, r.why.inputs.ok], [1, false]);
  assert.match(r.why.inputs.reason, /"cases\.txt".*detected after the run/);
});

// ---- the reviewer's cases for f4a4b953, names kept so they can be run by pattern ----
for (const [label, plain, special] of [
  ['quoted path', 'cases.txt', '"cases.txt"'],
  ['line break', 'z', 'z\nz'],
]) {
  test('round 11: ' + label + ' cannot stand for a different base file', { skip: process.platform === 'win32' }, (t) => {
    const w = world(t);
    w.rebase({ [plain]: 'a', [special]: 'a' });
    put(w.at('base'), { [special]: 'b' });
    const file = w.at('new.json');
    const frozen = w.tool(['--write-manifest', file, '--base', w.at('base'), '--guard', w.at('guard'),
      '--pages', w.at('pages'), '--parity', w.at('parity.json')]);
    const r = w.check();
    assert.deepEqual([frozen.status, existsSync(file), r.status, existsSync(w.at('gate-started'))],
      [2, false, 2, false]);
  });
}
test('round 11: an owner executable bit changed by build is still changed at the end', { skip: process.platform === 'win32' }, (t) => {
  const w = world(t);
  w.rebase({ 'test/fixture.txt': 'a' });
  const file = w.at('cand', 'test', 'fixture.txt');
  chmodSync(file, 0o600);
  put(w.at('cand'), { 'build.mjs': "import { chmodSync } from 'node:fs'; chmodSync(new URL('./test/fixture.txt', import.meta.url), 0o700); console.log('all 1 outputs match');\n" });
  const r = w.check();
  assert.equal(readFileSync(file, 'utf8'), 'a');
  assert.deepEqual([r.status, r.why.candidate?.ok], [1, false]);
});
test('round 11: an empty directory left by build is visible at the end', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'build.mjs': "import { mkdirSync } from 'node:fs'; mkdirSync(new URL('./test/cache', import.meta.url)); console.log('all 1 outputs match');\n" });
  assert.equal(existsSync(w.at('cand', 'test', 'cache')), false);
  const r = w.check();
  assert.equal(existsSync(w.at('cand', 'test', 'cache')), true);
  assert.deepEqual([r.status, r.why.candidate?.ok], [1, false]);
});
test('round 11: a protected fixture mode matters even with the same bytes', { skip: process.platform === 'win32' }, (t) => {
  const w = world(t);
  w.rebase({ 'test/fixture.txt': 'a' });
  const prev = w.check();
  assert.equal(prev.status, 0);
  chmodSync(w.at('cand', 'test', 'fixture.txt'), 0o700);
  const now = w.check();
  if (now.status === 2) return;
  assert.notEqual(now.record.candidate.sha256, prev.record.candidate.sha256);
  assert.notEqual(now.why['test-files'].ok, true);
  assert.notEqual(now.status, 0);
});
test('round 11: writing a manifest must leave the base, page and slow inputs alone', (t) => {
  const w = world(t, { slow: true });
  const observed = [];
  for (const d of ['slow', 'pages', 'base']) {
    const file = w.at(d, 'new.json');
    const r = w.tool(['--write-manifest', file, '--base', w.at('base'), '--guard', w.at('guard'),
      '--pages', w.at('pages'), '--slow', w.at('slow'), '--parity', w.at('parity.json')]);
    observed.push([d, r.status, existsSync(file)]);
  }
  assert.deepEqual(observed, [['slow', 2, false], ['pages', 2, false], ['base', 2, false]]);
});

// commits an index entry of the given mode, then leaves an ordinary file or directory in its place
function entry(w, mode, path, id) {
  git(w.at('base'), 'config', 'core.symlinks', 'false');
  git(w.at('base'), 'update-index', '--add', '--cacheinfo', `${mode},${id},${path}`);
  git(w.at('base'), 'commit', '-qm', 'entry');
  const commit = head(w.at('base'));
  w.edit((m) => ({ ...m, base: { ...m.base, commit } }));
}
const LINES = `import { test } from 'node:test';
import { readFileSync } from 'node:fs';
for (const line of readFileSync(new URL('./list.txt', import.meta.url), 'utf8').split('\\n').filter(Boolean)) test(line, () => {});\n`;

test('round 12: a symlink entry checked out as an ordinary file is refused, when freezing too', (t) => {
  const w = world(t);
  w.rebase({ 'test/examples.txt': 'a\nb\n', 'test/t.test.mjs': LINES });
  for (const side of ['base', 'cand']) put(w.at(side), { 'test/list.txt': 'examples.txt' });
  const id = spawnSync('git', ['hash-object', '-w', 'test/list.txt'], { cwd: w.at('base'), env: noGit(), encoding: 'utf8' }).stdout.trim();
  entry(w, '120000', 'test/list.txt', id);
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: w.at('base'), env: noGit(), encoding: 'utf8' }).stdout, '');
  refused(w.check(), /base.*test\/list\.txt \(120000/);
  assert.ok(!existsSync(w.at('gate-started')));
  refused(w.tool(['--write-manifest', w.at('m2.json'), '--base', w.at('base'), '--guard', w.at('guard'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]), /base.*test\/list\.txt \(120000/);
});

test('round 12: a submodule entry is refused', (t) => {
  const w = world(t);
  mkdirSync(w.at('base', 'sub'));
  entry(w, '160000', 'sub', head(w.at('base')));
  refused(w.check(), /base.*sub \(160000/);
});

test('round 12: a committed file inside a node_modules directory is refused, since nothing would compare it', (t) => {
  const w = world(t);
  w.rebase({ 'test/fixtures/node_modules/p/i.js': '1' });
  refused(w.check(), /base.*test\/fixtures\/node_modules\/p\/i\.js/);
});

test('round 12: an ordinary file named node_modules is part of every identity', (t) => {
  const w = world(t);
  w.rebase({ 'test/node_modules': '2', 'test/n.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\ntest('n', () => assert.notEqual(readFileSync(new URL('./node_modules', import.meta.url), 'utf8'), '0'));\n" });
  const same = w.check();
  assert.equal(same.status, 0);
  const seen = new Set([same.record.candidate.sha256]);
  const changedTo = (verdict) => {
    const r = w.check();
    assert.deepEqual([r.out.verdict, r.why['test-files'].changes.map((c) => c.path)], [verdict, ['test/node_modules']]);
    seen.add(r.record.candidate.sha256);
  };
  put(w.at('cand'), { 'test/node_modules': '1' });
  changedTo('incomplete');
  if (process.platform !== 'win32') {
    chmodSync(w.at('cand', 'test', 'node_modules'), 0o755);
    changedTo('incomplete');
  }
  put(w.at('cand'), { 'test/node_modules': '0' });
  changedTo('fail');
  assert.equal(seen.size, process.platform === 'win32' ? 3 : 4);
});

const writes = (body) => `import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';\nconst at = (p) => new URL(p, import.meta.url);\n${body}\n${BUILT}`;
for (const [what, options, body, changed] of [
  ['a file named node_modules', {}, "writeFileSync(at('./node_modules'), 'x');", ['node_modules']],
  ['a symlink named node_modules', posix, "symlinkSync('build.mjs', at('./node_modules'));", null],
  ['a dependency directory', {}, "mkdirSync(at('./node_modules/p'), { recursive: true });", ['node_modules/']],
  ['a nested .git directory', {}, "mkdirSync(at('./core/.git')); writeFileSync(at('./core/.git/x'), '');", ['core/.git/', 'core/.git/x']],
  ['a nested .git file', {}, "writeFileSync(at('./core/.git'), 'gitdir: x');", ['core/.git']],
]) {
  test(`round 12: ${what} made by the build step changes the candidate`, options, (t) => {
    const w = world(t);
    put(w.at('cand'), { 'build.mjs': writes(body) });
    const r = w.check();
    assert.deepEqual([r.status, r.why.candidate.ok], [1, false]);
    if (changed) assert.deepEqual(r.why.candidate.changed, changed);
    else assert.match(r.why.candidate.changed.join(), /node_modules/);
  });
}

test('round 12: a symlink named node_modules in the candidate is refused; the root .git alone is passed over', posix, (t) => {
  const w = world(t);
  assert.equal(w.check().status, 0);
  symlinkSync('core', w.at('cand', 'node_modules'));
  refused(w.check(), /node_modules/);
});

// Codex, append to test/improvement-release-check.test.mjs. Tiny local checkouts only.
import { symlinkSync as makeLink12, unlinkSync as removeLink12 } from 'node:fs';

test('round 12: a committed link checked out as its plain target text is refused at freeze', posix, (t) => {
  const w = world(t);
  makeLink12('examples.txt', w.at('base', 'test/list.txt'));
  w.rebase({ 'test/examples.txt': 'a\nb\n' });
  git(w.at('base'), 'config', 'core.symlinks', 'false');
  removeLink12(w.at('base', 'test/list.txt'));
  put(w.at('base'), { 'test/list.txt': 'examples.txt' });
  const out = w.at('materialized.json');
  const r = w.tool(['--write-manifest', out, '--base', w.at('base'), '--guard', w.at('guard'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]);
  assert.deepEqual([r.status, existsSync(out)], [2, false]);
  assert.match(r.out.error, /test\/list\.txt/);
});

test('round 12: the same commit type check applies before running a saved manifest', posix, (t) => {
  const w = world(t);
  makeLink12('examples.txt', w.at('base', 'test/list.txt'));
  w.rebase({ 'test/examples.txt': 'a\nb\n' });
  removeLink12(w.at('base', 'test/list.txt'));
  for (const side of ['base', 'cand']) put(w.at(side), { 'test/list.txt': 'examples.txt' });
  refused(w.check(), /test\/list\.txt/);
  assert.equal(existsSync(w.at('gate-started')), false);
});

test('round 12: node_modules can be a tracked regular file under test/', (t) => {
  const w = world(t);
  w.rebase({ 'test/node_modules': '2' });
  const before = w.check();
  assert.equal(before.status, 0);
  put(w.at('cand'), { 'test/node_modules': '1' });
  const r = w.check();
  assert.notEqual(r.record.candidate.sha256, before.record.candidate.sha256);
  assert.equal(r.out.verdict, 'incomplete');
  assert.deepEqual(r.why['test-files'].changes.map((c) => c.path), ['test/node_modules']);
});

test('round 12: creation of a regular file called node_modules during the build counts', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'build.mjs': "import { writeFileSync } from 'node:fs'; writeFileSync('test/node_modules','later'); console.log('all 1 outputs match');\n" });
  const r = w.check();
  assert.deepEqual([r.status, r.why.candidate.ok, r.why.candidate.changed], [1, false, ['test/node_modules']]);
});

test('round 12: a symlink called node_modules is still a symlink', posix, (t) => {
  const w = world(t);
  makeLink12('a.test.mjs', w.at('cand', 'test/node_modules'));
  refused(w.check(), /test\/node_modules/);
});

// round 12, second part: the commit's directories, and the matched pair.
const gitOut = (cwd, args, input) => {
  const p = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: noGit(), input, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  return p.stdout;
};
// adds to the base commit a tree with no file under it, `deep` adding one directory level
function emptyTree(w, deep) {
  const cwd = w.at('base');
  let id = gitOut(cwd, ['mktree'], '').trim();
  if (deep) id = gitOut(cwd, ['mktree'], `040000 tree ${id}\tinner\n`).trim();
  const root = gitOut(cwd, ['mktree'], `${gitOut(cwd, ['ls-tree', 'HEAD'])}040000 tree ${id}\tvoid\n`).trim();
  git(cwd, 'reset', '-q', '--soft', gitOut(cwd, ['commit-tree', root, '-p', 'HEAD', '-m', 'void']).trim());
  w.edit((m) => ({ ...m, base: { ...m.base, commit: head(cwd) } }));
}

for (const [what, deep, made] of [['absent', false, []], ['present', false, ['void']], ['nested and present', true, ['void', 'inner']]]) {
  test(`round 12: a committed directory with no file in it is refused, ${what} on disk`, (t) => {
    const w = world(t);
    emptyTree(w, deep);
    if (made.length) mkdirSync(w.at('base', ...made), { recursive: true });
    refused(w.check(), /base.*no file in them.*void/);
    assert.ok(!existsSync(w.at('gate-started')));
  });
}

test('round 12: an expectation file named node_modules cannot turn a wrong program into a pass', (t) => {
  for (const name of ['test/expected.txt', 'test/node_modules']) {
    const w = world(t);
    w.rebase({ 'core/value.mjs': 'export default 2;\n', [name]: '2', 'test/v.test.mjs': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\nimport value from '../core/value.mjs';\ntest('v', () => assert.equal(value, Number(readFileSync(new URL('../${name}', import.meta.url), 'utf8'))));\n` });
    put(w.at('cand'), { 'core/value.mjs': 'export default 3;\n' });
    assert.equal(w.check().out.verdict, 'fail');
    put(w.at('cand'), { [name]: '3' });
    const r = w.check();
    assert.deepEqual([r.out.verdict, r.why['test-files'].changes.map((c) => c.path)], ['incomplete', [name]]);
  }
});

// Append to test/improvement-release-check.test.mjs. The helper check() would re-stage the candidate.
function checkIndex13(w) {
  const out = w.at('index-result.json');
  const r = w.tool(['--manifest', w.at('manifest.json'), '--candidate', w.at('cand'), '--out', out]);
  return { ...r, record: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
}

test('round 13: a candidate symlink checked out as plain text is refused before the gate', (t) => {
  const w = world(t);
  const cwd = w.at('cand'), file = 'test/value.txt';
  w.rebase({ [file]: '2', 'test/2': '3', 'test/access.test.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';\ntest('selected value', () => assert.equal(readFileSync(new URL('./value.txt',import.meta.url),'utf8'),'2'));\n" });
  git(cwd, 'add', '-A');
  const id = gitOut(cwd, ['rev-parse', ':' + file]).trim();
  git(cwd, 'config', 'core.symlinks', 'false');
  git(cwd, 'update-index', '--cacheinfo', '120000,' + id + ',' + file);
  git(cwd, 'checkout-index', '-f', '-u', '--', file);
  assert.match(gitOut(cwd, ['ls-files', '-s', '--', file]), /^120000 /);
  assert.equal(gitOut(cwd, ['diff-files', '--name-status']), '');
  assert.equal(readFileSync(join(cwd, file), 'utf8'), '2');
  refused(checkIndex13(w), /test\/value\.txt/);
  assert.equal(existsSync(w.at('gate-started')), false);
});

test('round 13: a candidate gitlink is not an ordinary empty directory', (t) => {
  const w = world(t);
  const cwd = w.at('cand');
  git(cwd, 'add', '-A');
  mkdirSync(join(cwd, 'component'));
  git(cwd, 'update-index', '--add', '--cacheinfo', '160000,' + head(w.at('base')) + ',component');
  assert.match(gitOut(cwd, ['ls-files', '-s', '--', 'component']), /^160000 /);
  refused(checkIndex13(w), /component/);
  assert.equal(existsSync(w.at('gate-started')), false);
});

test('round 13: a tracked file under node_modules on the candidate alone is refused', (t) => {
  const w = world(t);
  const cwd = w.at('cand'), file = 'test/node_modules/data/expected.txt';
  w.rebase({ 'score.mjs': 'export const score=2;\n',
    'test/access.test.mjs': "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync, existsSync } from 'node:fs'; import { score } from '../score.mjs';\nconst f = new URL('./node_modules/data/expected.txt', import.meta.url);\ntest('score', () => assert.equal(score,existsSync(f) ? Number(readFileSync(f,'utf8')) : 2));\n" });
  put(cwd, { 'score.mjs': 'export const score=3;\n', [file]: '3' });
  git(cwd, 'add', '-A');
  assert.match(gitOut(cwd, ['ls-files', '-s', '--', file]), /^100644 /);
  refused(checkIndex13(w), /test\/node_modules\/data\/expected\.txt/);
  assert.equal(existsSync(w.at('gate-started')), false);
});

test('round 13: an unmerged candidate entry is refused, with its stage', (t) => {
  const w = world(t);
  const cwd = w.at('cand'), file = 'test/a.test.mjs';
  git(cwd, 'add', '-A');
  const id = gitOut(cwd, ['rev-parse', `:${file}`]).trim();
  gitOut(cwd, ['update-index', '--index-info'], `0 ${'0'.repeat(40)}\t${file}\n100644 ${id} 1\t${file}\n100644 ${id} 2\t${file}\n`);
  refused(checkIndex13(w), /test\/a\.test\.mjs \(100644 stage 1\), test\/a\.test\.mjs \(100644 stage 2\)/);
  assert.equal(existsSync(w.at('gate-started')), false);
});

test('round 13: an index entry turned into a link during the run fails the candidate condition', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'build.mjs': "import { execFileSync } from 'node:child_process';\nconst id = execFileSync('git', ['rev-parse', ':test/a.test.mjs'], { encoding: 'utf8' }).trim();\nexecFileSync('git', ['update-index', '--cacheinfo', `120000,${id},test/a.test.mjs`]);\nconsole.log('all 1 outputs match');\n" });
  const r = w.check();
  assert.deepEqual([r.status, r.why.candidate.ok], [1, false]);
  assert.match(r.why.candidate.reason, /test\/a\.test\.mjs \(120000\)/);
});

// Append to the frozen improvement-release-check.test.mjs, using its existing helpers.
function duplicateDirectory13(w, empty) {
  const cwd = w.at('base');
  w.rebase({ 'dup/a.txt': 'a', ...(!empty && { 'dup/b.txt': 'b' }) });
  const entries = gitOut(cwd, ['ls-tree', 'HEAD']).split('\n').filter(l => l && !l.endsWith('\tdup'));
  const files = gitOut(cwd, ['ls-tree', 'HEAD:dup']).trimEnd().split('\n');
  const first = gitOut(cwd, ['mktree'], empty ? '' : files[1] + '\n').trim();
  const second = gitOut(cwd, ['mktree'], files[0] + '\n').trim();
  const root = gitOut(cwd, ['mktree'], [...entries, ...[first, second].map(id => '040000 tree ' + id + '\tdup')].join('\n') + '\n').trim();
  const commit = gitOut(cwd, ['commit-tree', root, '-p', 'HEAD', '-m', 'two directories']).trim();
  git(cwd, 'update-ref', 'HEAD', commit);
  w.edit(m => ({ ...m, base: { ...m.base, commit } }));
  const listing = gitOut(cwd, ['ls-tree', '-r', '-t', '-z', 'HEAD']).split('\0');
  assert.equal(listing.filter(l => l.endsWith('\tdup')).length, 2);
  assert.equal(listing.filter(l => l.includes('\tdup/')).length, empty ? 1 : 2);
}

for (const empty of [true, false]) {
  test('round 13 directory: refuse duplicate tree paths with ' + (empty ? 'an empty tree' : 'distinct leaves'), (t) => {
    const w = world(t);
    duplicateDirectory13(w, empty);
    refused(w.check(), /base.*(dup|listed|twice)/i);
    assert.ok(!existsSync(w.at('gate-started')));
  });
}

// git add never writes this: the index file is rebuilt by hand with its first entry a second time
test('round 13 directory: refuse a candidate index that lists a path twice', (t) => {
  const w = world(t);
  const cwd = w.at('cand'), index = join(cwd, '.git', 'index');
  git(cwd, 'add', '-A');
  const data = readFileSync(index);
  const count = data.readUInt32BE(8), sizes = [];
  for (let i = 0, at = 12; i < count; i += 1, at += sizes.at(-1)) sizes.push((62 + (data.readUInt16BE(at + 60) & 0xfff) + 8) & ~7);
  const entries = data.subarray(12, 12 + sizes.reduce((a, b) => a + b, 0));
  const header = Buffer.from(data.subarray(0, 12));
  header.writeUInt32BE(count + 1, 8);
  const body = Buffer.concat([header, entries.subarray(0, sizes[0]), entries]);
  writeFileSync(index, Buffer.concat([body, createHash('sha1').update(body).digest()]));
  const name = gitOut(cwd, ['ls-files']).split('\n')[0];
  assert.equal(gitOut(cwd, ['ls-files']).split('\n').filter((f) => f === name).length, 2);
  const out = w.at('index-result.json');
  const r = w.tool(['--manifest', w.at('manifest.json'), '--candidate', cwd, '--out', out]);
  assert.deepEqual([r.status, r.out.verdict, existsSync(out)], [2, 'refused', false], JSON.stringify(r.out));
  assert.match(r.out.error, /candidate.*listed twice/);
});

// Append to the frozen improvement-release-check.test.mjs. Only the fixture's index changes.
test('round 13 after: a regular candidate path becomes a symlink entry during build', (t) => {
  const w = world(t), cwd = w.at('cand'), name = 'test/value.txt';
  w.rebase({ [name]: '2', 'test/2': '3' });
  git(cwd, 'add', '-A');
  const id = gitOut(cwd, ['rev-parse', ':' + name]).trim();
  const cmd = ['update-index', '--cacheinfo', '120000,' + id + ',' + name];
  const script = "import { execFileSync } from 'node:child_process';\n" +
    "execFileSync('git', " + JSON.stringify(cmd) + ");\nconsole.log('all 1 outputs match');\n";
  put(cwd, { 'build.mjs': script });
  assert.match(gitOut(cwd, ['ls-files', '-s', '--', name]), /^100644 /);
  const r = w.check();
  assert.match(gitOut(cwd, ['ls-files', '-s', '--', name]), /^120000 /);
  assert.equal(readFileSync(join(cwd, name), 'utf8'), '2');
  assert.equal(r.why.gate.ok, true);
  assert.deepEqual([r.status, r.out.verdict, r.why.candidate.ok], [1, 'fail', false]);
});

// Append only in a disposable copy of test/improvement-release-check.test.mjs at fc5b612a.
test('round 14: the same candidate test must still be tracked after the build', (t) => {
  const w = world(t), cwd = w.at('cand'), name = 'test/a.test.mjs';
  const bytes = readFileSync(join(cwd, name));
  const script = "import { execFileSync } from 'node:child_process';\n" +
    "execFileSync('git', ['update-index','--force-remove','--','test/a.test.mjs']);\n" +
    "console.log('all 1 outputs match');\n";
  put(cwd, { 'build.mjs': script });
  git(cwd, 'add', '-A');
  assert.equal(gitOut(cwd, ['ls-files', '--', name]).trim(), name);
  const r = w.check();
  assert.equal(gitOut(cwd, ['ls-files', '--', name]), '');
  assert.deepEqual(readFileSync(join(cwd, name)), bytes);
  assert.equal(r.why.gate.ok, true);
  const retry = checkIndex13(w); // no git add, exactly the state in which the run ended
  assert.equal(retry.status, 2);
  assert.match(retry.out.error, /ignored or untracked test files.*test\/a\.test\.mjs/);
  assert.deepEqual([r.status, r.out.verdict, r.why.candidate.ok], [1, 'fail', false]);
  assert.match(r.why.candidate.reason, /test\/a\.test\.mjs/);
});

test('round 14: do not take a subtree of a different checkout as the candidate checkout', (t) => {
  const w = world(t), outer = w.at('parent'), root = join(outer, 'project');
  cpSync(w.at('cand'), root, { recursive: true, filter: (p) => basename(p) !== '.git' });
  put(outer, { 'node_modules/tracked.txt': 'this is in the parent index' });
  git(outer, 'init', '-q');
  git(outer, 'add', '-f', '-A');
  assert.ok(!existsSync(join(root, '.git')));
  assert.match(gitOut(outer, ['ls-files']), /node_modules\/tracked\.txt/);
  assert.doesNotMatch(gitOut(root, ['ls-files']), /node_modules\/tracked\.txt/);
  const out = w.at('nested-result.json');
  const r = w.tool(['--manifest', w.at('manifest.json'), '--candidate', root, '--out', out]);
  assert.deepEqual([r.status, r.out.verdict], [2, 'refused']);
  assert.match(r.out.error, /top of a checkout|checkout root/);
  assert.equal(existsSync(out + '.gate.json'), false);
});

test('round 14: a candidate that stops being its own checkout root during the build fails', (t) => {
  const w = world(t);
  git(w.at(), 'init', '-q');
  put(w.at('cand'), { 'build.mjs': "import { rmSync } from 'node:fs';\nrmSync('.git', { recursive: true });\nconsole.log('all 1 outputs match');\n" });
  const r = w.check();
  assert.deepEqual([r.status, r.why.candidate.ok], [1, false]);
  assert.match(r.why.candidate.reason, /not the top of a checkout/);
});

// Append in a disposable copy of test/improvement-release-check.test.mjs at 1f33f3f8.
// git write-tree is a test oracle only. No commit, and no call to w.check() after git add -N.
test('round 15: a test marked intent-to-add will not be in the staged tree', (t) => {
  const w = world(t), cwd = w.at('cand'), file = 'test/a.test.mjs';
  git(cwd, 'add', '-A');
  git(cwd, 'update-index', '--force-remove', '--', file);
  git(cwd, 'add', '-N', '--', file);
  const staged = gitOut(cwd, ['write-tree']).trim();
  assert.ok(gitOut(cwd, ['ls-files', '-s', '-z']).includes('\t' + file + '\0'));
  assert.equal(gitOut(cwd, ['ls-tree', '-r', '-z', '--name-only', staged]).split('\0').includes(file), false);
  const r = checkIndex13(w);
  assert.deepEqual([r.status, r.out.verdict], [2, 'refused']);
  assert.match(r.out.error, /test\/a\.test\.mjs/);
  assert.equal(existsSync(w.at('gate-started')), false);
});

test('round 15: A build leaving a test as intent-to-add fails even with unchanged bytes', (t) => {
  const w = world(t), cwd = w.at('cand'), file = 'test/a.test.mjs';
  const before = readFileSync(join(cwd, file));
  put(cwd, { 'build.mjs': "import { execFileSync } from 'node:child_process';\n" +
    "execFileSync('git', ['update-index','--force-remove','--','test/a.test.mjs']);\n" +
    "execFileSync('git', ['add','-N','--','test/a.test.mjs']);\n" +
    "console.log('all 1 outputs match');\n" });
  const r = w.check();
  const staged = gitOut(cwd, ['write-tree']).trim();
  assert.equal(gitOut(cwd, ['ls-tree', '-r', '-z', '--name-only', staged]).split('\0').includes(file), false);
  assert.deepEqual(readFileSync(join(cwd, file)), before);
  assert.equal(r.why.gate.ok, true);
  assert.deepEqual([r.status, r.out.verdict, r.why.candidate.ok], [1, 'fail', false]);
  assert.match(r.why.candidate.reason, /test\/a\.test\.mjs/);
});

// A real empty staged blob and an intent-to-add have identical ls-files -s output.
// The checked worktree may have edits. Require the path in the staged tree, not byte equality.
test('round 15: a genuinely staged empty blob is a tracked path', (t) => {
  const w = world(t), cwd = w.at('cand'), file = 'test/a.test.mjs';
  const before = readFileSync(join(cwd, file));
  git(cwd, 'add', '-A');
  git(cwd, 'update-index', '--force-remove', '--', file);
  git(cwd, 'add', '-N', '--', file);
  const intent = gitOut(cwd, ['ls-files', '-s', '-z']);
  put(cwd, { [file]: '' });
  git(cwd, 'add', '--', file);
  put(cwd, { [file]: before });
  assert.equal(gitOut(cwd, ['ls-files', '-s', '-z']), intent);
  const staged = gitOut(cwd, ['write-tree']).trim();
  assert.ok(gitOut(cwd, ['ls-tree', '-r', '-z', '--name-only', staged]).split('\0').includes(file));
  assert.equal(checkIndex13(w).status, 0);
});

test('committable tests: SHA-256 candidate accepts staged paths and rejects intent only', (t) => {
  const w = world(t);
  const d = w.at('other'), f = 'test/a.test.mjs';
  checkout(d, false);
  git(d, 'init', '-q', '--object-format=sha256');
  git(d, 'add', '-A');
  const check = (tag) => w.tool(['--manifest', w.at('manifest.json'), '--candidate', d, '--out', w.at(tag + '.json')]);
  const committedPaths = () => gitOut(d, ['ls-tree','-rz','--name-only',gitOut(d, ['write-tree']).trim()]).split('\0');
  assert.equal(gitOut(d, ['rev-parse','--show-object-format']).trim(), 'sha256');
  assert.ok(committedPaths().includes(f));
  const normal = check('ordinary');
  assert.deepEqual([normal.status, normal.out.verdict], [0, 'pass']);
  git(d, 'update-index', '--force-remove', '--', f);
  git(d, 'add', '-N', '--', f);
  assert.equal(committedPaths().includes(f), false);
  const intent = check('marked');
  assert.deepEqual([intent.status, intent.out.verdict], [2, 'refused']);
  assert.match(intent.out.error, /test\/a\.test\.mjs/);
  assert.equal(existsSync(w.at('marked.json.gate.json')), false);
});

// ---- round 17 --------------------------------------------------------------

// sets variables for one test only
function inherit(t, vars) {
  const was = Object.keys(vars).map((k) => [k, process.env[k]]);
  Object.assign(process.env, vars);
  const restore = () => { for (const [k, v] of was) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  t.after(restore);
  return restore;
}
const again = (w, ...more) => {
  const out = w.at(`again-${more.length}-${Math.random().toString(36).slice(2)}.json`);
  const r = w.tool(['--manifest', w.at('manifest.json'), '--candidate', w.at('cand'), '--out', out, ...more]);
  return { ...r, record: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
};
const BROKEN_TWO = TWO.replace("test('two', () => {});", "test('two', () => { throw new Error('no'); });");

for (const filter of ['--test-name-pattern=one', '--test-skip-pattern=two']) {
  // Node 20 refuses to start with these in NODE_OPTIONS, so there is nothing to hide there
  const allowed = spawnSync(process.execPath, ['-e', '0'], { env: { ...process.env, NODE_OPTIONS: filter } }).status === 0;
  test(`round 17: NODE_OPTIONS=${filter} cannot hide a failing base test`, { skip: !allowed && 'this Node does not accept the option in NODE_OPTIONS' }, (t) => {
    const w = world(t);
    put(w.at('cand'), { 'test/a.test.mjs': BROKEN_TWO });
    assert.equal(w.check().out.verdict, 'fail');
    inherit(t, { NODE_OPTIONS: filter });
    const r = again(w);
    assert.deepEqual([r.status, r.out.verdict], [1, 'fail']);
  });
}

test('round 17: an inherited GIT_ variable does not reach the git the tool runs', (t) => {
  const w = world(t);
  assert.equal(w.check().status, 0);
  inherit(t, { GIT_OBJECT_DIRECTORY: w.at('nowhere') });
  const r = again(w);
  assert.deepEqual([r.status, r.out.verdict], [0, 'pass'], JSON.stringify(r.out));
});

test('round 17: the gate process is started without the inherited NODE_ and GIT_ variables', (t) => {
  const seen = "if (process.argv[1]?.endsWith('gate.mjs')) (await import('node:fs')).writeFileSync(process.argv[1] + '.env', JSON.stringify(Object.keys(process.env).filter((k) => /^(NODE|GIT)_/.test(k) && process.env[k])));\nexport const STEPS = {";
  const w = world(t, { patch: ['export const STEPS = {', seen] });
  git(w.at('cand'), 'add', '-A');
  inherit(t, { NODE_PATH: w.at('nowhere'), NODE_V8_COVERAGE: w.at('coverage'), GIT_EDITOR: 'true' });
  assert.equal(again(w).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(w.at('tool', 'gate.mjs.env'), 'utf8')), ['NODE_OPTIONS']); // the tool's own
});

for (const [what, code, candidate] of [['exit 1 with a record that says pass', 'return 1;', {}], ['exit 0 with a record that says fail', 'return 0;', { 'test/a.test.mjs': BROKEN_TWO }]]) {
  test(`round 17: a gate that ends with ${what} is not believed`, (t) => {
    const w = world(t, { patch: ["return verdict === 'pass' ? 0 : 1;", code] });
    put(w.at('cand'), candidate);
    const r = w.check();
    assert.deepEqual([r.status, r.out.verdict, r.record], [1, 'fail', null]);
    assert.match(r.out.error, /gate/);
  });
}

test('round 17: the helpers of this file leave a repository named by inherited GIT_ variables alone', (t) => {
  const decoy = mkdtempSync(join(tmpdir(), 'release-check-decoy-'));
  t.after(() => rmSync(decoy, { recursive: true, force: true }));
  put(decoy, { 'real.txt': 'real' });
  git(decoy, 'init', '-q');
  git(decoy, 'add', 'real.txt');
  const restore = inherit(t, { GIT_DIR: join(decoy, '.git'), GIT_INDEX_FILE: join(decoy, '.git', 'index') });
  try { world(t); } finally { restore(); }
  assert.equal(gitOut(decoy, ['ls-files']), 'real.txt\n');
});

test('round 17: tests skipped on the base are counted in the reason, and the limits say they decide nothing', (t) => {
  const w = world(t);
  w.rebase({ 'test/s.test.mjs': "import { test } from 'node:test';\ntest('later', { skip: true }, () => {});\ntest('planned', { todo: true }, () => {});\n" });
  const r = w.check();
  assert.equal(r.out.verdict, 'incomplete');
  assert.match(r.why.tests.reason, /2 skipped or todo on the base without approval: test\/s\.test\.mjs > (later|planned), test\/s\.test\.mjs > (later|planned)$/);
  assert.match(r.record.limits.join('\n'), /skipped or todo on the base/);
});

test('round 17: the limits name what is not judged: added findings, and helper tests on an older Node', (t) => {
  const limits = world(t).check().record.limits.join('\n');
  assert.match(limits, /added findings/i);
  assert.match(limits, /Node 24\.20/);
});

test('round 17: a candidate directory that does not exist is refused', (t) => {
  const w = world(t);
  const r = w.tool(['--manifest', w.at('manifest.json'), '--candidate', w.at('gone'), '--out', w.at('gone.json')]);
  refused({ ...r, record: null }, /candidate.*gone/);
});

// ---- round 17: conditions that no test held down ---------------------------

const gateRecord = (r) => JSON.parse(readFileSync(r.record.gate.file, 'utf8'));
const stepOf = (r, name) => gateRecord(r).steps.find((s) => s.name === name);

test('round 17 mutant G1: a slow input over the CPU limit fails the slow step', (t) => {
  const w = world(t, { slow: true, patch: ['const SLOW_CPU_MS = 20000;', 'const SLOW_CPU_MS = -1;'] });
  const slow = stepOf(w.check(), 'slow');
  assert.deepEqual([slow.ok, slow.detail.failed], [false, [{ file: 's.html', result: 'cpu limit' }]]);
});

test('round 17 mutant R2: a tool that lies inside the candidate is refused', (t) => {
  const w = world(t);
  cpSync(w.at('tool'), w.at('cand', 'tool'), { recursive: true });
  git(w.at('cand'), 'add', '-A');
  const p = spawnSync(process.execPath, [w.at('cand', 'tool', 'release-check.mjs'), '--manifest', w.at('manifest.json'), '--candidate', w.at('cand'), '--out', w.at('in.json')], { encoding: 'utf8', timeout: 300000 });
  assert.equal(p.status, 2);
  assert.match(p.stdout, /outside the candidate/);
});

test('round 17 mutant R3: an --out that exists is refused before anything runs', (t) => {
  const w = world(t);
  put(w.at(), { 'taken.json': 'x' });
  git(w.at('cand'), 'add', '-A');
  refused({ ...w.tool(['--manifest', w.at('manifest.json'), '--candidate', w.at('cand'), '--out', w.at('taken.json')]), record: null }, /new file/);
});

test('round 17 mutant R4: a base suite that does not exit 0 leaves the tests condition undecided', (t) => {
  const w = world(t);
  w.rebase({ 'test/a.test.mjs': BROKEN_TWO });
  const r = w.check();
  assert.equal(r.why.tests.ok, null);
  assert.match(r.why.tests.reason, /no clean base test list \(exit 1\)/);
});

test('round 17 mutant R5: a base with no passing test is undecided', (t) => {
  const w = world(t);
  w.rebase({ 'test/a.test.mjs': "import { test } from 'node:test';\ntest('later', { skip: true }, () => {});\n" });
  const r = w.check();
  assert.equal(r.why.tests.ok, null);
  assert.match(r.why.tests.reason, /no passing test/);
});

test('round 17 mutant R6: a required step the gate did not run leaves the gate condition undecided', (t) => {
  const w = world(t);
  w.edit((m) => ({ ...m, steps: [...m.steps, 'another'] }));
  assert.equal(w.check().why.gate.ok, null);
});

test('round 17 mutant R7: a manifest with slow inputs must list the slow step', (t) => {
  const w = world(t, { slow: true });
  w.edit((m) => ({ ...m, steps: m.steps.filter((s) => s !== 'slow') }));
  refused(w.check(), /steps must include.*slow/);
});

test('round 17 mutant R8: a manifest is not written inside the guard or an extra directory', (t) => {
  const w = world(t);
  for (const dir of ['guard', 'extra']) {
    const r = w.tool(['--write-manifest', w.at(dir, 'm.json'), '--base', w.at('base'), '--guard', w.at('guard'), '--extra', w.at('extra'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]);
    assert.deepEqual([r.status, existsSync(w.at(dir, 'm.json'))], [2, false], dir);
  }
});

test('round 17 mutant R9 R11: a manifest with a bad unsure allowance or bad targets is refused', (t) => {
  const w = world(t);
  const good = JSON.parse(readFileSync(w.at('manifest.json'), 'utf8'));
  for (const [change, pattern] of [[{ max_unsure_increase: -1 }, /max_unsure_increase/], [{ max_unsure_increase: '1' }, /max_unsure_increase/], [{ targets: [{ set: 1, id: 'new' }] }, /targets/]]) {
    w.edit(() => ({ ...good, ...change }));
    refused(w.check(), pattern);
  }
});

test('round 17 mutant R10: a parity step without counts leaves the parity condition undecided', (t) => {
  const w = world(t);
  // output that is not JSON makes the step itself throw, so it has no counts at all
  put(w.at('cand'), { 'core/scripts/page-model.mjs': `console.log('noise');\n${model("html.includes('hidden')")}` });
  assert.equal(w.check().why.parity?.ok, null);
});

test('round 17 mutant TOOL: every file of the tool is pinned', (t) => {
  const w = world(t);
  git(w.at('cand'), 'add', '-A');
  for (const file of ['gate.mjs', 'state.mjs', 'reproduce.mjs']) {
    const path = w.at('tool', file), was = readFileSync(path, 'utf8');
    writeFileSync(path, `${was}\n// changed\n`);
    refused(again(w), /tool/);
    writeFileSync(path, was);
  }
});

test('round 17 mutant slices: every --pages and every extra directory reaches the gate', (t) => {
  const w = world(t);
  put(w.at('pages2'), { 'b.html': BUTTON });
  cpSync(w.at('extra'), w.at('extra2'), { recursive: true });
  const r = w.tool(['--write-manifest', w.at('two.json'), '--base', w.at('base'), '--guard', w.at('guard'), '--extra', w.at('extra'), '--extra', w.at('extra2'), '--pages', w.at('pages'), '--pages', w.at('pages2'), '--parity', w.at('parity.json')]);
  assert.equal(r.status, 0);
  git(w.at('cand'), 'add', '-A');
  w.tool(['--manifest', w.at('two.json'), '--candidate', w.at('cand'), '--out', w.at('two-record.json')]);
  const record = JSON.parse(readFileSync(w.at('two-record.json.gate.json'), 'utf8'));
  const step = (name) => record.steps.find((s) => s.name === name).detail;
  assert.equal(step('pages').length, 2);
  assert.deepEqual(step('guard').map((d) => d.file).filter((f) => f.endsWith('guard.json')), [w.at('extra', 'guard.json'), w.at('extra2', 'guard.json')]);
});


// Append to test/improvement-release-check.test.mjs (c448ecfd fixture API).
// Run only these tests in a disposable offline checkout with no inherited Git state.
// Every ordinary run must reject value=3. A refusal under ambiguous environment is also safe.
function environmentProbe(t,files,extra) {
  const w=world(t);
  w.rebase(files);
  put(w.at('cand'),{'value.mjs':'export const value=3;\n'});
  const options=extra(w);
  const baseline=w.check();
  assert.equal(baseline.out.verdict,'fail');
  assert.equal(baseline.why.tests.ok,false);
  const out=w.at('ambient.json');
  const p=spawnSync(process.execPath,[w.at('tool','release-check.mjs'),'--manifest',w.at('manifest.json'),'--candidate',w.at('cand'),'--out',out],{encoding:'utf8',timeout:300000,env:{...process.env,...options}});
  const r=JSON.parse(p.stdout.trim().split('\n').at(-1));
  assert.ok([1,2].includes(p.status) && ['refused','incomplete','fail'].includes(r.verdict),
    'ambient input changed the verdict to '+r.verdict+' (exit '+p.status+')');
}
const twoAmbient="import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";
test('outside inputs: child Git must refer to the tested checkout',(t)=>{
  environmentProbe(t,{'value.mjs':"export const value=2;\n",'test/a.test.mjs':twoAmbient+
    "import {execFileSync} from 'node:child_process';\nimport {pathToFileURL} from 'node:url';\n"+
    "const top=execFileSync('git',['rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();\n"+
    "const {value}=await import(pathToFileURL(top+'/value.mjs'));\ntest('two',()=>assert.equal(value,2));\n"},
    (w)=>({GIT_DIR:w.at('base','.git'),GIT_WORK_TREE:w.at('base')}));
});
test('outside inputs: NODE_PATH must not change the candidate result',(t)=>{
  environmentProbe(t,{'value.mjs':"export const value=2;\n",'test/a.test.mjs':twoAmbient+
    "import {createRequire} from 'node:module';\nimport {value} from '../value.mjs';\n"+
    "let allowed=[2];try { allowed=createRequire(import.meta.url)('codex-supported-majors-qa/data.json'); }catch(e){ if(e.code!=='MODULE_NOT_FOUND') throw e; }\n"+
    "test('two',()=>assert.ok(allowed.includes(value)));\n"},
    (w)=>{put(w.at('extra-modules'),{'codex-supported-majors-qa/data.json':'[2,3]'});return {NODE_PATH:w.at('extra-modules')};});
});

// ---- round 17: what a run depends on besides the files it hashes ------------

const HEAD_2 = "import { test, describe } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { value } from '../value.mjs';\n";
const TWO_IS = 'export const value=2;\n';
const BROKEN = { 'value.mjs': 'export const value=3;\n' };
// skips itself on both sides when the module the caller names is not there
const NEEDS_MODULE = `${HEAD_2}const lib = await import(process.env.PLAYWRIGHT_MODULE_PATH).catch(() => null);\ntest('browser', { skip: !lib && 'no module' }, () => assert.equal(value, 2));\n`;
const SKIPPED_SUITE = `${HEAD_2}describe('tier', { skip: true }, () => { test('x', () => assert.equal(value, 2)); });\n`;

test('round 17: a test skipped on both sides for a missing module leaves the run undecided', (t) => {
  const w = world(t);
  w.rebase({ 'value.mjs': TWO_IS, 'test/b.test.mjs': NEEDS_MODULE });
  put(w.at('cand'), BROKEN);
  inherit(t, { PLAYWRIGHT_MODULE_PATH: w.at('no', 'module.mjs') });
  const r = w.check();
  assert.deepEqual([r.status, r.out.verdict, r.why.tests.ok], [1, 'incomplete', null]);
  assert.match(r.why.tests.reason, /1 skipped or todo on the base without approval: test\/b\.test\.mjs > browser/);
});

test('round 17: a skipped suite counts, its tests never being reported', (t) => {
  const w = world(t);
  w.rebase({ 'value.mjs': TWO_IS, 'test/b.test.mjs': SKIPPED_SUITE });
  put(w.at('cand'), BROKEN);
  const r = w.check();
  assert.deepEqual([r.out.verdict, r.why.tests.ok], ['incomplete', null]);
  assert.match(r.why.tests.reason, /test\/b\.test\.mjs > tier/);
});

test('round 17: a skip passes only when the manifest was written with its approval, by name and count', (t) => {
  const w = world(t);
  w.rebase({ 'test/s.test.mjs': "import { test } from 'node:test';\ntest('later', { skip: true }, () => {});\ntest('later', { todo: true }, () => {});\n" });
  assert.deepEqual(JSON.parse(readFileSync(w.at('manifest.json'), 'utf8')).approved_skips, []);
  const freeze = (name, list) => {
    put(w.at(), { [`${name}.skips.json`]: JSON.stringify(list) });
    return w.tool(['--write-manifest', w.at(`${name}.json`), '--base', w.at('base'), '--guard', w.at('guard'), '--extra', w.at('extra'), '--pages', w.at('pages'), '--parity', w.at('parity.json'), '--approved-skips', w.at(`${name}.skips.json`)]);
  };
  const approve = (name, list) => {
    assert.equal(freeze(name, list).status, 0);
    const m = JSON.parse(readFileSync(w.at(`${name}.json`), 'utf8'));
    assert.deepEqual(m.approved_skips, list);
    w.edit((old) => ({ ...old, approved_skips: m.approved_skips }));
    return w.check();
  };
  const entry = { file: 'test/s.test.mjs', test: ['later'] };
  const one = approve('one', [entry]);
  assert.deepEqual([one.out.verdict, one.why.tests.ok], ['incomplete', null]);
  const two = approve('two', [{ ...entry, count: 2 }]);
  assert.deepEqual([two.status, two.why.tests.ok], [0, true]);
  assert.match(two.why.tests.reason, /2 skipped or todo on the base with approval/);
  assert.equal(freeze('bad', [{ file: 'test/s.test.mjs' }]).status, 2);
});

test('round 17: a child of a candidate test sees only the listed variables, and the record names them', (t) => {
  const w = world(t);
  const listing = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { execFileSync } from 'node:child_process';\ntest('env', () => assert.equal(execFileSync(process.execPath, ['-p', \"process.env.AMBIENT_PROBE ?? 'unset'\"], { encoding: 'utf8' }).trim(), 'unset'));\n";
  w.rebase({ 'test/e.test.mjs': listing });
  git(w.at('cand'), 'add', '-A');
  inherit(t, { AMBIENT_PROBE: 'secret-value' });
  const r = again(w);
  assert.equal(r.status, 0, JSON.stringify(r.record?.conditions));
  assert.ok(r.record.environment.some((k) => /^path$/i.test(k))); // Windows spells it Path
  assert.ok(!r.record.environment.includes('AMBIENT_PROBE'));
  assert.ok(!JSON.stringify(r.record).includes('secret-value'));
});

test('round 17: a package in the home directory does not stand in for a missing one', (t) => {
  const w = world(t);
  const picks = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createRequire } from 'node:module';\nimport { value } from '../value.mjs';\nlet allowed = [2];\ntry { allowed = createRequire(import.meta.url)('release-check-home-probe/data.json'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }\ntest('two', () => assert.ok(allowed.includes(value)));\n";
  w.rebase({ 'value.mjs': TWO_IS, 'test/h.test.mjs': picks });
  put(w.at('cand'), BROKEN);
  assert.equal(w.check().out.verdict, 'fail');
  put(w.at('home'), { '.node_modules/release-check-home-probe/data.json': '[2,3]' });
  inherit(t, { HOME: w.at('home'), USERPROFILE: w.at('home') });
  assert.equal(again(w).out.verdict, 'fail');
});

for (const [name, files] of [['package.json', { 'package.json': '{}' }], ['node_modules', { 'node_modules/x/index.js': '' }]]) {
  test(`round 17: a ${name} above the checkouts is refused, and one made during the run is detected`, (t) => {
    const w = world(t);
    put(w.at(), files);
    refused(w.check(), new RegExp(`above.*${name.replace('.', '\\.')}`));
    assert.ok(!existsSync(w.at('gate-started')));
    const r = w.tool(['--write-manifest', w.at('m2.json'), '--base', w.at('base'), '--guard', w.at('guard'), '--pages', w.at('pages'), '--parity', w.at('parity.json')]);
    assert.deepEqual([r.status, existsSync(w.at('m2.json'))], [2, false]);
    assert.match(r.out.error, /base.*above/);
  });
}

test('round 17: a package.json made above the candidate during the run fails', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'build.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('../package.json', '{}');\nconsole.log('all 1 outputs match');\n" });
  const r = w.check();
  assert.deepEqual([r.status, r.why.candidate.ok, r.why.inputs.ok], [1, false, false]);
});

test('round 17: a package.json that differs from the base, is new or is gone needs approval by name', (t) => {
  const w = world(t);
  const was = '{"imports":{"#v":"./a.mjs"}}', now = '{"imports":{"#v":"./b.mjs"}}';
  w.rebase({ 'package.json': was, 'a.mjs': TWO_IS, 'b.mjs': TWO_IS });
  assert.equal(w.check().status, 0);
  const judged = () => { const r = w.check(); return [r.status, r.why['test-files'].ok, r.why['test-files'].changes.map((c) => c.path)]; };
  const approve = (list) => w.edit((m) => ({ ...m, approved_test_changes: list }));
  put(w.at('cand'), { 'package.json': now });
  assert.deepEqual(judged(), [1, null, ['package.json']]);
  approve([{ path: 'package.json', sha256: sha(now) }]);
  assert.deepEqual(judged(), [0, true, []]);
  put(w.at('cand'), { 'package.json': was, 'sub/package.json': '{}' });
  assert.deepEqual(judged(), [1, null, ['sub/package.json']]);
  approve([{ path: 'sub/package.json', sha256: sha('{}') }]);
  assert.deepEqual(judged(), [0, true, []]);
  rmSync(w.at('cand', 'package.json'));
  rmSync(w.at('cand', 'sub'), { recursive: true });
  assert.deepEqual(judged(), [1, null, ['package.json']]);
  approve([{ path: 'package.json', removed: true }]);
  assert.deepEqual(judged(), [0, true, []]);
});

test('round 17: a configured monitor program is not started by the git the tool runs', { skip: process.platform === 'win32' && 'the probe is a shell script' }, (t) => {
  const w = world(t);
  put(w.at(), { 'monitor.sh': `#!/bin/sh\ntouch '${w.at('monitored')}'\n` });
  chmodSync(w.at('monitor.sh'), 0o755);
  git(w.at('cand'), 'add', '-A');
  git(w.at('cand'), 'config', 'core.fsmonitor', w.at('monitor.sh'));
  assert.equal(again(w).status, 0);
  assert.ok(!existsSync(w.at('monitored')));
});

// emulates a runner that names no entry file
test('round 17: without entryFile, a result declared outside the test files leaves the tests condition undecided', (t) => {
  const w = world(t, { patch: ['yield JSON.stringify({ file, entryFile,', 'yield JSON.stringify({ file,'] });
  const file = (me) => `import { test, describe } from 'node:test';\nimport { register } from '../core/register.mjs';\nimport { lists } from '../core/list.mjs';\ndescribe('s', () => { test('own ${me}', () => {}); lists.${me}.forEach(register); });\n`;
  w.rebase({ 'core/register.mjs': "import { test } from 'node:test';\nexport const register = (n) => test(n, () => {});\n", 'core/list.mjs': "export const lists = { a: ['x'], b: [] };\n", 'test/a.test.mjs': file('a'), 'test/b.test.mjs': file('b') });
  put(w.at('cand'), { 'core/list.mjs': "export const lists = { a: [], b: ['x'] };\n" });
  const r = w.check();
  assert.deepEqual([r.out.verdict, r.why.tests.ok], ['incomplete', null]);
  assert.match(r.why.tests.reason, /no entry file.*outside the test files/);
});

test('round 17: a parity step where one side crashes still writes a record', (t) => {
  const w = world(t);
  put(w.at('cand'), { 'core/scripts/page-model.mjs': 'process.exit(1);\n' });
  assert.equal(w.check().why.parity?.ok, null);
});
