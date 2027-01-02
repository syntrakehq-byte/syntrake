import { prepareReviewedPreviewRegistry } from "../../market-data-core/reviewedPreviewRegistry";
import { SEC_ANNUAL_POLICY } from "../../market-data-core/secAnnualStatements";
import { readResolvedSecFundamentals } from "./equityValuation";
import { analyzeAnnualFundamentals,calculateAnnualSupplementMetrics,calculateCapitalEfficiencyMetrics,calculateReportedProductiveAssetCashFlow } from "./fundamentalAnalysis";
import {analyzeReportedAnnualCapital} from "./reportedAnnualCapitalAnalysis";
import {assessIndustryMetricApplicability} from "./industryMetricApplicability";
import {analyzeProjectionHistory} from "./projectionHistory";
import {evaluateHistoricalDcfSensitivity} from "./historicalDcfSensitivity";
import {inspectCapitalBridge} from "./capitalBridgeReview";
import {reviewOpportunity} from "./opportunityReview";
import {readCanonicalSecDailyClose} from "../../market-data-core/dynamicMarketGateway";
/** No authorization to produce a price or investment decision from a registry
 * review. Market access requires explicit server configuration and a pinned build. */
export async function researchReviewedPreviewRegistry(raw:unknown,options:{
 readReviews?:(key:{issuerId:string;instrumentId:string;annualRevision:string;asOf:string})=>Promise<{
   assumptions:unknown;capital:unknown;assumptionPolicyId:string;capitalPolicyId:string}>;
 market?:Pick<Parameters<typeof readCanonicalSecDailyClose>[0],"env"|"checkoutSha"|"transport">;userAgent:string;clock?:()=>Date;transport?:typeof fetch}){
 const clock=options.clock??(()=>new Date()),asOf=clock().toISOString();
 const prepared=prepareReviewedPreviewRegistry(raw,asOf,asOf);
 const rows=[];
 for(const p of prepared){
   const r=await readResolvedSecFundamentals({...p,approvedRegistryPolicyIds:[...p.approvedRegistryPolicyIds,SEC_ANNUAL_POLICY],
      asOf,userAgent:options.userAgent,clock,...(options.transport?{transport:options.transport}:{})});
   const id=p.registry[0];
   if(r.status!=="AVAILABLE"){rows.push({status:"UNAVAILABLE" as const,ticker:id.listing.ticker,reason:r.reason,authority:"NONE" as const});continue;}
   const observedAt=r.evidence.observedAt;
   const fundamental=analyzeAnnualFundamentals(r.evidence.current,r.evidence.prior,{issuerId:id.issuerRef,asOf:observedAt,observedAt,approvedRightsPolicyId:SEC_ANNUAL_POLICY});
   if(fundamental.status==="UNAVAILABLE"||r.evidence.current.status!=="AVAILABLE"){rows.push({status:"UNAVAILABLE" as const,ticker:id.listing.ticker,reason:"FUNDAMENTAL_EVIDENCE_UNAVAILABLE",authority:"NONE" as const});continue;}
   const annual=r.evidence.current.value,{issuerId:_,...annualFacts}=annual,prior=r.evidence.prior?.status==="AVAILABLE"?r.evidence.prior.value:null;
   const supplementaryMetrics=calculateAnnualSupplementMetrics(annual,prior,r.evidence.supplement.current,r.evidence.supplement.prior);
   const capitalEfficiencyMetrics=calculateCapitalEfficiencyMetrics(annual,prior,r.evidence.capitalEfficiency.current,r.evidence.capitalEfficiency.prior,r.evidence.supplement.current);
   const projectionHistory=analyzeProjectionHistory(r.evidence.projectionHistory,observedAt);
   const industryApplicability=assessIndustryMetricApplicability(r.evidence.industry,{cik:r.evidence.cashFlowFactEvidence.cik,asOf:observedAt});
   const close=options.market?await readCanonicalSecDailyClose({
     ...options.market,candidate:p.candidate,registry:p.registry,clock,asOf:observedAt,
     approvedPolicyIds:[...p.approvedRegistryPolicyIds,"market-authenticated-readthrough"],
   }):null;
   // Do not infer publication time from retrieval or promote a flagged quote.
   const marketReview=close?.status==="AVAILABLE"?{
     status:"OBSERVED" as const,marketDate:close.marketDate,observedAt:close.observedAt,
     sourceRevisionId:close.sourceRevisionId,flags:close.quality.flags,
     blocker:close.valuationBlocker,valuationReady:false as const,
   }:{status:"UNAVAILABLE" as const,reason:close?.reason??"MARKET_NOT_CONFIGURED",valuationReady:false as const};
   const cutoff=close?.status==="AVAILABLE"?close.observedAt:observedAt;
   const reviews=options.readReviews?await options.readReviews({issuerId:id.issuerRef,
     instrumentId:id.instrumentRef,annualRevision:r.evidence.current.revisionId,asOf:cutoff}):null;
   const reviewed=reviewOpportunity({...p,annualEvidence:r.evidence.current,reviewedAssumptions:reviews?.assumptions??null,
     capitalEvidence:reviews?.capital??null,quoteEvidence:close?.status==="AVAILABLE"?close.quoteEvidence:null,
     context:{asOf:cutoff,observedAt:clock().toISOString(),assumptionPolicyId:reviews?.assumptionPolicyId??"unconfigured",
       capitalPolicyId:reviews?.capitalPolicyId??"unconfigured",quotePolicyId:"market-authenticated-readthrough"}});
   rows.push({status:"RESEARCH_ONLY" as const,ticker:id.listing.ticker,issuerId:id.issuerRef,instrumentId:id.instrumentRef,listingId:id.listingRef,
      reviewId:p.reviewId,identityEvidenceIds:r.identityEvidenceIds,accession:r.evidence.accession,fundamental,annualCapitalResearch:analyzeReportedAnnualCapital(annualFacts,r.evidence.annualCapitalResearch,r.evidence.industry,{cik:r.evidence.cashFlowFactEvidence.cik,accession:r.evidence.accession,asOf:observedAt}),industry:r.evidence.industry,industryApplicability,cashFlowFactEvidence:r.evidence.cashFlowFactEvidence,productiveAssetCashFlow:calculateReportedProductiveAssetCashFlow(annual,r.evidence.cashFlowFactEvidence,{cik:r.evidence.cashFlowFactEvidence.cik,accession:r.evidence.accession,asOf:observedAt}),supplementaryMetrics,capitalEfficiencyMetrics,supplementRevisionId:r.evidence.supplement.revisionId,capitalEfficiencyRevisionId:r.evidence.capitalEfficiency.revisionId,projectionHistory,conditionalDcf:industryApplicability.dcfApplicability==="SPECIALIZED_MODEL_REQUIRED"?null:evaluateHistoricalDcfSensitivity(r.evidence.current,r.evidence.projectionHistory,observedAt),capital:r.evidence.capital,capitalReview:inspectCapitalBridge(r.evidence.capital),
      valuation:reviewed.valuation,marketReview,opportunityReview:reviewed,reviewedValuation:reviewed.reviewedValuation,
      valuationBlockers:[...(!reviews?.assumptions?["REVIEWED_FCFF_ASSUMPTIONS"]:[]),
       ...(!reviews?.capital?["COMPLETE_REVIEWED_EQUITY_BRIDGE"]:[]),
       marketReview.status==="OBSERVED"?marketReview.blocker:marketReview.reason,
       ...(reviewed.status==="BLOCKED"?[reviewed.reason]:[])],authority:"NONE" as const});
 }
 return rows;
}
