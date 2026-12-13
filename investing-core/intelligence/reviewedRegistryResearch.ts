import { prepareReviewedPreviewRegistry } from "../../market-data-core/reviewedPreviewRegistry";
import { SEC_ANNUAL_POLICY } from "../../market-data-core/secAnnualStatements";
import { readResolvedSecFundamentals } from "./equityValuation";
import { analyzeAnnualFundamentals,calculateAnnualSupplementMetrics,calculateCapitalEfficiencyMetrics,calculateReportedProductiveAssetCashFlow } from "./fundamentalAnalysis";
import {analyzeReportedAnnualCapital} from "./reportedAnnualCapitalAnalysis";
import {assessIndustryMetricApplicability} from "./industryMetricApplicability";
import {analyzeProjectionHistory} from "./projectionHistory";
import {evaluateHistoricalDcfSensitivity} from "./historicalDcfSensitivity";
import {inspectCapitalBridge} from "./capitalBridgeReview";
import {evaluateReviewedCanonicalValuation} from "./reviewedCanonicalValuation";
/** No authorization to produce a price or investment decision from a registry
 * review. The only network requests are the existing bounded SEC reader. */
export async function researchReviewedPreviewRegistry(raw:unknown,options:{userAgent:string;clock?:()=>Date;transport?:typeof fetch}){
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
   // Live current-only SEC research has no approved forecast, bridge or quote producer yet.
   // Run the same canonical composition boundary; do not promote sensitivity output.
   const reviewed=evaluateReviewedCanonicalValuation({...p,annualEvidence:r.evidence.current,reviewedAssumptions:null,capitalEvidence:null,quoteEvidence:null,
     context:{asOf:observedAt,observedAt,assumptionPolicyId:"reviewed-fcff-not-configured",capitalPolicyId:"reviewed-capital-not-configured",quotePolicyId:"canonical-quote-not-configured"}});
   rows.push({status:"RESEARCH_ONLY" as const,ticker:id.listing.ticker,issuerId:id.issuerRef,instrumentId:id.instrumentRef,listingId:id.listingRef,
      reviewId:p.reviewId,identityEvidenceIds:r.identityEvidenceIds,accession:r.evidence.accession,fundamental,annualCapitalResearch:analyzeReportedAnnualCapital(annualFacts,r.evidence.annualCapitalResearch,r.evidence.industry,{cik:r.evidence.cashFlowFactEvidence.cik,accession:r.evidence.accession,asOf:observedAt}),industry:r.evidence.industry,industryApplicability,cashFlowFactEvidence:r.evidence.cashFlowFactEvidence,productiveAssetCashFlow:calculateReportedProductiveAssetCashFlow(annual,r.evidence.cashFlowFactEvidence,{cik:r.evidence.cashFlowFactEvidence.cik,accession:r.evidence.accession,asOf:observedAt}),supplementaryMetrics,capitalEfficiencyMetrics,supplementRevisionId:r.evidence.supplement.revisionId,capitalEfficiencyRevisionId:r.evidence.capitalEfficiency.revisionId,projectionHistory,conditionalDcf:industryApplicability.dcfApplicability==="SPECIALIZED_MODEL_REQUIRED"?null:evaluateHistoricalDcfSensitivity(r.evidence.current,r.evidence.projectionHistory,observedAt),capital:r.evidence.capital,capitalReview:inspectCapitalBridge(r.evidence.capital),
      valuation:null,reviewedValuation:reviewed,valuationBlockers:["REVIEWED_FCFF_ASSUMPTIONS","COMPLETE_REVIEWED_EQUITY_BRIDGE","APPROVED_CANONICAL_QUOTE"],authority:"NONE" as const});
 }
 return rows;
}
