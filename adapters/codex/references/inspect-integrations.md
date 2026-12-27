# Optional cross-checks and CI

These checks supplement Beacon. Run only installed, authorized tools against in-scope content. Never download a dependency, inject third-party code into a page, configure a hook or change a pipeline just because an example mentions it. Never expose a private URL or page to an outside service.

## axe and source lint

Use a trusted local axe-core integration for additional checks such as ARIA validity. Keep violations, passes, incomplete and inapplicable results distinct. An axe run alone cannot prove contrast coverage. Verify that color contrast was actually decided. Keep selectors, snippets, engine and state private. Compare locations with Beacon before using the [merge rules](inspect-evidence.md). Preserve unresolved differences in the handoff. Use the project's installed JSX accessibility lint configuration where available.

## Performance and search

When requested and available, run Lighthouse in a separate cold browser session. The warm, rendered Tier 2 page must not share that load. Use the same form factor, throttling and comparable machine load for comparisons. Only performance, best practices and SEO belong in this supplement. Never fold Lighthouse into Beacon's accessibility score.

```text
lighthouse "<url>" --only-categories=performance,best-practices,seo --output=json --output-path="<round>/lh.json" --quiet
node "<plugin>/scripts/lighthouse-extract.mjs" "<round>/lh.json" --output "<round>/lh-summary.json"
```

The optional `--merge` mode edits its destination in place. Use only a fresh copy of the audit when a combined report is requested. Retain the originals. Report performance variation and cross-cutting causes as directional evidence.

## Requested CI configuration

Draft for the repository's existing runner and shell. Use the project's pinned tools and browser. Configure an approved `PLAYWRIGHT_MODULE_PATH` when needed. Reuse the same scope, levels and private output boundaries as inspection. For GitHub Actions or GitLab CI, invoke the bundled scripts and retain the JSON and screenshots privately. A successful scan process may still contain failures or missing viewports. Check the actual findings, coverage and capture errors. Compare like with like and surface any change to the engine or target.

A local pre-commit check can use the existing accessibility linter. CI may also use its installed axe CLI as an independent signal. Neither replaces the browser checks or human retest. Do not activate hooks, publish artifacts or change enforcement without permission.
