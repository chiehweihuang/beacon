# Private handoff and disputed findings

## Local record

Keep the report and any optional summary beside the private round evidence. Use only files within the user's authorized boundary. In a sandbox or read-only assignment, do not touch the real ledger. Report a skipped entry rather than pretending it was saved.

For a normal inspection with local ledger access, append **one** JSON line to `~/.beacon/usage.jsonl`, creating the private directory if needed. Preserve every existing line. Use the actual date, engine fingerprint, project basename, measured score, coverage, category states and finding counts. The examples describe the format. Do not copy these values.

```json
{"type":"inspect","date":"2026-07-22","engine":"beacon-static-audit@9+ruleset.…","project":"<project dir basename>","score":72,"coverage":55,"states":{"contrast":"not-machine-checkable"},"finding_keys":{"image-alt-missing":4,"link-name-missing":2}}
```

For each user-disputed finding in any language, append an `fp-report` line in the same local ledger with engine, rule, location, a minimal safe snippet and the reason. Keep credentials, private values and unrelated context out. A dispute does not establish ground truth. Tell the user what was recorded locally, or why recording was skipped. Offer the separate upstream route only as an option.

```json
{"type":"fp-report","date":"2026-07-22","engine":"…","key":"input-label-missing","location":"src/Form.tsx:88","code_before":"<the flagged snippet>","user_reason":"input is wrapped in a <label>"}
```

Usage history stays local, separate from the project. It can be removed by its owner without affecting Beacon. Neither a ledger nor a local summary authorizes telemetry or transfer.

## Optional upstream report

1. Only if the user wants to share, prepare a minimal reproduction with engine and rule key. Replace all real text and attribute values including alt, labels, ID targets, title, placeholder, value, name, classes, data attributes and complete href/src URLs including queries. Use synthetic IDs, example domains and generic words. Generalize the reason without copying raw user wording. Omit paths, projects, scores, names, credentials and the original ledger.
2. Show the entire sanitized payload verbatim. Explain that this is everything that would be shared, nothing else. GitHub requires an account and is pseudonymous. Wait for explicit confirmation before opening or prefilling the [issue form](https://github.com/chiehweihuang/beacon/issues/new?template=fp-report.yml). Submission requires its own authority. If declined, stop. Nothing leaves the machine.
3. For a requested follow-up, suggest the next retest based on impact. Offer local tasks, prioritized fixes or an issue draft within scope. Never file issues or change a repository on the authority of a generated task.

## Accessibility statement

If requested, draft a local statement using the organization's name, standard and target level, assessment date, actual methods, known limitations, planned remedies and a verified feedback contact. Use the organization's template when supplied. Leave missing details open. Separate planned testing from observed results and avoid certification claims. See the W3C WAI guidance on developing an accessibility statement when external reference access is authorized.
