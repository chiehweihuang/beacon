# Browser checks

## Before loading a page

Use the supplied local page first. Resolve an authorized live target with an isolated browser. Use permitted read-only fetch tools only for equivalent evidence, respecting network, credentials, data and cost limits. An approved rendering service such as Firecrawl can help identify dynamic content, but extracted Markdown loses semantics and layout. A raw response from curl or WebFetch cannot show the interactive state. Never transmit local snapshots, private URLs, sessions or credentials. For untrusted captures, isolate file and network access as well as the profile. A local HTML file can request other resources.

Check the final URL, status, expected content and visitor task before judging. If the target is unavailable, record `unable_to_fetch` in the run notes. Mark `bot_protected` only with evidence of an interstitial. Record login walls, redirects, errors and unexpected content separately. Stop at access controls. Do not score or file these pages as the intended target. Preserve the original evidence without editing its metadata.

## Determine what rendered

Three or more of these hints suggest client rendering. Inspect the actual content before drawing conclusions.

- `<body>` contains only a single `<div id="root">` or `<div id="app">` or `<div id="__next">`
- Total visible text content < 200 characters
- HTML size > 100KB but text content < 1KB (bloated JS, no content)
- `<noscript>` tag present with fallback content
- Framework-specific markers such as `data-reactroot`, `ng-app`, `data-v-`, `__NEXT_DATA__`

Treat a mostly empty shell as insufficient. If you can compare content, less than 40% visible in source needs live review, 40–80% warrants explicit gaps, and even a largely complete source cannot establish interaction behavior. Never invent a percentage or change the engine's coverage-derived confidence. Capture the authorized rendered DOM after hydration and scan that private snapshot separately with a distinct scope, retaining both versions. A snapshot cannot establish computed colors, keyboard behavior or consent-dependent states.

For training material, identify intentionally bad examples using the surrounding lesson, labels, before/after controls, `data-a11y-demo`, `data-demo`, simulation markers and demonstration disclosures. Exclude only confirmed examples by isolating the intended scope before scanning. Document exclusions and the lesson. If they cannot be separated, disclose the mixed scope. Never erase a scored finding or exclude the real teaching interface.

## Select a level and verify capture

Both `tier2-audit.mjs` and `design-qa.mjs` accept `--level`. Use `full` for explicit inspection. Verify what actually ran, even if the host has a UI hook.

| Level | Viewports (CSS pixels) | Schemes |
| --- | --- | --- |
| quick | 360×780, 1280×900 | light |
| feature (Tier 2 default) | quick plus 320×720, 768×1024 | light, dark |
| full (Design QA default) | feature plus 390×844, 744×860, 844×390, 1920×1080 | light, dark |

Phones, the tablet and the foldable use mobile emulation. 320 is a reflow width. Neither emulation nor a screenshot replaces real-device checks or actual 200% browser zoom. Design QA checks page and console errors, overflow, crushed text and font fallback. Examine the screenshots, error records and missing captures even on a machine pass.

Playwright discovery checks `PLAYWRIGHT_MODULE_PATH` first (a bad explicit value stops resolution), then the caller's project and known global installs. Use only available, authorized installations. Tier 2 measures contrast and touch. Check `metadata.viewports_failed` and `summary.by_viewport` for missing or errored rows, actual samples and schemes. If unavailable, retain static and manual evidence with explicit gaps. Explain uncovered contrast using the recorded cause, including image or gradient, pseudo-element, shadow, non-ancestor paint or a dark default canvas. A successful launch alone proves no measurement.

## Exercise states

Use the available browser or Playwright tools. Inspect the accessibility tree and capture the current state. Tab and Shift+Tab through the task. Check Enter, Space, Escape, visible focus and restore focus after a modal closes. Open menus, dialogs and disclosures, trigger safe validation errors with synthetic data, and wait for async updates. Verify field association, error announcements, `aria-invalid` and recovery. Do not trigger a real transaction. For each important state repeat the relevant contrast, keyboard and reflow checks and save separate evidence. A fresh CLI page load may reset the state. Verify it before attributing results.

Record the target, accessible name, bounds, focus visibility, overlap, order and whether traversal reached the end or wrapped. `node "<plugin>/scripts/focus-flow.mjs" "<trace.json>"` is a console aid only. A fixed Tab limit can mimic a trap, and selectors include elements that cannot be tabbed to. **Never merge these guesses into scoring.** Confirm by walking the path. Check reflow at 320 CSS pixels, actual browser zoom at 200%, both themes, relevant languages and visual quality. Keep missing states explicit.
