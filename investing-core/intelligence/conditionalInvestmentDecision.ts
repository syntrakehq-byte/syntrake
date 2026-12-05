import {createHash} from "node:crypto";
import {z} from "zod";
import {evaluateOpportunityResearch} from "./opportunityResearch";
const time=z.iso.datetime({precision:3}),id=z.string().min(1).max(128);
const policy=z.object({scope:z.literal("CONDITIONAL_DECISION_RESEARCH_ONLY"),policyRevisionId:id,
 reviewEvidenceId:id,validFrom:time,validUntil:time,
 holdingScenario:z.enum(["NOT_HELD","HELD"]),minimumConservativeMarginBps:z.number().int().min(1).max(9000),
 minimumOptimisticOvervaluationBps:z.number().int().min(1).max(10000),
 maximumTerminalValueFractionBps:z.number().int().min(1).max(10000),
 maximumScenarioSpreadBps:z.number().int().min(1).max(100000)}).strict();
const amount=(v:string)=>{const [w,f=""]=v.replace(/^-/,"").split(".");return (BigInt(w)*1000000n+BigInt(f.padEnd(6,"0")))*(v.startsWith("-")?-1n:1n);};
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,conditionalAction:null,decision:"ABSTAIN" as const,orders:null,allocation:null});
/** Run existing canonical opportunity calculation, then classify valuation
 * scenarios under explicit hypothetical holding/policy assumptions.
 * This is a decision-rule test harness, NOT an account decision or validated
 * strategy. Policy IDs are references, not signatures; a trusted server must
 * authenticate them. Never use as a route to submit orders or authorize risk.
 */
export function evaluateConditionalDecision(input:{opportunity:Parameters<typeof evaluateOpportunityResearch>[0];policy:unknown}){
 const p=policy.safeParse(input.policy);if(!p.success)return fail("REVIEW_POLICY_REQUIRED");
 let r:ReturnType<typeof evaluateOpportunityResearch>;
 try{r=evaluateOpportunityResearch(input.opportunity);}catch{return fail("OPPORTUNITY_INVALID");}
 if(!("projection" in r)||r.status!=="PARTIAL")return fail("OPPORTUNITY_UNAVAILABLE");
 const x=p.data;
 if(x.validFrom>=x.validUntil||r.asOf<x.validFrom||r.asOf>=x.validUntil)return fail("RESEARCH_POLICY_EXPIRED_OR_FUTURE");
 const v=r.intrinsic,s=r.sensitivity,reverse=r.reverseDcf;
 if(!v||v.status!=="AVAILABLE"||!s||s.status!=="AVAILABLE"||!reverse||reverse.status!=="CONDITIONAL_BRACKET")return fail("COMPLETE_CONDITIONAL_VALUATION_REQUIRED");
 if(!s.centralTerminalValueFraction||amount(s.centralTerminalValueFraction)<0n||amount(s.scenarioSpread)<0n)return fail("VALUATION_DIAGNOSTICS_INVALID");
 const [low,mid,high]=["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map(n=>v.scenarios.find(x=>x.name===n));
 if(!low||!mid||!high)return fail("SCENARIOS_MISSING");
 const lo=amount(low.marginOfSafety),hi=amount(high.marginOfSafety);
 const stress=v.stressMargins;
 if(!stress||stress.status!=="AVAILABLE")return fail("POSITIVE_STRESS_EQUITY_REQUIRED");
 const stressLow=amount(stress.low),stressHigh=amount(stress.high);
 const robustLow=lo<stressLow?lo:stressLow,robustHigh=hi>stressHigh?hi:stressHigh;
 // Conservative entry must clear all modeled scenarios. Sell review requires
 // even the optimistic scenario to be sufficiently below market price.
 const buyThreshold=BigInt(x.minimumConservativeMarginBps)*100n;
 const sellThreshold=-BigInt(x.minimumOptimisticOvervaluationBps)*100n;
 const metrics=r.annual.metrics;
 const complete=[metrics.operatingMargin,metrics.netMargin,metrics.freeCashFlow,metrics.revenueGrowth].every(m=>m.value!==null);
 const positive=complete&&[metrics.operatingMargin,metrics.netMargin,metrics.freeCashFlow,metrics.revenueGrowth].every(m=>amount(m.value!)>0n);
 const fragile=amount(s.centralTerminalValueFraction)>BigInt(x.maximumTerminalValueFractionBps)*100n||
 amount(s.scenarioSpread)>BigInt(x.maximumScenarioSpreadBps)*100n;
 let action:"BUY_RESEARCH"|"HOLD_RESEARCH"|"SELL_RESEARCH"|"ABSTAIN"="ABSTAIN",reason="NO_ENTRY_MARGIN";
 if(fragile)reason="MODEL_FRAGILITY_LIMIT_EXCEEDED";
 else if(!complete)reason="FUNDAMENTAL_EVIDENCE_INCOMPLETE";
 else if(robustHigh<=sellThreshold){
  if(x.holdingScenario==="HELD"){action="SELL_RESEARCH";reason="OPTIMISTIC_VALUE_BELOW_PRICE_THRESHOLD";}
  else reason="VALUATION_EXCLUSION_NO_HOLDING";
 }else if(!positive)reason="FUNDAMENTAL_CONCERNS_REQUIRE_REVIEW";
 else if(robustLow>=buyThreshold){action=x.holdingScenario==="HELD"?"HOLD_RESEARCH":"BUY_RESEARCH";reason="CONSERVATIVE_MARGIN_THRESHOLD_MET";}
 else if(lo>=buyThreshold&&robustLow<buyThreshold)reason="ENTRY_MARGIN_FAILS_STRESS";
 else if(hi<=sellThreshold&&robustHigh>sellThreshold)reason="EXIT_MARGIN_FAILS_STRESS";
 else if(x.holdingScenario==="HELD"&&lo<=0n&&hi>=0n){action="HOLD_RESEARCH";reason="PRICE_WITHIN_SCENARIO_RANGE";}
 else reason="NO_CLEAR_VALUATION_SIGNAL";
 const result={status:"CONDITIONAL_RULE_EVALUATION" as const,authority:"NONE" as const,asOf:r.asOf,issuerId:r.issuerId,
 instrumentId:v.instrumentId,listingId:v.listingId,policyRevisionId:x.policyRevisionId,reviewEvidenceId:x.reviewEvidenceId,holdingScenario:x.holdingScenario,
 opportunityRevisionId:r.revisionId,conditionalAction:action,reason,decision:"ABSTAIN" as const,
 thresholds:{minimumConservativeMarginBps:x.minimumConservativeMarginBps,minimumOptimisticOvervaluationBps:x.minimumOptimisticOvervaluationBps,
 maximumTerminalValueFractionBps:x.maximumTerminalValueFractionBps,maximumScenarioSpreadBps:x.maximumScenarioSpreadBps},
 observations:{conservativeMargin:low.marginOfSafety,centralMargin:mid.marginOfSafety,optimisticMargin:high.marginOfSafety,stressLowMargin:stress.low,stressHighMargin:stress.high,robustConservativeMargin:lo<=stressLow?low.marginOfSafety:stress.low,
 centralTerminalValueFraction:s.centralTerminalValueFraction,scenarioSpread:s.scenarioSpread,fundamentalsComplete:complete,fundamentalsPositive:positive},
 blockers:[...r.blockers,"HYPOTHETICAL_HOLDING_NOT_RECONCILED","CONDITIONAL_THRESHOLDS_NOT_VALIDATED","NO_AUTHENTICATED_EXECUTION_MANDATE"],
 orders:null,allocation:null,executionEligibility:"UNAVAILABLE" as const};
 return {...result,revisionId:hash(result)};
}
