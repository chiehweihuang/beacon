#!/usr/bin/env node
// Beacon · release check: the caller of gate.mjs. A manifest held outside the candidate pins the
// tool, the base commit and every input; the gate runs with arguments built from it; then the base's
// tests must still pass with their files unchanged, a named case must have improved, no parity case may
// be newly wrong, and the candidate tree must be the same after the run as before it.
// The base's working tree must be exactly its commit, ignored files included.
// A pin that does not match before the run is refused (exit 2, the gate is never started). A change
// made during the run is only detected after it, when the gate has already run (fail, exit 1).
//
// Limits, also in every record: this is a check for candidates from a reviewed, trusted source, with
// a human approving the manifest. See LIMITS below. "pass" alone must never publish anything.
//
// Node 24.20 or later is needed for tests that a helper in another file registers: older Node does not
// name their entry file, so the tests condition stays undecided when a result is declared outside the
// test files.
//
//   node tools/improvement/release-check.mjs --write-manifest FILE --base DIR --guard DIR
//     [--extra DIR...] --pages DIR [--pages DIR...] [--slow DIR] --parity FILE [--approved-skips FILE]
//   node tools/improvement/release-check.mjs --manifest FILE --candidate DIR --out FILE
// Then fill in targets, approved_removals, approved_test_changes and max_unsure_increase by hand.
// --approved-skips: a JSON array of {file, test: [names], count?}, the tests allowed to be skipped or
// todo on the base. Nothing is taken from a run.
// The last stdout line is the verdict. Exit: 0 pass, 1 fail or incomplete, 2 refused.

import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ImproveError, sha256 } from './state.mjs';
import { childEnv, inTestDir, keptNames, real, testFiles, verdictOf, writeOut } from './gate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = ['gate.mjs', 'state.mjs', 'reproduce.mjs']; // the gate and all it imports
const STEPS = ['distinct', 'build', 'suite', 'pages', 'guard', 'parity'];

const LIMITS = [
  'Only for candidates from a reviewed, trusted source, with a human approving the manifest.',
  '"pass" alone must never publish.',
  'The approver pins release-check.mjs, the manifest and the delivered candidate from outside and compares them with this record before delivery.',
  'Helpers and fixtures outside the protected paths (base test entry files and test/ directories) need human review of their diff.',
  'Not detected: a change made and undone within one run, forged runner events, the contents of node_modules.',
  'A tree is identified by its paths, file bytes, owner executable bit (not on Windows) and directories; symlinks and names with a newline or invalid encoding are refused; other metadata is not compared. Only the checkout root\'s .git is passed over, a node_modules directory is recorded but not entered, and a base commit may hold ordinary files only, none inside node_modules, and no directory without a file in it.',
  'Ignored files on the candidate are run against too: deliver exactly the tree whose digest is recorded.',
  'The pass covers the physical working copy that was checked. If the delivery is produced by checking the candidate out of git again, that copy must be checked again.',
  'The candidate check does not require the candidate to equal HEAD. The final delivered copy is compared separately, at delivery.',
  'The candidate must be the top of its checkout, which refuses a subdirectory sent by mistake. It cannot guarantee that a test reads no file outside the checkout.',
  'Tests skipped or todo on the base are not compared: each needs approval by name, else the tests condition stays undecided. A test that returns early without marking itself skipped counts as passed.',
  'Every child, the checkouts\' own tests included, gets only the variables named under environment in the record (values not recorded). The release check itself runs in the caller\'s environment, which it cannot clean.',
  'A package.json or node_modules above a checkout is refused. Other files outside the checkouts, settings under HOME included, are not checked.',
  'A package.json that differs between base and candidate, is new or is gone needs approval by name.',
  'Real pages are judged by lost findings only: added findings do not affect the verdict.',
  'Before Node 24.20 the runner names no entry file: a result declared outside the test files leaves the tests condition undecided. A test one test file declares but another registers is still counted under the declaring file.',
];

const hashOf = (file) => sha256(readFileSync(file));

// A name with a line break or bytes that are not UTF-8 is refused, not guessed at.
function exact(path) {
  if (/[\n\r\uFFFD]/.test(path)) throw new ImproveError(`a name cannot be carried exactly: ${JSON.stringify(path)}`);
  return path;
}

// What a walk passes over. Only the checkout's own .git is metadata; a dependency directory is
// recorded but not entered. A file or link that merely has either name is read like any other.
const ROOT_GIT = (name, under) => (!under && name === '.git' ? 'skip' : undefined);
const CHECKOUT = (name, under) => ROOT_GIT(name, under) ?? (name === 'node_modules' ? 'closed' : undefined);

// The one reading of a tree, for the base check, the candidate and every pinned directory: each file
// with its owner executable bit, each directory (empty ones too), and anything else, never followed.
function walk(root, rule, dir = '') {
  return readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => rule(e.name, dir) !== 'skip').flatMap((e) => {
    const path = exact(dir ? `${dir}/${e.name}` : e.name);
    if (e.isDirectory()) {
      if (rule(e.name, dir) === 'closed') return [{ path: `${path}/`, isDir: true }];
      return [{ path: `${path}/`, isDir: true }, ...walk(root, rule, path)];
    }
    if (!e.isFile()) return [{ path, other: true }];
    return [{ path, exec: process.platform !== 'win32' && Boolean(statSync(join(root, path)).mode & 0o100) }];
  });
}

// Sorted [path, identity] pairs: "dir", or the sha256 of the bytes with "+x" for an executable.
function listing(root, rule = () => undefined) {
  return walk(root, rule).map((e) => {
    if (e.other) throw new ImproveError(`symlink or special file in a hashed directory: ${join(root, e.path)}`);
    return [e.path, e.isDir ? 'dir' : `${hashOf(join(root, e.path))}${e.exec ? '+x' : ''}`];
  }).sort(([a], [b]) => (a < b ? -1 : 1));
}
const digest = (list) => sha256(JSON.stringify(list));
const tree = (root) => new Map(listing(root, CHECKOUT));

function gitIn(dir) {
  const env = childEnv({ GIT_NO_REPLACE_OBJECTS: '1' }); // the commit's own tree, not a stand-in
  return (...args) => {
    // fsmonitor names a program that git would start, and any config level may set it
    const p = spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', dir, ...args], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (p.status !== 0) throw new ImproveError(`not a git checkout: ${dir}`);
    return p.stdout.replace(/\n$/, ''); // no trim(): a name may begin or end with a space
  };
}

// Two entries of one name would be merged by every lookup below, and only one of them judged.
function refuseRepeats(what, paths) {
  const seen = new Set();
  const twice = new Set(paths.filter((p) => seen.size === seen.add(p).size));
  if (twice.size) throw new ImproveError(`${what} has paths listed twice: ${[...twice].join(', ')}`);
}

// What neither side may hold, as the base commit or the candidate index lists it, [path, kind]: an
// entry that would be checked out as anything but an ordinary file, or a file inside node_modules,
// which no comparison enters.
function refuseEntries(what, listed) {
  const odd = listed.filter(([, kind]) => !['100644', '100755'].includes(kind));
  if (odd.length) throw new ImproveError(`${what} holds entries that are not ordinary files: ${odd.map(([p, kind]) => `${p} (${kind})`).join(', ')}`);
  const hidden = listed.filter(([p]) => p.split('/').slice(0, -1).includes('node_modules'));
  if (hidden.length) throw new ImproveError(`${what} holds files inside node_modules, which no comparison enters: ${hidden.map(([p]) => p).join(', ')}`);
}

// git reads the checkout a directory lies in, so a directory inside one shows only part of it.
function requireTop(dir) {
  // .native: on Windows git prints the long form of a short (8.3) name, which plain realpath keeps
  if (realpathSync.native(gitIn(dir)('rev-parse', '--show-toplevel')) !== realpathSync.native(dir)) throw new ImproveError(`not the top of a checkout: ${dir}`);
}

// Node looks upward for both, so either one above a checkout changes what runs in it while every
// byte inside stays as it was.
function requireNothingAbove(dir) {
  let at = realpathSync(dir);
  while (dirname(at) !== at) {
    at = dirname(at);
    for (const name of ['package.json', 'node_modules']) {
      if (lstatSync(join(at, name), { throwIfNoEntry: false })) throw new ImproveError(`above ${dir} lies ${join(at, name)}, which changes what runs in it`);
    }
  }
}

// What the candidate must be as a checkout, judged before the run and again after it. The index is
// what a commit and a later checkout would carry, whatever is on disk now: its content may differ
// from HEAD, only paths, modes and stages are judged. The suite runs whatever it finds, ignored
// files included, so each test file on disk must be among the paths the index would commit.
function refuseCandidate(dir) {
  requireTop(dir);
  requireNothingAbove(dir);
  const listed = gitIn(dir)('ls-files', '-s', '-z').split('\0').filter(Boolean).map((l) => {
    const tab = l.indexOf('\t');
    const [mode, , stage] = l.slice(0, tab).split(' ');
    return [exact(l.slice(tab + 1)), stage === '0' ? mode : `${mode} stage ${stage}`];
  });
  refuseEntries(`the index of ${dir}`, listed);
  refuseRepeats(`the index of ${dir}`, listed.map(([p]) => p)); // after the stages, which repeat a path by design
  // `git add -N` lists a path like any other, yet a commit leaves it out; this asks for what a commit
  // would hold. The empty tree's id is taken from the repository, so it fits its object format.
  const git = gitIn(dir);
  const empty = git('hash-object', '-t', 'tree', '--stdin');
  const tracked = new Set(git('diff-index', '--cached', '--ita-invisible-in-index', '--no-renames', '--name-only', '-z', empty, '--').split('\0'));
  const loose = testFiles(dir).filter((f) => !tracked.has(f));
  if (loose.length) throw new ImproveError(`ignored or untracked test files, or only marked with git add -N, in ${dir}: ${loose.join(', ')}`);
}

// Every path where the working tree and HEAD differ, read from the files themselves: a file git
// ignores, or was told to overlook, can still steer the base's tests. Not `git archive`, which would
// drop the export-ignore paths. No path is handed back to git: blob ids are computed here, from the
// bytes as they are on disk, so no filter or line-ending rule can explain a change away.
function unlikeCommit(dir) {
  const git = gitIn(dir);
  const format = git('rev-parse', '--show-object-format');
  if (format !== 'sha1') throw new ImproveError(`object format ${format} is not supported: ${dir}`);
  // one listing for paths, directories, types and modes; -t names the directories too
  const entries = git('ls-tree', '-r', '-t', '-z', 'HEAD').split('\0').filter(Boolean)
    .map((l) => [exact(l.slice(l.indexOf('\t') + 1)), l.slice(0, l.indexOf('\t')).split(' ')]);
  refuseRepeats(`the commit of ${dir}`, entries.map(([p]) => p));
  const isTree = ([, [mode, type]]) => type === 'tree' && mode === '040000';
  const dirs = entries.filter(isTree).map(([p]) => p);
  const listed = entries.filter((e) => !isTree(e));
  refuseEntries(`the commit of ${dir}`, listed.map(([p, [mode, type]]) => [p, type === 'blob' ? mode : `${mode} ${type}`]));
  const bare = dirs.filter((d) => !listed.some(([p]) => p.startsWith(`${d}/`)));
  if (bare.length) throw new ImproveError(`the commit of ${dir} holds directories with no file in them, which a checkout may or may not create: ${bare.join(', ')}`);
  const want = new Map(listed);
  const trees = new Set(dirs.map((d) => `${d}/`));
  const seen = walk(dir, ROOT_GIT);
  const files = seen.filter((e) => !e.isDir && !e.other && want.has(e.path));
  const extra = seen.filter((e) => (e.isDir ? !trees.has(e.path) : e.other || !want.has(e.path))).map((e) => e.path);
  const blob = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  const changed = files.filter(({ path, exec }) => {
    const [mode, , id] = want.get(path);
    return blob(readFileSync(join(dir, path))) !== id || exec !== (process.platform !== 'win32' && mode === '100755');
  }).map((e) => e.path);
  const present = new Set([...files.map((e) => e.path), ...extra]);
  const unlike = [...extra, ...changed, ...[...want.keys()].filter((f) => !present.has(f))].sort();
  return unlike;
}

function commitOf(dir) {
  requireTop(dir);
  requireNothingAbove(dir);
  const unlike = unlikeCommit(dir);
  if (unlike.length) throw new ImproveError(`working tree of ${dir} is not its commit (extra, changed or missing): ${unlike.join(', ')}`);
  return gitIn(dir)('rev-parse', 'HEAD');
}

// Everything the manifest pins, read from the given paths.
const PINS = {
  tool: () => Object.fromEntries(TOOL.map((f) => [f, hashOf(join(HERE, f))])),
  base: (p) => ({ dir: p.base, commit: commitOf(p.base) }),
  guard: (p) => ({ dir: p.guard, sha256: Object.fromEntries(['guard', 'selectors', 'captcha'].map((n) => [n, hashOf(join(p.guard, `${n}.json`))])) }),
  extra: (p) => p.extra.map((dir) => ({ dir, sha256: hashOf(join(dir, 'guard.json')) })),
  pages: (p) => p.pages.map((dir) => ({ dir, sha256: digest(listing(dir)) })),
  slow: (p) => (p.slow ? { dir: p.slow, sha256: digest(listing(p.slow)) } : null),
  parity: (p) => ({ file: p.parity, sha256: hashOf(p.parity) }),
};
function pin(name, paths) {
  try { return PINS[name](paths); } catch (e) { throw new ImproveError(`${name}: ${e.message}`); }
}

function loadManifest(file) {
  let data, m, paths;
  try {
    data = readFileSync(file);
    m = JSON.parse(data);
    paths = { base: m.base.dir, guard: m.guard.dir, extra: m.extra.map((x) => x.dir), pages: m.pages.map((x) => x.dir), slow: m.slow?.dir, parity: m.parity.file };
  } catch { throw new ImproveError(`manifest is missing or malformed: ${file}`); }
  const text = (v) => typeof v === 'string' && v !== '';
  const all = (v, keep) => Array.isArray(v) && v.every(keep);
  if (![paths.base, paths.guard, ...paths.extra, ...paths.pages, paths.parity].every(text) || !paths.pages.length) throw new ImproveError('manifest: bad paths');
  const need = paths.slow ? [...STEPS, 'slow'] : STEPS;
  if (!Array.isArray(m.steps) || need.some((s) => !m.steps.includes(s))) throw new ImproveError(`manifest: steps must include ${need.join(', ')}`);
  if (!all(m.targets, (t) => text(t?.set) && text(t.id))) throw new ImproveError('manifest: targets must be {set, id}');
  for (const key of ['approved_removals', 'approved_skips']) if (!byName(m[key])) throw new ImproveError(`manifest: ${key} must be {file, test: [names], count?}`);
  const gone = (c) => c.removed === true && c.sha256 === undefined && basename(c.path) === 'package.json';
  const kept = (c) => c.removed === undefined && /^[0-9a-f]{64}$/.test(c.sha256) && [undefined, true, false].includes(c.executable);
  if (!all(m.approved_test_changes, (c) => text(c?.path) && (kept(c) || gone(c)))) throw new ImproveError('manifest: approved_test_changes must be {path, sha256, executable?}, or {path, removed: true} for a package.json');
  if (!Number.isInteger(m.max_unsure_increase) || m.max_unsure_increase < 0) throw new ImproveError('manifest: bad max_unsure_increase');
  return { m, paths, hash: sha256(data) };
}

// approvals by name: an array of {file, test: [names], count?}
function byName(list) {
  const name = (v) => typeof v === 'string' && v !== '';
  return Array.isArray(list) && list.every((r) => name(r?.file) && Array.isArray(r.test) && r.test.length > 0 && r.test.every(name)
    && (r.count === undefined || (Number.isInteger(r.count) && r.count > 0)));
}
const allowance = (list) => list.reduce((n, r) => {
  const id = JSON.stringify([r.file, r.test]);
  return n.set(id, (n.get(id) ?? 0) + (r.count ?? 1));
}, new Map());

const changed = (m, paths) => Object.keys(PINS).filter((name) => !isDeepStrictEqual(pin(name, paths), m[name]));

// ---- conditions ------------------------------------------------------------

const line = (name, ok, reason, more = {}) => ({ name, ok, reason, ...more });

function gateCondition(m, record) {
  const lacking = m.steps.filter((n) => record.steps.find((s) => s.name === n)?.ok !== true);
  const ok = record.verdict === 'fail' ? false : record.verdict === 'pass' && !lacking.length ? true : null;
  return line('gate', ok, ok ? 'every required step passed' : `gate verdict ${record.verdict}; not ok: ${lacking.join(', ') || 'none'}`);
}

// Every base pass must be a candidate pass, by entry file and full name; repeated names are counted,
// and an approved removal covers one of them unless its count says more.
function testsCondition(m, suite) {
  const t = suite?.detail?.tests;
  if (!t || t.base.result !== 'exit 0') return line('tests', null, `no clean base test list (${t?.base.result ?? 'suite gave none'})`);
  const count = (tests, ...states) => tests.filter((x) => states.includes(x.state)).reduce((n, x) => {
    const id = JSON.stringify([x.file, x.test]);
    return n.set(id, (n.get(id) ?? 0) + 1);
  }, new Map());
  const was = count(t.base.tests, 'pass');
  const [now, failed, skipped] = [['pass'], ['fail'], ['skip', 'todo']].map((states) => count(t.candidate.tests, ...states));
  if (!was.size) return line('tests', null, 'no passing test on the base');
  const approved = allowance(m.approved_removals);
  // of what no longer passes: ran and failed, skipped or todo, or not there at all. An approved removal
  // covers the absent ones first.
  const rows = [...was].map(([id, n]) => {
    const gone = Math.max(0, n - (now.get(id) ?? 0));
    const fail = Math.min(gone, failed.get(id) ?? 0), skip = Math.min(gone - fail, skipped.get(id) ?? 0);
    const removed = Math.min(gone, approved.get(id) ?? 0);
    let cover = removed;
    const [absent, skipLeft, failLeft] = [gone - fail - skip, skip, fail].map((k) => {
      const used = Math.min(k, cover);
      cover -= used;
      return k - used;
    });
    return { id, n, gone, removed, absent, skipLeft, failLeft };
  });
  const sum = (key) => rows.reduce((total, r) => total + r[key], 0);
  const missing = rows.filter((r) => r.gone > r.removed).map(({ id }) => {
    const [file, test] = JSON.parse(id);
    return { file, test };
  });
  // what did not pass on a base that exits 0 was skipped or is a todo: nothing is compared for it
  const unrun = t.base.tests.filter((x) => x.state !== 'pass');
  const left = allowance(m.approved_skips);
  const open = unrun.filter((x) => {
    const id = JSON.stringify([x.file, x.test]), spare = left.get(id) ?? 0;
    left.set(id, spare - 1);
    return spare <= 0;
  });
  const names = open.slice(0, 3).map((x) => `${x.file} > ${x.test.join(' > ')}`).join(', ') + (open.length > 3 ? ', ...' : '');
  const skips = [unrun.length - open.length && `; ${unrun.length - open.length} skipped or todo on the base with approval`,
    open.length && `; ${open.length} skipped or todo on the base without approval: ${names}`,
    t.unattributed && '; this Node gave no entry file for a result declared outside the test files, so it cannot be attributed (Node 24.20 or later)'].filter(Boolean).join('');
  const reason = `${sum('n')} base tests passed: ${sum('n') - sum('gone')} still pass on the candidate, ${sum('removed')} removed with approval; without approval: ${sum('failLeft')} ran and failed, ${sum('skipLeft')} skipped or todo, ${sum('absent')} absent${skips}`;
  return line('tests', missing.length ? false : open.length || t.unattributed ? null : true, reason, { missing });
}

// A kept name proves nothing about what the test still asserts, so every file the base's suite starts
// from, and everything under test/, must be identical. So must every package.json, on either side:
// it can repoint what an unchanged test imports.
function testFilesCondition(m, base, cand, entries) {
  if (!entries) return line('test-files', null, 'the gate gave no list of base entry files');
  const covered = [...new Set([...base.keys(), ...cand.keys()])]
    .filter((path) => basename(path) === 'package.json' || (base.has(path) && (inTestDir(path) || entries.includes(path)))).sort();
  const uncovered = entries.filter((path) => !base.has(path));
  const approved = (path, id) => m.approved_test_changes.some((c) => c.path === path && (c.removed ? id === undefined : `${c.sha256}${c.executable ? '+x' : ''}` === id));
  const changes = covered.filter((path) => cand.get(path) !== base.get(path) && !approved(path, cand.get(path)))
    .map((path) => ({ path, base: base.get(path) ?? null, candidate: cand.get(path) ?? null }));
  const reason = [changes.length && `${changes.length} base test file(s) changed or missing without approval`, uncovered.length && `not covered: ${uncovered.join(', ')}`].filter(Boolean).join('; ');
  return line('test-files', reason ? null : true, reason || 'base entry files and test/ are unchanged or approved', { changes, uncovered });
}

// The verdict is about the tree as it was before the run; delivery can compare with that digest.
function candidateCondition(was, now, state) {
  const changed = [...new Set([...was.keys(), ...now.keys()])].filter((p) => was.get(p) !== now.get(p)).sort();
  const reason = [changed.length && `${changed.length} path(s) changed during the run`, state].filter(Boolean).join('; ');
  return line('candidate', !reason, reason ? `${reason} (detected after the run)` : 'tree is the same before and after the run, and it is a checkout root with ordinary index entries and every test file tracked', { changed });
}

function targetsCondition(m, guard) {
  if (!m.targets.length) return line('targets', null, 'no improvement target');
  const sets = new Map((guard?.detail ?? []).map((d) => [resolve(d.sha256 ? d.file : join(m.guard.dir, `${d.file}.json`)), d.fixed ?? []]));
  const unmet = m.targets.filter((t) => !sets.get(resolve(t.set))?.includes(t.id));
  return line('targets', !unmet.length, unmet.length ? 'a target did not go from fail on base to pass on candidate' : `${m.targets.length} target(s) improved`, { unmet });
}

function parityCondition(m, parity) {
  const { base, candidate } = parity?.detail ?? {};
  if (typeof base?.match !== 'number') return line('parity', null, 'no parity counts');
  // by case id: equal totals can hide one case fixed and another broken
  const { new_V, new_H, new_unsure } = parity.detail;
  const worse = new_V.length || new_H.length;
  const ok = worse ? false : new_unsure.length > m.max_unsure_increase ? null : true;
  const reason = worse ? `newly wrong: V [${new_V.join(', ')}] H [${new_H.join(', ')}]` : `${new_unsure.length} newly unsure, allowed ${m.max_unsure_increase}`;
  return line('parity', ok, reason, { base, candidate, new_V, new_H, new_unsure });
}

// ---- command ---------------------------------------------------------------

function parse(argv) {
  const writing = argv.includes('--write-manifest');
  const known = writing ? ['write-manifest', 'base', 'guard', 'extra', 'pages', 'slow', 'parity', 'approved-skips'] : ['manifest', 'candidate', 'out'];
  const o = { extra: [], pages: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i].slice(2);
    if (!argv[i].startsWith('--') || !known.includes(k) || argv[i + 1] === undefined) throw new ImproveError(`unexpected argument ${argv[i]}`);
    if (Array.isArray(o[k])) o[k].push(resolve(argv[i + 1]));
    else if (o[k]) throw new ImproveError(`--${k} given twice`);
    else o[k] = resolve(argv[i + 1]);
  }
  const needed = writing ? ['base', 'guard', 'parity'] : known;
  if (needed.some((k) => !o[k]) || (writing && !o.pages.length)) throw new ImproveError(`required: ${needed.map((k) => `--${k}`).join(' ')}${writing ? ' --pages' : ''}`);
  return o;
}

function freeze(o) {
  // written inside a pinned input, the manifest would change what it pins
  const target = real(o['write-manifest']);
  const holds = [o.base, o.guard, ...o.extra, ...o.pages, o.slow].filter(Boolean).find((d) => target.startsWith(`${real(d)}${sep}`));
  if (holds) throw new ImproveError(`--write-manifest lies inside a pinned input: ${holds}`);
  let skips = [];
  if (o['approved-skips']) {
    try { skips = JSON.parse(readFileSync(o['approved-skips'])); } catch { skips = null; }
    if (!byName(skips)) throw new ImproveError('--approved-skips must hold an array of {file, test: [names], count?}');
  }
  const m = {
    ...Object.fromEntries(Object.keys(PINS).map((name) => [name, pin(name, o)])),
    steps: o.slow ? [...STEPS, 'slow'] : STEPS,
    targets: [], approved_removals: [], approved_skips: skips, approved_test_changes: [], max_unsure_increase: 0,
  };
  const data = `${JSON.stringify(m, null, 2)}\n`;
  try { writeOut(o['write-manifest'], data); } catch (e) { throw new ImproveError(`--write-manifest must name a new file (${e.code})`); }
  console.log(JSON.stringify({ verdict: 'manifest written', manifest: o['write-manifest'], sha256: sha256(data) }));
  return 0;
}

function check({ manifest, candidate, out }) {
  const { m, paths, hash } = loadManifest(manifest);
  if (!statSync(candidate, { throwIfNoEntry: false })?.isDirectory()) throw new ImproveError(`candidate is not a directory: ${candidate}`);
  const inside = (path) => `${realpathSync(path)}${sep}`.startsWith(`${realpathSync(candidate)}${sep}`);
  const tool = Object.fromEntries(['release-check.mjs', 'gate.mjs'].map((f) => [f, hashOf(join(HERE, f))]));
  if (inside(manifest) || inside(HERE)) throw new ImproveError('the manifest and this tool must be outside the candidate');
  const gateOut = `${out}.gate.json`;
  for (const f of [out, gateOut]) if (lstatSync(f, { throwIfNoEntry: false })) throw new ImproveError(`--out must name a new file: ${f}`);
  const before = changed(m, paths);
  if (before.length) throw new ImproveError(`does not match the manifest: ${before.join(', ')}`);
  try { refuseCandidate(candidate); } catch (e) { throw new ImproveError(`candidate: ${e.message}`); }
  const was = tree(candidate), baseTree = tree(paths.base);

  // no --allow, --skip-suite or --guard-hash, and every pinned set
  const args = ['--base', paths.base, '--candidate', candidate, ...paths.pages.flatMap((d) => ['--pages', d]),
    '--guard', paths.guard, ...paths.extra.flatMap((d) => ['--guard-extra', d]), '--parity', paths.parity,
    ...(paths.slow ? ['--slow', paths.slow] : []), '--test-names', '--out', gateOut];
  const p = spawnSync(process.execPath, [join(HERE, 'gate.mjs'), ...args], { env: childEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (p.status === 2) throw new ImproveError(`gate refused: ${JSON.parse(p.stdout).error}`);
  const bytes = readFileSync(gateOut);
  const record = JSON.parse(bytes);
  // the gate writes its record and then ends 0 for pass, else 1; anything else is not its own record
  if ((p.status === 0) !== (record.verdict === 'pass')) throw new Error(`gate ended ${p.status ?? p.signal} but its record says ${record.verdict}`);
  const step = (name) => record.steps.find((s) => s.name === name);
  // candidate code has run by now
  let after, now, state = null;
  try { refuseCandidate(candidate); } catch (e) { state = e.message; }
  try { after = changed(m, paths); } catch (e) { after = [e.message]; }
  try { if (hashOf(manifest) !== hash) after.push('manifest'); } catch { after.push('manifest'); }
  try { now = tree(candidate); } catch (e) { now = new Map([[e.message, 'unreadable']]); }
  const conditions = [
    line('inputs', !after.length, after.length ? `changed during the run: ${after.join(', ')} (detected after the run, not before it started)` : 'matched the manifest before and after the run'),
    gateCondition(m, record),
    testsCondition(m, step('suite')),
    testFilesCondition(m, baseTree, was, step('suite')?.detail?.tests?.base.files),
    candidateCondition(was, now, state),
    targetsCondition(m, step('guard')),
    parityCondition(m, step('parity')),
  ];
  const verdict = verdictOf(conditions);
  const decided_by = verdict === 'pass' ? [] : conditions.filter((c) => c.ok === (verdict === 'fail' ? false : null)).map((c) => c.name);
  const data = `${JSON.stringify({ command: 'release-check', verdict, decided_by, limits: LIMITS, tool, node: process.version, environment: keptNames(), at: new Date().toISOString(), manifest: { file: manifest, sha256: hash }, candidate: { dir: candidate, sha256: digest([...was]), files: was.size }, gate: { file: gateOut, sha256: sha256(bytes), verdict: record.verdict }, conditions }, null, 2)}\n`;
  writeOut(out, data);
  for (const c of conditions) console.log(`${c.name}: ${c.ok === true ? 'ok' : c.ok === false ? 'FAIL' : 'incomplete'} - ${c.reason}`);
  console.log(JSON.stringify({ verdict, record: out, sha256: sha256(data) }));
  return verdict === 'pass' ? 0 : 1;
}

try {
  const o = parse(process.argv.slice(2));
  process.exitCode = o['write-manifest'] ? freeze(o) : check(o);
} catch (e) {
  const refused = e instanceof ImproveError;
  console.log(JSON.stringify({ verdict: refused ? 'refused' : 'fail', error: e.message }));
  process.exitCode = refused ? 2 : 1;
}
