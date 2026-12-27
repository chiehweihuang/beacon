# Manual checks and repairs

Record location, affected visitors, criterion, observed evidence, severity from the tool when available, and a specific repair. Mark verified outcomes and unknowns separately. Use [WCAG by scenario](wcag-quick.md), [disability impacts](disabilities.md), [component patterns](patterns.md) and [examples](cases.md) when needed. Preserve visual identity and equivalent interaction. Treat design suggestions as choices unless a confirmed barrier requires a change.

## Color & Contrast (`contrast`)
- Text contrast >= 4.5:1 (AA) or >= 7:1 (AAA)
- Large text contrast >= 3:1 (AA) or >= 4.5:1 (AAA)
- UI component contrast >= 3:1
- Information not conveyed by color alone
- Cross-test `prefers-contrast: more` and dark mode. Check bold text where available
- Check the resolved foreground and background variables in each theme
- For `tier2-contrast-unresolvable`, preserve the specific cause from `description` in the summary. The shared report text covers several possible causes.

## Keyboard Navigation (`keyboard`)
- All actions keyboard reachable, including composite widgets with arrow keys
- Focus order matches visual order
- Focus indicator always visible (`:focus-visible`)
- No keyboard traps
- Focused element not obscured by sticky headers/footers (2.4.11)
- Modal dialogs trap focus correctly, Escape closes
- Skip links or landmark navigation present

## Screen Reader (`screenreader`)
- Page has descriptive `<title>`
- Landmarks present (`<header>`, `<nav>`, `<main>`, `<footer>`)
- Headings reflect the actual hierarchy. Investigate skipped levels
- All images have appropriate alt text
- All form inputs have associated labels
- All buttons have accessible names
- Dynamic content updates announced (aria-live)
- Language attribute set on `<html>`
- Check that navigation markers such as `:::` have a meaningful label

## Forms (`forms`)
- Every input has visible, associated `<label>`
- Required fields indicated (not by color alone)
- Error messages identify field and suggest correction
- Errors announced to screen readers
- No redundant entry required (3.3.7)
- Authentication doesn't require cognitive tests (3.3.8)
- `autocomplete` on personal data fields

## Media (`media`)
- Video has captions
- Audio has transcript
- Auto-playing media can be paused/stopped
- No content flashes > 3 times/second (LIFE-SAFETY)

## Motion & Animation (`motion`)

The reduced-motion signal under 2.3.3 is AAA and review-only. Never fold it into the AA score or legal mapping. Check actual flashing separately under the life-safety rule.
- `prefers-reduced-motion` respected
- `prefers-reduced-transparency` respected
- Time limits adjustable or removable
- Auto-moving content can be paused
- No `transition: all` with CSS custom properties

## Touch & Target Size (`touch`)
- Check the 24×24 CSS pixel threshold, spacing and applicable exceptions (2.5.8)
- Drag operations have single-pointer alternative (2.5.7)
- Multi-point gestures have single-pointer alternative
- Content not restricted to single orientation

## Cognitive (`cognitive`)
- Consistent navigation across pages
- Consistent identification (same function = same label)
- Help mechanism in consistent position (3.2.6)
- Clear, simple language where possible
- No dark patterns or guilt-inducing design
- Undo/confirmation for destructive actions

## Agent Operability & AEO (`agent`)

This category covers both assistive technology agents (screen readers) and AI agents (search engines, answer engines, LLM crawlers). Both rely on machine-readable semantic structure.

### Accessibility tree
- Accessibility tree properly exposes all interactive elements
- Semantic HTML used (not div-based UI)
- ARIA states reflect actual component state
- No hover-only content

### Answer engine optimization
- Schema.org structured data present (JSON-LD preferred): Article, FAQ, HowTo, Product, Organization, BreadcrumbList
- `<meta name="description">` present and descriptive
- Canonical URL set (`<link rel="canonical">`)
- Open Graph / Twitter Card metadata present
- Heading outline forms a coherent document structure (extractable as TOC)
- Content is in the HTML (not hidden behind JS-only rendering) — critical for AI crawlers that don't execute JS
- No `<meta name="robots" content="noindex">` on pages meant to be discoverable
- Sitemap.xml referenced or linked
- FAQ content uses both `<details>/<summary>` (a11y) AND FAQ schema (AEO)
- Tables have `<caption>` and `<th>` — AI agents extract tabular data for direct answers
- Internal links use descriptive anchor text (not "click here") — AI agents follow link context

## Responsive Design & Reflow (`responsive`)
- [ ] `<meta name="viewport">` present and does NOT contain `user-scalable=no` or `maximum-scale=1` (WCAG 1.4.4)
- [ ] Content reflows at 320px width without horizontal scrolling (WCAG 1.4.10 Reflow)
- [ ] Text resizable up to 200% without loss of content or functionality (WCAG 1.4.4)
- [ ] Allow overrides for line-height 1.5x, paragraph spacing 2x, letter spacing 0.12em, word spacing 0.16em (WCAG 1.4.12)
- [ ] No `minmax(Npx, 1fr)` without `min()` wrapper — causes overflow at narrow viewports
- [ ] Grid/flex layout adapts to single column at narrow viewports
- [ ] Images use `max-width: 100%` or responsive `srcset`/`sizes` — no horizontal overflow
- [ ] Tables reflow while preserving headers and relationships. Check any necessary two-dimensional presentation separately
- [ ] Navigation adapts for mobile (hamburger/disclosure pattern, not just hidden)
- [ ] Touch targets >= 44x44px on mobile (iOS/Android guideline, exceeds WCAG 24px minimum)
- [ ] No fixed-width elements that break layout below 320px
- [ ] `clamp()` or fluid typography used (not fixed `px` font sizes)
- [ ] Form inputs use appropriate `inputmode` for mobile keyboards (`numeric`, `email`, `tel`, `url`)
- [ ] Sticky/fixed elements don't obscure content at small viewports or when zoomed
- [ ] Orientation not locked — content works in both portrait and landscape (WCAG 1.3.4)
- [ ] Safe area insets respected on notched devices (`env(safe-area-inset-*)`)
- [ ] `prefers-reduced-data` considered for heavy media on mobile connections
- [ ] Tap delay eliminated (`touch-action: manipulation` or no 300ms delay via viewport meta)
- [ ] Use visible labels, appropriate `type` and `autocomplete` for mobile forms. Verify that guidance persists after typing

## Framework-Specific Fix Patterns

Tailor examples to the project's framework and verify them in context.

| Framework | Detection | Fix style |
|-----------|-----------|-----------|
| **React/Next.js** | `package.json` has `react` | JSX + hooks (`useRef`, `useEffect` for focus management) |
| **Vue** | `package.json` has `vue` | SFC template + `v-bind`, `@keydown` handlers |
| **Angular** | `angular.json` exists | Template + `[attr.aria-*]`, `(keydown)` bindings |
| **Svelte** | `svelte.config.js` exists | Svelte template + `bind:`, `on:keydown` |
| **Plain HTML** | No framework detected | Semantic HTML + vanilla JS event listeners |

Prefer native elements that already provide the required keyboard behavior.

## Common Misframings

| Common approach | More reliable approach |
|---------|------------------|
| `role="button"` on a `<div>` | Use native `<button>` -- includes keyboard handling for free |
| `tabindex="0"` on everything | Use native focus behavior and intentional focus targets |
| `aria-label` on non-interactive elements | Use visible text and a nameable role where supported |
| Hiding visually optional text that a reader still needs with `display: none` | Use a tested visually hidden style that preserves the accessible name |
| Color alone to convey meaning | Add icons, text labels, or patterns alongside color |
| Placeholder as only label | Always provide a visible `<label>` |
| `outline: none` without replacement | Always provide a visible focus indicator via `focus-visible` |
| Empty `alt=""` on informational images | Informational images need descriptive alt text |
| Skipping heading levels (h1 -> h3) | Restore the intended document outline |
| `onClick` without `onKeyDown` | Add keyboard support or prefer native elements |
| Ignoring `prefers-reduced-motion` | Wrap animations in `@media (prefers-reduced-motion: no-preference)` |
