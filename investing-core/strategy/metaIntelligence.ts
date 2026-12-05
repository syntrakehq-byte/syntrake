import {createHash} from "node:crypto";
import {z} from "zod";
import {constructConditionalPortfolio,describePortfolioMethods,portfolioResearchPolicySchema} from "../portfolio/portfolioConstruction";
import {assessConditionalPortfolioRisk} from "../portfolio/portfolioRisk";
import {optimizeConditionalMinimumVariance} from "../portfolio/minimumVariance";
import {optimizeConditionalRiskParity} from "../portfolio/riskParity";
import {optimizeConditionalMeanVariance} from "../portfolio/meanVariance";
import {optimizeConditionalBlackLitterman} from "../portfolio/blackLitterman";
import {optimizeConditionalHierarchicalRiskParity} from "../portfolio/hierarchicalRiskParity";
import {describeStrategyRegistry} from "./strategyEngine";
import type {summarizeOpportunityDiscovery} from "../intelligence/opportunityResearch";

type Input=Omit<Parameters<typeof assessConditionalPortfolioRisk>[0],"candidateWeights">;
type Weights={instrumentId:string;weightBps:number}[];
type Risk=Extract<ReturnType<typeof assessConditionalPortfolioRisk>,{status:"CONDITIONAL_RESEARCH"}>;
type Candidate={method:string;status:"CONDITIONAL_RESEARCH"|"UNAVAILABLE";reason:string|null;weights:Weights|null;
 calculationRevisionId:string|null;riskRevisionId:string|null;annualizedHistoricalVolatility:number|null;
 maximumHistoricalDrawdown:number|null;historicalConstantWeightGrossReturn:number|null;
 robustHistoricalVolatility:number|null;robustHistoricalDrawdown:number|null;buyAndHoldGrossReturn:number|null;weightDriftFindingCount:number|null;breaches:string[]|null};
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const optionsSchema=z.object({diagonalShrinkageBps:z.number().int().min(100).max(10000),
 maxSweeps:z.number().int().min(1).max(100),riskParityToleranceBps:z.number().int().min(1).max(1000),
 meanVariance:z.object({riskAversionMilli:z.number().int().min(100).max(100000),forecastPolicyId:z.string().min(1).max(128)}).strict().nullable(),
 blackLitterman:z.object({riskAversionMilli:z.number().int().min(100).max(100000),tauBps:z.number().int().min(1).max(10000),viewPolicyId:z.string().min(1).max(128)}).strict().nullable()}).strict();
const unavailable=(method:string,reason:string):Candidate=>({method,status:"UNAVAILABLE",reason,weights:null,calculationRevisionId:null,riskRevisionId:null,
 annualizedHistoricalVolatility:null,maximumHistoricalDrawdown:null,historicalConstantWeightGrossReturn:null,
 robustHistoricalVolatility:null,robustHistoricalDrawdown:null,buyAndHoldGrossReturn:null,weightDriftFindingCount:null,breaches:null});
const fromRisk=(method:string,weights:Weights,revisionId:string,risk:Risk):Candidate=>({method,status:"CONDITIONAL_RESEARCH",reason:null,weights,
 calculationRevisionId:revisionId,riskRevisionId:risk.revisionId,annualizedHistoricalVolatility:risk.metrics.annualizedHistoricalVolatility,
 maximumHistoricalDrawdown:risk.metrics.maximumHistoricalDrawdown,historicalConstantWeightGrossReturn:risk.metrics.historicalConstantWeightGrossReturn,
 robustHistoricalVolatility:risk.metrics.robustHistoricalRisk.annualizedHistoricalVolatility,robustHistoricalDrawdown:risk.metrics.robustHistoricalRisk.maximumHistoricalDrawdown,
 buyAndHoldGrossReturn:risk.metrics.buyAndHold.historicalGrossReturn,weightDriftFindingCount:risk.metrics.buyAndHold.weightDriftFindings.length,breaches:risk.breaches});
/** Compare the existing construction methods under the identical mandate,
 * universe, currency, sample and cash/class totals. The baseline method is
 * whatever the explicit policy specifies. Other baseline method is only
 * comparable when it produces identical class totals. Recompute every
 * candidate with the same risk engine; no cross-objective utility ranking.
 * Pareto membership is descriptive in-sample, never strategy selection. */
export function comparePortfolioResearchMethods(input:Input,options:unknown,evidence:{forecasts?:unknown;views?:unknown}={}){
 const opt=optionsSchema.safeParse(options),pol=portfolioResearchPolicySchema.safeParse(input.construction.policy);
 const baseline=constructConditionalPortfolio(input.construction);
 const baseRisk=assessConditionalPortfolioRisk(input);
 const methods=describePortfolioMethods().map(m=>m.method);
 const finish=(candidates:Candidate[],reason:string|null)=>{
  const feasible=candidates.filter(c=>c.status==="CONDITIONAL_RESEARCH"&&c.breaches?.length===0);
  const pareto=feasible.filter(a=>!feasible.some(b=>a!==b&&
   b.robustHistoricalVolatility!<=a.robustHistoricalVolatility!&&b.robustHistoricalDrawdown!<=a.robustHistoricalDrawdown!&&
   (b.robustHistoricalVolatility!<a.robustHistoricalVolatility!||b.robustHistoricalDrawdown!<a.robustHistoricalDrawdown!))).map(c=>c.method);
  const result={status:feasible.length?"CONDITIONAL_COMPARISON" as const:"ABSTAIN" as const,authority:"NONE" as const,reason,
   baselinePortfolioRevisionId:baseline.status==="CONDITIONAL_RESEARCH"?baseline.revisionId:null,
   baselineRiskRevisionId:baseRisk.status==="CONDITIONAL_RESEARCH"?baseRisk.revisionId:null,
   candidates,historicalRiskParetoMethods:pareto,selectedMethod:null,selectedStrategy:null,combinedWeights:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
   blockers:["OUT_OF_SAMPLE_MODEL_VALIDATION_REQUIRED","AUTHENTICATED_ACTIVE_MANDATE_REQUIRED","RECONCILED_PORTFOLIO_REQUIRED",
    "FORWARD_RISK_AND_NET_RETURN_CALIBRATION_REQUIRED","BROKER_ELIGIBILITY_COST_AND_LIQUIDITY_REQUIRED","INDEPENDENT_APPROVAL_REQUIRED"],
   limitations:["SAME_SAMPLE_HISTORICAL_COMPARISON_ONLY","WORST_OBSERVED_RISK_ACROSS_TWO_ALLOCATION_PATHS","NO_RETURN_OBJECTIVE_COMPARABILITY_ACROSS_MODELS","NO_AUTOMATIC_SWITCH_OR_ENSEMBLE"]};
  return {...result,revisionId:hash(result)};
 };
 if(!opt.success||!pol.success||baseline.status!=="CONDITIONAL_RESEARCH"||baseRisk.status!=="CONDITIONAL_RESEARCH")
  return finish(methods.map(m=>unavailable(m,"COMMON_BASELINE_OR_RISK_UNAVAILABLE")),"COMMON_BASELINE_OR_RISK_UNAVAILABLE");
 const s=opt.data,p=pol.data;
 const baselineName=p.method;
 const baseWeights=baseline.weights.map(w=>({instrumentId:w.instrumentId,weightBps:w.weightBps}));
 const baselineRow=fromRisk(baselineName,baseWeights,baseline.revisionId,baseRisk);
 const candidates:Candidate[]=[];
 for(const method of methods.slice(0,2)){
  if(method===baselineName){candidates.push(baselineRow);continue;}
  const strategicTargets=method==="STRATEGIC_EQUAL_WITHIN_CLASS"?baseline.classWeights.filter(w=>w.assetClass!=="CASH"&&w.weightBps>0):[];
  const alternate=constructConditionalPortfolio({...input.construction,policy:{...p,method,strategicTargets}});
  if(alternate.status!=="CONDITIONAL_RESEARCH"){candidates.push(unavailable(method,alternate.reason));continue;}
  const weights=alternate.weights.map(w=>({instrumentId:w.instrumentId,weightBps:w.weightBps}));
  // Keep the original policy, including its original class allocations.
  const risk=assessConditionalPortfolioRisk({...input,candidateWeights:weights});
  candidates.push(risk.status==="CONDITIONAL_RESEARCH"?fromRisk(method,weights,alternate.revisionId,risk):unavailable(method,"DIFFERENT_CLASS_TARGET_OR_RISK_UNAVAILABLE"));
 }
 type OptimizerResult=ReturnType<typeof optimizeConditionalMinimumVariance>|ReturnType<typeof optimizeConditionalRiskParity>|
  ReturnType<typeof optimizeConditionalMeanVariance>|ReturnType<typeof optimizeConditionalBlackLitterman>|ReturnType<typeof optimizeConditionalHierarchicalRiskParity>;
 const add=(method:string,result:OptimizerResult)=>{
  if(result.status!=="CONDITIONAL_RESEARCH"){candidates.push(unavailable(method,result.reason));return;}
  const risk=assessConditionalPortfolioRisk({...input,candidateWeights:result.weights});
  candidates.push(risk.status==="CONDITIONAL_RESEARCH"&&risk.revisionId===result.candidateRiskRevisionId?
   fromRisk(method,result.weights,result.revisionId,risk):unavailable(method,"CANDIDATE_RISK_RECHECK_FAILED"));
 };
 const shared={diagonalShrinkageBps:s.diagonalShrinkageBps,maxSweeps:s.maxSweeps};
 add("MINIMUM_VARIANCE",optimizeConditionalMinimumVariance(input,{method:"CLASS_PRESERVING_REGULARIZED_MIN_VARIANCE",...shared}));
 add("RISK_PARITY",optimizeConditionalRiskParity(input,{method:"CLASS_PRESERVING_RISK_PARITY_RESEARCH",diagonalShrinkageBps:s.diagonalShrinkageBps,maxSweepsPerStep:s.maxSweeps,targetMaxDeviationBps:s.riskParityToleranceBps}));
 if(s.meanVariance)add("REGULARIZED_MEAN_VARIANCE",optimizeConditionalMeanVariance(input,{method:"CLASS_PRESERVING_REGULARIZED_MEAN_VARIANCE",...shared,...s.meanVariance},evidence.forecasts));
 else candidates.push(unavailable("REGULARIZED_MEAN_VARIANCE","REVIEWED_FORECAST_REQUIRED"));
 if(s.blackLitterman)add("BLACK_LITTERMAN",optimizeConditionalBlackLitterman(input,{method:"CLASS_PRESERVING_BLACK_LITTERMAN",...shared,...s.blackLitterman},evidence.views));
 else candidates.push(unavailable("BLACK_LITTERMAN","REVIEWED_REFERENCE_AND_VIEWS_REQUIRED"));
 add("HIERARCHICAL_RISK_PARITY",optimizeConditionalHierarchicalRiskParity(input,{method:"CLASS_PRESERVING_HRP_SINGLE_LINKAGE",diagonalShrinkageBps:s.diagonalShrinkageBps}));
 return finish(candidates,null);
}
/** Public-data research can prove ingestion and analysis, never substitute for
 * canonical investor inputs. This is the live demonstration's real abstention
 * path. Preserve per-issuer blockers and registry implementation state. */
export function describePublicResearchReadiness(discovery:ReturnType<typeof summarizeOpportunityDiscovery>){
 const result={scope:"PUBLIC_RESEARCH_ONLY" as const,status:"ABSTAIN" as const,authority:"NONE" as const,asOf:discovery.asOf,
 discoveryRevisionId:discovery.revisionId,candidates:discovery.candidates.map(c=>({ticker:c.ticker,status:c.status,blockers:c.blockers})),
 strategies:describeStrategyRegistry().map(s=>({id:s.id,implementation:s.status,requirements:s.requirements,eligibility:"UNAVAILABLE" as const})),
 portfolioMethods:describePortfolioMethods().map(m=>({...m,runtimeEligibility:"UNAVAILABLE" as const})),
 selectedStrategy:null,selectedMethod:null,executionEligibility:"UNAVAILABLE" as const,
 blockers:["PUBLIC_ISSUER_RESEARCH_NOT_CANONICAL_PORTFOLIO_INPUT","AUTHENTICATED_ACTIVE_MANDATE_REQUIRED","RECONCILED_PORTFOLIO_REQUIRED","REVIEWED_TOTAL_RETURN_COVERAGE_REQUIRED"]};
 return {...result,revisionId:hash(result)};
}
