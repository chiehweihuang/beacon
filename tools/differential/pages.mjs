// Seeded malformed pages for the Chromium differential check (env SEED, N). Same seed, same pages.
const seed0 = Number(process.env.SEED || 1), N = Number(process.env.N || 300);
const rng = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const TAGS = 'div p span a h1 h2 h3 h5 table caption colgroup col thead tbody tfoot tr td th ul ol menu li form svg g foreignObject math mtext template select section b nobr dialog label'.split(' ');
const ROOT = ['html', 'head', 'body'];
const SEL = ['.x', 'body button', 'tbody button', 'html>body>button', 'body>.y button', 'table>tbody>tr>td button', 'body .x', 'h3 button', 'body>h3 button', 'td button', 'div button', 'body>div button', 'button', 'body body button', 'caption button', 'tbody .y', 'html>button', 'span button', 'li button', 'body>button', 'form button', 'p button', 'a button', '.y>button', 'body>table button', 'head~body button'];
const B = '\n<button></button>';
// Shapes four reviewers found by hand; random context goes around them.
const FRAG = ['<svg><html></html></svg>', '<h2><form><span></form><h3>Tea', '<table><tr><td>Tea</td></tr><caption>', '<div><template shadowrootmode="open"><body hidden class="y"></body></template></div>',
  '<div><template shadowrootmode="open"><style>button{display:none}</style>', '<div><template shadowrootmode="closed"><style>.x{display:block}</style>', '<table><colgroup><col><tr><td>', '<head></body>', '</body><body class="y">', '<p>x</p><body class="y">', '<h2 class="x">Old<h3>', '<a href="/t" class="x">Old<div><a href="/u">', '<table><thead hidden><tr><th>H<colgroup><col><tbody><tr><td>', '<button>Save</button>', '<button hidden></button>', '<button aria-hidden="true"></button>', '<li>Tea</li>'];
const ATTR = [' hidden', ' aria-hidden="true"', ' inert', ' style="display:none"', ' style="display:block"'];
export default Array.from({ length: N }, (_, n) => {
  const r = rng(seed0 * 100003 + n), pick = (l) => l[Math.floor(r() * l.length)];
  const css = Array.from({ length: 1 + Math.floor(r() * 3) }, () => `${pick(SEL)}{display:${r() < 0.6 ? 'none' : 'block'}}`).join('');
  let html = r() < 0.7 ? '<!doctype html>' : '';
  if (r() < 0.3) html += '<html lang="en">';
  if (r() < 0.3) html += '<head>';
  html += `<title>T</title><style>${css}</style>`;
  if (r() < 0.2) html += '</head>';
  if (r() < 0.4) html += '<body>';
  const len = 2 + Math.floor(r() * 9), at = Math.floor(r() * (len + 1));
  for (let i = 0; i < len; i++) {
    if (i === at) html += B;
    const q = r();
    if (q < 0.12) html += `<${pick(ROOT)}${r() < 0.3 ? ' class="y"' : ''}>`;
    else if (q < 0.22) html += `</${pick(ROOT)}>`;
    else if (q < 0.40) html += `</${pick(TAGS)}>`;
    else if (q < 0.55) html += pick(FRAG);
    else { const t = pick(TAGS); html += `<${t}${t === 'template' && r() < 0.6 ? ' shadowrootmode="open"' : ''}${t === 'a' ? ' href="/t"' : ''}${r() < 0.35 ? ` class="${pick(['x', 'y'])}"` : ''}${r() < 0.08 ? pick(ATTR) : ''}>${r() < 0.4 ? 'Tea' : ''}`; }
  }
  if (at >= len) html += B;
  return [`s${seed0}-${n}`, html];
});
