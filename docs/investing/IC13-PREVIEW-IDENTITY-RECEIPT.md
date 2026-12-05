# IC13 — Preview issuer-only registry receipt and public quote diagnostic

## Operator action, 2026-12-05

Preview project gehlmcjctcfdbtzlyswm only. Verified that the stored SEC snapshot d2302275-8a9e-4f14-a403-ae11ff7a0237 content hash a64333df6113dceaa173695b7efae3bf1c19701838c2eb19f4e941f0789d9b5a matched the live #158 issuer evidence run 47535295503. Existing source SEC_ISSUER_ASSOCIATIONS and sec-public-issuer-catalog-v1 permits storage, not display.

Transactional operator registration: generated database UUIDs for two issuers, appended verified issuer-scope CIK records and two ACCEPTED_FOR_REVIEW decisions with reason SEC_CIK_ISSUER_ONLY. No instrument or listing promotion. Verified readback: two issuers, two verified issuer identifiers, two review decisions; zero instruments, listings and aliases. The decision actor SYNTRAKE_AGENT_SEC_ISSUER_ONLY describes the agent performing this review, not a separate human reviewer. No production writes.

OpenFIGI public-domain dedication covers FIGI identifiers (https://www.openfigi.com/docs/terms-of-service), not every related field or third-party identifier. A public N-PORT filing provides test ISIN associations; a filing does not grant blanket redistribution/storage rights. Cross-query evidence is not an authoritative ISIN assignment. No new license policies, stored vendor data or provider aliases approved here.

## Quote path

Use existing exact-SHA authenticated on-demand Market Core. Fixed two public sample companies, independently corroborated ticker and ISIN in one FIGI batch, exact unique vendor listing/segment MIC/currency/type and conservative issuer-name match; current dated positive daily close only. No fallback from XNGS to XNAS. No private holding data sent, no provider data persisted, no canonical valuation/portfolio authority. The Preview build emits a sanitized receipt with availability and reason, not the price. The authenticated screen displays the indicative close if available.

Full canonical promotion still requires independent listing and denomination evidence, applicable storage/processing rights, temporal validity, and a least-privilege registry runtime reader. Provider alias must be independently reviewed. A new review date cannot be backdated simply to accept an older quote.
