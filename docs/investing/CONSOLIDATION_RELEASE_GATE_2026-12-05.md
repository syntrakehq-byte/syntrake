# Investing consolidation and release gate — 2026-12-05

Consolidated candidate from PR #170 `2d3463a9406851a3f4630668b54a2b1d8b6f3053` and main `491b97ad71a70313676b50375ca8042f5df19857`.
The two main-only commits are tree-identical to their merge base `5c6a4c41b6da48ce9804bbd8b5b4f6059e484f3a` (verified Git tree entries, no missing content). Preserve both histories; do not rewrite or force-push main. Use PR #170 as the single cumulative review against main after this merge commit. Earlier stacked drafts remain evidence until cumulative review and merge; no bulk closing or blind merge.

## Repair and reuse
- Explicit typed opportunity comparison rows; null-safe confirmation assertion; reject reversed history clock and malformed registry entries.
- Recover exact directed FX multiplication from G2-B (PR #77/#85 `92677a07690d85fe8495976b96eaff8c5aea9ff3`) into one shared Market Core arithmetic implementation, used by the existing Investing declared-cash observation path. Preserve minor-unit half-up rounding, directed currency semantics and unavailable states. Tests cover large integers and cross-currency decimal scales.
- Do NOT restore the old G2-A/G2-C SQL reader permissions or G2-D SECURITY DEFINER unchanged. Existing R3-B market_core_reader has direct raw-table SELECT; a filtered RPC alone does not enforce masked/expired rights. The old corporate-action adjustment differs from total-return reconstruction. Review roles, source identity, bitemporal revisions, licensed storage, and event normalization before selectively recovering these contracts. No parallel Market Core or false coverage grants.
- No production/Preview database modifications, no secret changes, no manual deployment; automatic branch builds may occur.

## Cumulative acceptance
1. Exact consolidated SHA, all PR-to-main workflows including Market and News, typecheck/lint/build and PG17 tests. Resolve failures (including independent external-source failures) explicitly.
2. Recover prior history/FX/calendar/action data contracts selectively under the existing shared gateway; one least-privilege read boundary and verified source rights, no guessed dates or invented actions.
3. Prove real market history including correct final session, generic identity, corporate actions and a benchmark. Current Preview is intentionally on-demand and persistence disabled; licensed source coverage still missing.
4. Only then bind canonical price/capital and calibrated assumptions to valuation, compare strategies against a passive reference using sealed causal historical evidence, and connect personal mandate/risk to decisions.
5. One exact-SHA isolated Preview release, cumulative functional receipts, genuine owner session; signed two-user isolation issue #47 remains a separate external-launch gate. Production approval is not implied by green tests, no orders or live broker action.
