# News Core expansion — source candidates, not activated

20 additional publisher-declared feed channels, 30 total including the existing 10. No new provider subscription, daemon or database schema. New candidates are disabled by default; the same site/manual/worker profile can select a reviewed subset using NEWS_ADDITIONAL_SOURCE_IDS. A candidate URL is not evidence that the endpoint currently responds, the parser accepts all items, or use is licensed. Candidate receipts intentionally report individual failures; successful fetches must still pass isolated PostgreSQL persistence, replay, N5, and rights review before operator approval. Metadata only; no new factual-document host allowlists. Corporate press releases are issuer statements, not independently verified facts. SEC EDGAR public filings are available for reuse subject to fair access; existing secAdapter supports CIK-specific filings but dynamic instrument-to-CIK resolution and on-demand selection still require separate verified identity and integration work. Google News, Reuters, Bloomberg, and Yahoo Finance are not added without appropriate terms. GDELT remains the existing unproven opt-in index.

| ID | Publisher | Official feed directory |
|---|---|---|
| us-edgar-financial-filings | SEC EDGAR financial filings | https://www.sec.gov/data-research/structured-data/structured-disclosure-rss-feeds |
| us-edgar-fund-filings | SEC EDGAR fund filings | https://www.sec.gov/data-research/structured-data/structured-disclosure-rss-feeds |
| us-eia-energy | EIA Today in Energy | https://www.eia.gov/tools/rssfeeds/ |
| us-eia-press | EIA press releases | https://www.eia.gov/tools/rssfeeds/ |
| us-ftc-competition | FTC competition | https://www.ftc.gov/news-events/stay-connected/ftc-rss-feeds |
| us-ftc-consumer | FTC consumer protection | https://www.ftc.gov/news-events/stay-connected/ftc-rss-feeds |
| us-ftc-hsr | FTC merger early termination notices | https://www.ftc.gov/news-events/stay-connected/ftc-rss-feeds |
| jp-boj-news | Bank of Japan | https://www.boj.or.jp/en/whatsnew/index.htm |
| eu-ecb-blog | ECB blog | https://www.ecb.europa.eu/home/html/rss.es.html |
| eu-ecb-operations | ECB market operations | https://www.ecb.europa.eu/home/html/rss.es.html |
| us-fed-speeches | Federal Reserve speeches and testimony | https://www.federalreserve.gov/feeds/feeds.htm |
| eu-eurostat-updates | Eurostat statistical releases | https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-getting-started/catalogue-api |
| ww-bis-statistics | BIS statistical releases | https://data.bis.org/help/tools |
| au-apple-newsroom | Apple Newsroom Australia | https://www.apple.com/au/rss/ |
| us-nvidia-press | NVIDIA press releases | https://investor.nvidia.com/investor-resources/rss/default.aspx |
| eu-toyota-newsroom | Toyota Europe newsroom | https://newsroom.toyota.eu/?h=1 |
| us-amd-ir | AMD investor relations | https://ir.amd.com/news-events/press-releases |
| us-coca-cola-ir | Coca-Cola investor relations | https://investors.coca-colacompany.com/news-events/press-releases |
| us-boeing-ir | Boeing investor relations | https://investors.boeing.com/investors/rss-feeds/default.aspx |
| us-usda-nass | USDA agricultural statistics news | https://data.nass.usda.gov/Newsroom/Syndication/News/index.php |

The 36-second collection deadline and three-source concurrency stay unchanged. Multiple manual refreshes may be necessary for a larger profile. Existing checkpoints and credentials are reused; no change to Production until candidate gates pass.

## First real fetch receipts

2026-12-04 GitHub Actions run 47385829380: 13/20 passed live retrieval and parsing, 7 unproven. The following candidate IDs are eligible for the isolated real-sample persistence gate, not production activation: us-edgar-financial-filings,us-edgar-fund-filings,us-eia-energy,us-ftc-competition,us-ftc-consumer,us-ftc-hsr,eu-ecb-blog,us-fed-speeches,us-nvidia-press,ww-bis-statistics,us-amd-ir,us-coca-cola-ir,eu-toyota-newsroom.

The independent candidate-pg17 job installs existing News migrations into disposable CI PostgreSQL and reuses the established integration test for up to 10 genuine publications per source, metadata-only storage, idempotent replay and N5 readback. The gate does not certify continuous collection or full feed coverage.

## Production first activation — rights and verified scope

13 candidate channels delivered real samples through PG17, idempotent replay and N5 on 2026-12-04 (run 47391100758, 125 distinct records). The test was corrected to observe the real 5.25-second production visibility guard without forward-dating the cutoff. Seven channels have initial official-source rights evidence sufficient for restricted metadata use, with publisher attribution, original URLs, no article excerpts and no false endorsement. Proposed explicit production IDs: us-edgar-financial-filings,us-edgar-fund-filings,us-eia-energy,us-ftc-competition,us-ftc-consumer,us-ftc-hsr,us-fed-speeches.

- SEC public filing content free access/reuse and fair access: https://www.sec.gov/about/webmaster-frequently-asked-questions and https://www.sec.gov/about/developer-resources
- EIA Today in Energy public domain unless marked otherwise, with attribution: https://www.eia.gov/todayinEnergy/about.php
- FTC government material generally public domain, exceptions apply: https://www.ftc.gov/policy-notices/website-policy
- Federal Reserve public-domain information unless otherwise indicated: https://www.federalreserve.gov/disclaimer.htm

ECB blog, BIS and private corporate feeds stay disabled pending specific terms and presentation review. No commercial content licence is inferred. Seven other candidates still fail retrieval/parser or return no entries. Existing ten channels are not represented as newly licensed. Full SEC filing intelligence and CIK identity resolution remain separate from headline delivery.

The exact-SHA production acceptance build checks the authenticated Market machine handler against real Twelve Data discovery, equity/ETF/FX closes and a bounded daily history; it checks negative service authentication, fresh collection receipts and per-source N5 Investing readback. This is not a Clerk browser-session test. Ordinary builds do not run collection or spend Market credits. A staged production build must pass before moving the public alias.
