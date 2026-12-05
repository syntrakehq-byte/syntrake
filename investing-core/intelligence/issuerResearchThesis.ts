import {createHash} from "node:crypto";
import {z} from "zod";
import {annualFactsSchema} from "../../market-data-core/annualStatement";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {deriveHistoricalAssumptionAnchors} from "./historicalAssumptionAnchors";
import {calculateAnnualMetrics} from "./fundamentalAnalysis";

const time=z.iso.datetime({precision:3}),revision=z.string().regex(/^sha256:[a-f0-9]{64}$/);
const input=z.object({cik:z.string().regex(/^[0-9]{10}$/).refine(x=>x!=="0000000000"),
 accession:z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/),observedAt:time,filingAcceptedAt:time,
 rightsPolicyId:z.literal(SEC_ANNUAL_POLICY),sourceUri:z.string(),
 annualHistory:z.array(z.object({facts:annualFactsSchema,revisionId:revision}).strict()).min(1).max(3)});
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,decision:"ABSTAIN" as const});
const metrics=["operatingMargin","netMargin","freeCashFlow","revenueGrowth"] as const;
const exact=(v:string)=>{const [w,f=""]=v.replace(/^-/,"").split(".");return (BigInt(w)*1000000n+BigInt(f.padEnd(6,"0")))*(v.startsWith("-")?-1n:1n);};
/** Initial issuer thesis from actual current SEC annual evidence, recomputed
 * from same-filing facts and revision hashes. It is not a forecast, quality
 * score or security recommendation. Signs are transparent research tests,
 * not calibrated financial thresholds. No news relevance or risk inference. */
export function buildIssuerResearchThesis(raw:unknown,asOf:string,approvedRightsPolicyIds:readonly string[]){
 const p=input.safeParse(raw);
 if(!p.success||!time.safeParse(asOf).success)return unavailable("EVIDENCE_INVALID");
 const e=p.data,anchors=deriveHistoricalAssumptionAnchors(e,asOf,approvedRightsPolicyIds);
 if(anchors.status!=="PARTIAL")return unavailable("ANNUAL_EVIDENCE_UNAVAILABLE");
 const current=e.annualHistory[0],prior=e.annualHistory[1],older=e.annualHistory[2];
 const m=calculateAnnualMetrics(current.facts,prior?.facts??null);
 const previous=prior?calculateAnnualMetrics(prior.facts,older?.facts??null):null;
 const observations=metrics.map(metric=>{
  const value=m[metric].value,previousValue=previous?.[metric].value??null;
  const sourceRevisions=metric==="revenueGrowth"&&prior?[current.revisionId,prior.revisionId]:[current.revisionId];
  return {metric,value,previousValue,sourceRevisions,
   previousSourceRevisions:previousValue===null||!prior?[]:metric==="revenueGrowth"&&older?[prior.revisionId,older.revisionId]:[prior.revisionId],
   evidence:value===null?"MISSING" as const:exact(value)>0n?"SUPPORTS_HYPOTHESIS" as const:"CONTRADICTS_HYPOTHESIS" as const,
   direction:value===null||previousValue===null?"UNKNOWN" as const:exact(value)>exact(previousValue)?"INCREASED" as const:exact(value)<exact(previousValue)?"DECREASED" as const:"UNCHANGED" as const};
 });
 const opposing=observations.filter(o=>o.evidence==="CONTRADICTS_HYPOTHESIS");
 const missing=observations.filter(o=>o.evidence==="MISSING");
 const hypothesis=opposing.length?"FUNDAMENTAL_CONCERNS_REQUIRE_REVIEW" as const:missing.length?"INSUFFICIENT_FUNDAMENTAL_EVIDENCE" as const:"PROFITABLE_GROWTH_CASH_GENERATION_REQUIRES_VALUATION" as const;
 const criticalFindings=[...observations.filter(o=>o.direction==="DECREASED").map(o=>({code:"REPORTED_METRIC_DETERIORATION" as const,metric:o.metric,sourceRevisions:[...o.sourceRevisions,...o.previousSourceRevisions]})),
  ...(m.currentRatio.value!==null&&exact(m.currentRatio.value)<1000000n?[{code:"CURRENT_ASSETS_BELOW_CURRENT_LIABILITIES" as const,metric:"currentRatio" as const,sourceRevisions:[current.revisionId]}]:[]),
  ...(m.netDebt.value===null?[{code:"NET_DEBT_NOT_ESTABLISHED" as const,metric:"netDebt" as const,sourceRevisions:[current.revisionId]}]:[])];
 const result={status:"RESEARCH_THESIS" as const,authority:"NONE" as const,decision:"ABSTAIN" as const,
 scope:"ISSUER_ANNUAL_FUNDAMENTAL_HYPOTHESIS_V1" as const,cik:e.cik,asOf,observedAt:e.observedAt,sourceUri:e.sourceUri,
 annualPeriodEnd:current.facts.periodEnd,currency:current.facts.reportingCurrency,annualRevisionIds:e.annualHistory.map(x=>x.revisionId),
 hypothesis,observations,criticalFindings,
 reviewTriggers:metrics.map(metric=>({metric,test:"NONPOSITIVE_OR_UNAVAILABLE_ON_NEXT_VALIDATED_ANNUAL_OBSERVATION" as const})),
 blockers:["CANONICAL_SECURITY_AND_PRICE_REQUIRED","CALIBRATED_INTRINSIC_VALUATION_REQUIRED","COMPETITIVE_DURABILITY_UNVERIFIED","ISSUER_NEWS_MATERIALITY_UNVERIFIED","REVIEWED_TOTAL_RETURN_RISK_REQUIRED","PERSONAL_MANDATE_AND_INDEPENDENT_REVIEW_REQUIRED"],
 limitations:["ACCOUNTING_CFO_LESS_CAPEX_NOT_UNLEVERED_FCFF","HISTORICAL_GROWTH_NOT_FORECAST","SIGN_TESTS_NOT_EMPIRICALLY_CALIBRATED","NO_PEER_RANKING_OR_EXECUTION_AUTHORITY"],
 intrinsicValue:null,expectedReturn:null,investmentRanking:null,orders:null};
 return {...result,revisionId:hash(result)};
}
