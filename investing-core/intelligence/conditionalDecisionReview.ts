import {createHash} from "node:crypto";
import {z} from "zod";
import {evaluateOpportunityResearch} from "./opportunityResearch";
import {evaluateConditionalDecision} from "./conditionalInvestmentDecision";
type Input=Parameters<typeof evaluateConditionalDecision>[0];
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
const decimal=z.string().regex(/^(?:0|[1-9]\d{0,29})(?:\.\d{1,12})?$/);
const capital=z.object({value:z.object({interestBearingDebt:decimal,nonOperatingCash:decimal,otherNonOperatingAssets:decimal,
 preferredClaims:decimal,nonControllingInterests:decimal,otherSeniorClaims:decimal,fullyDilutedCommonShares:decimal})});
const fail=(reason:string)=>({status:"REVIEW_BLOCKED" as const,reason,authority:"NONE" as const,decision:"ABSTAIN" as const,orders:null});
const close=(a:number,b:number)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=Math.max(0.000002,Math.abs(b)*1e-10);
const ratioClose=(a:number,b:number)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=0.000002;
/** Numerically independent formula check, not organizationally independent
 * model validation. Rebuild the proposed calculation from its evidence,
 * then use an alternative numerical discounting path and explicit decision
 * table. Fail closed near thresholds where rounding may affect classification.
 * Model calibration, source authentication and actual mandate remain separate. */
export function reviewConditionalDecision(input:Input,proposed:unknown){
 let expected:ReturnType<typeof evaluateConditionalDecision>,r:ReturnType<typeof evaluateOpportunityResearch>;
 try{expected=evaluateConditionalDecision(input);r=evaluateOpportunityResearch(input.opportunity);}catch{return fail("RECALCULATION_FAILED");}
 if(expected.status!=="CONDITIONAL_RULE_EVALUATION"||!("projection" in r)||r.status!=="PARTIAL"||
 !r.intrinsic||r.intrinsic.status!=="AVAILABLE"||r.projection.status!=="AVAILABLE"||!r.sensitivity||r.sensitivity.status!=="AVAILABLE")return fail("CONDITIONAL_EVIDENCE_INCOMPLETE");
 try{
  if(hash(proposed)!==hash(expected))return fail("PROPOSED_DECISION_MISMATCH");
 }catch{return fail("PROPOSED_DECISION_INVALID");}
 const cap=capital.safeParse(input.opportunity.capitalEvidence);
 if(!cap.success)return fail("CAPITAL_CHECK_UNAVAILABLE");
 const c=cap.data.value,v=r.intrinsic,s=r.sensitivity;
 const cash=Number(c.nonOperatingCash)+Number(c.otherNonOperatingAssets);
 const claims=Number(c.interestBearingDebt)+Number(c.preferredClaims)+Number(c.nonControllingInterests)+Number(c.otherSeniorClaims);
 const shares=Number(c.fullyDilutedCommonShares),price=Number(v.marketPrice);
 if(!Number.isFinite(shares)||shares<=0||!Number.isFinite(price)||price<=0)return fail("CAPITAL_NUMERIC_RANGE");
 const rows=[];
 for(const a of r.projection.request.scenarios){
  const ev=r.projection.dcf.scenarios.find(x=>x.name===a.name),equity=v.scenarios.find(x=>x.name===a.name);
  if(!ev||!equity)return fail("SCENARIO_LINEAGE_MISSING");
  const w=a.waccBps/10000,g=a.terminalGrowthBps/10000,n=a.annualFcff.length;
  const flows=a.annualFcff.map(Number);
  const terminal=flows[n-1]*(1+g)/(w-g)/Math.pow(1+w,n);
  const present=flows.reduce((sum,flow,i)=>sum+flow/Math.pow(1+w,i+1),terminal);
  const e=present+cash-claims,perShare=e/shares,margin=1-price/perShare;
  if(e<=0||!close(present,Number(ev.enterpriseValue))||!close(e,Number(equity.equityValue))||
     !close(perShare,Number(equity.valuePerShare))||!ratioClose(margin,Number(equity.marginOfSafety))||
     ev.terminalValueFraction===null||!ratioClose(terminal/present,Number(ev.terminalValueFraction)))return fail("INDEPENDENT_NUMERICAL_MISMATCH");
  rows.push({name:a.name,enterpriseValue:present,margin,terminalFraction:terminal/present});
 }
 const low=rows.find(x=>x.name==="CONSERVATIVE")!,mid=rows.find(x=>x.name==="CENTRAL")!,high=rows.find(x=>x.name==="OPTIMISTIC")!;
 if(!low||!mid||!high||low.enterpriseValue>mid.enterpriseValue||mid.enterpriseValue>high.enterpriseValue||low.margin>high.margin)return fail("SCENARIO_ORDER_CHECK_FAILED");
 const spread=(high.enterpriseValue-low.enterpriseValue)/mid.enterpriseValue;
 if(!ratioClose(spread,Number(s.scenarioSpread)))return fail("SCENARIO_SPREAD_CHECK_FAILED");
 const p=expected.thresholds,o=expected.observations,held=expected.holdingScenario==="HELD";
 const buy=p.minimumConservativeMarginBps/10000,sell=-p.minimumOptimisticOvervaluationBps/10000;
 const maxTerminal=p.maximumTerminalValueFractionBps/10000,maxSpread=p.maximumScenarioSpreadBps/10000;
 if([[low.margin,buy],[high.margin,sell],[mid.terminalFraction,maxTerminal],[spread,maxSpread],...(held?[[low.margin,0],[high.margin,0]]:[])].some(([a,b])=>Math.abs(a-b)<=0.000002))
  return fail("ROUNDING_BOUNDARY_REQUIRES_REVIEW");
 const stable=mid.terminalFraction<=maxTerminal&&spread<=maxSpread;
 const table=[
  {when:stable&&o.fundamentalsComplete&&held&&high.margin<=sell,action:"SELL_RESEARCH"},
  {when:stable&&o.fundamentalsPositive&&high.margin>sell&&low.margin>=buy,action:held?"HOLD_RESEARCH":"BUY_RESEARCH"},
  {when:stable&&o.fundamentalsPositive&&held&&high.margin>sell&&low.margin<=0&&high.margin>=0,action:"HOLD_RESEARCH"}
 ];
 const alternative=table.find(x=>x.when)?.action??"ABSTAIN";
 if(alternative!==expected.conditionalAction)return fail("DECISION_RULE_DISAGREEMENT");
 const result={status:"NUMERICAL_CROSSCHECK_PASS" as const,authority:"NONE" as const,
 scope:"INDEPENDENT_FORMULA_NOT_INDEPENDENT_MODEL_APPROVAL" as const,asOf:expected.asOf,
 decisionRevisionId:expected.revisionId,opportunityRevisionId:r.revisionId,conditionalAction:expected.conditionalAction,
 issuerId:expected.issuerId,instrumentId:expected.instrumentId,listingId:expected.listingId,
 checks:["RECALCULATED_INPUT_LINEAGE","ALTERNATE_DCF_DISCOUNTING","EQUITY_BRIDGE","SCENARIO_MARGINS","TERMINAL_CONCENTRATION","DECISION_TABLE"],
 decision:"ABSTAIN" as const,orders:null,allocation:null,modelValidation:null,
 limitations:["SAME_TRUSTED_INPUTS","NO_EMPIRICAL_FORECAST_VALIDATION","NO_INDEPENDENT_PERSON_OR_RISK_APPROVAL"]};
 return {...result,revisionId:hash(result)};
}
