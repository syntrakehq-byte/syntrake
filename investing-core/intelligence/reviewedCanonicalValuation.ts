import {z} from "zod";
import type {CatalogCandidate} from "../../market-data-core/instrumentDiscovery";
import type {CanonicalIdentity} from "../../market-data-core/canonicalIdentityResolver";
import {resolveSecIssuerForListing} from "../../market-data-core/secIssuerIdentity";
import {buildReviewedDcf} from "./reviewedDcfAssumptions";
import {evaluateResolvedSecCommonEquity} from "./equityValuation";

const contextSchema=z.object({asOf:z.iso.datetime({precision:3}),observedAt:z.iso.datetime({precision:3}),
 assumptionPolicyId:z.string().min(1).max(128),capitalPolicyId:z.string().min(1).max(128),quotePolicyId:z.string().min(1).max(128)}).strict();
type Input={candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];
 annualEvidence:unknown;reviewedAssumptions:unknown;capitalEvidence:unknown;quoteEvidence:unknown;context:unknown};
const blocked=(stage:"CONTEXT"|"IDENTITY"|"REVIEWED_DCF"|"EQUITY",reason:string)=>({status:"UNAVAILABLE" as const,stage,reason,authority:"NONE" as const,valuation:null});
/** Server-only composition boundary. The inputs MUST come from approved
 * evidence producers, not a client request. Validation is not independent
 * review or signature verification. No conditional sensitivity fallback. */
export function evaluateReviewedCanonicalValuation(input:Input){
 try{
  const c=contextSchema.safeParse(input.context);
  if(!c.success||c.data.asOf>c.data.observedAt)return blocked("CONTEXT","INVALID_CUTOFF");
  const ctx=c.data;
  const resolved=resolveSecIssuerForListing({candidate:input.candidate,registry:input.registry,approvedRightsPolicyIds:input.approvedRegistryPolicyIds,asOf:ctx.asOf});
  if(resolved.status!=="AVAILABLE"||!input.approvedRegistryPolicyIds.includes(input.candidate.source.licensePolicyId))return blocked("IDENTITY","IDENTITY_UNRESOLVED");
  const dcf=buildReviewedDcf(input.annualEvidence,input.reviewedAssumptions,{asOf:ctx.asOf,observedAt:ctx.observedAt,approvedReviewPolicyId:ctx.assumptionPolicyId});
  if(dcf.status!=="AVAILABLE")return blocked("REVIEWED_DCF",dcf.reason);
  if(dcf.request.issuerId!==resolved.mapping.issuerId)return blocked("IDENTITY","ISSUER_MISMATCH");
  const equity=evaluateResolvedSecCommonEquity({candidate:input.candidate,registry:input.registry,
   approvedRegistryPolicyIds:input.approvedRegistryPolicyIds,annualEvidence:input.annualEvidence,dcfRequest:dcf.request,
   capitalEvidence:input.capitalEvidence,quoteEvidence:input.quoteEvidence,
   context:{asOf:ctx.asOf,observedAt:ctx.observedAt,capitalPolicyId:ctx.capitalPolicyId,quotePolicyId:ctx.quotePolicyId}});
  if(equity.status!=="AVAILABLE")return blocked("EQUITY",equity.reason);
  if(new Set([equity.revisions.annual,equity.revisions.capital,equity.revisions.quote,dcf.reviewRevisionId]).size!==4)
    return blocked("EQUITY","REVISION_NAMESPACE_COLLISION");
  return {status:"AVAILABLE" as const,authority:"NONE" as const,valuation:equity,
   reviewedAssumptionRevisionId:dcf.reviewRevisionId,reviewEvidenceId:dcf.reviewEvidenceId,dcf:dcf.result};
 }catch{return blocked("CONTEXT","INVALID_INPUT");}
}
