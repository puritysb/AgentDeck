# 2026-12-19 — What a passing pre-release receipt covered

At `95363dbfa`, 122 of the 123 committed verification receipts used the
`full` tier. We could recover the catalog at the recorded commit for 111
of them. Comparing step IDs against that commit’s catalog showed that 21
receipts omitted steps and 20 of those reported a pass. The
[December 5 receipt](verification/receipts/2026-12-05-8b90475.json) listed
8 of 34 steps. We cannot infer whether someone ran the others separately.

The [December 16 receipt](verification/receipts/2026-12-16-3a22bf1.json)
listed all 34 steps. It recorded 28 passes, two skips and four pending lab
checks. A count of 34 alone would hide those six outcomes. Comparing every
historical receipt with today’s catalog would also misclassify runs made
before new checks existed.

Keep the old receipts unchanged. New receipts carry a digest of the catalog,
the plan for the requested tier, the selection and any missing results.
[Build Health](scripts/generate-html-report.py) can then distinguish missing
evidence from a recorded skip. See the [verification guide](docs/testing.md#verification-tiers).
