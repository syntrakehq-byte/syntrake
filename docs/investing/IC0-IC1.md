# Investing consolidation and observation acceptance

Reviewed main f68b689810c61b4147dc0a5083e49013e6d4763a, 2026-11-28. The October R2 closure records first-owner production evidence on an earlier release. New releases require an exact SHA. There is no execution authority in this increment.

| Boundary on main | Reuse and constraints |
|---|---|
| investing-core/domain, contracts, server, portfolio | Integer money and quantity atoms, ledger invariants, owner membership, immutable finalized declarations, revision and comparison flows. Imports contain ISIN/MIC/currency and unverified quantities. |
| app/investing, app/api/investing, lib/workspace/investingOverview.ts | Profile, provisioning, account inspection, declaration and readback. Use server-derived Clerk identity. Overview counts describe structural state. |
| market-data-core | Shared daily consumer supports batches of up to 20, listing or directed FX. Quotes have market date and observation time. No durable price history entitlement or verified ISIN in dynamic quote. Historical warehouse, FX and corporate-action candidates need independent review. |
| news-core | PR 109 merged. N5 server reader verifies TLS, role and factual durability. Read both streams at one cutoff, preserve revision identifiers and lifecycle. Global events carry no implicit portfolio relevance. |
| supabase, CI | R2 exact-SHA gate and candidate migrations are distinct from deployed migration history. Aggregate queries observed 1 portfolio, 1 finalized import, 0 declared position rows and 22 visible fact revisions in production. G3 Preview initially had 24 visible fact revisions and no Investing schema. The seven IC1 Preview migrations subsequently installed R2-D and the receipt table. Postflight observed 20 RLS tables (19 forced), 24 distinct fact revisions at cutoff, zero future fact rows, zero portfolios, journals and receipts. Counts are observations, not integrated-run results. |
| Historical branches | PRs 72, 73, 75–85 open on inspection. #74 is an open issue. Check git ancestry and interfaces before porting any component. No evidence these candidates have been abandoned merely because they remain open. Issue 47 is open. |

## First component

Private Preview POST /api/investing/portfolio/observation with UUID query parameters portfolioId, snapshotId and observationId, same-origin request, verified owner, existing R2-D gates and INVESTING_OBSERVATION_APPROVED_SHA equal to deployment SHA. Requires the receipt candidate SQL in an isolated R2-D environment. The existing G3 Preview now contains this schema. A signed first-owner run is recorded below. The import detail page exposes the observation action under the same server gate as the handler. No production activation or schema change.

Read the immutable import before asking for FX. Choose server cutoff after receiving Market results. Read one bounded page per global News stream under that cutoff. Preserve explicit incomplete coverage. Four calendar days is a conservative maximum age for this indicative daily FX operation. Prices are never carried forward beyond the bound. Use current observations only. No historical backdating or portfolio NAV. Replayed calls read the stored coverage assessment; price estimates are transient. The receipt records version, source SHA, declaration, cutoff, currency outcomes and news revision references. Numerical FX replay requires explicit retention rights and versioned observations.

| Threat / invariant | Enforcement and proof |
|---|---|
| Foreign owner or fabricated holding | R2 actor and membership read before external queries; receipt SELECT/INSERT under forced RLS scoped to visible finalized snapshot. Signed external A/B still gated by #47. |
| Repeated observation / crash after commit | Unique snapshot and observation ID; concurrent conflict reads first commit. Retry can repeat provider reads before first commit. No financial postings. |
| Untrusted news instructions | Projection limited to revision metadata; no model, orders, credentials or permission changes in the response. |
| Missing price, ambiguous security, stale FX | Explicit unavailability; directed FX only, integer minor-unit rounding; unresolved security lines retained as count. |
| Retention and money | Receipt omits quote, estimated amount, news text and account value. Declared evidence never becomes buying power. |

## Dependencies and acceptance gates

| Stage | Input → deliverable | Acceptance / current evidence |
|---|---|---|
| IC0–1 | R2 + daily Market + N5 → current-time coverage receipt | A01 ledger, A02 tenancy, A03 cutoff, A04 identity, A05 data quality, A08 evidence. R2 historical plus candidate tests. A06/A07: first-owner joint live source proof recorded below; no general launch approval. |
| IC2 | Reconciled accounts, liquidity goals, versioned consent → investor mandate | A09 incompatible decisions rejected. R2 revisions are reusable inputs. |
| IC3 | Licensed point-in-time series, vintage and costs → versioned experiment | A16 reproduce out-of-sample results with predeclared benchmark; corporate actions, delistings, FX, cash flows and proxies identified. BLOCKED for empirical promotion without datasets. |
| IC4–5 | Fundamentals, ETF constituents, macro vintages, eligible listings and IC3 → theses and feasible allocations | A17 benchmark eligibility and promotion criteria, A24 truthful interface. Fundamental metrics depend on dated filings; ETF overlap on holdings; macro regimes on vintages; omit unavailable metrics. |
| IC6 | Mandate and reconciled snapshot → independent risk and short-lived authority | A10 enforced limits, A11 revocation including in-flight work, A25 segregated identities. |
| IC7 | Official broker capabilities and authorization → OMS, fills, settlement and reconciliation | A12 account-specific capability, A13 unknown submission, A14 partial fills, A15 divergence. A26 requires authorized real fill and reconciliation. |
| IC8 | Dated decisions, mature outcomes and actual cash flows → attribution and governed model versions | A18 experimental models barred, A19 restart persistence; preserve real vs research books. |
| IC9 | Durable queue, leases, budgets, restore → unattended operation | A20 unattended, A21 interruption, A22 budget, A23 restore, A27 endurance, A28 release evidence. These remain NOT_PROVEN for Investing. |

Stages form a dependency chain except that operational tests belong with the component they exercise. Use one modular application and PostgreSQL. Keep risk authorization, submission, reconciliation and research in distinct privilege domains. No business reason to provision separate hosted services at IC1.

## Method selection

Use passive strategic allocation and equal weighting as predeclared comparators. DeMiguel, Garlappi and Uppal found estimation error erased the consistent out-of-sample advantage of the optimizers in their seven datasets (doi:10.1093/rfs/hhm075). Test Ledoit–Wolf shrinkage against those benchmarks after aligned return series exist. Record trial counts for deflated Sharpe and backtest-overfitting analysis. Defer HRP, Black–Litterman, regime ensembles and deep learning until their required covariance, investor views, vintages or independent training evidence exist. Use LEAN's distinction between fill, cost and brokerage models. Model historical and hypothetical risk scenarios as separate observations. Track cash-flow timing before TWR or money-weighted performance.

Use EDGAR release times and ALFRED vintages through provider contracts. NIST AI RMF informs separate evaluation, monitoring and rollback. IBKR's individual Client Portal Gateway requires recurring human authentication; broker selection remains open. Commercial release requires jurisdiction-specific suitability, distribution and licensing assessment plus issue 47. The system has no demonstrated commercial authorization.

Operational metrics for this slice are provider calls per observation, age of accepted quote, per-stream coverage, duplicate receipt count and read errors. Production values NOT_MEASURED. No cost or endurance estimate can be certified from this test. Distinguish verified first-owner use from Engineering Complete, Operationally Ready, Live Execution Proven and Customer Launch Ready; none of the latter are established for the wider Investing Core.


## IC1 first-owner acceptance — 2026-12-04

- Tested source SHA: `5f1200da4efeb3907d89080c7c6cf39c3b2a5b3e`; [Vercel Preview](https://vercel.com/syntrake/syntrake/5MV6pJ6HcgaVzNSbZgHBFK6Y8vjT), READY. Twelve GitHub Actions workflows succeeded on that SHA, including cumulative PG17 (47417701686).
- Build-stage TLS/login/catalog, directed USD/EUR daily close and N5 evidence probes passed. The FX correction uses a bounded prior UTC window after a provider response contained a date in the future. No change to equity request behavior; no relaxation of price, date or identity checks.
- Signed first-owner browser observation on the existing unverified declaration, cutoff 2026-12-04T20:32:04.147Z. Redacted direct SQL readback confirmed source SHA above, cash outcome INDICATIVE, Market requested, News AVAILABLE, 20 publication revision references and 4 fact references; pagination incomplete. Zero ledger entries. Numerical price and amount are deliberately not persisted. No balance reconciliation, NAV, holdings valuation, performance, broker or order authority established.
- The previous receipt with unavailable FX is preserved; no historical rewrite.
- PR #115 merged into IC1 integration branch. This evidence applies to the tested SHA, not a future production deployment. Issue #47 remains open for external signed two-user isolation. No production authorization or receipt migration is implied.


## Observation consumer consolidation — 2026-12-06
Indicative FX now rejects same-UTC-date candles and observations older than five minutes at the receipt cutoff, in addition to the existing four-calendar-day market date bound. Market batch failure does not suppress independent News coverage or base-currency estimates. Investing independently validates the two bounded News metadata streams, exact cutoff, consumer identity, revision uniqueness, fact lifecycle/confirmation and committed/known timestamps. Unavailable or malformed streams become null independently. Truncated or degraded streams cannot be advertised as complete coverage; receipt schema remains v1 and no prior receipt is changed. No News text, financial amount or price is persisted. Regression fixtures only; the signed Preview acceptance above remains historical until rerun against the new SHA. Global News is not proof of asset relevance or comprehensive feed coverage.
