// Beacon · static-audit recall round 1 (2026-11-15): generic accname / list-structure rules.
// Black-box via CLI like static-audit-detectors.test.mjs. Synthetic markup only (example.com).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const SCANNER = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'core/scripts/static-audit.mjs');

function audit(body) {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-recall-'));
  try {
    const fixture = join(dir, 'page.html');
    const out = join(dir, 'audit-results.json');
    writeFileSync(fixture, `<!DOCTYPE html><html lang="en"><head><title>t</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main>
${body}
</main></body></html>`);
    execFileSync('node', [SCANNER, '--scope', 'recall-test', '--output', out, fixture], { stdio: ['ignore', 'pipe', 'pipe'], cwd: dir });
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const keys = (body, key) => audit(body).findings.filter((f) => f.key === key);
const n = (body, key) => keys(body, key).length;

test('orphan items: CSS exclusions count once, even with a button or link role', () => {
  const result = audit('<style>.off{display:none}</style>' +
    '<div class="off"><li>One</li><li role=button>Two</li><li role=link>Three</li></div>' +
    '<ul><li class="off">Listed</li></ul><div><li>Visible</li></div>');
  assert.equal(result.summary.skipped_hidden_by_css, 3);
  assert.equal(result.findings.filter((f) => f.key === 'list-item-orphan').length, 1);
});

test('image names survive unquoted alt values without naming hidden images', () => {
  assert.equal(n('<a href="#"><img alt=Shop></a>', 'link-name-missing'), 0);
  assert.equal(n('<button><img alt=Go></button>', 'button-name-missing'), 0);
  assert.equal(n('<button><img hidden alt=Go></button>', 'button-name-missing'), 1);
  assert.equal(n('<a href="#"><img data-alt=Shop></a>', 'link-name-missing'), 1);
});

test('link-name: link wrapping only an alt-less img has no name', () => {
  assert.equal(n('<a href="https://example.com/a"><img src="a.png"><span></span></a>', 'link-name-missing'), 1);
  assert.equal(n('<a href="https://example.com/a"><img src="a.png" alt="Shop"></a>', 'link-name-missing'), 0);
  assert.equal(n('<a href="https://example.com/a"><img src="a.png" title="Shop"></a>', 'link-name-missing'), 0);
  assert.equal(n('<a href="https://example.com/a"><img src="a.png">Shop</a>', 'link-name-missing'), 0);
});

test('accname: text and labels under aria-hidden / hidden contribute no name', () => {
  assert.equal(n('<a href="https://example.com/a"><div aria-hidden="true">image</div></a>', 'link-name-missing'), 1);
  assert.equal(n('<a href="https://example.com/a"><span hidden>Home</span></a>', 'link-name-missing'), 1);
  assert.equal(n('<a href="https://example.com/a"><span aria-hidden="true" aria-label="x">i</span></a>', 'link-name-missing'), 1);
  assert.equal(n('<a href="https://example.com/a"><span aria-hidden="true">i</span> Home</a>', 'link-name-missing'), 0);
  assert.equal(n('<button><span hidden="">Navigation</span></button>', 'button-name-missing'), 1);
  assert.equal(n('<button><span class="icon"></span><span hidden="">Navigation</span> Menu</button>', 'button-name-missing'), 0);
});

test('accname: empty aria-label falls through to content', () => {
  assert.equal(n('<button aria-label=""></button>', 'button-name-missing'), 1);
  assert.equal(n('<button aria-label="">Go</button>', 'button-name-missing'), 0);
  assert.equal(n('<button aria-label="" title="Go"></button>', 'button-name-missing'), 0);
  assert.equal(n('<a href="https://example.com/a" aria-label=""></a>', 'link-name-missing'), 1);
  assert.equal(n('<a href="https://example.com/a" aria-label="">Docs</a>', 'link-name-missing'), 0);
});

test('accname: role=button / role=link elements are checked like native ones', () => {
  const svg = '<svg aria-hidden="true" width="1" height="1"></svg>';
  assert.equal(n(`<div role="button" tabindex="0">${svg}<div id="x"></div></div>`, 'button-name-missing'), 1);
  assert.equal(n(`<div role="button" tabindex="0">${svg}Menu</div>`, 'button-name-missing'), 0);
  assert.equal(n(`<div role="button" aria-label="Menu">${svg}</div>`, 'button-name-missing'), 0);
  assert.equal(n(`<span id="lbl">Menu</span><div role="button" aria-labelledby="lbl">${svg}</div>`, 'button-name-missing'), 0);
  assert.equal(n(`<div role="button" aria-labelledby="lbl">${svg}</div>`, 'button-name-missing'), 1, 'a dangling reference names nothing');
  assert.equal(n('<span role="link" tabindex="0"><i></i></span>', 'link-name-missing'), 1);
  assert.equal(n('<span role="link" tabindex="0">Docs</span>', 'link-name-missing'), 0);
  assert.equal(n('<div role="button" aria-hidden="true"></div>', 'button-name-missing'), 0);
});

test('link-name: empty link beside a named duplicate is still unnamed; a hidden panel is not scanned', () => {
  assert.equal(n('<p><a href="https://example.com/a"></a><a href="https://example.com/a">More</a></p>', 'link-name-missing'), 1);
  assert.equal(n('<div aria-hidden="true" hidden="true"><a href="https://example.com/a"></a></div>', 'link-name-missing'), 0);
});

test('list-structure: li without a ul/ol/menu parent', () => {
  assert.equal(n('<section><h2>Eco</h2><li>One</li><li>Two</li></section>', 'list-item-orphan'), 2);
  assert.equal(n('<ul><li>One</li><li>Two</li></ul>', 'list-item-orphan'), 0);
  assert.equal(n('<menu><li>One</li></menu>', 'list-item-orphan'), 0);
  assert.equal(n('<ul><li>One<li>Two</ul>', 'list-item-orphan'), 0); // implied end tags
  assert.equal(n('<div role="list"><li>One</li></div>', 'list-item-orphan'), 0);
  assert.equal(n('<x-list><li>One</li></x-list>', 'list-item-orphan'), 0); // custom element: unknown semantics
  assert.equal(n('<template><li>One</li></template>', 'list-item-orphan'), 0);
});

test('list-structure: any direct child that is not li/script/template, and li with a presentation role', () => {
  assert.equal(n('<ul><li>A</li><li>B</li><div><h2>H</h2></div><ul><li>C</li></ul></ul>', 'list-non-li-child'), 1);
  assert.equal(n('<ul><li>A</li><script>var a = 1;</script><template></template></ul>', 'list-non-li-child'), 0);
  assert.equal(n('<ul aria-labelledby="c"><li role="none" id="c">Company</li><li>About</li></ul>', 'list-non-li-child'), 1);
  assert.equal(n('<ul><li role="presentation">A</li></ul>', 'list-non-li-child'), 1);
  assert.equal(n('<ul><li role="listitem">A</li></ul>', 'list-non-li-child'), 0);
  assert.equal(n('<ul role="menubar"><li role="presentation">A</li></ul>', 'list-non-li-child'), 0);
  assert.equal(n('<ul><li><ul><li>A</li></ul></li></ul>', 'list-non-li-child'), 0);
});

test('image-alt: alt that is just the file name', () => {
  assert.equal(n('<img src="https://example.com/a/logo-white@2x.png?v=3" alt="logo-white@2x.png">', 'image-alt-missing'), 1);
  assert.equal(n('<img src="/img/Hero%20Shot.jpg" alt="hero shot.jpg">', 'image-alt-missing'), 1);
  assert.equal(n('<img src="https://example.com/logo.png" alt="Example company logo">', 'image-alt-missing'), 0);
  assert.equal(n('<img src="https://example.com/logo.png" alt="">', 'image-alt-missing'), 0);
  assert.equal(n('<img src="https://example.com/a.png" alt="b.png">', 'image-alt-missing'), 0);
});

test('heading-order: role=heading + aria-level already participates (regression pin)', () => {
  assert.equal(n('<h2>A</h2><x-h role="heading" aria-level="4">B</x-h>', 'heading-level-skipped'), 1);
});

test('input-label: placeholder-only text controls warn; search, labelled and hidden ones do not', () => {
  const weak = (body) => n(body, 'input-label-weak');
  assert.equal(weak('<input type="text" placeholder="Your name">'), 1);
  assert.equal(weak('<input placeholder="Email">'), 1);
  assert.equal(weak('<textarea placeholder="Message"></textarea>'), 1);
  assert.equal(weak('<input type="text" aria-label="" placeholder="Your name">'), 1);
  assert.equal(weak('<input type="search" placeholder="Search example.com">'), 0);
  assert.equal(weak('<input type="text" aria-label="Name" placeholder="Your name">'), 0);
  assert.equal(weak('<label for="n">Name</label><input id="n" placeholder="Your name">'), 0);
  assert.equal(weak('<label>Name <input placeholder="Your name"></label>'), 0);
  assert.equal(weak('<textarea id="m" placeholder="Message"></textarea><label for="m">Message</label>'), 0);
  assert.equal(weak('<input type="hidden" placeholder="x">'), 0);
  const [f] = keys('<input type="text" placeholder="Your name">', 'input-label-weak');
  assert.equal(f.severity, 'warning');
  assert.match(f.description, /disappears/i);
  assert.match(f.description, /contrast/i);
  assert.match(f.description, /announce/i);
});

test('list-structure: an implied </li> follows the HTML parser (inline/block wrappers do not block it)', () => {
  assert.equal(n('<ul><li><span>a<li>b</ul>', 'list-item-orphan'), 0);
  assert.equal(n('<ul><li><a href="https://example.com/a">a<li>b</ul>', 'list-item-orphan'), 0);
  assert.equal(n('<ul><li><div>a<li>b</ul>', 'list-item-orphan'), 0);
  assert.equal(n('<ul><li>a<ul><li>b</ul><li>c</ul>', 'list-item-orphan'), 0); // nested list is a boundary
  assert.equal(n('<div><li>a</li></div>', 'list-item-orphan'), 1);
});

test('image-alt: a file-name alt is one failure, not also a review finding or a pass', () => {
  const img = (alt) => `<img src="https://example.com/a/logo@2x.png" alt="${alt}">`;
  const fname = audit(img('logo@2x.png'));
  assert.equal(fname.findings.filter((f) => f.key === 'image-alt-missing').length, 1);
  assert.equal(fname.findings.filter((f) => f.key === 'quality-alt-filename').length, 0);
  const sr = (a) => a.summary.categories.find((c) => c.id === 'screenreader');
  const base = sr(audit('<p>x</p>')).pass;
  assert.equal(sr(fname).pass, base, 'a file-name alt must not add an alt pass');
  assert.equal(sr(audit(img('Company logo'))).pass, base + 1);
  // a looser file-name-looking alt that is not this image's own name keeps the review finding
  assert.equal(audit(img('team-photo.jpg')).findings.filter((f) => f.key === 'quality-alt-filename').length, 1);
});

test('accname: role=button/link on a custom element is not judged', () => {
  assert.equal(n('<x-btn role="button"><i></i></x-btn>', 'button-name-missing'), 0);
  assert.equal(n('<x-link role="link"></x-link>', 'link-name-missing'), 0);
});

test('orphan li has its own key and the rendered report shows its own explanation', () => {
  const a = audit('<section><li>One</li></section><ul><li>A</li><div>x</div></ul>');
  assert.equal(a.findings.filter((f) => f.key === 'list-item-orphan').length, 1);
  assert.equal(a.findings.filter((f) => f.key === 'list-non-li-child').length, 1);
  const dir = mkdtempSync(join(tmpdir(), 'beacon-recall-rep-'));
  try {
    const auditFile = join(dir, 'a.json'), report = join(dir, 'r.html');
    writeFileSync(auditFile, JSON.stringify(a));
    execFileSync('node', [resolve(dirname(SCANNER), 'generate-report.mjs'), auditFile, '--output', report], { stdio: 'pipe' });
    const html = readFileSync(report, 'utf8');
    assert.match(html, /List item is not inside a list/);
    assert.doesNotMatch(html, /not exposed as a list item|不會被輔助科技識別/);
    assert.match(html, /List item 不在 list 內/); // zh copy comes from the FINDING_I18N entry, not the finding's own English text
    assert.match(html, /List contains a non-list-item child/); // the other finding keeps its own text
    assert.match(html, /Wrap the &lt;li&gt; elements/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hidden detection: backface-visibility is not visibility, so its subtree still names the control', () => {
  const face = '<div style="position:absolute;backface-visibility:hidden;-webkit-backface-visibility:hidden"><p>Security and compliance</p></div>';
  assert.equal(n(`<div role="button" tabindex="0">${face}</div>`, 'button-name-missing'), 0);
  assert.equal(n(`<a href="https://example.com/a">${face}</a>`, 'link-name-missing'), 0);
  // the real property still hides: name text under visibility:hidden is not a name
  assert.equal(n('<div role="button" tabindex="0"><span style="visibility:hidden">Menu</span></div>', 'button-name-missing'), 1);
  assert.equal(n('<div role="button" tabindex="0"><span style="x-display: none">Menu</span></div>', 'button-name-missing'), 0);
});

test('list-structure: close tags follow the HTML parser, including stray ones (Chromium DOM probes)', () => {
  // A mangled start tag swallows the `<a href>` opener, so the later `</div>` is not stray to the
  // parser: it closes the open <ul>, and the second <li> lands under <section>, a real orphan.
  const mangled = '<section><div><ul><li data-x=" a " b="" "c":=\n<a href="https://example.com/a">\n<div>t</div></div></a></li>\n<li>two</li></ul></div></section>';
  assert.equal(n(mangled, 'list-item-orphan'), 1);
  // </div> closes the list (div is in scope): the paragraph is a sibling, not a list child.
  assert.equal(n('<div><ul><li>a</li></div><p>x</p>', 'list-non-li-child'), 0);
  assert.equal(n('<section><div><ul><li>a</div><li>b</section>', 'list-item-orphan'), 1);
  assert.equal(n('<section><div><ul><li>x<ul><li>a</div><li>b</section>', 'list-item-orphan'), 1);
  assert.equal(n('<section><div><ul><li>a</ul></div><li>b</section>', 'list-item-orphan'), 1);
});

test('hidden: content-visibility:hidden does not remove content from the accessibility tree', () => {
  // Chromium still exposes the subtree, so text under it names a control and an empty control inside is judged.
  assert.equal(n('<button><span style="content-visibility: hidden">Go</span></button>', 'button-name-missing'), 0);
  assert.equal(n('<div style="content-visibility: hidden"><button></button></div>', 'button-name-missing'), 1);
});

test('structural pass: start tags follow the HTML tokenizer (quotes and = inside an attribute name)', () => {
  const ul = (li) => `<section><ul>${li}<li>Two</li></ul></section>`;
  // `y"z` and `"=""` are attribute names to the HTML tokenizer; a quote regex would open a value
  // and swallow the following <a>, then the </li> sequence desyncs the stack.
  assert.equal(n(ul('<li data-a="x" y"z><a href="https://example.com/a">One</a></li>'), 'list-item-orphan'), 0);
  assert.equal(n(ul('<li class="a" "=""><a href="https://example.com/a">One</a></li>'), 'list-item-orphan'), 0);
  assert.equal(n(ul('<li =x data-b=\'1\' c=d"e><a href="https://example.com/a">One</a></li>'), 'list-item-orphan'), 0);
  // `>` inside a quoted value does not end the tag; a self-closing slash on a non-void HTML tag is ignored.
  assert.equal(n(ul('<li title="a > b"><a href="https://example.com/a">One</a></li>'), 'list-item-orphan'), 0);
  assert.equal(n('<section><ul/><li>One</li></section>', 'list-item-orphan'), 0, '<ul/> is an open ul');
  assert.equal(n('<section><div><li>One</li></div></section>', 'list-item-orphan'), 1, 'a real orphan still flags');
});

test('structural pass: <li> implied end stops at special elements other than div and p', () => {
  assert.equal(n('<ul><li>a<nav><li>b</li></nav></li></ul>', 'list-item-orphan'), 1);
  assert.equal(n('<ul><li>a<section><li>b</li></section></li></ul>', 'list-item-orphan'), 1);
  assert.equal(n('<ul><li>a<div><li>b</li></div></li></ul>', 'list-item-orphan'), 0);
  assert.equal(n('<ul><li>a<p><li>b</li></ul>', 'list-item-orphan'), 0);
  assert.equal(n('<ul><li>a<span><li>b</li></span></li></ul>', 'list-item-orphan'), 0);
});

// Oracle: each fixture's expected count was confirmed in Chromium (JS off): li elements whose parent is not ul/ol/menu.
test('structural pass: table and template end tags pop to their element (spec scope), never stop at li/p/div', () => {
  const o = (body) => n(`<main>${body}</main>`, 'list-item-orphan');
  assert.equal(o('<template><p>x</template><div><li>z</li></div>'), 1);
  assert.equal(o('<template><li>a</template><div><li>z</li></div>'), 1);
  assert.equal(o('<table><tr><td><ul><li>a</td></tr></table><li>c'), 1);
  assert.equal(o('<table><tr><td><ul><li>a</td><td><ul><li>b</td></tr></table><li>c'), 1);
  assert.equal(o('<table><tbody><tr><th><p>a</th></tr></tbody><tfoot><tr><td><div>b</td></tr></tfoot></table><li>c'), 1);
  assert.equal(o('<table><caption><div>x</caption><tr><td>y</td></tr></table><li>c'), 1);
  assert.equal(o('<ul><li>a<template><li>b</template><li>c</li></ul>'), 0);
});

test('structural pass: raw-text elements and SVG CDATA hide their contents from the tokenizer', () => {
  const o = (body) => n(`<main>${body}</main>`, 'list-item-orphan');
  assert.equal(o('<textarea><li>x</li></textarea>'), 0);
  assert.equal(o('<div><xmp><li>x</xmp></div>'), 0);
  assert.equal(o('<iframe><li>x</iframe>'), 0);
  assert.equal(o('<noembed><li>x</noembed><noframes><li>y</noframes>'), 0);
  assert.equal(o('<svg><![CDATA[<li>x</li>]]></svg>'), 0);
  assert.equal(o('<textarea><li>x</li></textarea><div><li>z</li></div>'), 1, 'markup after the raw-text element is still read');
});

test('structural pass: <!--> , <!---> and --!> end a comment as the HTML tokenizer says', () => {
  const o = (body) => n(`<main>${body}</main>`, 'list-item-orphan');
  assert.equal(o('<!--><li>a</li>'), 1);
  assert.equal(o('<!---><li>a</li>'), 1);
  assert.equal(o('<!-- x --!><li>a</li>'), 1);
  assert.equal(o('<!-- x --><li>a</li>'), 1);
});

test('structural pass: <textarea> inside svg foreignObject is raw text (Chromium: 0 orphans, 1 with a real one after)', () => {
  const o = (body) => n(`<main>${body}</main>`, 'list-item-orphan');
  assert.equal(o('<svg><foreignObject><textarea><li>x</li></textarea></foreignObject></svg>'), 0);
  assert.equal(o('<svg><foreignObject><textarea><li>x</li></textarea></foreignObject></svg><div><li>z</li></div>'), 1);
});
