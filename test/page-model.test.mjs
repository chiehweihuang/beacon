// Beacon · the page model (core/scripts/page-model.mjs) as the static scanner uses it.
// One test per cause of misses and false alarms, each with a page that must be reported and a
// near twin that must not. Verdicts marked [ax] were probed in Chromium's accessibility tree.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

// Timings in this file are CPU time: the clock failed these tests on a busy machine.
const performance = { now: () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; } };

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), '../core/scripts');

// Scans every page in one run and returns, per page, how many findings carry `key`
// (and, when `check` is given, that check).
function counts(key, pages, ext = 'html', check) {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-page-'));
  try {
    pages.forEach((page, i) => writeFileSync(join(dir, `p${i}.${ext}`), page));
    execFileSync('node', [join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', '.'], { cwd: dir, stdio: 'pipe' });
    const { findings } = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    return pages.map((_, i) => findings.filter((f) => f.key === key && (!check || (f.check ?? 'fail') === check) && f.location.split(':')[0] === `p${i}.${ext}`).length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// rows: [expected count, markup]
function check(key, rows, { wrap = (s) => s, ext, as } = {}) {
  const actual = counts(key, rows.map(([, markup]) => wrap(markup)), ext, as);
  assert.deepEqual(rows.map(([, markup], i) => [actual[i], markup]), rows);
}
const body = (markup) => `<!doctype html><html lang="en"><head><title>Tea shop</title></head><body><main>${markup}</main></body></html>`;
const head = (markup) => `<!doctype html><html lang="en"><head>${markup}</head><body><p>Tea</p></body></html>`;
const inBody = { wrap: body };
const inHead = { wrap: head };

test('tokenizer: comments, scripts, textareas, templates and quoted values hold no elements', () => {
  check('html-lang-missing', [
    [1, '<!-- <html lang="de"> --><html><title>x</title>'],
    [1, '<html data-hint=\'try lang="de"\'><title>x</title>'],
    [0, '<html data-hint="a > b" lang="de"><title>x</title>'],
    [0, '<html class="page"><html lang="de"><title>x</title>'], // a repeated <html> adds attributes
  ]);
  check('document-title-missing', [
    [1, '<script type="text/plain"><title>Menu</title></script>'],
    [0, '<script type="text/plain"><title></title></script><title>Menu</title>'],
    [1, '<template><title>Menu</title></template>'],
    [1, '<meta name="memo" content="<title>Menu</title>">'],
    [0, '<title>Menu</title\n>'],
    [1, '<title></title><title>Menu</title>'], // document.title reads the first one
  ], inHead);
  check('image-alt-missing', [
    [1, '<img src="cup.png" data-memo=\'alt="Cup"\'>'],
    [0, '<img data-size="4 > 3" src="cup.png" alt="Cup">'],
    [0, '<template><img src="cup.png"></template>'],
    [0, '<textarea aria-label="Code"><img src="cup.png"></textarea>'],
    [1, '<template shadowrootmode="open"><img src="cup.png"></template>'], // rendered markup
  ], inBody);
});

test('attributes: exact names, spaces around =, first duplicate wins, any letter case', () => {
  check('image-alt-missing', [
    [1, '<img src="cup.png" data-alt="Cup">'],
    [0, '<IMG SRC="cup.png" ALT = "Cup">'],
  ], inBody);
  check('frame-title-missing', [
    [1, '<iframe src="map.html" data-title="Map"></iframe>'],
    [1, '<iframe src="map.html" title="" title="Map"></iframe>'],
    [0, '<iframe src="map.html" title="Map" title=""></iframe>'],
  ], inBody);
});

test('character references are decoded before a value is judged', () => {
  check('document-title-missing', [
    [1, '<title>&#x20;&NewLine;&nbsp;</title>'],
    [0, '<title>&#84;ea</title>'],
  ], inHead);
  check('input-label-missing', [
    [0, '<label for="caf&eacute;">Cup</label><input id="café">'],
    [1, '<label for="cup">Cup</label><input id="c&#85;p">'],
  ], inBody);
  check('html-lang-invalid', [
    [0, '<html lang="de&#45;AT"><title>x</title>'],
    [1, '<html lang="de&lowbar;AT"><title>x</title>'],
  ]);
});

test('language tags follow the BCP 47 grammar', () => {
  const page = (lang) => `<html lang="${lang}"><title>x</title>`;
  const good = ['de', 'zh-yue-HK', 'sr-Cyrl-RS', 'es-419', 'sl-rozaj-biske', 'de-1996', 'th-u-nu-thai-ca-buddhist', 'fr-x-shop', 'x-shop', 'i-klingon'];
  const bad = ['de-1', 'de-AT-CH', 'de-AT-Latn', 'de-t', 'de-x', 'de AT', 'de-1996-1996', 'de-u-nu-latn-u-ca-iso8601', 'de-abcdefghi', 'deutsch'];
  check('html-lang-invalid', [...good.map((l) => [0, page(l)]), ...bad.map((l) => [1, page(l)])]);
});

test('accessible names follow references, not the presence of an attribute [ax]', () => {
  const icon = '<svg aria-hidden="true"><path d="M0 0"/></svg>';
  check('button-name-missing', [
    [1, `<button aria-labelledby="gone">${icon}</button>`],
    [1, `<i id="t"></i><button aria-labelledby="t">${icon}</button>`],
    [0, `<b id="t">Pour</b><button aria-labelledby="gone t">${icon}</button>`],
    [0, `<b id="t" hidden>Pour</b><button aria-labelledby="t">${icon}</button>`], // hidden text may be referenced
    [1, `<b id="t"><i hidden>Pour</i></b><button aria-labelledby="t">${icon}</button>`],
    [1, `<b id="u">Pour</b><i id="t" aria-labelledby="u"></i><button aria-labelledby="t">${icon}</button>`], // no chaining
    [0, `<b id="u">Pour</b><button><i aria-labelledby="u"></i></button>`],
    [1, `<b id="t">Pour</b><button aria-describedby="t">${icon}</button>`],
    [0, '<button title=""><b>Pour</b></button>'],
    [1, '<button><template>Pour</template></button>'],
    [1, '<button><svg><desc>Pour</desc></svg></button>'],
    [0, '<button><svg><title>Pour</title></svg></button>'],
    [1, '<button><img src="a.png" alt="Pour" role="none"></button>'],
    [0, '<button><input type="text" value="2"></button>'],
    [1, '<a role="button" tabindex="0"></a>'],
  ], inBody);
  check('link-name-missing', [
    [1, '<a href="/tea" data-aria-label="Tea"></a>'],
    [1, '<a href="/tea"><a href="/cup">Cup</a>'], // the second link closes the first
  ], inBody);
  check('image-alt-missing', [
    [0, '<img src="a.png" aria-label="Cup">'],
    [0, '<b id="c">Cup</b><img src="a.png" aria-labelledby="c">'],
    [1, '<img src="a.png" aria-labelledby="c">'],
    [0, '<img src="a.png" title="Cup">'],
    [1, '<img src="a.png" role="img none">'], // the first known role counts
    [1, '<img src="a.png" role="none" tabindex="0">'], // focusable: the role is ignored
  ], inBody);
  check('frame-title-missing', [
    [1, '<iframe src="a.html" title="  "></iframe>'],
    [0, '<iframe src="a.html" aria-label="Map"></iframe>'],
  ], inBody);
});

test('a label names one control, and only with exposed text [ax]', () => {
  check('input-label-missing', [
    [0, '<label for=cup>Cup</label><input id=cup>'],
    [1, '<label for="cup"></label><input id="cup">'],
    [1, '<label><input name="cup"></label>'],
    [1, '<label><input name="cup" value="2"></label>'], // its own value is not its label
    [1, '<label for="cup" hidden>Cup</label><input id="cup">'],
    [1, '<label for="cup">Cup</label><b id="cup"></b><input id="cup">'], // the id belongs to the <b>
    [1, '<label>Cup <input aria-label="A"> <input name="b"></label>'],
    [1, '<label for="other">Cup <input id="cup"></label>'],
    [1, '<!-- <label for="cup">Cup</label> --><input id="cup">'],
  ], inBody);
});

test('the tree follows the HTML parser on stray table markup [ax]', () => {
  check('input-label-missing', [
    [1, '<label for="cup"><tr hidden></label><input id="cup">'], // no table: the <tr> is dropped, the label is empty
    [0, '<label for="cup"><tr hidden>Cup</label><input id="cup">'],
    [1, '<table style="visibility:hidden"><input name="cup"><tr><td>x</td></tr></table>'], // moved out of the table
    [0, '<table style="visibility:hidden"><tr><td><input name="cup"></td></tr></table>'],
  ], inBody);
  check('button-name-missing', [[1, '<button><title>Pour</title></button>']], inBody); // <title> is never rendered
});

test('selectors see the elements the HTML parser implies: html, body, tbody, tr [ax]', () => {
  const page = (css, markup) => `<!doctype html><title>t</title><style>${css}</style>${markup}`;
  const cell = '<table><tr><td>\n<button></button></td></tr></table>';
  check('button-name-missing', [
    [0, page('tbody>tr>td button{display:none}', '<table><td>\n<button></button></td></table>')], // tbody and tr are implied
    [1, page('table>td button{display:none}', '<table><td>\n<button></button></td></table>')], // so td is no child of table
    [0, page('body.x button{display:none}', '<p>hi</p><html lang="en"><body class="x">\n<button></button>')], // a late <body> adds its attributes
    [1, page('tbody button{display:none}', '<table><thead><tr><th>\n<button></button></th></tr></thead></table>')], // thead implies no tbody
    [0, page('tbody tbody button{display:none}', `<table><tr><td>${cell}</td></tr></table>`)],
    [1, page('tbody+tbody button, tbody tbody button{display:none}', '<table><tr><td>a</td></tr><tr><td>\n<button></button></td></tr></table>')], // one tbody for both rows
    [0, page('html>body>table>tbody>tr>td>button{display:none}', '<table><tbody><tr><td>\n<button></button></td></tr></tbody></table>')],
    [0, page('body button{display:none}', '\n<button></button>')],
    [0, page('', '<table><tr><td>\n<button>Save</button></td></tr></table>')],
    [1, page('', '<svg aria-hidden="true"><foreignObject><div>x</div></foreignObject></svg>\n<button></button>')], // the <svg> starts the body, not the <div> in it
  ]);
  check('html-lang-missing', [
    [0, '<meta charset="utf-8">\n<html <?php language_attributes(); ?>><p>Tea</p>'], // a late <html> keeps what may set the language
    [0, '<script>1</script><html :lang="locale"><p>Tea</p>'],
    [1, '<meta charset="utf-8">\n<html><p>Tea</p>'],
  ]);
  check('list-item-orphan', [
    [0, '<li><a href="/tea">Tea</a></li>'], // a partial for a list elsewhere
    [1, '<body><li><a href="/tea">Tea</a></li></body>'],
    [2, '<!doctype html><html lang="en"><head><title>t</title></head><li>a</li><li>b</li></html>'], // a whole page may leave <body> out
  ]);
  check('button-name-missing', [[0, '<style>body>button{display:none}</style><div>x</div><html><head><title>T</title><body>\n<button></button>']]); // a late <head> holds nothing
});

test('the implied body does not hide what a browser shows [ax]', () => {
  const page = (css, markup) => `<!doctype html><title>t</title><style>${css}</style>${markup}`;
  const cols = 'body button{display:none}tbody button{display:block}';
  check('button-name-missing', [
    // </body> leaves the body open: what follows is still its child
    [1, '<!doctype html><html lang="en"><head><title>T</title><style>html>button{display:none}</style></head><body><head></body>\n<button></button></html>'],
    [1, '<!doctype html><html lang="en"><head><title>T</title><style>html>button{display:none}</style></head><body><p>x</p></body></html>\n<button></button>'],
    [0, '<!doctype html><html lang="en"><head><title>T</title><style>body>div>button{display:none}</style></head><body><div>x</body>\n<button></button></html>'], // and the <div> too
    [1, page(cols, '<table><colgroup><col><tr><td>\n<button></button></td></tr></table>')], // <tr> ends an open <colgroup>
    [1, page(cols, '<table><colgroup><col></colgroup><tr><td>\n<button></button></td></tr></table>')],
    [1, page(cols, '<table><caption>Tea<tr><td>\n<button></button></td></tr></table>')], // and an open <caption>
    [0, page('body button{display:block}tbody button{display:none}', '<table><colgroup><col><tr><td>\n<button></button></td></tr></table>')],
    [1, page('body button{display:none}', '<div><template shadowrootmode="open">\n<button></button></template></div>')], // page CSS stops at a shadow root
    [1, '<!doctype html><html lang="en"><head><title>t</title><style>body button{display:none}</style></head><body><div><template shadowrootmode="open">\n<button></button></template></div></body></html>'],
    [0, page('body div{display:none}', '<div><template shadowrootmode="open">\n<button></button></template></div>')], // a hidden host hides its shadow tree
    [0, page('body button{display:none}', '<div><template shadowrootmode="open"><p>x</p></template></div>\n<button></button>')],
    [1, page('body .x{display:none}', '<h2 class=x>Old<h3>New\n<button></button></h3>')], // a heading ends the heading before it
    [1, page('body .x{display:none}', '<h2 class=x>Old</h2><h3>New\n<button></button></h3>')],
    [0, page('body .x{display:none}', '<h2 class=x>Old<span>New\n<button></button></span></h2>')],
    [1, page('.tab-panel{display:none}.tabs .tab-panel{display:block}', '<div class="tabs"><template shadowrootmode="open"><div class="tab-panel">\n<button></button></div></template></div>')], // neither rule reaches in
    [1, page('button{display:none}', '<div><template shadowrootmode="open">\n<button></button></template></div>')],
    [1, page('', '<table><thead hidden><tr><th>H<colgroup><col><tbody><tr><td>\n<button></button></table>')], // the stray <colgroup> is dropped, <tbody> ends the hidden <thead>
    [1, page('.x{display:none}', '<table><tr><td class=x>Old<caption>C<td>\n<button></button></table>')],
    [1, '<!doctype html><html lang="en"><head><title>T</title><style>body button{display:none}html>body>p>button{display:block}</style></head><body><p>x</p></body><body><p>\n<button></button></p>'], // a second <body> adds no element
    [1, '<!doctype html><body><svg><html></html></svg>\n<button></button>'], // </html> inside <svg> ends the svg element of that name
    [1, page('body>h3 button{display:none}', '<h2><form><span></form><h3>Tea\n<button></button></h3>')], // </form> leaves the <span> open
    [0, page('body>h3 button{display:none}', '<h2><form><span></span></form><h3>Tea\n<button></button></h3>')],
    [1, '<!doctype html><div><template shadowrootmode="open"><body hidden></body></template></div>\n<button></button>'], // a <body> tag in a template is ignored
    [1, page('tbody button{display:none}', '<table><tr><td>Tea</td></tr><caption>\n<button></button></caption></table>')], // a late <caption> is the table's child
    [0, page('body button{display:none}', '<div><template shadowrootmode="open"><style>button{display:none}</style>\n<button></button></template></div>')], // a shadow tree's own <style> applies in it
    [1, page('button{display:none}', '<div><template shadowrootmode="open"><style>button{display:block}</style>\n<button></button></template></div>')],
    [1, page('.x{display:none}', '<a class=x href=1>Old<div>t <a href=2>New</a></div></body>\n<button></button>')], // a block in a nested link is moved out of the first
    [0, page('body button{display:none}', '<a href="/t">t<template shadowrootmode="open"><p>x</p></template></a>\n<button></button>')],
    [1, page('.x{display:none}', '<nobr class=x>Old<nobr>b</nobr></body>\n<button></button>')], // nor does <nobr> nest in itself
    [1, '<!doctype html><html lang="en"><head><title>T</title><style>body>button{display:none}html>body>button{display:block}</style><head>\n<button></button>'], // a second <head> is ignored
    [1, '<head><title>T</title><style>h3 button{display:none}</style></body><template shadowrootmode="open"><button hidden></button>\n<button></button>'], // </body> in the head starts the body, which hosts the shadow tree
    [1, body('<form hidden><form></form><div></form>\n<button></button>')], // a <form> in a <form> is ignored, so the first </form> ends the outer one
    [1, body('<table><form hidden><tbody><tr><td>x</td></tr></form><tr><td>\n<button></button></td></tr></tbody></table>')], // a <form> directly in a table holds nothing
    [1, body('<a href=1><span hidden>Old<p><a href=2>New</a></p></a>\n<button></button>')], // the nested link ends the <span> with the first link
    [1, body('<a href=1>Old<div><span hidden>a<a href=2>New</a></a>\n<button></button>')],
    [1, body('<nobr>a<span hidden>b<div>c<nobr>d</nobr></div></nobr>\n<button></button>')],
    [1, body('<form hidden><a href=1>t<div></form><a href=2>New</a>\n<button></button>')],
    [1, '<!doctype html>Hello <template shadowrootmode="open">\n<button></button></template>'], // text starts the body, which hosts the shadow tree
    [1, '<!doctype html><td><template shadowrootmode="open">\n<button></button></template>'], // and so does a dropped table part
    [1, '<!doctype html><body><div><template shadowrootmode="open"><style>template{display:none}</style>\n<button></button></template></div>'], // the declaring <template> is no element of the tree
    [1, '<!doctype html><body><div><template shadowrootmode="open"><style>#n::before{content:"Tea"}</style><span id="n"></span></template></div><span id="n"></span>\n<button aria-labelledby="n"></button>'], // an id is looked up in its own tree
    [0, '<!doctype html><body><div><template shadowrootmode="open"><span id="n"></span></template></div><span id="n">Go</span>\n<button aria-labelledby="n"></button>'],
    [1, '<!doctype html><body><math><template shadowrootmode="open"><mtext>\n<button></button></mtext></template></math>'], // a MathML element named template is no template
    [0, '<!doctype html><html lang="en"><head><title>T</title><style>body button{display:none}</style></head><body><math><template><mtext>\n<button></button></mtext></template></math>'], // and page CSS reaches into it
    [0, '<!doctype html><body><svg width=9 height=9><template><foreignObject width=9 height=9><div>\n<button></button></div></foreignObject></template></svg>'], // an svg element named template shows nothing
    [1, '<!doctype html><body><math><template><style>button{display:none}</style></template></math>\n<button></button>'], // MathML has no style element
    [0, '<!doctype html><body><svg><math><style>button{display:none}</style></math></svg>\n<button></button>'], // but an svg element named math holds an svg style
    [0, '<!doctype html><body><div><template shadowrootmode=open><svg><template><style>button{display:none}</style></template></svg>\n<button></button></template></div>'], // an svg style counts wherever it sits in its tree
    [1, '<!doctype html><body><div><template shadowrootmode=open><style>button{display:none}</style><svg><template><style>button{display:block}</style></template></svg>\n<button></button></template></div>'],
    [1, '<!doctype html><body><div><template shadowrootmode=open><template><style>button{display:none}</style></template>\n<button></button></template></div>'], // a style in a plain <template> does not
    [1, '<!doctype html><body><label for=b>Tea</label><button id=b></button><div><template shadowrootmode=open>\n<button id=b></button></template></div>'], // a label names a control of its own tree
    [1, '<!doctype html><body><div><template shadowrootmode=open><label for=b>Tea</label><button id=b></button></template></div>\n<button id=b></button>'],
    [1, '<!doctype html><body><span id=n></span><div><template id=n shadowrootmode=open><span>Tea</span>\n<button aria-labelledby=n></button></template></div>'], // the declaring <template> is found by no id
  ]);
  check('list-item-orphan', [
    [1, '<p>x</p><body><li>Tea</li>'], // a written <body>, however late, is no partial
    [1, '<body><p>x</p><li>Tea</li>'],
    [0, '<p>x</p><li>Tea</li>'],
    [1, '<!doctype html><head><title>T</title><li>Tea</li>'], // a written <head> makes it a page
    [1, '<button>Go</button><head><li>Tea</li>'], // even a late one
    [0, '<p>x</p><body><ul><li>Tea</li></ul>'],
  ]);
});

test('hiding is resolved from same-file CSS [ax]', () => {
  const page = (css, markup) => `<style>${css}</style>${markup}<p>end</p>`;
  const img = '<img src="a.png">';
  check('image-alt-missing', [
    [0, page('.off{display:none}', `<div class="big off">${img}</div>`)],
    [0, page('#x .off, .y{visibility:hidden}', `<div id="x"><p><b class="off">${img}</b></p></div>`)],
    [0, page('aside.off > div{display:none}', `<aside class="off"><div>${img}</div></aside>`)],
    [1, page('aside.off{display:none}', `<div class="off">${img}</div>`)],
    [1, page('.off{display:none} div.off{display:block}', `<div class="off">${img}</div>`)],
    [0, page('.off{display:none!important} #x{display:block}', `<div id="x" class="off">${img}</div>`)],
    [1, page('/* .off{display:none} */', `<div class="off">${img}</div>`)],
    [1, page('@media print{.off{display:none}}', `<div class="off">${img}</div>`)],
    [0, page('@media screen{.off{display:none}}', `<div class="off">${img}</div>`)],
    [1, page('.off{display:none} @media (min-width:700px){.on{display:block}}', `<div class="off on">${img}</div>`)], // shown at some width
    [1, page('.off:not(.a, .b, .c){display:none}', `<div class="b">${img}</div>`)],
    [1, page('.off{visibility:hidden} .on{visibility:visible}', `<div class="off"><p class="on">${img}</p></div>`)],
    [1, page('[hidden]{display:block}', `<div hidden>${img}</div>`)],
    [1, page('.off{display:none;color:red', `<div>${img}</div>`)],
    [1, page('.off:not(.on){display:none}', `<div class="off">${img}</div>`)], // a script may add the class
    [1, page('html:not( .js , .no ) .off{display:none}', `<div class="off">${img}</div>`)],
    [1, page('.off:not(p .off){display:none}', `<p><b class="off">${img}</b></p>`)], // not understood: visible
    [0, page('.off{display:table-column}', `<div class="off">${img}</div>`)], // a column box renders no content
    [0, page('.a .b .off{display:none}', `<div class="a"><div class="b"><div class="b"><p class="off">${img}</p></div></div></div>`)],
    [0, page('.a > .b .off{display:none}', `<div class="a"><div class="b"><div class="b"><p class="off">${img}</p></div></div></div>`)],
  ], inBody);
  check('button-name-missing', [
    [1, page('.off{display:none}', '<button><b class="off">Pour</b></button>')],
    [1, page('.i::before{content:"x";visibility:hidden}', '<button><b class="i"></b></button>')],
    [1, page('.i::before{content:"x"} .i:before{display:none}', '<button><b class="i"></b></button>')],
    [1, page('.i::before{content:"\\2713" / ""}', '<button><b class="i"></b></button>')], // alternative text: none
    [0, page('.i::before{content:"\\2713" / "Pour"}', '<button><b class="i"></b></button>')],
    [1, page('.i::before{content:url("a.png")}', '<button><b class="i"></b></button>')],
    [1, page('.i:hover::before{content:"x"}', '<button><b class="i"></b></button>')],
    [0, page('.i::before{content:"\\2713"}', '<button><b class="i"></b></button>')], // generated text is a name
    [1, page('button:empty{display:none}', '<button></button>')], // a script may fill it
    [1, page('.i::before{content:""}', '<button><b class="i"></b></button>')],
  ], inBody);
});

test('a rule that may show content keeps it judged, also when its selector cannot be read [ax]', () => {
  const img = '<img src="a.png">';
  const page = (css, open, close = '</div>') => `<style>.p{display:none}${css}</style>${open}${img}${close}<p>end</p>`;
  const shown = [
    ['.p:first-child{display:block}', '<div><div class="p">', '</div></div>'],
    ['.p[data-open="true"]{display:block}', '<div class="p" data-open="true">'],
    ['[data-theme="a b"] .p{display:block}', '<div data-theme="a b"><div class="p">', '</div></div>'],
    ['h2+.p{display:block}', '<h2>Tea</h2><div class="p">'],
    ['main > h2 ~ .p{display:block}', '<h2>Tea</h2><div class="p">'],
    ['.p:nth-child(2n + 1){display:block}', '<div class="p">'],
    [':is(.p, .q > .r){display:block}', '<div class="p">'],
    ['.p:where(:not(.x)){display:block}', '<div class="p">'],
    ['#t:checked~.p{display:block}', '<input id="t" type="radio" aria-label="T"><div class="p">'],
    ['.w{& .p{display:block}}', '<div class="w"><div class="p">', '</div></div>'],
    ['.w{.p{display:block}}', '<div class="w"><div class="p">', '</div></div>'],
    ['.w:hover .p{display:block}', '<div class="w"><div class="p">', '</div></div>'],
    ['.w:focus-within .p{display:block}', '<div class="w"><div class="p">', '</div></div>'],
    ['.p:target{display:block}', '<div class="p" id="x">'],
    ['.\\70:first-child{display:block}', '<div class="p">'], // an escaped name
    ['.p{@media (min-width:1px){display:block}}', '<div class="p">'],
    ['.a .b .c .d .e .f .g .h .p{display:block}', `${'abcdefgh'.replace(/./g, '<div class="$&">')}<div class="p">`, '</div>'.repeat(9)],
  ];
  const kept = [
    ['.q:hover{display:block}', '<div class="p">'],
    ['.w:hover .p{display:block}', '<div class="p">'],
    ['h2+.q{display:block}', '<div class="p">'],
    ['.p::selection{display:block}', '<div class="p">'],
    ['div:is(div){display:block}', '<div class="p">'], // weaker than the rule that hides
    ['.p.on{display:block}', '<div class="p">'], // opened by a click
  ];
  check('image-alt-missing', [...shown.map((x) => [1, page(...x)]), ...kept.map((x) => [0, page(...x)])], inBody);
  check('image-alt-missing', [ // the browser drops these hiding rules, or another layer wins
    [1, `<style>.m,.z:unknown-x{display:none}</style><div class="m">${img}</div>`],
    [1, `<style>.m,.z::-moz-x{display:none}</style><div class="m">${img}</div>`],
    [0, `<style>.m,.z::-webkit-x{display:none}</style><div class="m">${img}</div>`],
    [0, `<style>.m,.z::placeholder{display:none}</style><div class="m">${img}</div>`],
    [1, `<style>.q{color:red}}.m{display:none}</style><div class="m">${img}</div>`],
    [1, `<style>.q{color:red};.m{display:none}</style><div class="m">${img}</div>`], // the same after a stray semicolon
    [1, `<style>@media all{.q{color:red};.m{display:none}}</style><div class="m">${img}</div>`],
    [0, `<style>@import "x.css";.m{display:none}</style><div class="m">${img}</div>`],
    [0, `<style>.q{color:red};.q{color:red}.m{display:none}</style><div class="m">${img}</div>`],
    [0, `<style>.m{display:none}}.q{display:block}</style><div class="m">${img}</div>`],
    [1, `<style>.m{display:none none}</style><div class="m">${img}</div>`],
    [1, `<style>@layer base{.m{display:none}} div{display:block}</style><div class="m">${img}</div>`],
    [1, `<style>@layer a,b;@layer b{div{display:block}}@layer a{.m{display:none}}</style><div class="m">${img}</div>`],
    [0, `<style>@layer base{.m{display:none}}</style><div class="m">${img}</div>`],
    [0, `<style>@layer base{div{display:block}} .m{display:none}</style><div class="m">${img}</div>`],
  ], inBody);
});

test('content that a script reveals at load is judged, and skipped content is counted', () => {
  const markup = '<img src="a.png">';
  const cloaked = (css, attrs = '', html = '', bodyAttrs = '') => `<!doctype html><html lang="en" ${html}><head><title>Tea</title><style>${css}</style></head><body ${bodyAttrs}><div ${attrs}>${markup}</div></body></html>`;
  check('image-alt-missing', [
    [1, cloaked('[v-cloak]{display:none}', 'v-cloak')],
    [1, cloaked('[x-cloak]{display:none!important}', 'x-cloak')],
    [1, cloaked('.ng-cloak,[ng\\:cloak],[data-ng-cloak]{display:none!important}', 'class="ng-cloak"')],
    [1, cloaked('.no-js .x{display:none}', 'class="x"', 'class="no-js"')],
    [1, cloaked('html:not(.js) .x{display:none}', 'class="x"')],
    [1, cloaked('.x{display:none}.js .x{display:block}', 'class="x"', 'class="no-js"')],
    [1, cloaked('.x{visibility:hidden}body.loaded .x{visibility:visible}', 'class="x"')],
    [1, cloaked('img:not([src]):not([srcset]){visibility:hidden}').replace('src=', 'data-src=')],
    [1, cloaked('body:not(.loaded) .x{visibility:hidden}', 'class="x"')],
    ...['wow', 'elementor-invisible', 'page-loading'].map((c) => [1, cloaked(`.${c}{visibility:hidden}.${c}.on{visibility:visible}`, `class="${c}"`)]),
    ...['is-initialized', 'slick-initialized', 'flickity-enabled', 'is-rendered'].map((c) => [1, cloaked(`.x{visibility:hidden}.x.${c}{visibility:visible}`, 'class="x"')]),
    [1, cloaked('.js-disabled .x{display:none}', 'class="x"', 'class="js-disabled"')],
    [0, cloaked('.invisible{visibility:hidden}', 'class="invisible"')], // a utility class, not a loading state
    [1, cloaked('body{visibility:hidden}')],
    [1, cloaked('body{display:none!important}')],
    [1, cloaked('html{display:none}')],
    [1, cloaked('', '', '', 'style="display:none"')],
    [0, cloaked('.menu{display:none}', 'class="menu"')],
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'beacon-page-'));
  try {
    writeFileSync(join(dir, 'p.html'), body('<style>.menu{display:none}.v{visibility:hidden}</style><div class="menu"><p>x</p><a href="/a"></a><button></button><img src="a.png"></div><ul class="v"><li>x</li></ul><div hidden><img src="b.png"></div><img src="c.png" alt="c">'));
    const run = (script, ...args) => execFileSync('node', [join(SCRIPTS, script), ...args], { cwd: dir, stdio: 'pipe' });
    run('static-audit.mjs', '--output', 'audit.json', 'p.html');
    const audit = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    assert.equal(audit.summary.skipped_hidden_by_css, 4); // link, button, image, list
    assert.equal(audit.findings.some((f) => /hidden_by_css|hidden-by-css/.test(f.key)), false);
    run('generate-report.mjs', 'audit.json', '--output', 'report.html');
    const html = readFileSync(join(dir, 'report.html'), 'utf8');
    assert.match(html, /<b>4<\/b> hidden items were not checked/);
    assert.match(html, /<b>4<\/b> 個平常藏起來的項目/);
    writeFileSync(join(dir, 'audit.json'), JSON.stringify({ ...audit, summary: { ...audit.summary, skipped_hidden_by_css: 1 } }));
    run('generate-report.mjs', 'audit.json', '--output', 'report.html');
    assert.match(readFileSync(join(dir, 'report.html'), 'utf8'), /<b>1<\/b> hidden item was not checked/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a name made only of icon-font characters is a review, never a pass', () => {
  const css = '<style>.fa-x:before{content:"\\f00d"}.fa-v:before{content:var(--fa)}</style>';
  const rows = [
    '<button><i class="fa-x"></i></button>', '<button><i class="fa-v"></i></button>', '<button><i>&#xf00d;</i></button>', '<button><i>\ue5cd</i></button>',
    '<button aria-label="&#xf00d;"></button>', '<button title="Close"><i class="fa-x"></i></button>', '<b id="t">&#xf00d;</b><button aria-labelledby="t"></button>',
  ].map((m) => css + m);
  check('button-name-missing', rows.map((m) => [1, m]), { ...inBody, as: 'review' });
  check('button-name-missing', rows.map((m) => [0, m]), { ...inBody, as: 'fail' });
  check('button-name-missing', [[0, `${css}<button><i class="fa-x"></i> Close</button>`], [0, `${css}<button aria-label="Close"><i class="fa-x"></i></button>`]], inBody);
  check('link-name-missing', [[1, `${css}<a href="/tea"><i class="fa-x"></i></a>`]], { ...inBody, as: 'review' });
  check('input-label-missing', [[1, `${css}<label for="q"><i class="fa-x"></i></label><input id="q">`], [0, '<label for="q"></label><input id="q">']], { ...inBody, as: 'review' });
  check('link-name-missing', [[1, '<a href="/tea"><img src="a.png" alt="" title="Tea"></a>'], [0, '<a href="/tea"><img src="a.png" alt=""></a>']], { ...inBody, as: 'review' }); // a tooltip is there
});

test('an unquoted font import does not cost the rule after it [ax]', () => {
  check('link-name-missing', [
    [0, '@import url(https://fonts.example.com/css2?family=Inter:wght@400;700&display=swap);.m{display:none}'],
    [0, '@import url( https://fonts.example.com/css2?a;b );.m{display:none}'],
    [0, '<!-- @import "a.css"; .m{display:none} -->'],
    [0, '.x{background:url(a;b.png)}.m{display:none}'],
    [1, '.x{color:red};.m{display:none}'],
  ], { wrap: (css) => body(`<style>${css}</style><a class="m" href="/a"></a>`) });
});

test('text that may not be there is never a certain name', () => {
  const button = (css, inner = '<i></i>', attrs = '') => `<style>${css}</style><button class="c" ${attrs}>${inner}</button>`;
  const tip = '<i></i><span class="t">Edit</span>';
  const unsure = [
    button('.c:after{content:"Edit";display:none}.c:hover:after{display:block}'),
    button('.c:after{content:attr(data-tip);visibility:hidden}.c:hover::after{visibility:visible}', '<i></i>', 'data-tip="Edit"'),
    button('.c:after{content:"Edit";display:none}@media (max-width:600px){.c:after{display:block}}'),
    button('@media (max-width:600px){.c:after{content:"Edit"}}'),
    button('.c:focus:after{content:"Edit"}'),
    button('.c:after{content:"Edit"}.c:not(:hover):after{display:none}'),
    button('.c:after{content:"Edit"}.c:not(:hover):after{content:none}'),
    button('.c:after{content:url(a.png) / "Edit";display:none}.c:hover:after{display:block}'),
    button('.t{display:none}.c:hover .t{display:inline}', tip),
    button('.t{visibility:hidden}.c:focus-within .t{visibility:visible}', tip),
    button('.t{display:none}.c:hover .t{display:inline}', '<img class="t" src="a.png" alt="Edit">'),
    button('.t{display:none}.c:hover .t{display:inline}', '<svg class="t"><title>Edit</title></svg>'),
    `${button('.t{display:none}.x:hover .t{display:inline}', '', 'aria-labelledby="z"')}<b id="z" class="x"><i class="t">Edit</i></b>`,
    `${button('.x:before{content:"Edit";display:none}.x:hover:before{display:inline}', '', 'aria-labelledby="z"')}<b id="z" class="x"></b>`,
  ];
  check('button-name-missing', unsure.map((m) => [1, m]), { ...inBody, as: 'review' });
  check('button-name-missing', unsure.map((m) => [0, m]), { ...inBody, as: 'fail' });
  // An icon that shows without the uncertain rule stays an icon, and comes before the tooltip.
  const icon = '.c:after{content:"\\e900"}';
  check('button-name-missing', [
    [1, button(`${icon}.c:hover:after{content:"\\e901"}`, '', 'title="Edit"')],
    [1, button(`${icon}@media (max-width:600px){.c:after{display:none}}`, '', 'title="Edit"')],
    [0, button(`${icon}.c:after{display:none}.c:hover:after{display:block}`, '', 'title="Edit"')],
  ], { ...inBody, as: 'review' });
  check('button-name-missing', [
    [1, button('.btn-loading{display:none}', '<svg></svg><span class="btn-loading">Loading</span>')],
    [1, button('.t:after{content:"Edit"}', '<svg class="t"></svg>')], // an <svg> has no such boxes
  ], inBody);
  check('button-name-missing', [
    [0, button('.c:after{content:"Edit"}.c:hover:after{display:block}')], // shown in any case
    [0, button('.c:before{content:"Edit"}.c:after{content:"Edit";display:none}.c:hover:after{display:block}')],
    [0, button('.c:after{content:"Edit";display:none}.c:hover:after{display:block}', '<i></i>', 'title="Edit"')],
    [0, button('.t{display:none}.c:hover .t{display:inline}', `${tip} Edit`)],
    [0, `<style>.w{display:none}.v:hover .w{display:block}</style><div class="v"><div class="w"><button>Edit</button></div></div>`],
    [0, `${button('.x{display:none}p:hover .x{display:inline}', '', 'aria-labelledby="z"')}<p><b id="z" class="x">Edit</b></p>`], // read while hidden too
    [1, `${button('.x{display:none}.x:before{content:"Edit"}', '', 'aria-labelledby="z"')}<b id="z" class="x"></b>`], // a box that is not rendered has no generated text
    [1, button('.c:after{content:attr(data-tip)}')],
    [1, button('.c:after{content:attr(data-tip)}', '<i></i>', 'data-tip=""')],
    [0, button('.c:after{content:attr(data-tip)}', '<i></i>', 'data-tip="Edit"')],
    [0, button('.c:after{content:attr(data-tip, "Edit")}')],
    [1, button('.c:after{content:" " attr(data-tip) attr(data-x)}')],
    [1, button('.c{counter-increment:n}.c:after{content:counter(n)}')], // Chromium leaves the number out
    [1, button('.c{counter-increment:n}.c:after{content:counters(n, ".")}')],
    [0, button('.c{counter-increment:n}.c:after{content:counter(n) " Edit"}')],
  ], inBody);
  // Nothing of the selector is left to say that it is about this button: a failure, not a review.
  check('button-name-missing', [[1, button('.is-loading:after{content:"Wait"}')], [1, button(':is(.q,.r):after{content:"Tea"}')]], { ...inBody, as: 'fail' });
  const field = (css, label) => `<style>${css}</style><p class="x">${label}</p><input id="q">`;
  const show = '.t{display:none}.x:hover .t{display:inline}';
  const labels = [
    field(show, '<label class="t" for="q">Name</label>'),
    field(show, '<label for="q"><b class="t">Name</b></label>'),
    field('label:after{content:"Name";display:none}.x:hover label:after{display:inline}', '<label for="q"></label>'),
  ];
  check('input-label-missing', labels.map((m) => [1, m]), { ...inBody, as: 'review' });
  check('input-label-missing', [
    [0, `<style>${show}</style><div class="x"><div class="t"><label for="q">Name</label><input id="q"></div></div>`],
    [0, `<style>${show}</style><div class="x"><label class="t">Name <input></label></div>`],
  ], inBody);
  const jsx = (markup) => `export const F = () => (<>${markup}</>);`;
  check('input-label-missing', [
    [1, jsx('<label htmlFor="q"></label><input id="q" type="text" />')],
    [1, jsx('<label htmlFor="q"><svg /></label><input id="q" type="text" />')],
    [0, jsx('<label htmlFor="q"><Trans id="name" /></label><input id="q" type="text" />')],
    [0, jsx('<label htmlFor="q">{name}</label><input id="q" type="text" />')],
    [0, jsx('<label htmlFor="q" {...rest} /><input id="q" type="text" />')],
    [0, jsx('<Label htmlFor="q" text="Name" /><input id="q" type="text" />')],
  ], { ext: 'jsx' });
  const vue = (markup) => `<template><div>${markup}</div></template>`;
  check('input-label-missing', [
    ...['<i18n-t keypath="name" />', '<component :is="x" />'].map((m) => [0, vue(`<label for="q">${m}</label><input id="q" type="text">`)]),
    [0, vue('<label for="q" v-t="\'name\'"></label><input id="q" type="text">')],
    [0, vue('<label><input type="checkbox"><i18n-t keypath="name" /></label>')],
    [1, vue('<label for="q"><span></span></label><input id="q" type="text">')],
  ], { ext: 'vue' });
  check('input-label-missing', [[0, '<label for="q" bind:textContent={name}></label><input id="q" type="text">']], { ext: 'svelte' });
  const inProps = [
    jsx('<button><svg /><span hidden={!open}>Edit</span></button>'),
    jsx('<button><Trans text={<b>Close</b>} /></button>'),
  ];
  check('button-name-missing', inProps.map((m) => [1, m]), { ext: 'jsx', as: 'review' });
});

test('component files: markup inside brace values is read, comparisons are not tags', () => {
  const jsx = { ext: 'jsx' };
  const img = '<img src={a} />';
  check('image-alt-missing', [
    [1, `export const F = () => (<Controller render={({ field }) => (<div><button onClick={field.clear}>x</button>${img}</div>)} />);`],
    [1, `export const F = () => (<List renderItem={(i) => ${img}} />);`],
    [1, `export const F = () => (<Route element={<main><Card media={${img}} /></main>} />);`],
    [2, `export const F = () => (<Card media={${img}}>${img}</Card>);`],
    [1, `export const F = (p) => (<Card {...(p.x ? { media: ${img} } : {})} />);`],
    [0, `export const F = () => (<div hidden><Card media={${img}} /></div>);`],
    [1, `for(let i=0;i<n;i++) { r.push(${img}) }`],
    [1, `if (a<b) { return ${img} }`],
    [1, `if (a<b && c<d) { return ${img} }`],
    ...['- 1', '* 2', '/ 2'].map((rest) => [1, `for (let i=0; i<n ${rest}; i++) { r.push(${img}) }`]),
    [1, `const x = i<arr.length ? { y: ${img} } : null`],
    [1, `export const F = () => (<div inert={busy}>${img}</div>);`],
    [1, `export const F = () => (<div hidden={busy}>${img}</div>);`],
    [0, `export const F = () => (<div inert>${img}</div>);`],
  ], jsx);
  check('button-name-missing', [[1, 'export const F = () => (<Row action={<button onClick={go}><svg /></button>} />);']], jsx);
  check('input-label-missing', [
    [0, 'export const F = () => (<Label>Name <input type="text" /></Label>);'],
    [0, 'export const F = () => (<><Label htmlFor="a">Name</Label><input id="a" /></>);'],
    [0, 'export const F = () => (<label>Name <Controller render={() => <input type="text" />} /></label>);'],
    [1, 'export const F = () => (<Controller render={() => <input type="text" />} />);'],
  ], jsx);
  check('list-non-li-child', [[0, 'export const F = () => (<ul data-x={<div />}><li>x</li></ul>);']], jsx);
});

test('lists: text and every element child count, components and expressions do not', () => {
  check('list-non-li-child', [
    [1, '<ul>Tea</ul>'],
    [1, '<UL><DIV>Tea</DIV></UL>'],
    [1, `<ul><li>${'long '.repeat(1000)}</li><p>Tea</p></ul>`],
    [0, '<ul><li>Tea<li>Cup</ul>'],
    [0, '<ul>&nbsp;<!-- Tea --><li>Tea</li></ul>'],
    [0, '<ul>{{#each teas}}<li>{{name}}</li>{{/each}}</ul>'],
    [0, '<ul><li>Tea</li><div hidden>x</div></ul>'],
  ], inBody);
});

test('viewport: the parsed value decides, 200% zoom is the limit, the last tag wins [ax]', () => {
  const meta = (content) => `<title>x</title><meta name="viewport" content="${content}">`;
  check('viewport-zoom-disabled', [
    [0, meta('width=device-width, maximum-scale=2')],
    [1, meta('width=device-width, maximum-scale=1.9')],
    [1, meta('user-scalable=n&#111;')],
    [1, meta('user-scalable=0.5')],
    [0, meta('user-scalable=device-width')],
    [0, meta('maximum-scale=-1')],
    [1, '<title>x</title><meta content="maximum-scale=1" data-x="2 > 1" name = viewport>'],
    [0, '<title>x</title><meta name="viewport" data-content="user-scalable=no" content="width=device-width">'],
    [0, `<!-- ${meta('user-scalable=no')} -->`],
    [0, meta('user-scalable=no') + meta('width=device-width')],
    [0, meta('maximum-scale={{ zoom }}')],
  ], inHead);
});

test('names from content stop where Chromium stops [ax]', () => {
  const art = '<img src="a.png" alt="">';
  check('link-name-missing', [
    // a tooltip on an inner element with no role of its own is not exposed
    [1, '<a href="/tea"><i title="Tea"></i></a>'],
    [1, `<a href="/tea"><span title="Tea">${art}</span></a>`],
    [0, '<a href="/tea" title="Tea"><i></i></a>'],
    [0, '<a href="/tea"><abbr title="Tea"></abbr></a>'],
    [0, '<a href="/tea"><i role="img" title="Tea"></i></a>'],
    [0, '<a href="/tea"><span tabindex="-1" title="Tea"></span></a>'],
    [0, '<a href="/tea"><img src="a.png" title="Tea"></a>'],
    // an <svg> gives its label, its tooltip or its own <title>, not its drawn text
    [1, '<a href="/tea"><svg><text y="9">Tea</text></svg></a>'],
    [1, '<a href="/tea"><svg><g><title>Tea</title><path d="M0 0"/></g></svg></a>'],
    [0, '<a href="/tea"><svg><title>Tea</title></svg></a>'],
    [0, '<a href="/tea"><svg aria-label="Tea"><path d="M0 0"/></svg></a>'],
    // containers with a role of their own keep their content to themselves
    [1, '<a href="/tea"><article><h3>Tea</h3></article></a>'],
    [1, '<a href="/tea"><div role="group">Tea</div></a>'],
    [0, '<a href="/tea"><article aria-label="Tea"><h3>Cup</h3></article></a>'],
    [0, '<a href="/tea">Tea <article>Cup</article></a>'],
    [0, '<a href="/tea"><article role="none">Tea</article></a>'],
    [0, '<a href="/tea"><section><div><p>Tea</p></div></section></a>'],
  ], inBody);
  check('button-name-missing', [
    [1, '<button><i title="Pour"></i></button>'],
    [0, '<b id="t"><i title="Pour"></i></b><button aria-labelledby="t"></button>'], // a reference reads all of it
    [0, '<div id="t"><article>Pour</article></div><button aria-labelledby="t"></button>'],
    [0, '<svg id="t"><text y="9">Pour</text></svg><button aria-labelledby="t"></button>'],
  ], inBody);
});

test('text that Chromium leaves out of a name is a review, no text at all is a failure [ax]', () => {
  const texts = [
    '<a href="/tea"><article><h3>Tea</h3></article></a>',
    '<a href="/tea"><header>Tea</header></a>',
    '<a href="/tea"><figure><img src="a.png" alt="Tea"></figure></a>',
    '<a href="/tea"><svg><text y="9">Tea</text></svg></a>',
    '<a href="/tea"><i title="Tea"></i></a>',
    '<a href="/tea" title="Tea">&nbsp;</a>', // the blank text wins over the tooltip
    '<a href="/tea" title="Tea"><b><br></b></a>',
    '<span role="link" tabindex="0"><aside>Tea</aside></span>',
  ];
  const empty = ['<a href="/tea"></a>', '<a href="/tea"><article><img src="a.png" alt=""></article></a>', '<a href="/tea">&nbsp;</a>', '<a href="/tea"><article hidden>Tea</article></a>'];
  const named = ['<a href="/tea" title="Tea"> <i></i> </a>', '<a href="/tea" title="Tea"><i hidden>&nbsp;</i></a>', '<a href="/tea" aria-label="Tea">&nbsp;</a>', '<a href="/tea">&nbsp;<img src="a.png" alt="Tea"></a>', '<a href="/tea" title="Tea"><article>Cup</article></a>'];
  const rows = (review, fail) => [...texts.map((m) => [review, m]), ...empty.map((m) => [fail, m]), ...named.map((m) => [0, m])];
  check('link-name-missing', rows(1, 0), { ...inBody, as: 'review' });
  check('link-name-missing', rows(0, 1), { ...inBody, as: 'fail' });
  const buttons = [
    [1, '<button><nav>Pour</nav></button>'], [1, '<div role="button" tabindex="0"><figure>Pour</figure></div>'],
    [1, '<button title="Pour">&nbsp;</button>'], [0, '<button></button>'],
  ];
  check('button-name-missing', buttons, { ...inBody, as: 'review' });
  check('button-name-missing', buttons.map(([n, m]) => [1 - n, m]), { ...inBody, as: 'fail' });
});

test('a report keeps review and failure of one key apart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-page-'));
  try {
    writeFileSync(join(dir, 'p.html'), body('<a href="/a"></a><a href="/b"><article>Tea</article></a>'));
    const run = (script, ...args) => execFileSync('node', [join(SCRIPTS, script), ...args], { cwd: dir, stdio: 'pipe' });
    run('static-audit.mjs', '--output', 'audit.json', 'p.html');
    const { findings, remediation } = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    const links = findings.filter((f) => f.key === 'link-name-missing');
    assert.deepEqual(links.map((f) => f.check ?? 'fail').sort(), ['fail', 'review']);
    // A static scan ran no browser: it says what it could not confirm, never what Chromium computes.
    const unsure = links.find((f) => f.check === 'review');
    assert.match(unsure.description, /static scan.*screen reader/s);
    assert.doesNotMatch(`${unsure.title} ${unsure.description} ${unsure.fix}`, /Chromium/);
    assert.equal(remediation.filter((r) => r.key === 'link-name-missing').length, 1);
    run('generate-report.mjs', 'audit.json', '--output', 'report.html', '--agent-output', 'task.json');
    const html = readFileSync(join(dir, 'report.html'), 'utf8');
    assert.doesNotMatch(html, /Chromium gives|Chromium computes|Chromium 未提供|Chromium 算不出/);
    for (const [id, title] of [['fg-link-name-missing', 'Link may not have an accessible name'], ['fg-link-name-missing--2', 'Link has text or a tooltip']]) {
      assert.ok(html.split(`id="${id}-title"`)[1]?.split('</h')[0].includes(title), `${id}: ${title}`);
    }
    const { items } = JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8'));
    assert.deepEqual(items.filter((i) => i.key === 'link-name-missing').map((i) => i.status).sort(), ['fix', 'verify']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('anything exposed as a link needs a name [ax]', () => {
  check('link-name-missing', [
    [1, '<a onclick="pour()"></a>'],
    [1, '<span role="link" tabindex="0"></span>'],
    [0, '<a href="/tea" role="button"></a>'], // a button, reported below
    [0, '<a onclick="pour()">Pour</a>'],
    [0, '<a onclick="pour()" role="button">Pour</a>'],
    [0, '<a onclick="pour()" role="none"></a>'],
    [0, '<a id="top"></a>'],
    [0, '<a tabindex="0"></a>'],
  ], inBody);
  check('button-name-missing', [
    [1, '<a href="/tea" role="button"></a>'],
    [0, '<a href="/tea" role="button">Tea</a>'],
    [0, '<button role="presentation" disabled></button>'], // cannot be focused, so the role holds
    [1, '<button role="presentation"></button>'],
  ], inBody);
});

test('an empty label is the label: title and placeholder do not step in [ax]', () => {
  const rows = [
    [1, '<label><input placeholder="Cup"></label>'],
    [1, '<label for="cup"><i></i></label><input id="cup" title="Cup">'],
    [1, '<label for="cup" hidden>Cup</label><input id="cup" placeholder="Cup">'],
    [1, '<label><input type="search" placeholder="Cup"></label>'],
    [0, '<label><input aria-label="Cup" placeholder="Cup"></label>'],
    [0, '<label for="pot"></label><input id="cup" placeholder="Cup">'],
  ];
  check('input-label-missing', [ // a label on screen names its field even inside an aria-hidden or inert container
    [0, '<div aria-hidden="true"><label for="cup">Cup</label></div><input id="cup">'],
    [0, '<div inert><label for="cup">Cup</label></div><input id="cup">'],
    [1, '<label for="cup" aria-hidden="true">Cup</label><input id="cup">'],
    [1, '<div aria-hidden="true" style="display:none"><label for="cup">Cup</label></div><input id="cup">'],
  ], inBody);
  check('input-label-missing', rows, inBody);
  check('input-label-weak', rows.map(([, markup], i) => [i === 5 ? 1 : 0, markup]), inBody); // one finding, not both
});

test('a <label> names a <button> too, but not a link or a div [ax]', () => {
  check('button-name-missing', [
    [0, '<label for="go">Pour</label><button id="go"></button>'],
    [0, '<label>Pour <button></button></label>'],
    [1, '<label for="go"></label><button id="go"></button>'],
    [1, '<label for="go">Pour</label><div role="button" id="go"></div>'],
  ], inBody);
  check('link-name-missing', [[1, '<label for="go">Pour</label><a href="/tea" id="go"></a>']], inBody);
});

test('role=list on a list changes nothing: its children are still judged', () => {
  check('list-non-li-child', [
    [1, '<ul role="list"><a href="/tea">Tea</a></ul>'],
    [0, '<ul role="list"><li>Tea</li></ul>'],
    [0, '<ul role="menu"><a href="/tea" role="menuitem">Tea</a></ul>'],
    [0, '<ul><li role="cup">Tea</li></ul>'], // an unknown role changes nothing [ax]
    [1, '<ul role="cup"><div>Tea</div></ul>'],
    [1, '<ul><li role="group">Tea</li></ul>'],
  ], inBody);
});

test('unresolved expressions in .html templates mean cannot tell, never missing', () => {
  check('html-lang-missing', [[0, '<html <?php language_attributes(); ?>><title>x</title>']]);
  check('html-lang-invalid', [[0, '<html lang="<?= $lang ?>"><title>x</title>'], [0, '<html lang="{{ lang }}"><title>x</title>']]);
  check('document-title-missing', [[0, '<title><?php echo $a->b; ?></title>'], [0, '<title><%= title %></title>']], inHead);
  check('button-name-missing', [[0, '<button><?= $label ?></button>'], [0, '<button :aria-label="label"></button>'], [0, '<button v-text="label"></button>'], [1, '<button :class="look"></button>']], inBody);
  check('image-alt-missing', [[0, '<img src="a.png" <%= attrs %>>'], [0, '<img src="a.png" [alt]="name">']], inBody);
});

test('component files: values in braces, spreads and components mean cannot tell', () => {
  const jsx = (markup) => `export const X = (props) => (<main>${markup}</main>);\n`;
  check('input-label-missing', [
    [0, '<input onChange={(e) => set(e.target.value)} aria-label="Cup" />'], // `>` inside braces
    [1, '<input onChange={(e) => set(e.target.value)} />'],
    [0, '<label htmlFor="cup">Cup</label><input id="cup" />'],
    [0, '<input {...field} />'],
    [0, '<Input label="Cup" />'],
    [1, '<input type="text" name="cup" />'],
  ], { wrap: jsx, ext: 'jsx' });
  check('list-non-li-child', [[0, '<ul role={kind}><div /></ul>'], [1, '<ul><div /></ul>']], { wrap: jsx, ext: 'jsx' });
  check('image-alt-missing', [[0, '<img src={a} alt={name} />'], [1, '<img src={a} />'], [0, '<img {...rest} />']], { wrap: jsx, ext: 'jsx' });
  check('button-name-missing', [
    [0, '<button aria-label={label}><svg /></button>'],
    [0, '<button>{label}</button>'],
    [1, '<button onClick={() => go()}><svg /></button>'],
    [1, '<button aria-label={""}><svg /></button>'],
    [0, '<button children="Pour" />'],
  ], { wrap: jsx, ext: 'jsx' });
  const vue = { wrap: (markup) => `<template><div>${markup}</div></template>`, ext: 'vue' };
  check('image-alt-missing', [[0, '<img src="a.png" :alt="name">'], [1, '<img src="a.png">']], vue);
  check('link-name-missing', [[0, '<a href="/tea" v-html="name"></a>'], [1, '<a href="/tea"></a>']], vue);
  check('list-non-li-child', [
    [0, '<ul><template v-for="tea in teas"><li>{{ tea }}</li></template></ul>'], // <template> renders its children
    [1, '<ul><div>Tea</div></ul>'],
  ], vue);
});

test('a page that needs more than 2e7 matching steps is still read in full', async () => {
  const { parsePage } = await import(pathToFileURL(join(SCRIPTS, 'page-model.mjs')).href);
  const rules = Array.from({ length: 1600 }, (_, i) => `.z${i} p{display:none}`).join(''); // at least 2.4e7 steps
  assert.equal(parsePage(`<style>${rules}</style><main>${'<p>x</p>'.repeat(5000)}</main>`).stylesUnread, false);
});

test('labels of one repeated id all count, however many are empty', () => {
  const empty = '<label htmlFor="a"></label>'.repeat(40);
  check('input-label-missing', [
    [1, `${empty}<input id="a" />`],
    [1, `<label htmlFor="a"></label><input id="a" />`],
    [0, `${empty}<label htmlFor="a">Tea</label><input id="a" />`],
    [0, `<label htmlFor="a">Tea</label>${empty}<input id="a" />`],
    // A wrapping label that also points at its control holds only the control's own words.
    [1, `<label htmlFor="a"><input id="a" title="" /></label>${empty}`],
    [0, `<label htmlFor="a">Tea<input id="a" /></label>${empty}`],
  ], { wrap: (s) => `export default () => <div>${s}</div>;`, ext: 'jsx' });
});

test('hostile input: the model stays linear and never overflows the stack', async () => {
  const { parsePage } = await import(pathToFileURL(join(SCRIPTS, 'page-model.mjs')).href);
  const shapes = {
    'deep nesting': (n) => '<div>'.repeat(n),
    'nested named controls': (n) => '<b role=button>'.repeat(n),
    'unclosed attribute': (n) => '<img src=x '.repeat(n),
    'unclosed raw text': (n) => '<title></textarea>'.repeat(n),
    'block starts inside an open button': (n) => `<p><button>${'<span><div>'.repeat(n / 2)}`,
    'descendant selector over deep nesting': (n) => `<style>.z .b{display:none}</style>${'<div class=b>'.repeat(n)}`,
    'repeated classes in one selector': (n) => `<style>${'.a>.a .a .a .a .z{display:none}'.repeat(20)}</style>${'<div class="a z">'.repeat(n)}`,
    'long class lists': (n) => `<style>${'.q.zz{display:none}'.repeat(n / 4)}</style>${`<p class="${Array.from({ length: n / 20 }, (_, i) => `c${i}`).join(' ')} q">x`.repeat(10)}`,
    'one rule per element': (n) => `<style>${'.b{display:none}'.repeat(n / 2)}</style>${'<p class=b>x'.repeat(n / 2)}`,
    'expression openers': (n) => '{{</ <?php '.repeat(n),
    'spaces inside a selector': (n) => `<style>.a${' '.repeat(n)}.b{display:none}</style><p class=b>x`,
    'svg breakouts': (n) => '<svg><g><p>'.repeat(n / 2),
    'forms closed over open blocks': (n) => '<form>'.repeat(n / 4) + '<div>'.repeat(n / 4) + '</form>'.repeat(n / 4),
    'one form closed over many open blocks, repeated': (n) => '<form><div><div></form>'.repeat(n / 4),
    'links opened over blocks in svg': (n) => `<svg>${'<a>'.repeat(n / 4)}<desc>${'<div>'.repeat(n / 4)}${'<a></a>'.repeat(n / 4)}`,
    'links nested through blocks': (n) => '<a href=1><div><span>'.repeat(n / 4),
    'a stylesheet in every shadow tree': (n) => '<x-c><template shadowrootmode=open><style>p{display:none}</style><p>a</p><button>ok</button></template></x-c>'.repeat(n / 20),
    'selector and declaration pairs that store nothing': (n) => `<style>${'a,'.repeat(n)}a{${Array.from({ length: n / 10 }, (_, i) => `content:attr(a${i});`).join('')}}</style><p>x`,
    'nested blocks under a long unreadable list': (n) => `<style>${'a:x,'.repeat(n / 2)}a{${'@media all{display:none}'.repeat(n / 10)}}</style><p>x`,
    'one long attribute read by many rules': (n) => { const k = Array.from({ length: n / 200 }, (_, i) => i); return `<style>${k.map((i) => `.k${i}::before{content:attr(title)}`).join('')}</style><button class="${k.map((i) => `k${i}`).join(' ')}" title="${'\uf00d'.repeat(n * 2)}"></button>`; },
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const cost = (n) => {
      const page = shape(n);
      // The best of up to three runs. A run that takes seconds is not repeated: noise is small beside it.
      let best = Infinity;
      for (let run = 0, spent = 0; run < 3 && spent < 2000; run++) { const t = performance.now(); parsePage(page); const ms = performance.now() - t; spent += ms; best = Math.min(best, ms); }
      return best;
    };
    const small = cost(20000), big = cost(80000); // 4x input: linear is ~4x, quadratic ~16x
    assert.ok(big < Math.max(small, 20) * 9, `${name}: ${small.toFixed(0)} ms -> ${big.toFixed(0)} ms for 4x input`);
  }
  const nested = (n) => { const jsx = '<a b={'.repeat(n) + '}/>'.repeat(n); return Math.min(...[1, 2, 3].map(() => { const t = performance.now(); parsePage(jsx, { components: true }); return performance.now() - t; })); };
  const small = nested(20000), big = nested(80000);
  assert.ok(big < Math.max(small, 20) * 9, `nested brace values: ${small.toFixed(0)} ms -> ${big.toFixed(0)} ms for 4x input`);
  // Where a matching step is dearer than a plain lookup it is charged as more, so the step
  // budget still bounds the time. Each page is under 1 MB.
  const list = (n, of) => Array.from({ length: n }, (_, i) => of(i)).join('');
  const attrs = list(24, (i) => `attr(a${i})`);
  const stem = 'i'.repeat(870);
  const dear = {
    'many attr() names per rule': (k) => `<style>${`p::before{content:${attrs}}`.repeat(1600 * k)}</style>${'<p>x'.repeat(30000 * k)}`,
    'many attr() names behind long lists': (k) => `<style>${`${'p::before,'.repeat(3999 * k)}p::before{content:${attrs}}`.repeat(7)}</style>${'<p>x'.repeat(8000 * k)}`,
    'long ids that differ at the end': (k) => `<style>${list(120 * k, (i) => `#${stem}z${i} p{display:none}`)}</style>${list(400 * k, (i) => `<div id="${stem}${i}">`)}${'<p>x'.repeat(60000 * k)}`,
    'every rule matches every element': (k) => `<style>${'p{display:block}'.repeat(20000 * k)}</style>${'<p>x'.repeat(150000 * k)}`,
    'long class names': (k) => { const K = '\u8336'.repeat(300); return `<style>${`.${K} .${K} p{display:none}`.repeat(200 * k)}</style><div class="${K}"><div class="${K}">${'<p>x'.repeat(100000 * k)}`; },
    'deep nesting under descendant rules': (k) => `<style>${list(2000 * k, (i) => `.a .b${i} p{display:none}`)}</style>${'<b>'.repeat(100000 * k)}${'<p>x'.repeat(130000 * k)}`,
  };
  for (const [name, shape] of Object.entries(dear)) {
    // CPU time, not the clock: a busy machine or a slow runner must not fail a page that costs the same work.
    const cost = (k) => { const page = shape(k); const t = process.cpuUsage(); parsePage(page); const d = process.cpuUsage(t); return (d.user + d.system) / 1000; };
    const full = cost(1);
    assert.ok(full < 15000, `${name}: ${full.toFixed(0)} ms`);
    if (full < 9000) continue; // within 9x of the 1 s floor, whatever a quarter of it takes
    const quarter = cost(0.25);
    assert.ok(full < Math.max(quarter, 1000) * 9, `${name}: ${quarter.toFixed(0)} ms -> ${full.toFixed(0)} ms for 4x input`);
  }
  // The price of that charge, stated: 400 rules of 24 attr() names over 7,500 paragraphs is 3e6
  // plain matches but 1.5e8 charged steps, so this 120 KB page is no longer read in full and its
  // empty button is a review, not a failure. No saved real page comes near this shape.
  assert.equal(parsePage(dear['many attr() names per rule'](0.25) + '<button></button>').stylesUnread, true);
  assert.equal(parsePage(dear['many attr() names per rule'](0.01) + '<button></button>').stylesUnread, false);
  // A thousand attr() names no element has: nothing is kept per element for an absent attribute.
  { const names = list(1030, (i) => `attr(n${i})`); const before = process.memoryUsage().heapUsed;
    const page = parsePage(`<style>${list(103, (i) => `p::before{content:${names.slice(i * 90, i * 90 + 180)}`.replace(/[^)]*$/, '') + '}')}</style>${'<p>x'.repeat(60000)}`);
    assert.ok(page.elements.every((el) => !el.kinds), 'no cache entry for an absent attribute'); void before; }
  // Past the pair cap the stylesheet is not read, never read in part.
  assert.equal(parsePage(`<style>${list(1500, (i) => `a${i}`).replace(/a(\d+)/g, 'p.c$1,').slice(0, -1)}{${list(1500, (i) => `content:attr(d${i});`)}}</style><p>x`).stylesUnread, true, 'pair cap');
  // The same price at its edge: both pages are read in full without the cap on matches and the name-length charge.
  for (const [name, read, unread] of [['every rule matches every element', 0.024, 0.028], ['long class names', 0.30, 0.45]]) {
    assert.equal(parsePage('<button></button>' + dear[name](read)).stylesUnread, false, `${name} at ${read}`);
    assert.equal(parsePage('<button></button>' + dear[name](unread)).stylesUnread, true, `${name} at ${unread}`);
  }
  // Labels of one repeated id: every control may ask about every label.
  const labels = (n) => { const jsx = `<div>${'<label htmlFor="a"></label>'.repeat(n)}${'<input id="a" />'.repeat(n)}</div>`; const t = performance.now(); const p = parsePage(jsx, { components: true }); for (const el of p.elements) if (el.tag === 'input') { p.hasLabel(el); p.hasEmptyLabel(el); p.hasUnsureLabel(el); p.isLabelProven(el); } return performance.now() - t; };
  const fewLabels = labels(4000), manyLabels = labels(16000);
  assert.ok(manyLabels < Math.max(fewLabels, 50) * 9, `labels of one id: ${fewLabels.toFixed(0)} ms -> ${manyLabels.toFixed(0)} ms for 4x input`);
  // A selector within the length limit: `\aaaaaa` must read one way only, or an unclosed `[` retries every split.
  const selector = (css) => { const t = performance.now(); const page = parsePage(`<style>${css}{display:none}</style><p>Tea</p>`); return [performance.now() - t, page]; };
  for (const k of [9, 140]) {
    const [ms] = selector('[' + '\\aaaaaa'.repeat(k));
    assert.ok(ms < 300, `unclosed attribute selector of ${k} escapes: ${ms.toFixed(0)} ms`);
  }
  // A no-break space is a name character, not the space that ends an escape: it must not be both.
  for (const k of [18, 300]) {
    const [ms] = selector('[' + '\\a\u00a0'.repeat(k));
    assert.ok(ms < 300, `unclosed attribute selector of ${k} escapes with no-break spaces: ${ms.toFixed(0)} ms`);
  }
  assert.equal(selector('.\\74 ea\\aaaaaab,[\\64 ata-x\\=],.' + '\\aaaaaa'.repeat(140))[1].stylesUnread, false, 'escaped names still read');
  assert.deepEqual(parsePage('<style>.\\74 ea,[\\64 ata-x],.\\000074eb{display:none}</style><p class="tea">Tea</p><b data-x>Cup</b><i>Pot</i><u class="teb">Jug</u>').elements.filter((el) => el.hidden).map((el) => el.tag), ['p', 'b', 'u'], 'escaped class and attribute names still match');
  // Attribute tests are matching work too: many attribute selectors over many elements must spend the step budget.
  const heavy = (n) => `<style>${Array.from({ length: n }, (_, i) => '[a]'.repeat(300) + `[b${i}]{display:none}`).join('')}.late{display:block}</style>${'<div a>y</div>'.repeat(n)}`;
  const attributes = (n) => { const t = performance.now(); parsePage(heavy(n)); return performance.now() - t; };
  // Out of steps, the rest of the sheet is unread: a later rule may show what `hidden` or an earlier rule hides, so the page says so and hides nothing by CSS.
  const spent = parsePage(`${heavy(2000)}<p hidden class="late"><button>Tea</button></p><style>.x::before{content:"Cup"}</style><button class="x"></button>`);
  assert.equal(spent.stylesUnread, true, 'a spent step budget is reported like a stylesheet too large to read');
  // Words generated before the budget ran out are taken back: they were counted from half a stylesheet.
  const early = parsePage(`<style>.w::before{content:"Tea"}</style><button class="w"></button>${heavy(2000)}`);
  assert.equal(early.stylesUnread, true);
  assert.equal(early.isNamed(early.elements.find((el) => el.tag === 'button')), false);
  assert.equal(spent.elements.filter((el) => el.tag === 'button' && el.hidden).length, 0, 'and `hidden` is not trusted');
  assert.equal(spent.elements.filter((el) => el.generated).length, 0, 'and no name comes from generated content');
  assert.equal(spent.elements.find((el) => el.tag === 'button').text, 1, 'while real text stays counted');
  assert.equal(parsePage(heavy(20)).stylesUnread, false, 'a small sheet is read');
  const fewRules = attributes(500), manyRules = attributes(2000);
  assert.ok(manyRules < Math.max(fewRules, 100) * 9, `attribute selectors: ${fewRules.toFixed(0)} ms -> ${manyRules.toFixed(0)} ms for 4x rules and elements`);
  // Only an ASCII space ends a hex escape. A no-break or ideographic space after it is part of the name, as in the browser.
  for (const space of ['\u00a0', '\u2002', '\u3000']) {
    const two = parsePage(`<style>.a\\62${space}c{display:none}</style><button class="ab${space}c"></button><button class="abc"></button>`);
    assert.deepEqual(two.elements.filter((el) => el.tag === 'button').map((el) => el.hidden), [true, false], `escape followed by U+${space.codePointAt(0).toString(16)} hides the button whose class holds that space`);
  }
  assert.deepEqual(parsePage('<style>.a\\62 c{display:none}</style><button class="ab c"></button><button class="abc"></button>').elements.filter((el) => el.tag === 'button').map((el) => el.hidden), [false, true], 'an ASCII space still ends the escape');
  // Chromium 149: only ASCII spaces separate or pad a selector. Any other space is a name character, at the edges too.
  const N = '\u00a0', I = '\u3000';
  for (const [name, selector, body, hidden] of [
    ['name ends in a no-break space', `.ab${N}`, `<button class="ab${N}"></button><button class="ab"></button>`, [true, false]],
    ['name ends in an ideographic space', `.ab${I}`, `<button class="ab${I}"></button><button class="ab"></button>`, [true, false]],
    ['no-break space before a comma', `.ab${N},.zz`, `<button class="ab${N}"></button><button class="ab"></button>`, [true, false]],
    ['no-break space after a comma', `.zz,${N}ab`, `<button class="ab"></button><button class="zz"></button>`, [false, true]],
    ['escape, then a no-break space at the end', `.a\\62${N}`, `<button class="ab${N}"></button><button class="ab"></button>`, [true, false]],
    ['no-break space before the first selector', `${N}.ab`, `<button class="ab"></button><button class="zz"></button>`, [false, false]],
    ['no-break space after a child combinator', `.p >${N}.ab`, `<p class="p"><button class="ab"></button></p><button class="ab"></button>`, [false, false]],
    ['no-break space opens an attribute name', `[${N}data-x]`, `<button data-x></button><button ${N}data-x></button>`, [false, true]],
    ['no-break space closes an attribute name', `[data-x${N}]`, `<button data-x></button><button data-x${N}></button>`, [false, true]],
    ['escaped space at the end', '.a\\ ', '<button class="a"></button><button class="b"></button>', [false, false]],
    ['escaped space before a comma', '.a\\ ,.b', '<button class="b"></button><button class="a"></button>', [true, false]],
    ['CRLF after an escape is one newline', '.a\\62\r\nc', '<button class="abc"></button><button class="ab"></button><button class="c"></button>', [true, false, false]],
    ['CRLF after a six-digit escape', '.a\\000062\r\nc', '<button class="abc"></button><button class="ab"></button>', [true, false]],
    ['CRLF after an escape in an attribute name', '[data-\\78\r\ny]', '<button data-xy></button><button data-x></button>', [true, false]],
    ['CRLF then LF after an escape separates', '.a\\62\r\n\nc', '<button class="abc"></button><button class="ab"></button><p class="ab"><button class="c"></button></p>', [false, false, false]],
    ['two backslashes, then a space: the space is not escaped', '.a\\\\ ', '<button class="a\\"></button><button class="b">Go</button>', [true, false]],
    ['two backslashes, then a space, in an id', '#a\\\\ ', '<button id="a\\"></button><button id="b">Go</button>', [true, false]],
    ['two backslashes, then a space, before a comma', '.a\\\\ ,.zz', '<button class="a\\"></button><button class="b">Go</button>', [true, false]],
    ['four backslashes, then two spaces', '.a\\\\\\\\  ', '<button class="a\\\\"></button><button class="b">Go</button>', [true, false]],
    ['two backslashes and no space', '.a\\\\', '<button class="a\\"></button><button class="b">Go</button>', [true, false]],
    ['three backslashes, then a space: the space is escaped', '.a\\\\\\ ', '<button class="a\\ "></button><button class="a\\">Go</button>', [false, false]],
    ['ASCII spaces around selectors', ' .ab \n, .zz ', '<button class="ab"></button><button class="zz"></button><button class="q"></button>', [true, true, false]],
  ]) {
    assert.deepEqual(parsePage(`<style>${selector}{display:none}</style>${body}`).elements.filter((el) => el.tag === 'button').map((el) => el.hidden), hidden, name);
  }
  // In component code `<a<a<a` is a run of comparisons: each `<` must not rescan to the end of the file.
  const compared = (n) => { const jsx = '<a'.repeat(n); return Math.min(...[1, 2].map(() => { const t = performance.now(); parsePage(jsx, { components: true }); return performance.now() - t; })); };
  const few = compared(5000), many = compared(20000);
  assert.ok(many < Math.max(few, 20) * 9, `comparisons in component code: ${few.toFixed(0)} ms -> ${many.toFixed(0)} ms for 4x input`);
  const page = '<div><a href="#">Tea</a><img src=x alt=y></div>\n'.repeat(5e6 / 48);
  assert.equal(parsePage(page).exposed.length, 3 * Math.floor(5e6 / 48) + 2, 'a 5 MB page is read whole'); // + the implied html and body
});

// Passes per category for one file: a pass is a claim too.
function passes(markup, ext = 'html') {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-pass-'));
  try {
    writeFileSync(join(dir, `p.${ext}`), markup);
    execFileSync('node', [join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', '.'], { cwd: dir, stdio: 'pipe' });
    const { summary } = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    return Object.fromEntries(summary.categories.map((c) => [c.id, c.pass]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a name that only an expression can supply is not counted as a pass', () => {
  const added = (wrap, ext) => { const base = passes(wrap(''), ext); return (m) => { const now = passes(wrap(m), ext); return Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - base[k]])); }; };
  const vue = added((m) => `<template><div>${m}</div></template>`, 'vue');
  const jsx = added((m) => `export const C = ({ label, src }) => <div>${m}</div>;`, 'jsx');
  assert.equal(vue('<button :aria-label="label"></button>').keyboard, 0);
  assert.equal(vue('<button>{{ label }}</button>').keyboard, 0);
  assert.equal(vue('<button v-text="label"></button>').keyboard, 0);
  assert.equal(vue('<button>Save {{ count }}</button>').keyboard, 1);
  assert.equal(vue('<button :title="tip">Save</button>').keyboard, 1);
  assert.equal(jsx('<button aria-label={label} />').keyboard, 0);
  assert.equal(jsx('<button>{label}</button>').keyboard, 0);
  assert.equal(jsx('<button aria-label="Close" />').keyboard, 1);
  assert.equal(jsx('<a href="/x">{label}</a>').screenreader, 0);
  assert.equal(jsx('<a href="/x">Prices</a>').screenreader, 1);
  assert.equal(jsx('<img src={src} alt={label} />').screenreader, 0);
  assert.equal(jsx('<img src={src} alt="A red teapot" />').screenreader, 1);
  assert.equal(jsx('<iframe src={src} title={label} />').screenreader, 0);
  assert.equal(jsx('<input aria-label={label} />').forms, 0);
  assert.equal(jsx('<input aria-label="Email" />').forms, 1);
  assert.equal(vue('<label for="q">{{ label }}</label><input id="q">').forms, 0);
  assert.equal(vue('<label for="q">Email</label><input id="q">').forms, 1);
  // A reference is only as good as what it points at.
  for (const [kind, markup] of [['keyboard', '<button aria-labelledby="t"></button>'], ['forms', '<input aria-labelledby="t">'], ['screenreader', '<a href="/x" aria-labelledby="t"></a>'], ['screenreader', '<iframe src="/x" aria-labelledby="t"></iframe>']]) {
    assert.equal(vue(`<span id="t">{{ label }}</span>${markup}`)[kind], 0, `vue ${markup}`);
    assert.equal(jsx(`<span id="t">{label}</span>${markup.replace('></iframe>', ' />').replace('<input aria-labelledby="t">', '<input aria-labelledby="t" />')}`)[kind], 0, `jsx ${markup}`);
    assert.equal(vue(`<span id="t">Trips</span>${markup}`)[kind], 1, `static ${markup}`);
  }
  // A hidden target may name, but only with words of its own.
  assert.equal(vue('<span id="t" hidden>{{ label }}</span><button aria-labelledby="t"></button>').keyboard, 0);
  assert.equal(vue('<span id="t" style="display:none">{{ label }}</span><input aria-labelledby="t">').forms, 0);
  assert.equal(jsx('<span id="t" hidden>{label}</span><a href="/x" aria-labelledby="t"></a>').screenreader, 0);
  assert.equal(vue('<span id="t" hidden>Save</span><button aria-labelledby="t"></button>').keyboard, 1);
  assert.equal(jsx('<button>{format({ label })}</button>').keyboard, 0);
  assert.equal(jsx('<button>{items.map((i) => ({ ...i }))}</button>').keyboard, 0);
  assert.equal(jsx('<button>Save {format({ label })}</button>').keyboard, 1);
});

test('an element is scored by its role, named or not', () => {
  const page = (m) => passes(body(`<h1>Tea</h1>${m}`));
  const [named, link, custom] = [page('<a href="#x" role="button">Save</a>'), page('<a href="/x">Prices</a>'), page('<span role="button" tabindex="0">Save</span>')];
  assert.equal(named.keyboard, 1);
  assert.equal(named.screenreader, page('').screenreader, 'a link with a button role is not a link pass');
  assert.equal(link.screenreader, page('').screenreader + 1);
  assert.equal(custom.keyboard, 1);
  assert.equal(page('<span role="link" tabindex="0">Prices</span>').screenreader, page('').screenreader + 1);
  check('button-name-missing', [[1, '<a href="#x" role="button"></a>'], [0, '<a href="#x" role="button">Save</a>']], inBody);
  const asLink = page('<button role="link">Trips</button>');
  assert.equal(asLink.keyboard, 0);
  assert.equal(asLink.screenreader, page('').screenreader + 1);
  check('link-name-missing', [[1, '<button role="link"></button>'], [0, '<button role="link">Trips</button>']], inBody);
  check('button-name-missing', [[0, '<button role="link"></button>'], [1, '<button role="tab"></button>']], inBody);
});

const auditOf = (css, body = '<button id="probe"></button>') => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-cascade-'));
  try {
    writeFileSync(join(dir, 'a.html'), `<!doctype html><html lang="en"><head><title>t</title><style>${css}</style></head><body><main><h1>x</h1>${body}</main></body></html>`);
    // A small heap: storing every selector times every declaration ran out of memory.
    execFileSync(process.execPath, ['--max-old-space-size=512', join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', '.'], { cwd: dir, stdio: 'pipe', timeout: 30000 });
    const audit = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    return { button: audit.findings.filter((f) => f.key === 'button-name-missing').map((f) => f.check), keyboard: audit.summary.categories.find((c) => c.id === 'keyboard'), findings: audit.findings, categories: audit.summary.categories };
  } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('input buttons: missing names reach the button rule once, with their actual line', () => {
  const three = '<div role="button"></div>\n<span role=button>x</span>\n<input type=button>';
  const got = auditOf('', three).findings.filter((f) => f.key === 'button-name-missing');
  assert.deepEqual(got.map((f) => [f.location, f.check]), [['a.html:1', 'fail'], ['a.html:3', 'fail']]);
  assert.match(got[1].fix, /value/);
  assert.equal(got[1].level, 'A');
  check('button-name-missing', [
    [1, '<input type=BUTTON value=" ">'], [1, '<input type=button data-value="Go" placeholder="Go">'],
    [1, '<input type=button aria-labelledby="missing">'], [1, '<input type=button role=button>'],
    [1, '<input type=submit value="">'], [1, '<input type=submit value="  ">'],
    [0, '<input type=submit><input type=reset><input type=image>'],
    [0, '<input type=button value="Go"><input type=button title="Go">'],
    [0, '<input type=button aria-label="Go"><input type=submit value="" aria-label="Go">'],
    [0, '<span hidden id="n">Go</span><input type=button aria-labelledby="n">'],
    [0, '<label for="b">Go</label><input type=button id="b"><label>Go<input type=button></label>'],
    [0, '<input type=button hidden><input type=button aria-hidden=true><div style="display:none"><input type=button></div>'],
    [0, '<input type=button role=switch><input type=button role=link><input type="button ">'],
  ], inBody);
  check('input-label-missing', [[0, three]], inBody);
});

test('input buttons: an empty reset value removes the default name, an absent value keeps it', () => {
  const got = auditOf('', "<input type=reset>\n<input type=reset value=''>\n<input type=reset value='Clear'>");
  const selected = got.findings.filter(f => f.key === 'button-name-missing');
  assert.deepEqual(selected.map(f => [f.location, f.check, f.action]), [['a.html:2', 'fail', 'direct-fix']]);
  assert.equal(got.keyboard.pass, 0);
  check('button-name-missing', [
    [1, '<input type=RESET value="  ">'], [1, '<input type=reset value>'],
    [0, '<input type=reset value="" aria-label="Clear">'],
    [0, '<span id="n" hidden>Clear</span><input type=reset value="" aria-labelledby="n">'],
    [0, '<label for=b>Clear</label><input id=b type=reset value="">'],
    [0, '<input type=reset value="" hidden><input type=reset value="" aria-hidden="true">'],
    [0, '<style>.off{display:none}</style><input class="off" type=reset value="">'],
  ], inBody);
  assert.deepEqual(auditOf('', '<input type=reset value="" title="Clear">').button, ['review']);
  check('input-label-missing', [[0, '<input type=reset value="">']], inBody);
});

test('input buttons: uncertain names do not yield a failure or a pass', () => {
  for (const markup of ['<input type=button value="&#xe001;">', '<input type=button title="Go" value="">', '<label for=b></label><input id=b type=button value="Go">']) {
    const got = auditOf('', markup);
    assert.deepEqual(got.button, ['review']);
    assert.equal(got.keyboard.pass, 0);
  }
  assert.equal(auditOf('', '<input type=button value=Go><label>Play<input type=button></label>').keyboard.pass, 2);
  const dynamic = '<input type="button" value={text}/><input type="button" {...props}/><input type="button" id={id}/><input type="button" role={role}/>';
  check('button-name-missing', [[0, dynamic]], { ext: 'jsx' });
  assert.equal(passes(dynamic, 'jsx').keyboard, 0);
});

test('orphan items: only in-page CSS that proves hiding suppresses the finding', () => {
  const item = '<div><li class="item">Tea</li></div>';
  const page = (css, markup = item) => '<style>' + css + '</style>' + markup;
  check('list-item-orphan', [
    [0, page('.item{display:none}')],
    [0, page('.item{visibility:hidden}')],
    [0, page('div{display:none}')],
    [0, page('div{visibility:hidden}')],
    [0, page('@media screen{.item{display:none}}')],
    [0, '<div><li style="display:none">Tea</li></div>'],
    [1, page('.item{display:block}')],
    [1, page('.other{display:none}')],
    [1, page('div{visibility:hidden}.item{visibility:visible}')],
    [1, page('.item{display:none}.item{display:block}')],
    [1, page('@media print{.item{display:none}}')],
    [1, page('@media(min-width:900px){.item{display:none}}')],
    [1, page('.item{display:none}@media(min-width:900px){.item{display:block}}')],
    [1, page('.item{display:none}.item:hover{display:block}')],
    [1, '<link rel="stylesheet" href="unavailable.css">' + item],
  ], inBody);
  const pair = auditOf('.off{display:none}', '<div><li class="off">Tea</li>\n<li>Water</li></div>');
  assert.deepEqual(pair.findings.filter(f => f.key === 'list-item-orphan').map(f => [f.location, f.check]), [['a.html:2', 'fail']]);
});

test('orphan items: inline styles stop at the real tag and descendants can restore visibility', () => {
  check('list-item-orphan', [
    [1, '<div data-x=y"><span style=display:none a=b"></span><li>Tea</li></div>'],
    [0, '<div data-x=y"><span style=display:none a=b"></span><li style=display:none>Tea</li></div>'],
    [1, '<div style="visibility:hidden"><li style="visibility:visible">Tea</li></div>'],
    [0, '<div style="display:none"><li style="display:block">Tea</li></div>'],
    [0, '<div aria-hidden="true"><li style="visibility:visible">Tea</li></div>'],
    [0, '<div hidden><li style="visibility:visible">Tea</li></div>'],
  ], inBody);
});

test('responsive names: text that disappears at narrow widths is a review, not a pass', () => {
  const css = '@media(max-width:56rem){.tool .caption{display:none}}';
  const inner = '<span class="caption">Open</span>';
  const page = (content, more = '') => '<style>' + css + more + '</style><button class="tool">' + content + '</button>';
  const got = auditOf(css, '<button class="tool">' + inner + '</button>');
  assert.deepEqual(got.button, ['review']);
  assert.equal(got.keyboard.pass, 0);
  assert.equal(got.findings.find(f => f.key === 'button-name-missing').action, 'human-verify');
  check('button-name-missing', [
    [0, page('Menu' + inner)], [0, page(inner, '.tool .caption{display:inline}')],
    [0, page('<span class="caption" style="display:inline">Open</span>')],
    [0, '<style>' + css + '</style><button class="tool" aria-label="Menu">' + inner + '</button>'],
    [0, '<style>' + css + '</style><button>' + inner + '</button>'],
    [0, page('<span>Open</span>', '@media print{span{display:none}}')],
    [0, page('<span>Open</span>', '@media(max-width:900px){span:hover{display:none}}')],
    [0, page('<span>Open</span>', '@media(max-width:900px){button{display:none}}')],
  ], inBody);
  check('button-name-missing', [[1, page('')], [1, page(inner, '.caption{display:none}')]], { ...inBody, as: 'fail' });
  check('link-name-missing', [[0, '<style>' + css + '</style><button role="link" class="tool">' + inner + '</button>']], inBody);
});

test('responsive names: a grouped selector in a width interval can hide a button label', () => {
  const css = '@media (min-width:500px) and (max-width:900px){#bar .tool button label, .unused{display:none}}';
  const got = auditOf(css, '<div id="bar"><div class="tool">\n<button><label>Open</label></button></div></div>');
  assert.deepEqual(got.button, ['review']);
  assert.equal(got.keyboard.pass, 0);
  assert.equal(got.findings.find(f => f.key === 'button-name-missing').location, 'a.html:2');
});

test('responsive names: switching between a short and a long caption keeps the button named', () => {
  const css = '@media(max-width:599px){.long{display:none}}@media(min-width:600px){.short{display:none}}';
  const got = auditOf(css, '<button><span class="short">Open</span><span class="long">Open file</span></button>');
  assert.deepEqual(got.button, []);
  assert.equal(got.keyboard.pass, 1);
});

test('responsive names: the same width rule swaps a hidden caption in as the other leaves', () => {
  const button = '<button><span class=s>Go</span><span class=l>Go now</span></button>';
  const swap = '@media (min-width:900px){.s{display:none}.l{display:inline}}';
  const css = '.l{display:none}' + swap;
  const got = auditOf(css, button);
  assert.deepEqual(got.button, []);
  assert.equal(got.keyboard.pass, 1);
  const reversed = '<button><span class=l>Go now</span><span class=s>Go</span></button>';
  assert.equal(auditOf(css, reversed).keyboard.pass, 1);
});

test('responsive names: a second caption that may still be hidden cannot clear a review', () => {
  const swap = '@media (min-width:900px){.s{display:none}.l{display:inline}}';
  const css = '.l{display:none}' + swap;
  const page = (rules, attrs = '', text = 'Go now') =>
    '<style>' + rules + '</style><button><span class=s>Go</span><span class=l ' + attrs + '>' + text + '</span></button>';
  check('button-name-missing', [
    [1, page('.l{display:none}@media(min-width:900px){.s{display:none}}@media(min-width:950px){.l{display:inline}}')],
    [1, page(css + '@media(max-width:600px){.s{display:none}}')],
    [1, page(css + '.s:not(.other){display:none}')],
    [1, page(css + '@media(max-width:600px){.s{visibility:hidden}}')],
    [1, page(css + '@media(max-width:600px){.s{display:var(--foo,none)}}')],
    [1, page(css + '@media(min-width:950px){.l{display:none}}')],
    [1, page(css + '@media(min-width:900px){.l{visibility:hidden}}')],
    [1, page(css + '.l{visibility:hidden}@media(min-width:1100px){.l{visibility:visible}}')],
    [1, page(css + '@supports (display:grid){.l{display:none}}')],
    [1, page(css + '.l:not(.other){display:none}')],
    [1, page(css.replace('.l{display:inline}', '.l,.1bad{display:inline}'))],
    [1, page(css + '@media(min-width:900px){.l{display:var(--closed,none)}}')],
    [1, page(css.replace('inline', 'inline bogus'))], [1, page(css, 'inert')],
    [1, page('.l{display:none!important}' + swap)], [1, page(swap + '.l{display:none}')],
    [1, page(css, 'aria-hidden=true')], [1, page(css, '', '')],
  ], { ...inBody, as: 'review' });
});

test('repeated declarations in one rule are read in full, whatever their number', () => {
  const many = `${'b,'.repeat(20000)}b{${'display:block;'.repeat(3000)}}`; // 60 million pairs
  // The rule after the heavy one still decides, as in the browser.
  assert.deepEqual(auditOf(`#probe{display:none}${many}#probe{display:block}`).button, ['fail']);
  assert.deepEqual(auditOf(`#probe{display:block}${many}#probe{display:none}`).button, []);
  const named = auditOf(`#probe::before{content:"Reserve"}${many}#probe::before{content:none}`);
  assert.deepEqual(named.button, ['fail']);
  assert.equal(named.keyboard.pass, 0);
  // Only one block is merged. The same selector under another condition, in a nested block or in
  // another stylesheet is another rule: a name or a box that one width takes away stays uncertain.
  const narrow = '@media (max-width:699px){#probe::before{content:none}}@media (min-width:700px){#probe::before{content:"Reserve"}}';
  const byWidth = auditOf(`#probe::before{content:"Reserve"}${narrow}`);
  assert.deepEqual(byWidth.button, ['review']);
  assert.equal(byWidth.keyboard.pass, 0);
  assert.deepEqual(auditOf('#probe{display:none}@media (min-width:700px){#probe{display:block}}@media (max-width:699px){#probe{display:none}}').button, ['fail']);
  assert.deepEqual(auditOf('#probe{display:none}</style><style media="(min-width:700px)">#probe{display:block}</style><style media="(max-width:699px)">#probe{display:none}').button, ['fail']);
  assert.deepEqual(auditOf('#probe{display:none}#probe{display:block}#probe{display:none}').button, []);
  // Within one rule the last declaration wins, and an important one beats it.
  assert.deepEqual(auditOf('#probe{display:none;display:block}').button, ['fail']);
  assert.deepEqual(auditOf('#probe{display:none!important;display:block}').button, []);
});

test('text shown only under a CSS condition is a review that claims nothing about the browser', () => {
  // Chromium shows and names both ("Save"); the scan cannot know the condition holds.
  const css = '.caption{display:none}@supports (display:grid){.caption{display:block}}';
  const got = auditOf(css, '<button><span class="caption">Save</span></button><a href="/x"><span class="caption">Save</span></a>');
  const names = got.findings.filter((f) => ['button-name-missing', 'link-name-missing'].includes(f.key));
  assert.deepEqual(names.map((f) => f.check), ['review', 'review']);
  for (const f of names) assert.doesNotMatch(`${f.title} ${f.description} ${f.fix}`, /Chromium|gives it no|computes no/, f.key);
});

test('a button exposed as a link is called a link in its finding, alone or beside a real link', () => {
  const css = '.caption{display:none}@supports (display:grid){.caption{display:block}}';
  const asLink = '<button role="link"><span class="caption">Save</span></button>';
  const real = '<a href="/x"><span class="caption">Save</span></a>';
  for (const body of [asLink, asLink + real, real + asLink, '<button role="link"></button>']) {
    const links = auditOf(css, body).findings.filter((f) => f.key === 'link-name-missing');
    assert.equal(links.length, body.includes('href') ? 2 : 1, body);
    for (const f of links) assert.doesNotMatch(`${f.title} ${f.description} ${f.fix}`, /button/i, `${body}: ${f.title}`);
  }
});

test('one block with very many different declarations is read up to the cap and not beyond', () => {
  const block = (n) => `button::before{${Array.from({ length: n }, (_, i) => `content:attr(data-x${i})`).join(';')}}`;
  const notice = (got) => got.findings.filter((f) => f.key === 'styles-not-read').length;
  assert.equal(notice(auditOf(block(130000))), 0);
  assert.equal(notice(auditOf(block(200001))), 1);
});

test('a later declaration the browser would drop as invalid does not replace the one before it', () => {
  // Chromium ignores `display:hidden` and `content:bogus`, so the earlier value in the block holds.
  // The scanner cannot tell valid from invalid; it keeps both and stays unsure, as it did before.
  const span = '<button><span class="x">Save</span></button>';
  assert.deepEqual(auditOf('.x{display:none}@media(min-width:700px){.x{display:block;display:hidden}}', span).button, ['review']);
  assert.deepEqual(auditOf('@supports (display:block){#probe::before{content:"Save";content:bogus}}').button, ['review']);
  // Values are compared as the model reads them, type included: words (the number 1) and the
  // attribute list ["1"] are different values. Chromium drops `attr(1)` and reads "Save".
  const typed = '@supports (display:block){#probe::before{content:"Save";content:attr(1)}}';
  assert.deepEqual(auditOf(typed).button, ['review']);
  const link = auditOf(typed, '<a id="probe" href="#ok"></a>').findings.filter((f) => f.key === 'link-name-missing').map((f) => f.check);
  assert.deepEqual(link, ['review']);
  assert.deepEqual(auditOf('#probe{display:none}@media(min-width:700px){#probe{display:block;display:hidden}}').button, ['fail']);
});

test('a stylesheet too large to read decides nothing: no element is hidden, named or passed by half of it', () => {
  // 260,000 distinct rules, above the cap. Whatever comes first or last, the page gets no verdict from CSS.
  const filler = Array.from({ length: 260000 }, (_, i) => `.k${i}{display:block}`).join('');
  for (const css of [`#probe{display:none}${filler}#probe{display:block}`, `#probe{display:block}${filler}#probe{display:none}`, `#probe::before{content:"Reserve"}${filler}#probe::before{content:none}`]) {
    const got = auditOf(css, '<button id="probe"></button><button>Save</button>');
    assert.deepEqual(got.button, ['review'], 'the nameless button is a review, never hidden and never a fail');
    assert.equal(got.keyboard.pass, 0, 'no pass while the styles are unread');
    assert.deepEqual(got.findings.filter((f) => f.check === 'fail' && f.location.startsWith('a.html')), [], 'nothing in this file is a confirmed failure');
    assert.match(got.findings.find((f) => f.key === 'button-name-missing').description, /did not finish reading this file's stylesheet/i);
  }
  const notice = (got) => got.findings.filter((f) => f.key === 'styles-not-read');
  const fails = (got) => got.categories.reduce((n, c) => n + c.fail, 0);
  // The file says so itself, even when nothing else is found in it.
  const quiet = auditOf(filler, '<p>Nothing to judge here.</p>');
  assert.equal(notice(quiet).length, 1);
  assert.equal(notice(quiet)[0].check, 'review');
  assert.match(notice(quiet)[0].location, /^a\.html/);
  // `hidden` is no proof either: a rule in the unread stylesheet may show the element.
  const shown = auditOf(`#probe{display:block}${filler}`, '<button id="probe" hidden></button>');
  assert.deepEqual(shown.button, ['review']);
  // A check that counts on its own, without a finding, is no failure here.
  const dir = mkdtempSync(join(tmpdir(), 'beacon-cascade-'));
  try {
    writeFileSync(join(dir, 'a.html'), `<!doctype html><html><head><title>t</title><style>${filler}</style></head><body><main><h1>x</h1><p>text</p></main></body></html>`);
    execFileSync(process.execPath, [join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', '.'], { cwd: dir, stdio: 'pipe', timeout: 30000 });
    const audit = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    assert.deepEqual(audit.findings.filter((f) => f.key === 'html-lang-missing').map((f) => f.check), ['review']);
    assert.equal(audit.summary.categories.find((c) => c.id === 'screenreader').fail, 0, 'the count agrees with the findings');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // The cap counts stored entries only: a rule that is skipped does not fill it.
  const full = Array.from({ length: 200000 }, (_, i) => `.k${i}{display:block}`).join('');
  const atCap = auditOf(`${full}b{content:none}`);
  assert.deepEqual(atCap.button, ['fail']);
  assert.equal(notice(atCap).length, 0);
});

// What the user acts on is the line in the finding: it must be the button the browser shows.
test('a class name that ends in a non-ASCII space: the finding names the visible button', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-page-'));
  try {
    for (const [name, selector, hiddenClass] of [['end', '.ab\u00a0', 'ab\u00a0'], ['comma', '.ab\u3000,.zz', 'ab\u3000'], ['crlf', '.a\\62\r\nc', 'abc']]) {
      const page = `<!doctype html><html lang="en"><head><title>Tea</title><style>${selector.replace('\r\n', '\r\n')}{display:none}</style></head><body><main><h1>Tea</h1>\n<button class="${hiddenClass}"></button>\n<button class="ab"></button>\n</main></body></html>`;
      const visibleLine = page.split('<button class="ab">')[0].split('\n').length;
      writeFileSync(join(dir, 'p.html'), page);
      execFileSync('node', [join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', 'p.html'], { cwd: dir, stdio: 'pipe' });
      const { findings } = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
      assert.deepEqual(findings.filter((f) => f.key === 'button-name-missing').map((f) => [f.location, f.check ?? 'fail']), [[`p.html:${visibleLine}`, 'fail']], name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// An escaped backslash then a plain space: `.a\\ ` hides class `a\`, and a later rule shows the container again.
// The visible unnamed button on line 3 must be reported, in the audit and in the agent task.
test('a later rule shows what an escaped-backslash class hides: the visible button is reported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-page-'));
  try {
    writeFileSync(join(dir, 'p.html'), '<!doctype html><html lang="en"><head><title>Tea</title><style>.a\\\\ {display:none}.keep{display:block}</style></head><body><main><h1>Tea</h1>\n<div class="a\\ keep">\n<button id="probe"></button></div>\n<button id="other">Go</button></main></body></html>');
    execFileSync('node', [join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', 'p.html'], { cwd: dir, stdio: 'pipe' });
    const audit = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
    assert.deepEqual(audit.findings.filter((f) => f.key === 'button-name-missing').map((f) => [f.location, f.check ?? 'fail']), [['p.html:3', 'fail']]);
    execFileSync('node', [join(SCRIPTS, 'generate-report.mjs'), 'audit.json', '--output', 'report.html', '--agent-output', 'task.json'], { cwd: dir, stdio: 'pipe' });
    const task = readFileSync(join(dir, 'task.json'), 'utf8');
    assert.match(task, /p\.html:3/);
    assert.match(task, /button-name-missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A label inside MathML is not an HTML label: Chromium gives both controls an empty name
// (element.labels holds only the empty outer label), so each is still reported.
test('a wrapping label inside MathML names nothing: the control is still reported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-page-'));
  try {
    const page = (control) => `<!doctype html><html lang="en"><head><title>Tea</title></head><body><main><h1>Tea</h1>\n<label for="f"></label><math><label for="f">Tea<mtext>${control}</mtext></label></math>\n<label for="g">Milk</label><input id="g"></main></body></html>`;
    for (const [control, key] of [['<input id="f">', 'input-label-missing'], ['<button id="f"></button>', 'button-name-missing']]) {
      writeFileSync(join(dir, 'p.html'), page(control));
      execFileSync('node', [join(SCRIPTS, 'static-audit.mjs'), '--output', 'audit.json', 'p.html'], { cwd: dir, stdio: 'pipe' });
      const audit = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
      assert.deepEqual(audit.findings.filter((f) => /name-missing|label-missing/.test(f.key)).map((f) => [f.key, f.location, f.check ?? 'fail']), [[key, 'p.html:2', 'fail']], control);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The label index must answer as a label-by-label scan did.
test('labels by id: the wrapping label with for, a second label, and an empty one', async () => {
  const { parsePage } = await import(pathToFileURL(join(SCRIPTS, 'page-model.mjs')).href);
  const has = (html) => { const p = parsePage(html); return p.hasLabel(p.elements.find((el) => el.tag === 'input')); };
  assert.equal(has('<label for="a">Tea <input id="a"></label>'), true);
  assert.equal(has('<label for="a"><input id="a" title="x"></label>'), false);
  assert.equal(has('<label for="a"><input id="a" title="x"></label><label for="a">Tea</label>'), true);
});

test('the stylesheet limits count the page and its shadow trees together', async () => {
  const { parsePage } = await import(pathToFileURL(join(SCRIPTS, 'page-model.mjs')).href);
  const list = (n, of) => Array.from({ length: n }, (_, i) => of(i)).join('');
  // Matching steps: each tree alone spends half the budget. The last selector leaves 1, 0 or -1 steps.
  const p = '<p></p>'.repeat(4494);
  const rules = `p${'[a]'.repeat(246)}{display:none}`.repeat(44);
  const steps = (k) => `<!doctype html><html><head><title>T</title><style>button::before{content:"Tea"}${rules}</style></head><body><button></button>${p}`
    + `<div><template shadowrootmode=open><style>${rules}i${'[a]'.repeat(k)}{display:none}</style>${p}<i></i></template></div></body></html>`;
  for (const [k, unread] of [[5, false], [6, true], [7, true]]) {
    const page = parsePage(steps(k));
    assert.equal(page.stylesUnread, unread, `steps, k=${k}`);
    assert.equal(page.isNamed(page.elements.find((el) => el.tag === 'button')), !unread, `the name from CSS is withdrawn with the styles, k=${k}`);
  }
  // Pairs looked at and entries stored: half the limit in the page, half in one shadow tree, then one more.
  const halves = {
    pairs: [`${list(1000, (i) => `,p.c${i}`).slice(1)}{${list(1000, (i) => `content:attr(d${i});`)}}`, 'p{content:attr(extra)}'],
    stored: [`${list(1000, (i) => `,.c${i}::before`).slice(1)}{${list(100, (i) => `content:attr(d${i});`)}}`, '.extra{display:block}'],
  };
  for (const [name, [css, extra]] of Object.entries(halves)) {
    const page = (more) => parsePage(`<!doctype html><title>T</title><style>${css}</style><button></button><div><template shadowrootmode=open><style>${css}${more}</style></template></div>`);
    assert.equal(page('').stylesUnread, false, `${name}: exactly at the limit is still read`);
    assert.equal(page(extra).stylesUnread, true, `${name}: one more in the second tree is over the page's limit`);
  }
});
