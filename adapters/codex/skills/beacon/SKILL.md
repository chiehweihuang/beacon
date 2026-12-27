---
name: beacon
description: "Use Beacon accessibility + AEO review in Codex. Trigger when the user asks for accessibility, a11y, WCAG, inclusive design, UI/UX audit, legal accessibility risk, AEO / answer-engine optimization, schema/meta/AI-crawlability, or when reviewing/building UI where accessibility matters."
---

# Beacon

Use this skill to add Beacon's accessibility + AEO lens before, during, and after UI work. It is standalone; use other installed design skills only when they are relevant to the user's request.

The user-facing interface is a plain-language request or skill invocation, not the command line. Bundled scripts are internal repeat-testing helpers Codex may run when useful.

## Modes

1. **Guide before code**：when designing layout, forms, navigation, modals, color, typography, motion, responsive behavior, or component patterns.
2. **Advisor during code**：when editing HTML, CSS, JSX, TSX, Vue, Svelte, SwiftUI, Android Compose, Flutter, React Native, or UI-like JS/TS.
3. **Inspect after code** — For an audit, repair pass or retest, start with [the inspection workflow](../../references/beacon-inspect.md). Read its detailed references only when the relevant situation arises.

Beacon's Codex package does not install a PostToolUse hook. Apply advisor mode explicitly when UI files are created or edited.

## Quick Workflow

1. Identify scope: page, component, entire project, live URL, or design mockup.
2. Default standard: WCAG 2.2 AA.
3. Default jurisdictions when relevant: US ADA, EU EAA, Japan JIS, Taiwan, Canada ACA, Australia DDA.
4. Run the strongest available checks:
   - Static review with file reads and `rg`.
   - Browser review with Playwright when a dev server / live page is available.
   - Keyboard path test for primary flow.
   - Screenshot checks at desktop and 320px mobile width.
5. Report findings as user-impact first, criterion second.

For substantial rendered UI work, run the bundled `design-qa.mjs` gate. At the full level it records the eight-viewport light/dark screenshot matrix, horizontal overflow, crushed primary text columns, forbidden font fallbacks, and browser errors in machine-readable JSON. Its machine pass is not human visual approval; actual 200% browser zoom, dead space, supported locales/states, and visual quality remain explicit manual checks.

## Categories

- Contrast
- Keyboard
- Screen reader
- Forms
- Media
- Motion
- Touch target
- Cognitive load / dark patterns
- Responsive reflow
- Agent / AEO: schema, metadata, heading outline, AI-crawlability

## Reference Loading

Resolve the Beacon plugin root as the directory two levels above this `SKILL.md`. Load only the reference needed; the paths below are relative to this file:

- Full design guidance: `../../references/beacon-guide.md`
- During-code advisor rules: `../../references/beacon-advisor.md`
- Live, dynamic, blocked or partially captured pages — `../../references/inspect-browser.md`
- Detailed category checks and repair patterns — `../../references/inspect-checks.md`
- Merges, reader tasks and scoring — `../../references/inspect-evidence.md`
- Local records, disputes and statements — `../../references/inspect-handoff.md`
- Optional tools and CI — `../../references/inspect-integrations.md`
- WCAG criteria: `../../references/wcag-quick.md`
- Component patterns: `../../references/patterns.md`
- Disability categories: `../../references/disabilities.md`
- Legal context: `../../references/legal-brief.md`
- Cases: `../../references/cases.md`
- Document accessibility: `../../references/documents.md`
- Auth-detect false-positive validation: `../../references/auth-detect-fp.md`
- PDF-detect false-positive validation: `../../references/pdf-detect-fp.md`

## Goal / Skill Workflow

When the user asks to run Beacon, repeat Beacon, or keep testing accessibility during UI iteration:

1. Treat this skill as the operating contract.
2. Run advisor checks after touching UI files.
3. For substantial UI work, produce a repeatable audit artifact.
4. Use LLM review for judgment that scripts cannot verify.
5. Report only the findings and residual risk the user needs.

User-facing prompt examples:

```text
Use beacon on this UI change and keep iterating until no blocking accessibility issues remain.
```

```text
Run the Beacon goal on this page: design guidance, implementation review, static baseline, then tell me remaining risks.
```

```text
每次你改 UI，都用 beacon 做 advisor review；完成後產出 accessibility summary。
```

See `../../references/goal-workflows.md` for reusable goal patterns.

## Internal Repeat Testing Helpers

Keep the shell working directory at the project being reviewed so project-relative inputs and outputs resolve correctly. Resolve `<beacon-plugin-root>` from this file, then run the advisor on touched files:

```text
node "<beacon-plugin-root>/scripts/advisor.mjs" path/to/file.tsx
```

For inspection, use the check, repair, retest and evidence steps in [the inspection workflow](../../references/beacon-inspect.md). Keep the private output folder outside the scanned paths and preserve each round. The scripts are helpers. An audit or a generated task grants no permission to change, share or publish anything.

If Node.js is unavailable, continue manually and disclose that the automated baseline was not run. Never invent scores, claim human verification from browser measurements or use a machine pass as a certificate.

See `../../references/repeat-testing.md` and `../../references/goal-workflows.md` for project workflows.

## Output Rules

- Findings first, ordered by severity.
- Name who is affected, not just which rule fails.
- Prefer native semantic HTML before ARIA.
- State what was checked and what could not be verified.
- For code work, make the smallest patch that fixes the issue.
- For design work, give the accessible pattern before decorative styling.
- For repeated testing, preserve the audit JSON, HTML report and agent task in a fresh private folder per round. A project-local generated folder works only when outside the scanned paths.
