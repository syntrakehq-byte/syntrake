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
