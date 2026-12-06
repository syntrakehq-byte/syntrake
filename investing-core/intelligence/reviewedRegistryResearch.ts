import { prepareReviewedPreviewRegistry } from "../../market-data-core/reviewedPreviewRegistry";
import { SEC_ANNUAL_POLICY } from "../../market-data-core/secAnnualStatements";
import { readResolvedSecFundamentals } from "./equityValuation";
import { analyzeAnnualFundamentals } from "./fundamentalAnalysis";
import {inspectCapitalBridge} from "./capitalBridgeReview";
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
   rows.push({status:"RESEARCH_ONLY" as const,ticker:id.listing.ticker,issuerId:id.issuerRef,instrumentId:id.instrumentRef,listingId:id.listingRef,
      reviewId:p.reviewId,identityEvidenceIds:r.identityEvidenceIds,accession:r.evidence.accession,fundamental,capital:r.evidence.capital,capitalReview:inspectCapitalBridge(r.evidence.capital),
      valuation:null,valuationBlockers:["REVIEWED_FCFF_ASSUMPTIONS","COMPLETE_REVIEWED_EQUITY_BRIDGE","APPROVED_CANONICAL_QUOTE"],authority:"NONE" as const});
 }
 return rows;
}
