import {createHash} from "node:crypto";
import {evaluateReviewedCanonicalValuation} from "./reviewedCanonicalValuation";

type Input=Parameters<typeof evaluateReviewedCanonicalValuation>[0];
/** Internal research triage. No customer mandate, capital allocation or trading authority.
 * Never accept a precomputed range or signal from a caller. */
export function reviewOpportunity(input:Input){
 const model=evaluateReviewedCanonicalValuation(input);
 const limits={authority:"NONE" as const,decision:"ABSTAIN" as const,orders:null,allocation:null};
 if(model.status!=="AVAILABLE")return {...limits,status:"BLOCKED" as const,
   reviewedValuation:model,stage:model.stage,reason:model.reason,valuation:null};
 const s=model.sensitivity;
 const conclusion=s.coverage!=="COMPLETE"||s.impliedFcffMultiplier===null
   ? "INCOMPLETE_DIAGNOSTICS" : s.position==="ABOVE_RANGE"
   ? "ABOVE_OPTIMISTIC_VALUE" : s.position==="WITHIN_RANGE"
   ? "WITHIN_ESTIMATED_RANGE" : s.belowConservativeInAllCases
   ? "DISCOUNT_SURVIVES_STRESS" : "DISCOUNT_SENSITIVE_TO_STRESS";
 const result={...limits,status:"RESEARCH_ONLY" as const,conclusion,
   reviewedValuation:model,valuation:model.valuation,sensitivity:s,reviewEvidenceId:model.reviewEvidenceId,
   requiresIndependentReview:true as const};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}

import {evaluateOpportunityResearch} from "./opportunityResearch";
import {evaluateConditionalDecision} from "./conditionalInvestmentDecision";
import {reviewConditionalDecision} from "./conditionalDecisionReview";
import {evaluateResolvedSecCommonEquity} from "./equityValuation";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";

// Server only. Bind the conditional model to the same reviewed registry, price,
// capital bridge and annual filing. Neither model can authorize an order.
export function assessReviewedOpportunity(input:{
 reviewed:Input;opportunity:Parameters<typeof evaluateOpportunityResearch>[0];policy:unknown;
}){
 const limits={decision:"ABSTAIN" as const,authority:"NONE" as const,orders:null,allocation:null};
 const stop=(reason:string)=>({...limits,status:"BLOCKED" as const,reason,conditionalAction:null});
 try{
  const {reviewed,policy}=input;
  const baseline=reviewOpportunity(reviewed);
  if(baseline.status!=="RESEARCH_ONLY")return stop(baseline.reason);
  if(baseline.sensitivity.coverage!=="COMPLETE")return stop("INCOMPLETE_STRESS_COVERAGE");
  const opportunity={...input.opportunity,annualEvidence:reviewed.annualEvidence,
   quoteEvidence:reviewed.quoteEvidence,capitalEvidence:reviewed.capitalEvidence};
  const analysis=evaluateOpportunityResearch(opportunity);
  if(analysis.status!=="PARTIAL"||analysis.projection.status!=="AVAILABLE"||analysis.intrinsic?.status!=="AVAILABLE")
   return stop("CONDITIONAL_VALUATION_REQUIRED");
  const v=analysis.intrinsic,b=baseline.valuation;
  const {asOf,observedAt,capitalPolicyId,quotePolicyId}=reviewed.context as {
   asOf:string;observedAt:string;capitalPolicyId:string;quotePolicyId:string};
  const checked=evaluateResolvedSecCommonEquity({...reviewed,dcfRequest:analysis.projection.request,
   context:{asOf,observedAt,capitalPolicyId,quotePolicyId}});
  if(checked.status!=="AVAILABLE"||v.issuerId!==b.issuerId||v.instrumentId!==b.instrumentId||
    v.listingId!==b.listingId||v.asOf!==b.asOf||v.marketDate!==b.marketDate||
    v.marketPrice!==b.marketPrice||v.currency!==b.currency||
    JSON.stringify(v.scenarios)!==JSON.stringify(checked.scenarios)||
    new Set([...Object.values(b.revisions),baseline.reviewedValuation.reviewedAssumptionRevisionId,
      analysis.projection.assumptionRevisionId]).size!==5)return stop("VALUATION_LINEAGE_MISMATCH");
  const prior=opportunity.priorAnnualEvidence as {sourceRefs?:{provider:string;originalSourceId:string;sourceDocumentUri:string}[]};
  const ref=prior?.sourceRefs?.[0];
  if(analysis.annual.revisionIds.length!==2||prior?.sourceRefs?.length!==1||!ref||ref.provider!=="SEC_EDGAR"||
   !/^\d{10}-\d{2}-\d{6}$/.test(ref.originalSourceId)||
   ref.sourceDocumentUri!=="https://www.sec.gov/Archives/edgar/data/"+String(Number(b.issuerCik))+"/"+ref.originalSourceId.replaceAll("-","")+"/"+ref.originalSourceId+"-index.htm"||
   analysis.projection.request.approvedRightsPolicyId!==SEC_ANNUAL_POLICY)return stop("COMPARABLE_SEC_PERIOD_REQUIRED");
  const args={opportunity,policy};
  const proposal=evaluateConditionalDecision(args);
  if(proposal.status!=="CONDITIONAL_RULE_EVALUATION")return stop(proposal.reason);
  const review=reviewConditionalDecision(args,proposal);
  if(review.status!=="NUMERICAL_CROSSCHECK_PASS")return stop(review.reason);
  const action=review.conditionalAction;
  if((action==="BUY_RESEARCH"&&baseline.conclusion!=="DISCOUNT_SURVIVES_STRESS")||
     (action==="SELL_RESEARCH"&&baseline.conclusion!=="ABOVE_OPTIMISTIC_VALUE")||
     (action==="HOLD_RESEARCH"&&baseline.conclusion!=="WITHIN_ESTIMATED_RANGE"&&baseline.conclusion!=="DISCOUNT_SURVIVES_STRESS"))
    return stop("VALUATION_MODELS_DISAGREE");
  const report={...limits,status:"CROSSCHECKED_RESEARCH" as const,conditionalAction:action,
    baseline,analysis,proposal,review};
  return {...report,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(report)).digest("hex")};
 }catch{return stop("INVALID_RESEARCH_INPUT");}
}
