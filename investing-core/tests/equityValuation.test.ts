import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCommonEquity,evaluateRelativeValuation } from "../intelligence/equityValuation";
import {evaluateOpportunityResearch,summarizeOpportunityDiscovery} from "../intelligence/opportunityResearch";
const issuerId="11111111-1111-4111-8111-111111111111",asOf="2026-12-04T20:00:00.000Z";
const instrumentId="fixture-common",listingId="fixture-listing";
const registry={instrument:{issuerId,instrumentId,kind:"EQUITY" as const,denominationCurrency:"USD"},
  listing:{listingId,instrumentId,mic:"XNAS",tradingCurrency:"USD",ticker:"TEST",validFrom:"2020-01-01",validTo:null}};
function envelope<T>(value:T,revisionId:string,policyId:string,marketDate?:string){
  return {status:"AVAILABLE",schemaVersion:"1.0",revisionId,firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,publishedAt:asOf,
    sourceRefs:[{provider:"TEST_FIXTURE",originalSourceId:revisionId,requestId:null,sourceDocumentUri:null}],
    quality:{coverage:"FULL",flags:[]},rights:{policyId,display:true,retentionUntil:null},value,...(marketDate?{marketDate}:{})};
}
const annual=envelope({issuerId,reportingCurrency:"USD",accountingBasis:"US_GAAP",periodStart:"2025-01-01",periodEnd:"2025-12-31",periodKind:"ANNUAL",scope:"CONSOLIDATED",
  revenue:"1000",operatingIncome:"200",netIncome:"100",operatingCashFlow:"200",capexOutflow:"100",currentAssets:null,currentLiabilities:null,totalDebt:null,cashAndEquivalents:null},"annual","annual-policy");
const capital=envelope({issuerId,instrumentId,currency:"USD",balanceDate:"2026-09-30",shareCountDate:"2026-11-01",baseRevisionId:"annual",
  coverage:"COMPLETE_REVIEWED_EQUITY_BRIDGE",shareClass:"SOLE_ECONOMIC_COMMON_CLASS",interestBearingDebt:"200",nonOperatingCash:"100",
  otherNonOperatingAssets:"0",preferredClaims:"0",nonControllingInterests:"0",otherSeniorClaims:"0",fullyDilutedCommonShares:"10",
  reviewEvidenceId:"fixture-review"},"capital","capital-policy");
const quote=envelope({issuerId,instrumentId,listingId,symbol:"TEST",mic:"XNAS",currency:"USD",marketDate:"2026-12-03",
  observedAt:asOf,price:"75",priceType:"DAILY_CLOSE",identityEvidenceId:"fixture-identity"},"quote","quote-policy","2026-12-03");
const dcfRequest={issuerId,asOf,observedAt:asOf,approvedRightsPolicyId:"annual-policy",baseRevisionId:"annual",
  scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,annualFcff:Array(3).fill(String(50+i*50)),waccBps:1000,terminalGrowthBps:0,assumptionId:"synthetic-"+name,rationale:"Synthetic formula fixture"}))};
const context={asOf,observedAt:asOf,capitalPolicyId:"capital-policy",quotePolicyId:"quote-policy"};
const input={annualEvidence:annual,dcfRequest,capitalEvidence:capital,quoteEvidence:quote,registry,context};
test("EV bridge subtracts senior claims, divides by verified shares and calculates signed margins",()=>{
  const r=evaluateCommonEquity(input);assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
  assert.deepEqual(r.scenarios.map(x=>[x.equityValue,x.valuePerShare,x.marginOfSafety]),[
    ["400.000000","40.000000","-0.875000"],["900.000000","90.000000","0.166667"],["1400.000000","140.000000","0.464286"]]);
  assert.equal(r.authority,"NONE");assert.equal(r.revisions.quote,"quote");
});
test("rejects missing and ambiguous capital, zero shares, stale balance and different issuer",()=>{
  for(const v of [null,{...capital,value:{...capital.value,interestBearingDebt:null}},
    {...capital,value:{...capital.value,shareClass:"MULTIPLE_CLASSES"}},
    {...capital,value:{...capital.value,fullyDilutedCommonShares:"0"}},
    {...capital,value:{...capital.value,balanceDate:"2025-12-31"}},
    {...capital,value:{...capital.value,baseRevisionId:"wrong"}}]){
      assert.equal(evaluateCommonEquity({...input,capitalEvidence:v}).status,"UNAVAILABLE");
  }
  assert.equal(evaluateCommonEquity({...input,registry:{...registry,instrument:{...registry.instrument,issuerId:"22222222-2222-4222-8222-222222222222"}}}).status,"UNAVAILABLE");
});
test("rejects unverified quote identity, expired rights, stale observation, current/future dates and zero price",()=>{
  for(const v of [{...quote,value:{...quote.value,listingId:"wrong"}},
    {...quote,rights:{...quote.rights,retentionUntil:asOf}},
    {...quote,value:{...quote.value,observedAt:"2026-12-04T19:00:00.000Z"}},
    {...quote,marketDate:"2026-12-04",value:{...quote.value,marketDate:"2026-12-04"}},
    {...quote,marketDate:"2026-12-05",value:{...quote.value,marketDate:"2026-12-05"}},
    {...quote,value:{...quote.value,price:"0"}},
    {...quote,value:{...quote.value,currency:"EUR"}}]){
      assert.equal(evaluateCommonEquity({...input,quoteEvidence:v}).status,"UNAVAILABLE");
  }
});
test("does not claim per-share valuation when the conservative equity is nonpositive",()=>{
  const r=evaluateCommonEquity({...input,capitalEvidence:{...capital,value:{...capital.value,interestBearingDebt:"1000"}}});
  assert.deepEqual(r,{status:"UNAVAILABLE",reason:"NONPOSITIVE_EQUITY",authority:"NONE"});
});

test("relative valuation reuses complete reviewed capital and current quote without a DCF forecast",()=>{
 const relative={annualEvidence:annual,capitalEvidence:capital,quoteEvidence:quote,registry,context:{...context,annualPolicyId:"annual-policy"}};
 const r=evaluateRelativeValuation(relative);assert.equal(r.status,"PARTIAL");if(!("metrics" in r))return;
 assert.equal(r.dilutedEquityValue,"750.000000");assert.equal(r.estimatedEnterpriseValue,"850.000000");
 assert.equal(r.metrics.dilutedEquityToReportedNetIncome.value,"7.500000");
 assert.equal(r.metrics.dilutedEquityToSales.value,"0.750000");
 assert.equal(r.metrics.estimatedEnterpriseValueToReportedOperatingIncome.value,"4.250000");
 assert.equal(r.metrics.reportedNetIncomeYieldOnDilutedEquity.value,"0.133333");
 assert.equal(r.conventionalPE,null);assert.equal(r.conventionalMarketCap,null);assert.equal(r.peerRanking,null);
 assert.equal(evaluateRelativeValuation({...relative,capitalEvidence:null}).status,"UNAVAILABLE");
 assert.equal(evaluateRelativeValuation({...relative,quoteEvidence:null}).status,"UNAVAILABLE");
 const negative=evaluateRelativeValuation({...relative,annualEvidence:{...annual,value:{...annual.value,netIncome:"-100"}}});
 assert.equal(negative.status,"PARTIAL");if("metrics" in negative){
 assert.equal(negative.metrics.dilutedEquityToReportedNetIncome.value,null);
 assert.equal(negative.metrics.reportedNetIncomeYieldOnDilutedEquity.value,"-0.133333");}
});

test("discovery preserves real blockers instead of treating financial metrics as trade eligibility",()=>{
 const source={secHash:"a".repeat(64),nasdaqHash:"b".repeat(64)};
 const f={observedAt:asOf,revisionIds:["annual"],metrics:{operatingMargin:{value:"0.2"}},capitalReconciliation:null,factors:{status:"PARTIAL",features:[{value:"0.2"}]}};
 const r=summarizeOpportunityDiscovery([{ticker:"AAA",cik:"0000000001",status:"RESEARCH_METRICS_AVAILABLE",financials:f},
 {ticker:"BBB",cik:"0000000002",status:"IDENTITY_REVIEW_REQUIRED",financials:null}],asOf,source);
 assert.equal(r.eligibleCount,0);assert.equal(r.candidates[0].status,"RESEARCH_CANDIDATE");
 assert.equal(r.candidates[1].status,"RESEARCH_BLOCKED");assert.ok(r.candidates[0].blockers.includes("BROKER_ELIGIBILITY_UNVERIFIED"));
 assert.equal(r.investmentRanking,null);
});
test("canonical orchestration retains relative metrics when assumptions are missing, without ranking",()=>{
 const r=evaluateOpportunityResearch({annualEvidence:annual,priorAnnualEvidence:null,assumptionEvidence:null,capitalEvidence:capital,quoteEvidence:quote,registry,
 context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},
 sensitivityGrid:null});
 assert.equal(r.status,"PARTIAL");if(!("relative" in r))return;
 assert.equal(r.projection.status,"UNAVAILABLE");assert.equal(r.intrinsic,null);
 assert.equal(r.relative.status,"PARTIAL");assert.equal(r.investmentEligibility,"UNAVAILABLE");assert.equal(r.investmentRanking,null);
 assert.equal(r.allocation,null);assert.ok(r.blockers.includes("FORECAST_CALIBRATION_UNVERIFIED"));
});

test("reverse DCF uses the same canonical price, capital and annual evidence in opportunity orchestration",()=>{
 const assumptionEvidence=envelope({issuerId,currency:"USD",baseRevisionId:"annual",modelScope:"NONFINANCIAL_OPERATING_ENTERPRISE",
 modelSuitabilityEvidenceId:"fixture-model",method:"REVENUE_EBIT_TAX_NET_REINVESTMENT_V1",
 scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,assumptionId:"fixture-"+name,rationale:"Synthetic only",
 waccBps:1000,terminalGrowthBps:0,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1000+i*500,effectiveOperatingTaxBps:2000,netReinvestmentBpsOfRevenue:200}))}))},"assumption-fixture","assumptions");
 const r=evaluateOpportunityResearch({annualEvidence:annual,priorAnnualEvidence:null,assumptionEvidence,capitalEvidence:capital,quoteEvidence:quote,registry,
 context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},sensitivityGrid:{waccOffsetsBps:[-100,0,100],terminalGrowthOffsetsBps:[-100,0,100]}});
 assert.equal(r.status,"PARTIAL");
 assert.equal(r.reverseDcf?.status,"CONDITIONAL_BRACKET");
 assert.equal(r.reverseDcf.targetEnterpriseValue,"850.000000");
 assert.ok(r.reverseDcf.bracket.upperGrowthBps<0);
 assert.equal(r.investmentRanking,null);assert.equal(r.investmentEligibility,"UNAVAILABLE");
});

import {evaluateConditionalDecision} from "../intelligence/conditionalInvestmentDecision";
test("decision rules distinguish conditional buy, hold and sell while all real actions abstain",()=>{
 const assumptions=envelope({issuerId,currency:"USD",baseRevisionId:"annual",modelScope:"NONFINANCIAL_OPERATING_ENTERPRISE",
 modelSuitabilityEvidenceId:"fixture-model",method:"REVENUE_EBIT_TAX_NET_REINVESTMENT_V1",
 scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,assumptionId:"fixture-"+name,rationale:"Synthetic only",
 waccBps:1000,terminalGrowthBps:0,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1500+i*500,effectiveOperatingTaxBps:2000,netReinvestmentBpsOfRevenue:200}))}))},"assumption-fixture","assumptions");
 const prior=envelope({...annual.value,periodStart:"2024-01-01",periodEnd:"2024-12-31",revenue:"900"},"prior","annual-policy");
 const opportunity={annualEvidence:annual,priorAnnualEvidence:prior,assumptionEvidence:assumptions,capitalEvidence:capital,quoteEvidence:quote,registry,
 context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},sensitivityGrid:{waccOffsetsBps:[-100,0,100],terminalGrowthOffsetsBps:[-100,0,100]}};
 const policy={scope:"CONDITIONAL_DECISION_RESEARCH_ONLY",policyRevisionId:"fixture-policy",reviewEvidenceId:"fixture-review",validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2026-12-31T00:00:00.000Z",
 holdingScenario:"NOT_HELD",minimumConservativeMarginBps:1000,minimumOptimisticOvervaluationBps:1000,maximumTerminalValueFractionBps:9000,maximumScenarioSpreadBps:10000};
 const atPrice=(price:string,holdingScenario:string)=>evaluateConditionalDecision({opportunity:{...opportunity,quoteEvidence:{...quote,value:{...quote.value,price}}},policy:{...policy,holdingScenario}});
 for(const [price,holding,action] of [["50","NOT_HELD","BUY_RESEARCH"],["120","HELD","HOLD_RESEARCH"],["220","HELD","SELL_RESEARCH"],["220","NOT_HELD","ABSTAIN"]]){
  const r=atPrice(price,holding);assert.equal(r.status,"CONDITIONAL_RULE_EVALUATION");assert.equal(r.conditionalAction,action);assert.equal(r.decision,"ABSTAIN");assert.equal(r.orders,null);assert.equal(r.allocation,null);
 }
 const stressed={...opportunity,quoteEvidence:{...quote,value:{...quote.value,price:"50"}},sensitivityGrid:{waccOffsetsBps:[-100,0,2000],terminalGrowthOffsetsBps:[-1000,0,100]}};
 const failedEntry=evaluateConditionalDecision({opportunity:stressed,policy});
 assert.equal(failedEntry.conditionalAction,"ABSTAIN");assert.equal(failedEntry.reason,"ENTRY_MARGIN_FAILS_STRESS");
 assert.equal(reviewConditionalDecision({opportunity:stressed,policy},failedEntry).status,"NUMERICAL_CROSSCHECK_PASS");
 const stressedExit={...opportunity,quoteEvidence:{...quote,value:{...quote.value,price:"220"}},sensitivityGrid:{waccOffsetsBps:[-500,0,100],terminalGrowthOffsetsBps:[-100,0,300]}};
 const failedExit=evaluateConditionalDecision({opportunity:stressedExit,policy:{...policy,holdingScenario:"HELD"}});
 assert.equal(failedExit.conditionalAction,"ABSTAIN");assert.equal(failedExit.reason,"EXIT_MARGIN_FAILS_STRESS");
 const fragile=evaluateConditionalDecision({opportunity,policy:{...policy,maximumTerminalValueFractionBps:100}});
 assert.equal(fragile.conditionalAction,"ABSTAIN");assert.equal(fragile.reason,"MODEL_FRAGILITY_LIMIT_EXCEEDED");
 assert.equal(evaluateConditionalDecision({opportunity:{...opportunity,capitalEvidence:null},policy}).status,"UNAVAILABLE");
 assert.equal(evaluateConditionalDecision({opportunity,policy:{...policy,validUntil:asOf}}).status,"UNAVAILABLE");
 assert.equal(evaluateConditionalDecision({opportunity,policy:null}).status,"UNAVAILABLE");
 const missing=evaluateConditionalDecision({opportunity:{...opportunity,priorAnnualEvidence:null},policy});
 assert.equal(missing.conditionalAction,"ABSTAIN");assert.equal(missing.reason,"FUNDAMENTAL_EVIDENCE_INCOMPLETE");
});

import {reviewConditionalDecision} from "../intelligence/conditionalDecisionReview";
import {compareConditionalOpportunities} from "../intelligence/compareConditionalOpportunities";
test("alternate DCF arithmetic and decision table detect tampering; cohort Pareto is conditional only",()=>{
 const make=(issuer:string,instrument:string,listing:string,price:string)=>{
  const facts={...annual,value:{...annual.value,issuerId:issuer}};
  const assumptions=envelope({issuerId:issuer,currency:"USD",baseRevisionId:"annual",modelScope:"NONFINANCIAL_OPERATING_ENTERPRISE",
   modelSuitabilityEvidenceId:"fixture-model",method:"REVENUE_EBIT_TAX_NET_REINVESTMENT_V1",
   scenarios:["CONSERVATIVE","CENTRAL","OPTIMISTIC"].map((name,i)=>({name,assumptionId:"fixture-"+name,rationale:"Synthetic only",
    waccBps:1000,terminalGrowthBps:0,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:1500+i*500,effectiveOperatingTaxBps:2000,netReinvestmentBpsOfRevenue:200}))}))},"assumption-fixture","assumptions");
  const prior=envelope({...facts.value,periodStart:"2024-01-01",periodEnd:"2024-12-31",revenue:"900"},"prior","annual-policy");
  return {annualEvidence:facts,priorAnnualEvidence:prior,assumptionEvidence:assumptions,
   capitalEvidence:{...capital,value:{...capital.value,issuerId:issuer,instrumentId:instrument}},
   quoteEvidence:{...quote,value:{...quote.value,issuerId:issuer,instrumentId:instrument,listingId:listing,price}},
   registry:{instrument:{...registry.instrument,issuerId:issuer,instrumentId:instrument},listing:{...registry.listing,instrumentId:instrument,listingId:listing}},
   context:{...context,annualPolicyId:"annual-policy",assumptionPolicyId:"assumptions",approvedRightsPolicyIds:["annual-policy","assumptions","capital-policy","quote-policy"]},sensitivityGrid:{waccOffsetsBps:[-100,0,100],terminalGrowthOffsetsBps:[-100,0,100]}};
 };
 const policy={scope:"CONDITIONAL_DECISION_RESEARCH_ONLY",policyRevisionId:"fixture-policy",reviewEvidenceId:"fixture-review",validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2026-12-31T00:00:00.000Z",
  holdingScenario:"NOT_HELD",minimumConservativeMarginBps:1000,minimumOptimisticOvervaluationBps:1000,maximumTerminalValueFractionBps:9000,maximumScenarioSpreadBps:10000};
 const a=make(issuerId,instrumentId,listingId,"40");
 const second="22222222-2222-4222-8222-222222222222",b=make(second,"second-common","second-listing","50");
 const input={opportunity:a,policy},d=evaluateConditionalDecision(input);
 assert.equal(d.status,"CONDITIONAL_RULE_EVALUATION");
 assert.equal(d.conditionalAction,"BUY_RESEARCH");
 const r=reviewConditionalDecision(input,d);
 assert.equal(r.status,"NUMERICAL_CROSSCHECK_PASS");assert.equal(r.decision,"ABSTAIN");assert.equal(r.modelValidation,null);
 assert.equal(reviewConditionalDecision(input,{...d,conditionalAction:"SELL_RESEARCH"}).status,"REVIEW_BLOCKED");
 assert.equal(reviewConditionalDecision({...input,opportunity:b},d).status,"REVIEW_BLOCKED");
 const boundary={opportunity:make(issuerId,instrumentId,listingId,"81"),policy};
 assert.equal(reviewConditionalDecision(boundary,evaluateConditionalDecision(boundary)).status,"REVIEW_BLOCKED");
 const cohort={scope:"REVIEWED_CONDITIONAL_VALUATION_COHORT",cohortRevisionId:"cohort",comparabilityReviewId:"fixture-comparability",asOf,currency:"USD",forecastYears:3,
  members:[{issuerId,instrumentId,listingId},{issuerId:second,instrumentId:"second-common",listingId:"second-listing"}]};
 const cmp=compareConditionalOpportunities({opportunities:[b,a],cohort,policy});
 assert.equal(cmp.status,"CONDITIONAL_COMPARISON");
 assert.deepEqual(cmp.researchParetoInstrumentIds,[instrumentId]);assert.equal(cmp.investmentRanking,null);assert.equal(cmp.selectedInstrument,null);
 assert.equal(compareConditionalOpportunities({opportunities:[a,b],cohort:{...cohort,currency:"EUR"},policy}).status,"UNAVAILABLE");
 assert.equal(compareConditionalOpportunities({opportunities:[a,{...b,capitalEvidence:null}],cohort,policy}).status,"UNAVAILABLE");
 assert.equal(compareConditionalOpportunities({opportunities:[a,b],cohort,policy:{...policy,holdingScenario:"HELD"}}).status,"UNAVAILABLE");
});
