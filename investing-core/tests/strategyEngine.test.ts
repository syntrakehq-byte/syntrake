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
