import test from "node:test";
import assert from "node:assert/strict";
import {calculatePolicyContributionBudget,describeStrategyRegistry} from "../strategy/strategyEngine";
const accountId="11111111-1111-4111-8111-111111111111",asOf="2026-12-05T12:00:00.000Z";
const policy={mandateId:"policy",mandateRevisionId:"rev",accountId,baseCurrency:"EUR",
 validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2027-01-01T00:00:00.000Z",reviewEvidenceId:"fixture-review",
 scope:"REVIEWED_RESEARCH_POLICY",strategy:"DCA",
 targetWeights:[{sleeveId:"a",assetClass:"EQUITY",weightBps:6000},{sleeveId:"b",assetClass:"FIXED_INCOME",weightBps:4000}],
 assetClassLimits:[{assetClass:"EQUITY",minBps:5000,maxBps:7000},{assetClass:"FIXED_INCOME",minBps:3000,maxBps:5000}],
 maxSingleSleeveBps:7000,maxContributionMinor:"10000"};
const cash={accountId,currency:"EUR",asKnownAt:asOf,revisionId:"cash-fixture",state:"RECONCILED",unreservedCashMinor:"20000"};
const request={accountId,asOf,contributionMinor:"10001",contributionScheduleRevisionId:"schedule-fixture"};
const input={policy,cash,request:{...request,contributionMinor:"9999"}};
test("allocates contribution exactly in minor units, without selecting assets or creating orders",()=>{
 const r=calculatePolicyContributionBudget(input);assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.deepEqual(r.allocations.map(a=>a.budgetMinor),["5999","4000"]);
 assert.equal(r.allocations.reduce((s,a)=>s+BigInt(a.budgetMinor),0n),9999n);
 assert.equal(r.executionEligibility,"UNAVAILABLE");assert.equal(r.orders,null);
 assert.deepEqual(calculatePolicyContributionBudget({...input,policy:{...policy,targetWeights:[...policy.targetWeights].reverse()}}),r);
});
test("fails closed on missing schedule, stale cash, wrong account, invalid weights and excessive budget",()=>{
 for(const bad of [{...input,request:{...request,contributionScheduleRevisionId:null}},
 {...input,request},{...input,cash:{...cash,state:"USER_REPORTED"}},{...input,cash:{...cash,currency:"USD"}},
 {...input,cash:{...cash,asKnownAt:"2026-12-05T11:00:00.000Z"}},
 {...input,cash:{...cash,accountId:"22222222-2222-4222-8222-222222222222"}},
 {...input,policy:{...policy,targetWeights:[{...policy.targetWeights[0],weightBps:10000}]}},
 {...input,policy:{...policy,assetClassLimits:[{assetClass:"EQUITY",minBps:0,maxBps:5000},{assetClass:"FIXED_INCOME",minBps:0,maxBps:10000}]}}]){
 assert.equal(calculatePolicyContributionBudget(bad).status,"UNAVAILABLE");
 }
});
test("factor and buy-and-hold strategies explicitly suspended, no default selection",()=>{
 const registry=describeStrategyRegistry();assert.equal(registry.length,7);
 for(const id of ["VALUE","QUALITY","MULTIFACTOR","BUY_AND_HOLD"]){
 assert.equal(registry.find(s=>s.id===id)?.status,"SUSPENDED_NOT_IMPLEMENTED");
 }
 assert.ok(registry.every(s=>s.authority==="NONE"&&s.selection===null));
});

import {selectStrategyForConfirmation,confirmStrategySelection} from "../strategy/strategySelectionResearch";
test("select using one completed validation window, then confirm only the frozen winner and baseline",()=>{
 const policy={scope:"RESEARCH_STRATEGY_SELECTION_V1",policyRevisionId:"strategy-policy",reviewEvidenceId:"fixture-review",
  currency:"EUR",benchmarkId:"benchmark",universeRevisionId:"universe",cashFlowPolicyId:"cashflows",costModelRevisionId:"costs",
  baselineStrategy:"PASSIVE_INDEX",selectionStart:"2023-01",selectionEnd:"2023-12",confirmationStart:"2024-02",confirmationEnd:"2025-01",
  minimumRelativeExcessBps:100,maximumDrawdownBps:1500,maximumMonthlyTurnoverBps:5000};
 const selectionAt="2024-01-15T00:00:00.000Z",confirmationAt="2025-02-02T00:00:00.000Z";
 const run=(strategy:string,phase:"validation"|"confirmation",netReturnPpm:number)=>{
  const dates=Array.from({length:12},(_,i)=>new Date(Date.UTC(phase==="validation"?2023:2024,phase==="validation"?i:i+1,1)).toISOString().slice(0,7));
  return {scope:"REVIEWED_MONTHLY_NET_RETURN_RESEARCH",strategy,modelRevisionId:strategy+"-frozen",runRevisionId:strategy+"-"+phase,
   independentCoverageReviewId:"fixture-coverage",pointInTimeInputReviewId:"fixture-pit",trainedThrough:"2022-10",frozenAt:"2022-12-01T00:00:00.000Z",
   observedAt:phase==="validation"?selectionAt:confirmationAt,currency:policy.currency,benchmarkId:policy.benchmarkId,universeRevisionId:policy.universeRevisionId,
   cashFlowPolicyId:policy.cashFlowPolicyId,costModelRevisionId:policy.costModelRevisionId,
   periods:dates.map(month=>({month,netReturnPpm,turnoverBps:100,evidenceRevisionId:strategy+"-"+month}))};
 };
 const baseline=run("PASSIVE_INDEX","validation",5000),value=run("VALUE","validation",10000),quality=run("QUALITY","validation",8000);
 const input={policy,validationRuns:[baseline,value,quality],asOf:selectionAt};
 const selected=selectStrategyForConfirmation(input);
 assert.equal(selected.status,"AWAITING_CONFIRMATION");assert.equal(selected.researchCandidate.strategy,"VALUE");assert.equal(selected.selectedStrategy,null);
 const confirm=(returns:number)=>confirmStrategySelection({selection:input,proposedSelection:selected,confirmationRuns:[run("PASSIVE_INDEX","confirmation",5000),run("VALUE","confirmation",returns)],asOf:confirmationAt});
 const success=confirm(9000);assert.equal(success.status,"CONFIRMED_RESEARCH_CANDIDATE");assert.ok(success.researchCandidate);assert.equal(success.researchCandidate.strategy,"VALUE");assert.equal(success.orders,null);assert.equal(success.selectedStrategy,null);
 const failed=confirm(2000);assert.equal(failed.status,"ABSTAIN");assert.equal(failed.researchCandidate,null);assert.equal(failed.reason,"CONFIRMATION_DID_NOT_MEET_POLICY");
 assert.equal(confirmStrategySelection({selection:input,proposedSelection:selected,confirmationRuns:[run("PASSIVE_INDEX","confirmation",5000),run("QUALITY","confirmation",20000)],asOf:confirmationAt}).status,"ABSTAIN");
 assert.equal(confirmStrategySelection({selection:input,proposedSelection:{...selected,researchCandidate:selected.baseline},confirmationRuns:[run("PASSIVE_INDEX","confirmation",5000)],asOf:confirmationAt}).status,"ABSTAIN");
 assert.equal(selectStrategyForConfirmation({...input,asOf:confirmationAt}).status,"ABSTAIN");
 assert.equal(selectStrategyForConfirmation({...input,validationRuns:[baseline,{...value,trainedThrough:"2023-01"}]}).status,"ABSTAIN");
 assert.equal(selectStrategyForConfirmation({...input,validationRuns:[baseline,{...value,costModelRevisionId:"other"}]}).status,"ABSTAIN");
 assert.equal(selectStrategyForConfirmation({...input,validationRuns:[baseline,{...value,periods:value.periods.slice(1)}]}).status,"ABSTAIN");
 assert.equal(selectStrategyForConfirmation({...input,validationRuns:[baseline,{...value,trainedThrough:"2022-12",frozenAt:"2022-12-01T00:00:00.000Z"}]}).status,"ABSTAIN");
 const confirmationBaseline=run("PASSIVE_INDEX","confirmation",5000),confirmationValue=run("VALUE","confirmation",9000);
 for(const reused of [{...confirmationValue,runRevisionId:value.runRevisionId},{...confirmationValue,periods:confirmationValue.periods.map((p,i)=>i===0?{...p,evidenceRevisionId:value.periods[0].evidenceRevisionId}:p)}]){
  const r=confirmStrategySelection({selection:input,proposedSelection:selected,confirmationRuns:[confirmationBaseline,reused],asOf:confirmationAt});
  assert.equal(r.status,"ABSTAIN");assert.equal(r.reason,"CONFIRMATION_EVIDENCE_REUSED");
 }
 const fallback=selectStrategyForConfirmation({...input,validationRuns:[baseline,run("VALUE","validation",1000)]});
 assert.equal(fallback.status,"AWAITING_CONFIRMATION");assert.equal(fallback.researchCandidate.strategy,"PASSIVE_INDEX");
});
