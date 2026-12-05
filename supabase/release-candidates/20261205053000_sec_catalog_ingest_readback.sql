-- RELEASE CANDIDATE. Test against disposable PG17 before any hosted use.
-- Existing D1 ingest role is deliberately not a canonical registry writer.
GRANT SELECT (source_id,source_key,source_uri,rights_policy_id,storage_allowed,sharing_allowed)
 ON market_core.catalog_sources TO market_core_catalog_ingest;
GRANT SELECT (policy_key,retention_until) ON market_core.license_policies TO market_core_catalog_ingest;
GRANT SELECT (snapshot_id,source_id,snapshot_version) ON market_core.catalog_snapshots TO market_core_catalog_ingest;
CREATE POLICY sec_catalog_ingest_source_read ON market_core.catalog_sources
 FOR SELECT TO market_core_catalog_ingest
 USING (current_user='market_core_catalog_ingest' AND source_key='SEC_ISSUER_ASSOCIATIONS'
   AND source_uri='https://www.sec.gov/files/company_tickers_exchange.json' AND storage_allowed AND NOT sharing_allowed);
CREATE POLICY sec_catalog_ingest_snapshot_read ON market_core.catalog_snapshots
 FOR SELECT TO market_core_catalog_ingest
 USING (current_user='market_core_catalog_ingest' AND EXISTS (
   SELECT 1 FROM market_core.catalog_sources s WHERE s.source_id=catalog_snapshots.source_id
   AND s.source_key='SEC_ISSUER_ASSOCIATIONS' AND s.source_uri='https://www.sec.gov/files/company_tickers_exchange.json'
   AND s.storage_allowed AND NOT s.sharing_allowed));
