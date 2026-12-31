import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES, minus, readScan, markers, drift, unreliable } from '../tools/differential/lib.mjs';

const [B, L] = RULES;
const ok = { status: 0, signal: null };
const report = (findings, over = {}) => JSON.stringify({ metadata: { audit_methods: ['Static scan of 1 UI-like file(s)'] }, summary: { total_findings: findings.length }, findings, ...over });
const scan = (findings, proc = ok, lines = 10) => readScan(proc, report(findings), lines);
const f = (key, line, extra = {}) => ({ key, check: 'fail', action: 'direct-fix', location: `page.html:${line}`, ...extra });
const review = (key, line, extra = {}) => f(key, line, { check: 'review', action: 'human-verify', ...extra });

test('a scanner run that failed is never scored', () => {
  assert.equal(scan([], { status: 7, signal: null }).why, 'exit');
  assert.equal(scan([], { status: null, signal: 'SIGTERM' }).why, 'exit');
  assert.equal(scan([], { status: 0, error: new Error('x') }).why, 'exit');
  assert.equal(readScan(ok, '{"findings":[', 10).why, 'json');
  assert.equal(readScan(ok, '{}', 10).why, 'shape');
  assert.equal(readScan(ok, 'null', 10).why, 'shape');
  assert.equal(scan([f(B, 'NaN')]).why, 'location');
  assert.equal(scan([f(B, 11)]).why, 'location');
  assert.equal(scan([f(B, 0)]).why, 'location');
  assert.equal(scan([f(B, 2, { more_count: -1 })]).why, 'shape');
});

test('a report about another file, an incomplete report or an invalid verdict is never scored or set aside', () => {
  assert.equal(scan([f(B, 2, { location: 'other.html:2' })]).why, 'location');
  assert.equal(scan([f(B, 2, { location: 'page.html:2:3' })]).why, 'location');
  assert.equal(readScan(ok, report([f(B, 2)], { summary: { total_findings: 2 } }), 10).why, 'count');
  assert.equal(readScan(ok, report([], { metadata: { audit_methods: ['Static scan of 0 UI-like file(s)'] } }), 10).why, 'files');
  assert.equal(scan([f(B, 2, { check: 'maybe' })]).why, 'verdict');
  assert.equal(scan([f(B, 2, { action: 'human-verify' })]).why, 'verdict');
  assert.equal(scan([f(B, 99, { more_count: 3 })]).why, 'location');
  assert.equal(scan([review(L, 99)]).why, 'location');
  for (const key of [B, L]) {
    assert.equal(scan([{ key, location: 'page.html:2' }]).why, 'verdict', 'no check and no action');
    assert.equal(scan([f(key, 2, { check: ['fail'] })]).why, 'verdict');
    assert.equal(scan([{ key, check: 'maybe', location: 'page.html:2' }]).why, 'verdict');
    assert.equal(scan([f(key, 2, { location: ['page.html:2'] })]).why, 'location');
    assert.equal(scan([f(key, 2, { more_count: null })]).why, 'shape');
    assert.equal(scan([f(key, 2, { more_count: 2 ** 60 })]).why, 'shape');
  }
  const two = { metadata: { audit_methods: ['Static scan of 1 UI-like file(s)', 'Static scan of 3 UI-like file(s)'] } };
  assert.equal(readScan(ok, report([], two), 10).why, 'files');
  assert.equal(readScan(ok, report([], { metadata: { audit_methods: [['Static scan of 1 UI-like file(s)']] } }), 10).why, 'files');
});

test('a good run gives per-rule line bags and keeps duplicates', () => {
  const r = scan([f(B, 2), f(B, 2), f(L, 3), { key: 'other', check: 'fail', location: 'nowhere' }]);
  assert.deepEqual(scan([]).ok, true);
  assert.deepEqual([r.ok, r.aside, r[B], r[L]], [true, false, [2, 2], [3]]);
});

test('grouped and review-level findings set the page aside instead of failing it', () => {
  assert.equal(scan([f(B, 2, { more_count: 3 })]).aside, true);
  assert.equal(scan([review(L, 2)]).aside, true);
});

test('markers reads attribute names only and rejects bad ones', () => {
  const node = (id, attributes, children = []) => ({ backendNodeId: id, attributes, children });
  const m = markers(node(1, [], [node(2, ['class', 'data-bdiff-n', 'data-bdiff-n', '0']), node(3, ['data-bdiff-n', '1'])]), 2);
  assert.deepEqual([...m], [[2, 0], [3, 1]]);
  assert.throws(() => markers(node(1, ['data-bdiff-n', '5']), 2));
  assert.throws(() => markers(node(1, ['data-bdiff-n', 'x']), 2));
  assert.throws(() => markers(node(1, [], [node(2, ['data-bdiff-n', '0']), node(3, ['data-bdiff-n', '0'])]), 2));
});

test('a miss that moves to another line or rule is one gone and one new', () => {
  const side = (b, l) => ({ [B]: b, [L]: l });
  const moved = drift(side([2, 3], []), side([3], []), side([2], []));
  assert.deepEqual([moved.missNew, moved.missGone, moved.base.miss, moved.head.miss], [1, 1, 1, 1]);
  const switched = drift(side([2], [4]), side([2], []), side([], [4]));
  assert.deepEqual([switched.missNew, switched.missGone], [1, 1]);
  const sameLine = drift(side([2, 2], []), side([2, 2], []), side([2], []));
  assert.deepEqual([sameLine.missNew, sameLine.missGone, sameLine.extraNew], [1, 0, 0]);
  assert.deepEqual(minus([2, 2, 3], [2]), [2, 3]);
});

test('one unreadable page in ten passes, two in ten fails, nothing scored fails', () => {
  assert.equal(unreliable({ pages: 10, scored: 9, unverified: 1 }), false);
  assert.equal(unreliable({ pages: 10, scored: 8, unverified: 2 }), true);
  assert.equal(unreliable({ pages: 10, scored: 0, unverified: 0 }), true);
});
