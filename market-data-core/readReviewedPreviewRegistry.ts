import { Pool } from "pg";
import {prepareReviewedPreviewRegistry} from "./reviewedPreviewRegistry";
/** Separate existing RLS reader roles; never grant a write role to Investing.
 * Pool must be a dedicated TLS-verified Preview connection. No fallback to admin,
 * import-writer or service-role credentials. */
const identitySql="SELECT jsonb_build_object('observedAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'aliases',(SELECT jsonb_agg(jsonb_build_object('aliasId',a.provider_alias_id,'listingId',l.listing_id,'instrumentId',i.instrument_id,'issuerId',i.issuer_id,'ticker',l.ticker,'providerReference',a.provider_reference,'mic',l.mic,'micRole',l.mic_role,'currency',l.trading_currency,'denominationCurrency',i.denomination_currency,'assetClass',i.asset_class,'listingFrom',l.valid_from,'listingTo',l.valid_to,'aliasFrom',a.valid_from,'aliasTo',a.valid_to,'provider',p.provider_key,'providerStatus',p.status)) FROM market_core.listings l JOIN market_core.instruments i USING(instrument_id) JOIN market_core.provider_aliases a USING(listing_id) JOIN market_core.providers p USING(provider_id) WHERE p.provider_key='TWELVE_DATA' AND a.valid_from<=(clock_timestamp() AT TIME ZONE 'UTC')::date AND (a.valid_to IS NULL OR a.valid_to>(clock_timestamp() AT TIME ZONE 'UTC')::date)),'policies',(SELECT jsonb_agg(jsonb_build_object('id',rights_policy_id,'key',policy_key,'storage',cache_allowed,'display',display_allowed,'retentionUntil',CASE WHEN retention_until IS NULL THEN NULL ELSE to_char(retention_until AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') END)) FROM market_core.license_policies WHERE policy_key IN ('sec-public-issuer-catalog-v1','openfigi-public-symbology-v1'))) AS registry;";
const reviewSql="SELECT jsonb_build_object('identifiers',(SELECT jsonb_agg(jsonb_build_object('id',e.identifier_id,'type',e.identifier_type,'value',e.identifier_value,'scope',e.identifier_scope,'issuerId',e.issuer_id,'instrumentId',e.instrument_id,'listingId',e.listing_id,'sourceId',e.source_id,'snapshotId',e.snapshot_id,'policyId',s.rights_policy_id,'verified',e.verified,'observedAt',to_char(ceil(extract(epoch from greatest(e.created_at,n.observed_at))*1000)/1000 * interval '1 second' + timestamp '1970-01-01','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'validFrom',e.valid_from,'validTo',e.valid_to)) FROM market_core.instrument_identifiers e JOIN market_core.catalog_snapshots n ON n.snapshot_id=e.snapshot_id AND n.source_id=e.source_id JOIN market_core.catalog_sources s ON s.source_id=e.source_id WHERE e.verified AND s.storage_allowed AND e.identifier_type<>'ISIN'),'reviews',(SELECT jsonb_agg(jsonb_build_object('id',d.decision_id,'ticker',c.ticker,'cik',c.issuer_reference,'instrumentFigi',c.instrument_reference,'listingFigi',c.listing_reference,'mic',c.mic,'micRole',c.mic_role,'hash',d.evidence_hash,'observedAt',to_char(ceil(extract(epoch from d.decided_at)*1000)/1000*interval '1 second'+timestamp '1970-01-01','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'snapshotId',c.snapshot_id)) FROM market_core.catalog_review_decisions d JOIN market_core.catalog_candidates c USING(candidate_id) WHERE d.reason_code='PREVIEW_CANONICAL_FIGI_ALIAS_ONLY' AND d.decision='ACCEPTED_FOR_REVIEW'),'renewals',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.decision_id,'aliasId',lower(split_part(d.reason_code,':',2)),'ticker',c.ticker,'cik',c.issuer_reference,'instrumentFigi',c.instrument_reference,'listingFigi',c.listing_reference,'mic',c.mic,'micRole',c.mic_role,'hash',d.evidence_hash,'observedAt',to_char(ceil(extract(epoch from d.decided_at)*1000)/1000*interval '1 second'+timestamp '1970-01-01','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'snapshotId',c.snapshot_id)),'[]'::jsonb) FROM market_core.catalog_review_decisions d JOIN market_core.catalog_candidates c USING(candidate_id) WHERE d.reason_code LIKE 'PREVIEW_ALIAS_RENEWAL:%' AND d.decision='ACCEPTED_FOR_REVIEW' AND d.decided_at>=clock_timestamp()-interval '8 days')) AS registry;";
type Env=Readonly<Record<string,string|undefined>>;
const LOGIN="syntrake_registry_preview_reader",PROJECT="gehlmcjctcfdbtzlyswm",BRANCH="fix/investing-consolidation-20261206";
export function isReviewedRegistryReaderReady(env:Env){
 return env.VERCEL_ENV==="preview"&&env.VERCEL_GIT_COMMIT_REF===BRANCH&&env.SYNTRAKE_REGISTRY_PREVIEW_PROJECT_REF===PROJECT&&
    /^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA??"")&&env.SYNTRAKE_REGISTRY_READER_APPROVED_SHA===env.VERCEL_GIT_COMMIT_SHA;
}
export function makeReviewedRegistryPool(env:Env){
 if(!isReviewedRegistryReaderReady(env))throw Error("PREVIEW_REGISTRY_READ_NOT_AUTHORIZED");
 const dsn=env.SYNTRAKE_REGISTRY_PREVIEW_DSN,host=env.SYNTRAKE_REGISTRY_PREVIEW_POOLER_HOST,ca=env.SYNTRAKE_REGISTRY_PREVIEW_CA_PEM?.replace(/\\n/g,"\n");
 if(!dsn||dsn.length>2048||!host||!/^aws-[0-9]+-eu-west-3\.pooler\.supabase\.com$/.test(host)||!ca?.includes("-----BEGIN CERTIFICATE-----")||!ca.includes("-----END CERTIFICATE-----"))throw Error("PREVIEW_REGISTRY_CONNECTION_INVALID");
 const url=new URL(dsn);
 if(url.protocol!=="postgresql:"||url.hostname!==host||url.port!=="5432"||url.pathname!=="/postgres"||decodeURIComponent(url.username)!==LOGIN+"."+PROJECT||!url.password||url.search||url.hash)throw Error("PREVIEW_REGISTRY_CONNECTION_INVALID");
 return new Pool({connectionString:dsn,ssl:{ca,rejectUnauthorized:true},max:1,connectionTimeoutMillis:5000,idleTimeoutMillis:1000,allowExitOnIdle:true});
}
export async function readReviewedPreviewRegistry(pool:Pick<Pool,"connect">,env:Env,clock:()=>Date=()=>new Date()){
 return (await readSnapshot(pool,env,clock,false)).raw;
}
// Only the dedicated observation path may read the additional evidence.
// Never interpolate portfolio values or send them to the registry.
export function readPositionRegistry(pool:Pick<Pool,"connect">,env:Env){
 return readSnapshot(pool,env,()=>new Date(),true);
}
const isinSql=`SELECT e.identifier_id AS "evidenceId",e.identifier_value AS value,
 e.instrument_id AS "instrumentRef",e.source_id AS "sourceId",e.snapshot_id AS "snapshotId",
 s.rights_policy_id AS "policyId",e.valid_from::text AS "validFrom",e.valid_to::text AS "validTo",
 to_char(ceil(extract(epoch from greatest(e.created_at,n.observed_at))*1000)/1000 * interval '1 second'
 + timestamp '1970-01-01','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "observedAt"
 FROM market_core.instrument_identifiers e
 JOIN market_core.catalog_snapshots n ON n.snapshot_id=e.snapshot_id AND n.source_id=e.source_id
 JOIN market_core.catalog_sources s ON s.source_id=e.source_id
 WHERE e.identifier_type='ISIN' AND e.identifier_scope='INSTRUMENT' AND e.verified
 AND e.issuer_id IS NULL AND e.listing_id IS NULL AND s.storage_allowed
 AND (e.valid_from IS NULL OR e.valid_from<=(now() AT TIME ZONE 'UTC')::date)
 AND (e.valid_to IS NULL OR e.valid_to>(now() AT TIME ZONE 'UTC')::date)
 LIMIT 1001`;
async function readSnapshot(pool:Pick<Pool,"connect">,env:Env,clock:()=>Date,positions:boolean){
 if(!isReviewedRegistryReaderReady(env))throw Error("PREVIEW_REGISTRY_READ_NOT_AUTHORIZED");
 const client=await pool.connect();let destroy=false;
 try{
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '5000ms'");
  const auth=await client.query("SELECT session_user AS login,current_user AS active, current_setting('transaction_read_only') AS readonly");
  if(auth.rows.length!==1||auth.rows[0].login!==LOGIN||auth.rows[0].active!==auth.rows[0].login||auth.rows[0].readonly!=="on")
    throw Error("PREVIEW_REGISTRY_WRONG_LOGIN");
  await client.query("SET LOCAL ROLE market_core_reader");
  const x=await client.query(identitySql);
  const policies:unknown[]=positions&&env.INVESTING_ISIN_POLICY_KEY?
   (await client.query("SELECT rights_policy_id AS id,policy_key AS key FROM market_core.license_policies WHERE policy_key=$1 AND cache_allowed AND (retention_until IS NULL OR retention_until>clock_timestamp()+interval '5 minutes')",[env.INVESTING_ISIN_POLICY_KEY])).rows:[];
  await client.query("SET LOCAL ROLE market_core_registry_reviewer");
  const y=await client.query(reviewSql);
  const isins:unknown[]=positions?(await client.query(isinSql)).rows:[];
  if(x.rows.length!==1||y.rows.length!==1)throw Error("PREVIEW_REGISTRY_READBACK_INVALID");
  const raw={...x.rows[0].registry,...y.rows[0].registry};
  const at=clock().toISOString();
  prepareReviewedPreviewRegistry(raw,at,at);
  await client.query("COMMIT");
  return {raw,isins,policies};
 }catch(e){try{await client.query("ROLLBACK");}catch{destroy=true;}throw e;}
 finally{client.release(destroy);}
}
