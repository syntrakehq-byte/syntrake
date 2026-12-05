import {validatePublishedImpliedErp} from "../../market-data-core/publishedImpliedErp";
/** Keep external estimates internal to the restricted research path.
 * Expose readiness only; a reviewed issuer beta, debt cost, tax shield and
 * market value weights remain required. Do not mix the paired Treasury rate
 * with the latest daily Treasury observation in an implicit CAPM calculation. */
export function assessCostOfCapitalEvidence(raw:unknown,asOf:string,approvedRights:readonly string[]){
 const e=validatePublishedImpliedErp(raw,asOf,approvedRights);
 return {status:e?"PARTIAL" as const:"UNAVAILABLE" as const,authority:"NONE" as const,
   impliedErpEvidence:e?{estimateDate:e.estimateDate,observedAt:e.observedAt,sourceUri:e.sourceUri,revisionId:e.revisionId,method:e.method}:null,
   reviewedIssuerBeta:null,reviewedMarginalDebtCost:null,reviewedTaxShield:null,reviewedMarketCapitalWeights:null,
   waccBps:null,companyCostOfEquityBps:null,
   blockers:["ISSUER_TOTAL_RETURN_BETA_UNAVAILABLE","MARGINAL_DEBT_COST_UNAVAILABLE","REVIEWED_CAPITAL_WEIGHTS_UNAVAILABLE","TAX_SHIELD_UNREVIEWED","ERP_RISKFREE_DATE_AND_METHOD_REVIEW_REQUIRED","PRODUCTION_DATA_RIGHTS_UNREVIEWED"]};
}
