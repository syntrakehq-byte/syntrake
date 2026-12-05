# Revisão de inteligência — 2026-12-05

Baseline: c547e6a03c32bf0ccd5f2d9dabc124bda2fc30b9, consolidated PR 170, 22/22 workflows passed. This revision is a focused corrective review, not certification of every intelligence module.

## Corrected
- Common-equity DCF applies the same verified capital bridge to the central-path stress grid, not just the three base scenarios. Entry/exit research signals must clear the applicable threshold under both scenario families. Nonpositive stress equity fails closed. The independent numerical crosscheck recomputes each grid cell and stress margin; conditional comparison uses the conservative combined margin. This is deterministic sensitivity, not probabilistic uncertainty.
- Direct DCF no longer accepts annual statements older than the 450-day limit already used in the orchestration. Distinct annual periods may not use the same revision identifier.
- Strategy selection requires completion of the training month before model freeze; confirmation rejects reused run and period evidence identifiers. Monthly sampled drawdown is not the true intramonth maximum. No claim that these structural checks prove authenticated historical evidence.

## Tests and unresolved acceptance
Regressions for fragile entry/exit, numerical crosscheck, stale financial statement, duplicate annual revision, model-freeze look-ahead and confirmation evidence reuse. CI must pass on the exact new SHA. The last authenticated Preview was not this revision. Still required: complete canonical identities, lawful complete corporate-action and benchmark histories, calibrated assumption evidence, genuine point-in-time strategy results, authenticated mandate and independent validation, end-to-end account test. Portfolio optimizers and other intelligence modules have not undergone full external scientific certification in this patch. No new engine, risk limit relaxation, order authority, production mutation or manual deployment.
