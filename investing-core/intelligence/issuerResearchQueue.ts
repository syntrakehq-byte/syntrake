import {createHash} from "node:crypto";
import {z} from "zod";
import type {buildIssuerResearchThesis} from "./issuerResearchThesis";
type Thesis=ReturnType<typeof buildIssuerResearchThesis>;
type Row={ticker:string;cik:string;financials:null|{observedAt:string;apiObservedAt?:string;revisionIds:readonly string[];thesis:Thesis}};
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const stages=["CRITICAL_REVIEW","VALUATION_RESEARCH","EVIDENCE_COLLECTION"] as const;
/** Bounded work queue, not expected-return ranking. Critical review comes
 * first to resolve adverse evidence before spending effort on price models.
 * Reuses existing trusted issuer batch; no provider calls, order authority,
 * fabricated comparability or accumulation across stale research windows. */
export function prioritizeIssuerResearch(rows:readonly Row[],asOf:string,source:{secHash:string;nasdaqHash?:string;nyseHash?:string}){
 const fail={status:"UNAVAILABLE" as const,authority:"NONE" as const,investmentRanking:null,queue:null};
 if(!z.iso.datetime({precision:3}).safeParse(asOf).success||rows.length>4||
 (!source.nasdaqHash&&!source.nyseHash)||![source.secHash,...(source.nasdaqHash!==undefined?[source.nasdaqHash]:[]),...(source.nyseHash!==undefined?[source.nyseHash]:[])].every(x=>/^[a-f0-9]{64}$/.test(x))||
 new Set(rows.map(r=>r.ticker)).size!==rows.length||new Set(rows.map(r=>r.cik)).size!==rows.length||
 rows.some(r=>!/^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(r.ticker)||!/^\d{10}$/.test(r.cik)||r.cik==="0000000000"))return fail;
 const candidates=rows.map(r=>{
  const fallback=(reason:string)=>({ticker:r.ticker,cik:r.cik,stage:"EVIDENCE_COLLECTION" as const,reason,thesisRevisionId:null,decision:"ABSTAIN" as const});
  const f=r.financials,t=f?.thesis;
  if(!f||!t||t.status!=="RESEARCH_THESIS")return fallback("THESIS_UNAVAILABLE");
  const {revisionId,...body}=t,age=Date.parse(asOf)-Date.parse(t.observedAt);
  if(!Number.isFinite(age)||age<0||age>300000||t.asOf>asOf||t.observedAt!==(f.apiObservedAt??f.observedAt)||f.observedAt>asOf||f.observedAt<t.observedAt||t.cik!==r.cik||
    revisionId!==hash(body)||f.revisionIds.length<1||f.revisionIds.length!==t.annualRevisionIds.length||f.revisionIds.some((id,i)=>t.annualRevisionIds[i]!==id))return fallback("THESIS_LINEAGE_OR_FRESHNESS_INVALID");
  const opposition=t.observations.some(o=>o.evidence==="CONTRADICTS_HYPOTHESIS");
  const deterioration=t.criticalFindings.some(o=>o.code==="REPORTED_METRIC_DETERIORATION"||o.code==="CURRENT_ASSETS_BELOW_CURRENT_LIABILITIES");
  const missing=t.observations.some(o=>o.evidence==="MISSING");
  const stage=opposition||deterioration?"CRITICAL_REVIEW" as const:missing?"EVIDENCE_COLLECTION" as const:"VALUATION_RESEARCH" as const;
  const reason=opposition?"CONTRARY_FUNDAMENTAL_EVIDENCE":deterioration?"DETERIORATION_OR_LIQUIDITY_REVIEW":missing?"INCOMPLETE_FUNDAMENTALS":"POSITIVE_HISTORICAL_HYPOTHESIS_REQUIRES_PRICE_REVIEW";
  return {ticker:r.ticker,cik:r.cik,stage,reason,thesisRevisionId:revisionId,decision:"ABSTAIN" as const};
 }).sort((a,b)=>stages.indexOf(a.stage)-stages.indexOf(b.stage)||a.ticker.localeCompare(b.ticker,"en"));
 const result={status:"RESEARCH_QUEUE" as const,authority:"NONE" as const,asOf,source,
  queue:candidates,stageCounts:stages.map(stage=>({stage,count:candidates.filter(r=>r.stage===stage).length})),
  investmentRanking:null,eligibleCount:0,limitations:["WORK_PRIORITY_NOT_RETURN_RANKING","NO_CROSS_INDUSTRY_SCORE","BOUNDED_CURRENT_BATCH_ONLY","NO_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:hash(result)};
}
