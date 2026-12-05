# IC15 — Consolidated identity and daily-session coverage

Base: 8d9c45159ef4a2be40478302425f7eff74aae450 (PR #166, 15/15 CI). Existing isolated Preview deployment dpl_4Gqm6DHPRETynoeBQsFU6X2yShgs verified 2026-12-05: AAPL indicative daily close December 4; date-bounded historical request December 5, 2025 through December 4, 2026 returned 250 bars ending December 3; issuer action source HTTP 403; MSFT provider-name contradiction. No total-return or beta authority.

## Provider contract correction

- Market Core's inclusive daily window must translate to the next calendar date as the exclusive Twelve Data end_date. Official provider support example: https://support.twelvedata.com/en/articles/5656039-how-to-get-historical-prices and https://support.twelvedata.com/en/articles/5214728-getting-historical-data.
- Returned candles are still required to stay within the original inclusive bounds. One-day and chunk boundaries are covered by regression tests. No additional requests, rate-limit bypass or extra data rights.
- The observed AAPL result is consistent with the exclusive boundary. New live proof is still required; no assertion that all other sessions were present from count alone.

## General name corroboration

- Reusable common-stock display name comparison: conservative legal suffix abbreviation or omission and exact plain common-stock label normalization, after independent ISIN/ticker evidence plus exact unique provider ticker/MIC/currency/type. No hardcoded company exceptions, fuzzy aliases, alternate venues or share-class collapse. MSFT exact vendor name was not logged; live resolution remains unproven.

## Published session schedule

- Dated factual snapshot for December 2025 and calendar 2026, shared across eligible Nasdaq equity listings, not per issuer. Exchange sources https://www.nasdaqtrader.com/TraderNews.aspx?id=ETA2025-99 and https://www.nasdaq.com/market-activity/stock-market-holiday-schedule (consulted 2026-12-05). Early-close dates count as sessions; expected 251 sessions in the observed year-long window. Report missing and unexpected dates; no claims of actual operational completeness, halt coverage, point-in-time knowledge or future calendar extrapolation. New years and other markets require source-linked schedules. Corporate action completeness remains unresolved. No paid provider added.

## Release discipline

One atomic commit and one stacked draft PR. No update to the approved Preview branch, production branch, database, or Vercel settings; no explicit deployment requested. Bundle later improvements and validate all CI before a single coordinated Preview deployment. Existing working Preview remains unchanged.
