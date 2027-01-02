import {createHash} from "node:crypto";
import {z} from "zod";
import {analyzeAnnualFundamentals} from "./fundamentalAnalysis";
import {projectEnterpriseDcf} from "./dcfScenarioProjection";
import {evaluateCommonEquity,evaluateRelativeValuation} from "./equityValuation";
import {analyzeEnterpriseDcfSensitivity,solveConditionalFcffGrowth} from "./discountedCashFlow";
import type {RegistryInstrument,RegistryListing} from "../../market-data-core/identity";

const time=z.iso.datetime({precision:3}),id=z.string().min(1).max(128);
const contextSchema=z.object({asOf:time,observedAt:time,annualPolicyId:id,assumptionPolicyId:id,capitalPolicyId:id,quotePolicyId:id,
 approvedRightsPolicyIds:z.array(id).min(1)}).strict();
const digest=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const operationalBlockers=["PERSONAL_MANDATE_UNVERIFIED","BROKER_ELIGIBILITY_UNVERIFIED","PORTFOLIO_RISK_UNVERIFIED",
 "TRANSACTION_COSTS_AND_LIQUIDITY_UNVERIFIED","INDEPENDENT_REVIEW_REQUIRED","NEWS_MATERIALITY_UNVERIFIED","FORECAST_CALIBRATION_UNVERIFIED"] as const;
/** The output of the existing issuer research batch is not a canonical
 * security identity. The report never upgrades the research status to
 * broker eligibility, nor hides missing evidence behind an aggregate score. */
export function summarizeOpportunityDiscovery<T extends {ticker:string;cik:string;status:string;financials:null|{
 observedAt:string;revisionIds:readonly string[];metrics:Record<string,{value:string|null}>;capitalReconciliation?:unknown;
 factors:{status:string;features:readonly {value:string|null}[]|null}
 }}>(rows:readonly T[],asOf:string,source:{secHash:string;nasdaqHash?:string;nyseHash?:string}){
 time.parse(asOf);
 if(rows.length>4||new Set(rows.map(r=>r.ticker)).size!==rows.length||
 (!source.nasdaqHash&&!source.nyseHash)||![source.secHash,...(source.nasdaqHash!==undefined?[source.nasdaqHash]:[]),...(source.nyseHash!==undefined?[source.nyseHash]:[])].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error("DISCOVERY_BATCH_INVALID");
 const candidates=rows.map(r=>{
  const f=r.financials,age=f?Date.parse(asOf)-Date.parse(f.observedAt):null;
  const fresh=f!==null&&age!==null&&Number.isFinite(age)&&age>=0&&age<=300000;
  const reasons=["CANONICAL_IDENTITY_UNVERIFIED","REAL_AUTHORIZED_QUOTE_UNAVAILABLE","COMPLETE_EQUITY_BRIDGE_UNAVAILABLE",
  "CALIBRATED_VALUATION_UNAVAILABLE","CERTIFIED_TOTAL_RETURN_RISK_UNAVAILABLE",...operationalBlockers] as string[];
  if(!fresh)reasons.unshift(f?"FINANCIAL_EVIDENCE_STALE":"FINANCIAL_EVIDENCE_UNAVAILABLE");
  else if(f.factors.status!=="PARTIAL"||!f.factors.features?.length||!f.factors.features.every(x=>x.value!==null))reasons.unshift("FACTOR_EVIDENCE_INCOMPLETE");
  return {ticker:r.ticker,cik:r.cik,status:fresh?"RESEARCH_CANDIDATE" as const:"RESEARCH_BLOCKED" as const,
    sourceStatus:r.status,annualRevisionIds:fresh?[...f.revisionIds]:[],blockers:reasons,investmentEligibility:"UNAVAILABLE" as const,ranking:null};
 });
 return {scope:"BOUNDED_DISCOVERY_RESEARCH" as const,authority:"NONE" as const,asOf,
  sources:source,candidates,eligibleCount:0,investmentRanking:null,
  revisionId:digest([asOf,source,candidates])};
}
/** Orchestrate already validated canonical model inputs; no provider calls,
 * assumptions fabrication, investment score or order authority. Trusted server
 * is responsible for input provenance, mandate, registry ownership and rights.
 * A conditional valuation is not a calibrated forecast or investment decision. */
export function evaluateOpportunityResearch(input:{
 annualEvidence:unknown;priorAnnualEvidence:unknown;assumptionEvidence:unknown;capitalEvidence:unknown;quoteEvidence:unknown;
 registry:{instrument:RegistryInstrument;listing:RegistryListing};context:unknown;sensitivityGrid:unknown;
}){
 const c=contextSchema.safeParse(input.context);
 const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,reason,investmentEligibility:"UNAVAILABLE" as const,investmentRanking:null});
 if(!c.success||c.data.asOf>c.data.observedAt||
 ![c.data.annualPolicyId,c.data.assumptionPolicyId,c.data.capitalPolicyId,c.data.quotePolicyId].every(v=>c.data.approvedRightsPolicyIds.includes(v)))
  return unavailable("CONTEXT_OR_RIGHTS_INVALID");
 const x=c.data,issuerId=input.registry?.instrument?.issuerId;
 if(!issuerId||!z.uuid().safeParse(issuerId).success)return unavailable("CANONICAL_ISSUER_UNAVAILABLE");
 const annual=analyzeAnnualFundamentals(input.annualEvidence,input.priorAnnualEvidence,{issuerId,asOf:x.asOf,observedAt:x.observedAt,approvedRightsPolicyId:x.annualPolicyId});
 if(annual.status==="UNAVAILABLE"||!annual.periodEnd)
  return unavailable("ANNUAL_EVIDENCE_UNAVAILABLE");
 const projection=projectEnterpriseDcf({annualEvidence:input.annualEvidence,assumptionEvidence:input.assumptionEvidence,
 context:{issuerId,asOf:x.asOf,observedAt:x.observedAt,annualPolicyId:x.annualPolicyId,assumptionPolicyId:x.assumptionPolicyId}});
 const valuationContext={asOf:x.asOf,observedAt:x.observedAt,capitalPolicyId:x.capitalPolicyId,quotePolicyId:x.quotePolicyId};
 const v={annualEvidence:input.annualEvidence,capitalEvidence:input.capitalEvidence,quoteEvidence:input.quoteEvidence,registry:input.registry};
 const relative=evaluateRelativeValuation({...v,context:{...valuationContext,annualPolicyId:x.annualPolicyId}});
 const intrinsic=projection.status==="AVAILABLE"?evaluateCommonEquity({...v,dcfRequest:projection.request,context:valuationContext,sensitivityGrid:input.sensitivityGrid}):null;
 const sensitivity=intrinsic?.status==="AVAILABLE"&&intrinsic.sensitivity?intrinsic.sensitivity:projection.status==="AVAILABLE"?analyzeEnterpriseDcfSensitivity(input.annualEvidence,projection.request,input.sensitivityGrid):null;
 const reverseDcf=projection.status==="AVAILABLE"&&"estimatedEnterpriseValue" in relative&&relative.status==="PARTIAL"&&relative.estimatedEnterpriseValue!==null&&relative.revisions.annual===projection.annualRevisionId?solveConditionalFcffGrowth(input.annualEvidence,projection.request,relative.estimatedEnterpriseValue):null;
 const blockers=[...operationalBlockers] as string[];
 if(projection.status!=="AVAILABLE")blockers.push("CONDITIONAL_DCF_UNAVAILABLE:"+projection.reason);
 if(intrinsic===null)blockers.push("INTRINSIC_VALUE_UNAVAILABLE");
 else if(intrinsic.status!=="AVAILABLE")blockers.push("INTRINSIC_VALUE_UNAVAILABLE:"+intrinsic.reason);
 if(!("metrics" in relative)||relative.status==="UNAVAILABLE")blockers.push("RELATIVE_VALUATION_UNAVAILABLE");
 if(!sensitivity||sensitivity.status!=="AVAILABLE")blockers.push("COMPLETE_SENSITIVITY_GRID_UNAVAILABLE");
 if(intrinsic?.status==="AVAILABLE"&&intrinsic.stressMargins?.status!=="AVAILABLE")blockers.push("POSITIVE_STRESS_EQUITY_REQUIRED");
 blockers.push("CERTIFIED_TOTAL_RETURN_RISK_UNAVAILABLE");
 const result={status:"PARTIAL" as const,scope:"CANONICAL_CONDITIONAL_OPPORTUNITY_RESEARCH" as const,authority:"NONE" as const,
  issuerId,asOf:x.asOf,annual,projection,intrinsic,relative,sensitivity,reverseDcf,blockers,investmentEligibility:"UNAVAILABLE" as const,
  investmentRanking:null,expectedReturn:null,allocation:null};
 return {...result,revisionId:digest(result)};
}
