import {createHash} from "node:crypto";
import {z} from "zod";
import {evaluateConditionalDecision} from "./conditionalInvestmentDecision";
import {evaluateOpportunityResearch} from "./opportunityResearch";
import {reviewConditionalDecision} from "./conditionalDecisionReview";
type Opportunity=Parameters<typeof evaluateOpportunityResearch>[0];
const id=z.string().min(1).max(128),time=z.iso.datetime({precision:3});
const cohort=z.object({scope:z.literal("REVIEWED_CONDITIONAL_VALUATION_COHORT"),cohortRevisionId:id,comparabilityReviewId:id,
 asOf:time,currency:z.string().regex(/^[A-Z]{3}$/),forecastYears:z.number().int().min(3).max(10),
 members:z.array(z.object({issuerId:z.uuid(),instrumentId:id,listingId:id}).strict()).min(2).max(20)}).strict();
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,reason,comparison:null,investmentRanking:null,orders:null});
const exact=(s:string)=>{const [w,f=""]=s.replace(/^-/,"").split(".");return (BigInt(w)*1000000n+BigInt(f.padEnd(6,"0")))*(s.startsWith("-")?-1n:1n);};
/** Compare only a reviewed like-for-like cohort at the same cutoff, currency,
 * model horizon, stress grid and hypothetical entry policy. Pareto dominance
 * is conditional valuation diagnostics, not expected return or risk ranking.
 * A failed member blocks the comparison rather than silently shrinking it. */
export function compareConditionalOpportunities(input:{opportunities:readonly Opportunity[];cohort:unknown;policy:unknown}){
 const p=cohort.safeParse(input.cohort);if(!p.success)return fail("COMPARABLE_COHORT_REQUIRED");
 const c=p.data;
 if(input.opportunities.length!==c.members.length||new Set(c.members.map(m=>m.issuerId)).size!==c.members.length||
 new Set(c.members.map(m=>m.instrumentId)).size!==c.members.length||new Set(c.members.map(m=>m.listingId)).size!==c.members.length)return fail("COHORT_IDENTITY_INVALID");
 const rows:{issuerId:string;instrumentId:string;listingId:string;opportunityRevisionId:string;decisionRevisionId:string;reviewRevisionId:string;conditionalAction:"BUY_RESEARCH"|"HOLD_RESEARCH"|"SELL_RESEARCH"|"ABSTAIN";conservativeMargin:string;robustConservativeMargin:string;centralMargin:string;scenarioSpread:string;terminalFraction:string}[]=[];
 let grid:string|null=null,quoteDate:string|null=null,policyRevisionId:string|null=null;
 for(const member of [...c.members].sort((a,b)=>a.issuerId.localeCompare(b.issuerId))){
  const matches=input.opportunities.filter(o=>o?.registry?.instrument?.issuerId===member.issuerId&&o.registry.instrument.instrumentId===member.instrumentId&&o.registry.listing?.listingId===member.listingId);
  if(matches.length!==1)return fail("COHORT_MEMBER_UNRESOLVED");
  const op=matches[0],args={opportunity:op,policy:input.policy};
  let r:ReturnType<typeof evaluateOpportunityResearch>,d:ReturnType<typeof evaluateConditionalDecision>;
  try{r=evaluateOpportunityResearch(op);d=evaluateConditionalDecision(args);}catch{return fail("MEMBER_EVIDENCE_INVALID");}
  if(!("projection" in r)||r.status!=="PARTIAL"||r.projection.status!=="AVAILABLE"||!r.intrinsic||r.intrinsic.status!=="AVAILABLE"||
    !r.sensitivity||r.sensitivity.status!=="AVAILABLE"||d.status!=="CONDITIONAL_RULE_EVALUATION"||
    d.holdingScenario!=="NOT_HELD"||r.asOf!==c.asOf||r.intrinsic.currency!==c.currency||
    r.projection.request.scenarios.some(x=>x.annualFcff.length!==c.forecastYears))return fail("MEMBER_NOT_COMPARABLE");
  const nextGrid=JSON.stringify([r.sensitivity.waccOffsetsBps,r.sensitivity.terminalGrowthOffsetsBps]);
  if(grid!==null&&grid!==nextGrid||quoteDate!==null&&quoteDate!==r.intrinsic.marketDate||policyRevisionId!==null&&policyRevisionId!==d.policyRevisionId)return fail("COMPARISON_CONTEXT_MISMATCH");
  grid=nextGrid;quoteDate=r.intrinsic.marketDate;policyRevisionId=d.policyRevisionId;
  const review=reviewConditionalDecision(args,d);
  if(review.status!=="NUMERICAL_CROSSCHECK_PASS")return fail("MEMBER_NUMERICAL_REVIEW_BLOCKED");
  rows.push({...member,opportunityRevisionId:r.revisionId,decisionRevisionId:d.revisionId,reviewRevisionId:review.revisionId,
   conditionalAction:d.conditionalAction,conservativeMargin:d.observations.conservativeMargin,centralMargin:d.observations.centralMargin,robustConservativeMargin:d.observations.robustConservativeMargin,
   scenarioSpread:d.observations.scenarioSpread,terminalFraction:d.observations.centralTerminalValueFraction});
 }
 const entries=rows.filter(x=>x.conditionalAction==="BUY_RESEARCH");
 const dominates=(a:typeof rows[number],b:typeof rows[number])=>{
  const x=[exact(a.robustConservativeMargin),-exact(a.scenarioSpread),-exact(a.terminalFraction)];
  const y=[exact(b.robustConservativeMargin),-exact(b.scenarioSpread),-exact(b.terminalFraction)];
  return x.every((v,i)=>v>=y[i])&&x.some((v,i)=>v>y[i]);
 };
 const result={status:"CONDITIONAL_COMPARISON" as const,authority:"NONE" as const,asOf:c.asOf,currency:c.currency,marketDate:quoteDate,
 cohortRevisionId:c.cohortRevisionId,comparabilityReviewId:c.comparabilityReviewId,policyRevisionId,comparison:rows,
 researchParetoInstrumentIds:entries.filter(a=>!entries.some(b=>a!==b&&dominates(b,a))).map(x=>x.instrumentId),
 investmentRanking:null,selectedInstrument:null,orders:null,decision:"ABSTAIN" as const,
 limitations:["CONDITIONAL_MARGINS_NOT_EXPECTED_RETURNS","NO_EMPIRICAL_RISK_OR_MODEL_CALIBRATION","NO_ALLOCATION_OR_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
