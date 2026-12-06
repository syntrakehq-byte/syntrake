import type { Pool } from "pg";
import {prepareReviewedPreviewRegistry} from "./reviewedPreviewRegistry";
/** Separate existing RLS reader roles; never grant a write role to Investing.
 * Pool must be a dedicated TLS-verified Preview connection. No fallback to admin,
 * import-writer or service-role credentials. */
const identitySql="SELECT jsonb_build_object('observedAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'aliases',(SELECT jsonb_agg(jsonb_build_object('aliasId',a.provider_alias_id,'listingId',l.listing_id,'instrumentId',i.instrument_id,'issuerId',i.issuer_id,'ticker',l.ticker,'providerReference',a.provider_reference,'mic',l.mic,'micRole',l.mic_role,'currency',l.trading_currency,'denominationCurrency',i.denomination_currency,'assetClass',i.asset_class,'listingFrom',l.valid_from,'listingTo',l.valid_to,'aliasFrom',a.valid_from,'aliasTo',a.valid_to,'provider',p.provider_key,'providerStatus',p.status)) FROM market_core.listings l JOIN market_core.instruments i USING(instrument_id) JOIN market_core.provider_aliases a USING(listing_id) JOIN market_core.providers p USING(provider_id) WHERE p.provider_key='TWELVE_DATA'),'policies',(SELECT jsonb_agg(jsonb_build_object('id',rights_policy_id,'key',policy_key,'storage',cache_allowed,'display',display_allowed,'retentionUntil',CASE WHEN retention_until IS NULL THEN NULL ELSE to_char(retention_until AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') END)) FROM market_core.license_policies WHERE policy_key IN ('sec-public-issuer-catalog-v1','openfigi-public-symbology-v1'))) AS registry;";
const reviewSql="SELECT jsonb_build_object('identifiers',(SELECT jsonb_agg(jsonb_build_object('id',e.identifier_id,'type',e.identifier_type,'value',e.identifier_value,'scope',e.identifier_scope,'issuerId',e.issuer_id,'instrumentId',e.instrument_id,'listingId',e.listing_id,'sourceId',e.source_id,'snapshotId',e.snapshot_id,'policyId',s.rights_policy_id,'verified',e.verified,'observedAt',to_char(ceil(extract(epoch from greatest(e.created_at,n.observed_at))*1000)/1000 * interval '1 second' + timestamp '1970-01-01','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'validFrom',e.valid_from,'validTo',e.valid_to)) FROM market_core.instrument_identifiers e JOIN market_core.catalog_snapshots n ON n.snapshot_id=e.snapshot_id AND n.source_id=e.source_id JOIN market_core.catalog_sources s ON s.source_id=e.source_id WHERE e.verified AND s.storage_allowed),'reviews',(SELECT jsonb_agg(jsonb_build_object('id',d.decision_id,'ticker',c.ticker,'cik',c.issuer_reference,'instrumentFigi',c.instrument_reference,'listingFigi',c.listing_reference,'mic',c.mic,'micRole',c.mic_role,'hash',d.evidence_hash,'observedAt',to_char(ceil(extract(epoch from d.decided_at)*1000)/1000*interval '1 second'+timestamp '1970-01-01','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'snapshotId',c.snapshot_id)) FROM market_core.catalog_review_decisions d JOIN market_core.catalog_candidates c USING(candidate_id) WHERE d.reason_code='PREVIEW_CANONICAL_FIGI_ALIAS_ONLY' AND d.decision='ACCEPTED_FOR_REVIEW')) AS registry;";
export async function readReviewedPreviewRegistry(pool:Pick<Pool,"connect">,env:Readonly<Record<string,string|undefined>>,clock:()=>Date=()=>new Date()){
 if(env.VERCEL_ENV!=="preview"||env.SYNTRAKE_REGISTRY_PREVIEW_PROJECT_REF!=="gehlmcjctcfdbtzlyswm"||
    !/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA??"")||env.SYNTRAKE_REGISTRY_READER_APPROVED_SHA!==env.VERCEL_GIT_COMMIT_SHA)
   throw Error("PREVIEW_REGISTRY_READ_NOT_AUTHORIZED");
 const client=await pool.connect();let destroy=false;
 try{
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '5000ms'");
  const auth=await client.query("SELECT session_user AS login,current_user AS active, current_setting('transaction_read_only') AS readonly");
  if(auth.rows.length!==1||auth.rows[0].login!=="syntrake_g3_preview_reader"||auth.rows[0].active!==auth.rows[0].login||auth.rows[0].readonly!=="on")
    throw Error("PREVIEW_REGISTRY_WRONG_LOGIN");
  await client.query("SET LOCAL ROLE market_core_reader");
  const x=await client.query(identitySql);
  await client.query("SET LOCAL ROLE market_core_registry_reviewer");
  const y=await client.query(reviewSql);
  if(x.rows.length!==1||y.rows.length!==1)throw Error("PREVIEW_REGISTRY_READBACK_INVALID");
  const raw={...x.rows[0].registry,...y.rows[0].registry};
  const at=clock().toISOString();
  prepareReviewedPreviewRegistry(raw,at,at);
  await client.query("COMMIT");
  return raw;
 }catch(e){try{await client.query("ROLLBACK");}catch{destroy=true;}throw e;}
 finally{client.release(destroy);}
}
