import {createHash} from "node:crypto";
import {z} from "zod";
import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "./portfolioConstruction";
import {assessConditionalPortfolioRisk} from "./portfolioRisk";
import {regularizeResearchCovariance} from "./researchCovariance";
import {solveClassPreservingQuadratic} from "./quadraticResearchSolver";
type Input=Omit<Parameters<typeof assessConditionalPortfolioRisk>[0],"candidateWeights">;
const settingsSchema=z.object({method:z.literal("CLASS_PRESERVING_REGULARIZED_MIN_VARIANCE"),
 diagonalShrinkageBps:z.number().int().min(100).max(10000),maxSweeps:z.number().int().min(1).max(100)}).strict();
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,weights:null,executionEligibility:"UNAVAILABLE" as const});
const round=(v:number)=>Number(v.toFixed(12));
/** Conditional integer-bps coordinate descent on a diagonal-shrunk historical
 * covariance. Fixed cash and class weights; retain every security at >=1bp.
 * Each move transfers within a class and preserves instrument/fund/issuer caps.
 * This is a bounded pairwise local search, not a proof of global optimality.
 * Recompute original sample risk independently for the proposed weights.
 * No assumed future expected returns, trades or mandate/optimizer approval. */
export function optimizeConditionalMinimumVariance(input:Input,settings:unknown){
 const s=settingsSchema.safeParse(settings),p=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 if(!s.success||!p.success)return fail("OPTIMIZATION_CONTEXT_INVALID");
 const baseline=constructConditionalPortfolio(input.construction);
 if(baseline.status!=="CONDITIONAL_RESEARCH"||baseline.weights.length<2||baseline.weights.length>50)return fail("BASELINE_UNAVAILABLE");
 const original=assessConditionalPortfolioRisk(input);
 if(original.status!=="CONDITIONAL_RESEARCH")return fail("RISK_EVIDENCE_UNAVAILABLE");
 const rows=baseline.weights,n=rows.length,cov=original.metrics.annualizedSampleCovariance;
 const matrix=regularizeResearchCovariance(cov,n,s.data.diagonalShrinkageBps);
 if(!matrix)return fail("REGULARIZED_COVARIANCE_INVALID");
 const solved=solveClassPreservingQuadratic(rows,p.data,matrix,Array<number>(n).fill(0),s.data.maxSweeps);
 if(!solved)return fail("QUADRATIC_SEARCH_UNAVAILABLE");
 const {weights,initial,final,sweeps,moves}=solved;
 const candidate=assessConditionalPortfolioRisk({...input,candidateWeights:weights});
 if(candidate.status!=="CONDITIONAL_RESEARCH")return fail("CANDIDATE_RISK_UNAVAILABLE");
 const comparison={baselineVolatility:original.metrics.annualizedHistoricalVolatility,
 candidateVolatility:candidate.metrics.annualizedHistoricalVolatility,
 baselineDrawdown:original.metrics.maximumHistoricalDrawdown,candidateDrawdown:candidate.metrics.maximumHistoricalDrawdown,
 baselineRegularizedVariance:round(initial),candidateRegularizedVariance:round(final)};
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:s.data.method,
 asOf:baseline.asOf,accountId:baseline.accountId,mandateRevisionId:baseline.mandateRevisionId,
 baselinePortfolioRevisionId:baseline.revisionId,baselineRiskRevisionId:original.revisionId,candidateRiskRevisionId:candidate.revisionId,
 weights,cashWeightBps:baseline.cashWeightBps,settings:s.data,sweeps,moves,comparison,
 candidateHistoricalBreaches:candidate.breaches,rawSampleRiskImproved:comparison.candidateVolatility<comparison.baselineVolatility,
 convergence:"NO_IMPROVING_FEASIBLE_PAIRWISE_MOVE_AT_TOLERANCE" as const,optimalityDiagnostic:solved.optimalityDiagnostic,globalOptimality:null,
 selectedPortfolio:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
 limitations:["FIXED_CLASS_AND_CASH_WEIGHTS","INTEGER_BPS_LOCAL_SEARCH","SHRINKAGE_NOT_EMPIRICALLY_CALIBRATED",
 "SAME_SAMPLE_IN_SAMPLE_COMPARISON","NO_FORWARD_RISK_CERTIFICATION","NO_ETF_LOOKTHROUGH","NO_OPTIMIZATION_OR_EXECUTION_AUTHORITY"]};
 return {...result,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(result)).digest("hex")};
}
