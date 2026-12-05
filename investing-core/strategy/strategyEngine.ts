import {createHash} from "node:crypto";
import {z} from "zod";

export const strategyDefinitions=[
 {id:"PASSIVE_INDEX",hypothesis:"Diversified index exposure at controlled cost",horizon:"MEDIUM_LONG",requirements:["REVIEWED_INDEX_AND_FUND","TRACKING_AND_COST_REVIEW","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"MANDATE_INDEX_TOTAL_RETURN",method:"POLICY_TARGET_WEIGHTS"},
 {id:"DCA",hypothesis:"Deploy separately authorized contributions on a defined schedule",horizon:"MEDIUM_LONG",requirements:["RECONCILED_AVAILABLE_CASH","APPROVED_CONTRIBUTION_SCHEDULE","REVIEWED_TARGET_WEIGHTS","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"SAME_CASHFLOW_PASSIVE_BENCHMARK",method:"CONTRIBUTION_ALLOCATION"},
 {id:"STRATEGIC_ALLOCATION",hypothesis:"Maintain mandate-specific long-run asset-class weights",horizon:"MEDIUM_LONG",requirements:["REVIEWED_TARGET_WEIGHTS","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"MANDATE_POLICY_TOTAL_RETURN",method:"POLICY_TARGET_WEIGHTS"},
 {id:"BUY_AND_HOLD",hypothesis:"Minimize turnover subject to continuing thesis and risk review",horizon:"LONG",requirements:["REVIEWED_HOLDINGS","THESIS_REVIEW","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"MANDATE_POLICY_TOTAL_RETURN",method:"HOLDINGS_REVIEW"},
 {id:"VALUE",hypothesis:"Seek valuation dispersion subject to validated net expected return",horizon:"LONG",requirements:["CALIBRATED_VALUATION","REPRESENTATIVE_UNIVERSE","OUT_OF_SAMPLE_VALIDATION","CERTIFIED_TOTAL_RETURN","TRANSACTION_COST_REVIEW","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"MANDATE_EQUITY_TOTAL_RETURN",method:"VALIDATED_FACTOR_MODEL"},
 {id:"QUALITY",hypothesis:"Seek durable profitability and balance-sheet resilience",horizon:"LONG",requirements:["COMPLETE_QUALITY_FACTORS","REPRESENTATIVE_UNIVERSE","OUT_OF_SAMPLE_VALIDATION","CERTIFIED_TOTAL_RETURN","TRANSACTION_COST_REVIEW","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"MANDATE_EQUITY_TOTAL_RETURN",method:"VALIDATED_FACTOR_MODEL"},
 {id:"MULTIFACTOR",hypothesis:"Combine independently validated complementary factors",horizon:"LONG",requirements:["VALIDATED_FACTOR_MODELS","REPRESENTATIVE_UNIVERSE","OUT_OF_SAMPLE_VALIDATION","CERTIFIED_TOTAL_RETURN","TRANSACTION_COST_REVIEW","BROKER_ELIGIBILITY","PORTFOLIO_RISK_REVIEW"],benchmark:"MANDATE_EQUITY_TOTAL_RETURN",method:"VALIDATED_FACTOR_MODEL"}
] as const;
export type StrategyId=typeof strategyDefinitions[number]["id"];
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const instant=z.iso.datetime({precision:3});
const minor=z.string().regex(/^(?:0|[1-9][0-9]{0,37})$/);
const bps=z.number().int().min(0).max(10000);
const assetClass=z.enum(["EQUITY","FIXED_INCOME","CASH","OTHER"]);
const policySchema=z.object({
 mandateId:id,mandateRevisionId:id,accountId:z.uuid(),baseCurrency:z.string().regex(/^[A-Z]{3}$/),
 validFrom:instant,validUntil:instant,reviewEvidenceId:id,
 scope:z.literal("REVIEWED_RESEARCH_POLICY"),
 strategy:z.enum(["PASSIVE_INDEX","DCA","STRATEGIC_ALLOCATION"]),
 targetWeights:z.array(z.object({sleeveId:id,assetClass,weightBps:bps}).strict()).min(1).max(50),
 assetClassLimits:z.array(z.object({assetClass,minBps:bps,maxBps:bps}).strict()).min(1).max(4),
 maxSingleSleeveBps:bps,
 maxContributionMinor:minor
}).strict();
const cashSchema=z.object({
 accountId:z.uuid(),currency:z.string().regex(/^[A-Z]{3}$/),asKnownAt:instant,
 revisionId:id,state:z.literal("RECONCILED"),unreservedCashMinor:minor
}).strict();
const requestSchema=z.object({asOf:instant,accountId:z.uuid(),contributionMinor:minor,contributionScheduleRevisionId:id.nullable()}).strict();
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,allocations:null});
const hash=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
/** Registry explicitly records disabled strategies. No boolean supplied by a
 * browser can authorize a strategy or override suitability and risk checks. */
export function describeStrategyRegistry(){
 return strategyDefinitions.map(s=>({...s,version:"1.0",status:s.method==="POLICY_TARGET_WEIGHTS"||s.method==="CONTRIBUTION_ALLOCATION"?
 "CONDITIONAL_RESEARCH_CALCULATOR" as const:"SUSPENDED_NOT_IMPLEMENTED" as const,
 authority:"NONE" as const,selection:null,limitations:["NO_EMPIRICAL_VALIDATION","NO_EXECUTION_AUTHORITY"]}));
}
/** Deterministic research cash budget, not portfolio optimization, orders,
 * investable balance certification or target selection. Inputs MUST be read
 * from trusted account-owned server state and authenticated reviewed policy.
 * The schemas do not establish that trust or ownership. Existing positions,
 * fees, tax, liquidity, broker eligibility and risk require independent review.
 * DCA applies only to explicitly requested contribution, never entire cash.
 * Largest remainder with sleeve-ID tie break preserves exact minor units. */
export function calculatePolicyContributionBudget(input:{policy:unknown;cash:unknown;request:unknown}){
 const pp=policySchema.safeParse(input.policy),cc=cashSchema.safeParse(input.cash),rr=requestSchema.safeParse(input.request);
 if(!pp.success||!cc.success||!rr.success)return unavailable("EVIDENCE_INVALID_OR_MISSING");
 const p=pp.data,c=cc.data,r=rr.data;
 if(p.accountId!==r.accountId||c.accountId!==r.accountId||c.currency!==p.baseCurrency)return unavailable("ACCOUNT_OR_CURRENCY_MISMATCH");
 if(p.validFrom>=p.validUntil||r.asOf<p.validFrom||r.asOf>=p.validUntil||c.asKnownAt>r.asOf||
 Date.parse(r.asOf)-Date.parse(c.asKnownAt)>300000)return unavailable("EVIDENCE_STALE_OR_FUTURE");
 if(p.strategy==="DCA"&&!r.contributionScheduleRevisionId)return unavailable("SCHEDULE_EVIDENCE_REQUIRED");
 if(p.strategy!=="DCA"&&r.contributionScheduleRevisionId!==null)return unavailable("STRATEGY_REQUEST_MISMATCH");
 const weights=[...p.targetWeights].sort((a,b)=>a.sleeveId.localeCompare(b.sleeveId));
 if(new Set(weights.map(w=>w.sleeveId)).size!==weights.length||weights.some(w=>w.weightBps===0||w.weightBps>p.maxSingleSleeveBps)||
 weights.reduce((s,w)=>s+w.weightBps,0)!==10000)return unavailable("TARGET_WEIGHTS_INVALID");
 if(new Set(p.assetClassLimits.map(l=>l.assetClass)).size!==p.assetClassLimits.length||
 p.assetClassLimits.some(l=>l.minBps>l.maxBps)||weights.some(w=>!p.assetClassLimits.some(l=>l.assetClass===w.assetClass)))
 return unavailable("ASSET_CLASS_LIMITS_INVALID");
 for(const l of p.assetClassLimits){
 const total=weights.filter(w=>w.assetClass===l.assetClass).reduce((s,w)=>s+w.weightBps,0);
 if(total<l.minBps||total>l.maxBps)return unavailable("ASSET_CLASS_LIMIT_BREACH");
 }
 const amount=BigInt(r.contributionMinor);
 if(amount<=0n||amount>BigInt(c.unreservedCashMinor)||amount>BigInt(p.maxContributionMinor))return unavailable("CONTRIBUTION_OUTSIDE_CASH_OR_POLICY");
 const rows=weights.map(w=>({...w,minor:amount*BigInt(w.weightBps)/10000n,remainder:amount*BigInt(w.weightBps)%10000n}));
 const left=amount-rows.reduce((s,w)=>s+w.minor,0n);
 const order=[...rows].sort((a,b)=>a.remainder===b.remainder?a.sleeveId.localeCompare(b.sleeveId):a.remainder>b.remainder?-1:1);
 for(let i=0;i<Number(left);i++)order[i].minor++;
 const allocations=rows.map(({minor,remainder,...w})=>({...w,budgetMinor:minor.toString()}));
 const result={status:"CONDITIONAL_RESEARCH" as const,authority:"NONE" as const,method:"POLICY_CONTRIBUTION_BUDGET_V1" as const,
 accountId:r.accountId,asOf:r.asOf,strategy:p.strategy,currency:p.baseCurrency,contributionMinor:r.contributionMinor,
 mandateRevisionId:p.mandateRevisionId,cashRevisionId:c.revisionId,scheduleRevisionId:r.contributionScheduleRevisionId,
 allocations,orders:null,selectedStrategy:null,executionEligibility:"UNAVAILABLE" as const,
 blockers:["AUTHENTICATED_MANDATE_AND_CASH_READERS_REQUIRED","CURRENT_PORTFOLIO_AND_RISK_REVIEW_REQUIRED",
 "BROKER_ELIGIBILITY_AND_COSTS_REQUIRED","INDEPENDENT_APPROVAL_REQUIRED","NO_SCHEDULE_AUTHENTICATION"]};
 return {...result,revisionId:hash(result)};
}
