import {readCanonicalSecDailyClose} from "../../market-data-core/dynamicMarketGateway";
import {prepareReviewedPreviewRegistry} from "../../market-data-core/reviewedPreviewRegistry";
import {isReviewedRegistryReaderReady,makeReviewedRegistryPool,readReviewedPreviewRegistry} from "../../market-data-core/readReviewedPreviewRegistry";
import type {ListedReviewReader,reviewListedPage} from "../intelligence/opportunityReview";

type Decision=Awaited<ReturnType<typeof reviewListedPage>>[number];
type Page=Parameters<typeof reviewListedPage>[0];
type Identity={cik:string;ticker:string;mic:string;listing:string;instrument:string};
type Entry=ReturnType<typeof prepareReviewedPreviewRegistry>[number];

export function matchesListing(id:Entry["registry"][number],key:Identity){
 if(id.listing.ticker!==key.ticker||id.listing.mic!==key.mic)return false;
 return ([["ISSUER","CIK",key.cik],["LISTING","FIGI",key.listing],["INSTRUMENT","FIGI",key.instrument]] as const)
  .every(([scope,type,value])=>{
   const ids=id.identifiers.filter(i=>i.type===type&&i.scope===scope);
   return ids.length===1&&ids[0].value===value;
  });
}

// Preserve original evidence restrictions. A price observation with an
// unverified timestamp must not become an input to a valuation.
export async function inspectMarket(page:Page,decisions:readonly Decision[],env:NodeJS.ProcessEnv){
 const result=new Map<string,"UNMAPPED"|"UNVERIFIED"|"UNAVAILABLE">();
 const sha=env.VERCEL_GIT_COMMIT_SHA;
 if(!sha||!isReviewedRegistryReaderReady(env)||env.SYNTRAKE_MARKET_APPROVED_SHA!==sha||
    env.SYNTRAKE_DISCOVERY_MARKET_SHA!==sha)return result;
 const candidates=page.rows.filter((r,i)=>{
  const d=decisions[i];
  return r.financials&&r.identityEvidence.reason==="SUPPORTING_MATCH"&&d?.status==="BLOCKED"&&
   d.cik===r.cik&&d.reason==="REVIEWED_INPUTS_REQUIRED";
 });
 if(!candidates.length)return result;
 try{
  const pool=makeReviewedRegistryPool(env);
  const raw=await readReviewedPreviewRegistry(pool,env).finally(()=>pool.end());
  const at=new Date().toISOString();
  const registry=prepareReviewedPreviewRegistry(raw,at,at);
  let remaining=2;
  for(const row of candidates){
   const f=row.identityEvidence.figi;
   if(!f)continue;
   const matches=registry.filter(x=>x.registry.length===1&&matchesListing(x.registry[0],{
    ticker:row.ticker,mic:row.mic,cik:row.cik,listing:f.figi,instrument:f.shareClassFIGI}));
   if(matches.length!==1){result.set(row.cik,"UNMAPPED");continue;}
   if(!remaining)continue;
   remaining--;
   const entry=matches[0];
   const quote=await readCanonicalSecDailyClose({candidate:entry.candidate,registry:entry.registry,env,checkoutSha:sha,
    asOf:new Date().toISOString(),approvedPolicyIds:[...entry.approvedRegistryPolicyIds,"market-authenticated-readthrough"]});
   result.set(row.cik,quote.status==="AVAILABLE"&&quote.issuerCik===row.cik&&quote.symbol===row.ticker&&quote.mic===row.mic?
    "UNVERIFIED":"UNAVAILABLE");
  }
 }catch{for(const r of candidates)result.set(r.cik,"UNAVAILABLE");}
 return result;
}

// Send the relative position only. Never return prices, internal valuations,
// policy inputs or conditional trade actions to the browser.
export function reviewedPosition(d:Decision,now:number){
 if(d.status!=="CROSSCHECKED_RESEARCH"||d.decision!=="ABSTAIN"||d.orders!==null||
    d.authority!=="NONE"||d.allocation!==null)return null;
 const s=d.baseline.sensitivity;
 const age=now-Date.parse(s.asOf);
 if(!Number.isFinite(age)||age<0||age>300000||s.coverage!=="COMPLETE"||
    d.baseline.valuation.issuerCik!==d.cik||d.analysis.asOf!==s.asOf||
    d.review.status!=="NUMERICAL_CROSSCHECK_PASS")return null;
 const position=s.position;
 if(position!=="BELOW_RANGE"&&position!=="WITHIN_RANGE"&&position!=="ABOVE_RANGE")return null;
 return {position,marketDate:s.marketDate,asOf:s.asOf} as const;
}

// Dedicated Preview source. No network destination, policies or evidence from the client.
// A trusted reviewer supplies evidence, never a precomputed decision.
export function previewReviewReader(env:NodeJS.ProcessEnv,clock:()=>Date=()=>new Date()):ListedReviewReader|undefined{
 if(!isReviewedRegistryReaderReady(env)||!env.VERCEL_GIT_COMMIT_SHA||
   env.SYNTRAKE_DISCOVERY_REVIEW_SHA!==env.VERCEL_GIT_COMMIT_SHA)return undefined;
 return async key=>{
  if(key.annualRevisionIds.length!==2)return null;
  const pool=makeReviewedRegistryPool(env);
  try{
   const client=await pool.connect();
   try{
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '2000ms'");
    const auth=await client.query("SELECT session_user AS login,current_user AS active,current_setting('transaction_read_only') AS readonly");
    const a=auth.rows[0];
    if(!a||a.login!=="syntrake_registry_preview_reader"||a.active!==a.login||a.readonly!=="on")throw Error("INVALID_REVIEW_ROLE");
    await client.query("SET LOCAL ROLE market_core_registry_reviewer");
    const found=await client.query(`SELECT evidence FROM market_core.reviewed_opportunity_inputs
     WHERE cik=$1 AND ticker=$2 AND mic=$3 AND accession=$4 AND current_revision=$5 AND prior_revision=$6
     AND approved_at<=clock_timestamp() AND expires_at>clock_timestamp()+interval '2 minutes'
     AND revoked_at IS NULL LIMIT 2`,
     [key.cik,key.ticker,key.mic,key.accession,...key.annualRevisionIds]);
    await client.query("COMMIT");
    if(found.rows.length!==1)return null;
    return bindReviewTime(found.rows[0].evidence,clock());
   }finally{client.release(true);}
  }finally{await pool.end();}
 };
}

// Only the evaluation clock advances. Never rewrite observation/publication times.
export function bindReviewTime(raw:unknown,now:Date){
 const input=raw as NonNullable<Awaited<ReturnType<ListedReviewReader>>>;
 const quote=input?.reviewed?.quoteEvidence as {value?:{observedAt?:string}};
 const observed=Date.parse(quote?.value?.observedAt??"");
 const age=now.getTime()-observed;
 if(!Number.isFinite(age)||age<0||age>170000||!input?.opportunity?.context||!input.reviewed.context)return null;
 for(const item of [input.reviewed.quoteEvidence,input.reviewed.capitalEvidence,input.reviewed.annualEvidence,
    input.reviewed.reviewedAssumptions,input.opportunity.priorAnnualEvidence,input.opportunity.assumptionEvidence]){
  const rights=(item as {rights?:{display?:boolean;retentionUntil?:string|null}})?.rights;
  if(!rights?.display||!(rights.retentionUntil===null||Date.parse(rights.retentionUntil??"")>now.getTime()+130000))return null;
 }
 if(typeof input.reviewed.context!=="object"||Array.isArray(input.reviewed.context)||
    typeof input.opportunity.context!=="object"||Array.isArray(input.opportunity.context))return null;
 const cutoff={asOf:now.toISOString(),observedAt:now.toISOString()};
 return {reviewed:{...input.reviewed,context:{...input.reviewed.context,...cutoff}},
  opportunity:{...input.opportunity,context:{...input.opportunity.context,...cutoff}},policy:input.policy};
}
