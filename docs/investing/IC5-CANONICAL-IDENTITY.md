# IC5 — reuse D3 canonical identity before SEC and quote composition

Recovered the existing resolver and regression tests from PR #72 commit bec9b24901fc24a4a7031f6cbb9f2ffd20bcd1fa. Verified that instrumentDiscovery.ts is byte-identical on the old branch and main (blob cf267cdf832401da8b488ff5837dba3dd4b87c4e). Added rejection of future catalog observations, unresolved MIC roles and inconsistent listing references. Reused the issuer/instrument/listing evidence model; no second registry, no synthetic production identifiers.

The SEC adapter's mapping is produced only from an EXACT canonical match, an unambiguous issuer CIK and approved evidence rights. CIK does not identify a security class. All three identifier scopes and a valid provider alias remain required. An empty registry returns unavailable.

Read-only Preview inspection 2026-12-05 confirmed existing market_core.issuers, instruments, listings, instrument_identifiers and provider_aliases, all empty. No registry rows, grants or migrations written. The D3 candidate's authenticated resolution writer remains unestablished; do not bypass its gate. Next required slice is a licensed source-backed registry population/review path with source and snapshot provenance, followed by an isolated live quote identity test and capital bridge review. Tests here use fixtures only. No UI, deployment, execution or investment authority.
