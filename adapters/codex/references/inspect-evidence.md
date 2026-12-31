# How to read and attach evidence

## Reproducible findings and separate observations

Save each artifact before attaching evidence. Use a new output name, retain the same scope and inputs, and choose the same merge policy in both rounds. For a reproducible date use `--date YYYY-MM-DD` or a fixed `SOURCE_DATE_EPOCH`. Do not edit the audit. Do not count a browser launch as a pass.

- `--merge-findings` accepts one complete Tier 2 artifact or a findings array (also `{"findings":[...]}`). Do not repeat the flag, the last value wins. Keep the native artifact intact to preserve viewport provenance. Keep other sources separate if merging would duplicate evidence, lose provenance or drop locations. Attach the browser run only to its own page and state.
- Each finding is an object such as `{"category":"keyboard","wcag":"2.4.7","title":"…","location":"…","description":"…","fix":"…","check":"fail"}`. The criterion key is `wcag`; with any other name the severity matrix and the life-safety gate do not apply, and no warning is printed. Give observed evidence and an explicit `check`. Use `pass` only for verified checks, `fail` for confirmed defects, and `review` for uncertainty. Missing check defaults to fail. Unknown checks or categories can be skipped with a warning. Inspect stderr, merged counts and any skipped items. A single pass or fail can change coverage and score. Do not merge focus-flow output, raw axe results, AEO guesses or a model's opinion.
- For semantic usefulness, reading order, cognitive load or other subjective judgment, use `--llm-judgment "<observations.json>"` with a JSON array of objects such as `{"observation":"The two actions sound alike","category":"forms","criterion":"3.3.2","note":"Ask the owner"}`. The script copies these into the unscored `llm_judgment` block. Keep text private. No model call is required.
- A report groups similar findings. Reconcile the task with the full audit, especially where multiple sources share a rule ID. Check instances and evidence separately when counts, severity or fixes disagree. Do not infer a confirmed failure from a severity label alone.

## Reader tasks

An accessibility tree and focus path reveal what a browser exposes. Outcomes remain separate from the machine verdict, even when a reader completes a task. Use public HTTP(S) citations only when appropriate. This illustrative contract uses no real user data.

```json
{
  "intent": {
    "purpose": { "zh": "申請服務", "en": "Apply for a service" },
    "audience": { "zh": "申請人", "en": "Applicants" },
    "source": "page",
    "confidence": "medium",
    "sources": [
      { "type": "page", "label": { "zh": "服務頁", "en": "Service page" }, "url": "https://example.com/service" }
    ]
  },
  "tasks": [
    {
      "id": "start-application",
      "goal": { "zh": "開始申請", "en": "Start an application" },
      "success_criteria": [
        { "zh": "找到開始按鈕", "en": "Find the start button" }
      ],
      "max_tabs": 24
    }
  ]
}
```

```text
node "<plugin>/scripts/reader-task-audit.mjs" --url "<page>" --task "<intent-task.json>" --output "<round>/reader.json"
node "<plugin>/scripts/static-audit.mjs" --scope "<scope>" --reader-evidence "<round>/reader.json" --output "<round>/with-reader.json" "<inputs>"
```

Add `--assessment "<assessment.json>"` to the reader command only when there are actual observations for those task IDs. Preserve any chosen Tier 2 merge and URL when rerunning static audit. Never feed reader data into `--merge-findings`. Distinguish completed, failed, ambiguous, blocked and not assessed. Record actual NVDA, VoiceOver and TalkBack separately. A missing capture means not run. A missing assistive technology test means not tested. Do not turn either into a score.

## Reading the machine score

The sole scoring source is `scripts/static-audit.mjs`. Read `metadata`, `summary`, `findings`, `legal_risk`, `remediation` and `testing_recommendations` from its actual output. Optional blocks depend on supplied evidence. Never generate an audit from a sample or apply the formula or matrix yourself.

- Use the reported state. `scored` requires at least one pass or fail. One or two such checks mean `thin: true`. Give that warning beside the score. Review alone gives `not-machine-checkable` and no evidence gives `not-applicable`, both with `score: null`.
- Review carries no penalty. Confirmed failures contribute to the base ratio, with severity penalties capped at three instances per key per category. Script weights are in `summary.category_weights`. The overall result uses scored categories only. Coverage is their share of total weight, never a percentage of WCAG or a probability of accessibility. The `agent` category is the sole machine AEO measure.
- Quote `summary.score_bands`, `metadata.confidence_level`, evidence gaps and `summary.life_safety_flag` as emitted. Confirmed critical flashing risk (2.3.1) caps the overall score at 49. Surface this first. The AAA motion advisory (2.3.3) cannot offset it. Retired site archetypes, estimated WCAG coverage and unpublished benchmarks must not be quoted as calibration.
- Keep direct fixes, human verification and non-normative design advice separate. The scanner assigns `action` from `check` and the advisory suffix. A rule's historical precision does not verify a particular result. Only the task's authorized `fix` instances can be repaired on that evidence.

### Severity lookup

The engine's `SEVERITY_MATRIX` takes precedence over a submitted severity. This table explains its assignments. Never change a score or promote an uncertain result.

| WCAG | Criterion | Mandated Severity | Reason |
|------|-----------|-------------------|--------|
| 1.1.1 | Text Alternatives (missing alt) | **critical** | Level A — presence of `alt` attribute is static-detectable |
| 1.2.2 | Captions (Prerecorded) | **critical** | Level A — `<video>` without `<track kind="captions">` is static-detectable |
| 1.3.1 | Info and Relationships | **critical** | Level A — structural markup failures (unlabeled inputs, missing `<th>`, etc.) are static-detectable |
| 1.3.6 | Identify Purpose | **tip** | Level AAA — never critical or warning |
| 1.4.1 | Use of Color | **critical** | Level A — color-only state indicators detectable from static HTML |
| 1.4.2 | Audio Control | **critical** | Level A — `<audio autoplay>` without controls is static-detectable |
| 1.4.3 | Contrast (Minimum) | **warning** | Level AA — never critical, even when ratio is confirmed |
| 1.4.4 | Resize Text | **warning** | Level AA |
| 1.4.10 | Reflow | **warning** | Level AA |
| 1.4.11 | Non-text Contrast | **warning** | Level AA |
| 1.4.12 | Text Spacing | **warning** | Level AA |
| 2.1.1 | Keyboard (no-keyboard div/span onclick) | **critical** | Level A — div/span with onclick but no keyboard handler is static-detectable |
| 2.2.2 | Pause, Stop, Hide (autoplay) | **critical** | Level A — `autoplay` attribute on media elements is static-detectable |
| 2.3.1 | Three Flashes or Below Threshold | **critical** | Level A — LIFE-SAFETY — always critical regardless of confidence |
| 2.4.1 | Bypass Blocks (skip links) | **warning** | Level A but absence of skip links requires runtime verification to confirm complete absence |
| 2.4.2 | Page Titled | **critical** | Level A — empty or missing `<title>` is static-detectable |
| 2.4.7 | Focus Visible | **warning** | Level AA |
| 2.4.11 | Focus Not Obscured (Minimum) | **warning** | Level AA |
| 3.1.1 | Language of Page | **critical** | Level A — missing `lang` on `<html>` is static-detectable |
| 3.3.2 | Labels or Instructions | **critical** | Level A — visible label absence is static-detectable |
| 4.1.2 | Name, Role, Value (missing labels/names) | **critical** | Level A — unlabeled interactive elements detectable from static HTML |

## Jurisdiction and limitations

Use [legal context](legal-brief.md) for the requested jurisdictions. Map the actual criteria and technical evidence. Do not use warning counts as a risk estimate. A `legal_exposure` string or a mapped criterion does not establish applicability or compliance. Verify current law, Taiwan certification, seal and version claims independently before asserting them, or leave them open. Keep any requested AAA review separate from the engine's web AA baseline.
