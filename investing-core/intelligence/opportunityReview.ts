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
  const source=input.opportunity;
  if(source.annualEvidence!==reviewed.annualEvidence||source.quoteEvidence!==reviewed.quoteEvidence||
     source.capitalEvidence!==reviewed.capitalEvidence){
   const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
   if(!same(source.annualEvidence,reviewed.annualEvidence)||!same(source.quoteEvidence,reviewed.quoteEvidence)||
      !same(source.capitalEvidence,reviewed.capitalEvidence))return stop("VALUATION_EVIDENCE_MISMATCH");
  }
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
  if(action==="SELL_RESEARCH"&&baseline.sensitivity.stress.some(s=>s.status!=="CALCULATED"||Number(s.high)>=Number(b.marketPrice)))
   return stop("EXIT_NOT_CONFIRMED_ACROSS_STRESS");
  if((action==="BUY_RESEARCH"&&baseline.conclusion!=="DISCOUNT_SURVIVES_STRESS")||
     (action==="SELL_RESEARCH"&&baseline.conclusion!=="ABOVE_OPTIMISTIC_VALUE")||
     (action==="HOLD_RESEARCH"&&baseline.conclusion!=="WITHIN_ESTIMATED_RANGE"&&baseline.conclusion!=="DISCOUNT_SURVIVES_STRESS"))
    return stop("VALUATION_MODELS_DISAGREE");
  const report={...limits,status:"CROSSCHECKED_RESEARCH" as const,conditionalAction:action,
    baseline,analysis,proposal,review};
  return {...report,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(report)).digest("hex")};
 }catch{return stop("INVALID_RESEARCH_INPUT");}
}

import {statementSchema} from "../../market-data-core/annualStatement";
import type {researchListedIssuerPage} from "./issuerResearch";
type Page=Awaited<ReturnType<typeof researchListedIssuerPage>>;
type Candidate=Page["rows"][number];
type Inputs=Parameters<typeof assessReviewedOpportunity>[0];
export type ListedReviewReader=(key:{cik:string;ticker:string;mic:string;accession:string;
 annualRevisionIds:readonly string[];asOf:string})=>Promise<Inputs|null>;

// A screened ticker is never an instrument identifier. Reconcile both periods
// with the canonical statements and recheck the FIGIs before reporting a rule.
export function matchScreenedFiling(input:Inputs,key:{cik:string;ticker:string;mic:string;accession:string;
 annualRevisionIds:readonly string[];instrumentFigi:string;listingFigi:string}){
 const {reviewed,opportunity}=input;
 const checked=reviewOpportunity(reviewed);
 if(checked.status!=="RESEARCH_ONLY")return false;
 const v=checked.valuation;
 const identity=reviewed.registry.find(i=>i.issuerRef===v.issuerId&&i.instrumentRef===v.instrumentId&&i.listingRef===v.listingId);
 if(!identity||v.issuerCik!==key.cik||identity.listing.mic!==key.mic||identity.listing.ticker!==key.ticker||
    key.annualRevisionIds.length!==2)return false;
 for(const scope of ["LISTING","INSTRUMENT"] as const){
  const ids=identity.identifiers.filter(x=>x.type==="FIGI"&&x.scope===scope&&v.identityEvidenceIds.includes(x.evidenceId));
  if(ids.length!==1||ids[0].value!==(scope==="LISTING"?key.listingFigi:key.instrumentFigi))return false;
 }
 return [reviewed.annualEvidence,opportunity.priorAnnualEvidence].every((raw,index)=>{
  const e=raw as {value:unknown;sourceRefs?:{originalSourceId:string}[]};
  const item=statementSchema.safeParse(e?.value);
  if(!item.success||item.data.issuerId!==v.issuerId||e.sourceRefs?.length!==1||
    e.sourceRefs[0].originalSourceId!==key.accession)return false;
  const {issuerId:_,...facts}=item.data;
  return "sha256:"+createHash("sha256").update(JSON.stringify([key.cik,key.accession,facts])).digest("hex")===key.annualRevisionIds[index];
 });
}

export async function reviewListedPage(page:Page,read?:ListedReviewReader,clock:()=>Date=()=>new Date()){
 const queue=page.researchQueue;
 async function review(row:Candidate){
  const task=queue.queue?.find(t=>t.cik===row.cik&&t.ticker===row.ticker);
  const block=(reason:string)=>({ticker:row.ticker,cik:row.cik,status:"BLOCKED" as const,reason,
    conditionalAction:null,decision:"ABSTAIN" as const,authority:"NONE" as const,orders:null,allocation:null});
  const f=row.financials,figi=row.identityEvidence.figi;
  if(!f||!figi||row.identityEvidence.reason!=="SUPPORTING_MATCH")return block(row.status);
  if(!task||task.stage!=="VALUATION_RESEARCH")return block(task?.reason??"QUEUE_UNAVAILABLE");
  if(f.thesis.status!=="RESEARCH_THESIS"||task.thesisRevisionId!==f.thesis.revisionId||
    row.status!=="RESEARCH_METRICS_AVAILABLE")return block("INCOMPLETE_SCREENING_EVIDENCE");
  if(f.industryApplicability.status==="UNAVAILABLE"||f.industryApplicability.dcfApplicability==="SPECIALIZED_MODEL_REQUIRED")
   return block("SECTOR_MODEL_REVIEW_REQUIRED");
  if(!read)return block("REVIEWED_INPUTS_REQUIRED");
  const key={cik:row.cik,ticker:row.ticker,mic:row.mic,accession:f.accession,annualRevisionIds:f.revisionIds,asOf:f.observedAt};
  try{
   const fresh=()=>{const age=clock().getTime()-Date.parse(f.apiObservedAt);return age>=0&&age<=300000;};
   if(!fresh())return block("SCREENING_WINDOW_EXPIRED");
   const evidence=await read(key);
   if(!evidence)return block("REVIEWED_INPUTS_REQUIRED");
   if(!fresh()||!matchScreenedFiling(evidence,{...key,instrumentFigi:figi.shareClassFIGI,listingFigi:figi.figi}))
    return block("SCREENING_LINEAGE_MISMATCH");
   const result=assessReviewedOpportunity(evidence);
   if(result.status==="BLOCKED")return block(result.reason);
   const at=Date.parse(result.analysis.asOf);
   if(at<Date.parse(f.observedAt)||at>clock().getTime())return block("REVIEW_OUTSIDE_WINDOW");
   return {ticker:row.ticker,cik:row.cik,...result};
  }catch{return block("REVIEW_UNAVAILABLE");}
 }
 const results=[];
 for(const row of page.rows)results.push(await review(row));
 return results;
}
