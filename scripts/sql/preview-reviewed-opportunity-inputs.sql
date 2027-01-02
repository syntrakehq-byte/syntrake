-- Optional, preview only. Run as the trusted owner after verifying the registry role.
-- No data, public access, credentials or application write grants are provisioned.
BEGIN;
CREATE TABLE market_core.reviewed_opportunity_inputs (
 cik text NOT NULL CHECK (cik ~ '^[0-9]{10}$'),
 ticker text NOT NULL CHECK (ticker ~ '^[A-Z0-9][A-Z0-9.-]{0,19}$'),
 mic text NOT NULL CHECK (mic IN ('XNGS','XNYS')),
 accession text NOT NULL CHECK (accession ~ '^[0-9]{10}-[0-9]{2}-[0-9]{6}$'),
 current_revision text NOT NULL CHECK (current_revision ~ '^sha256:[a-f0-9]{64}$'),
 prior_revision text NOT NULL CHECK (prior_revision ~ '^sha256:[a-f0-9]{64}$' AND prior_revision<>current_revision),
 approved_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK (expires_at>approved_at AND expires_at<=approved_at+interval '5 minutes'),
 revoked_at timestamptz,
 -- Preserve original evidence field order for revision checks.
 evidence json NOT NULL CHECK (json_typeof(evidence)='object' AND octet_length(evidence::text)<=262144),
 PRIMARY KEY (cik,ticker,mic,accession,approved_at)
);
ALTER TABLE market_core.reviewed_opportunity_inputs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON market_core.reviewed_opportunity_inputs FROM PUBLIC,anon,authenticated,service_role,market_core_registry_reviewer;
GRANT SELECT ON market_core.reviewed_opportunity_inputs TO market_core_registry_reviewer;
CREATE POLICY active_reviews ON market_core.reviewed_opportunity_inputs FOR SELECT TO market_core_registry_reviewer
 USING (approved_at<=now() AND expires_at>now() AND revoked_at IS NULL);
COMMIT;
