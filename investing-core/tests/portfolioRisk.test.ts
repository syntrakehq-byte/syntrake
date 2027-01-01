import test from "node:test";
import assert from "node:assert/strict";
import {assessConditionalPortfolioRisk} from "../portfolio/portfolioRisk";
import {comparePortfolioResearchMethods} from "../strategy/metaIntelligence";
import {optimizeConditionalMinimumVariance} from "../portfolio/minimumVariance";
import {optimizeConditionalRiskParity} from "../portfolio/riskParity";
import {optimizeConditionalMeanVariance} from "../portfolio/meanVariance";
import {optimizeConditionalBlackLitterman} from "../portfolio/blackLitterman";
import {hierarchicalSleeve,optimizeConditionalHierarchicalRiskParity} from "../portfolio/hierarchicalRiskParity";
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const at="2026-12-05T12:00:00.000Z",accountId=uuid(1),profileRevisionId="profile",mandateRevisionId="mandate";
const dates=Array.from({length:120},(_,i)=>new Date(Date.UTC(2026,7,7+i)).toISOString().slice(0,10)).filter(d=>![0,6].includes(new Date(d+"T00:00:00Z").getUTCDay()));
const startDate=dates[0],endDate=dates.at(-1)!;
const context={accountId,profileRevisionId,asOf:at,observedAt:at};
const policy={accountId,profileRevisionId,mandateRevisionId,reviewEvidenceId:"fixture-review",scope:"REVIEWED_RESEARCH_POLICY",baseCurrency:"EUR",
 validFrom:"2026-12-01T00:00:00.000Z",validUntil:"2027-01-01T00:00:00.000Z",
 method:"EQUAL_WEIGHT_WITH_CASH_RESERVE",cashTargetBps:1000,strategicTargets:[],
 classLimits:[{assetClass:"EQUITY",minBps:0,maxBps:10000},{assetClass:"FIXED_INCOME",minBps:0,maxBps:10000},{assetClass:"CASH",minBps:1000,maxBps:2000}],
 maxSingleInstrumentBps:5000,maxDirectIssuerBps:5000,maxSingleFundBps:5000};
const instruments=[0,1].map(i=>({instrumentId:uuid(10+i),listingId:uuid(20+i),issuerId:uuid(30+i),kind:"EQUITY",assetClass:"EQUITY",currency:"EUR",identityEvidenceId:"identity-"+i,eligibilityReviewId:"eligibility-"+i}));
const universe={accountId,profileRevisionId,mandateRevisionId,revisionId:"fixture-universe",asKnownAt:at,scope:"REVIEWED_RESEARCH_UNIVERSE",instruments};
const rightsId=uuid(50),coveragePolicyId="coverage-policy";
function series(i:number){
 const instrument=instruments[i];
 const history={request:{listingId:instrument.listingId,startDate,endDate,asOf:at,interval:"1day" as const,adjustment:"none" as const},
 status:"AVAILABLE" as const,listingId:instrument.listingId,instrumentId:instrument.instrumentId,providerId:uuid(51),rightsPolicyId:rightsId,currency:"EUR",interval:"1day" as const,adjustment:"none" as const,
 points:dates.map((marketDate,t)=>({marketDate,close:String(i===0?100+(t%2)*2:100+(t%2)*4),revisionId:uuid(100+i*1000+t),asKnownAt:at,sourceRevision:"a".repeat(64),qualityFlags:[]}))};
 const value={instrumentId:instrument.instrumentId,listingId:instrument.listingId,currency:"EUR",startDate,endDate,
 coverage:"REVIEWED_COMPLETE_SESSIONS_AND_CORPORATE_ACTIONS",reviewEvidenceId:"review",sessionCalendarRevisionId:"calendar",
 sessions:dates,priceBasis:"UNADJUSTED_CLOSES_VERIFIED",distributionBasis:"GROSS_CASH_PER_PRE_ACTION_SHARE",unsupportedActions:false,actions:[]};
 const coverageEvidence={status:"AVAILABLE",revisionId:"fixture-"+i,schemaVersion:"1.0",firstSeenAt:at,ingestedAt:at,asKnownAt:at,
 sourceRefs:["review","calendar"].map(originalSourceId=>({provider:"TEST_FIXTURE",originalSourceId,requestId:null,sourceDocumentUri:null})),
 quality:{coverage:"FULL",flags:[]},rights:{policyId:coveragePolicyId,display:true,retentionUntil:null},value};
 return {history,coverageEvidence,context:{coveragePolicyId,historyRights:{policyId:rightsId,display:true,retentionUntil:null}}};
}
const input={construction:{context,policy,universe},series:[series(0),series(1)],context:{asOf:at,observedAt:at,startDate,endDate,
 annualizationSessions:252,minimumPairedReturns:60,approvedRightsPolicyIds:[rightsId,coveragePolicyId],riskReviewEvidenceId:"fixture-risk",
 cashModel:"ZERO_RETURN_CASH_ASSUMPTION",maxAnnualizedVolatilityBps:10000,maxHistoricalDrawdownBps:10000}};
test("reconstructs aligned returns and computes covariance, portfolio risk and Euler variance contributions",()=>{
 const r=assessConditionalPortfolioRisk(input);assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.equal(r.pairedReturns,dates.length-1);assert.equal(r.metrics.annualizedSampleCovariance.length,2);
 assert.equal(r.metrics.annualizedSampleCovariance[0][1],r.metrics.annualizedSampleCovariance[1][0]);
 assert.ok(Math.abs(r.metrics.contributions.reduce((s,v)=>s+v.shareOfPortfolioVariance,0)-1)<1e-9);
 assert.ok(r.metrics.annualizedHistoricalVolatility>0);assert.ok(r.metrics.maximumHistoricalDrawdown>0);
 assert.equal(r.executionEligibility,"UNAVAILABLE");assert.equal(r.approvedCovarianceForOptimization,null);
 assert.deepEqual(assessConditionalPortfolioRisk({...input,series:[...input.series].reverse()}),r);
 const breached=assessConditionalPortfolioRisk({...input,context:{...input.context,maxAnnualizedVolatilityBps:1}});
 assert.equal(breached.status,"CONDITIONAL_RESEARCH");if(breached.status==="CONDITIONAL_RESEARCH")assert.ok(breached.breaches.includes("HISTORICAL_VOLATILITY_LIMIT"));
});
test("rejects incomplete coverage, rights, identity, missing sessions and stale windows",()=>{
 const a=input.series[0],b=input.series[1];
 for(const changed of [{...input,series:[a]}, {...input,series:[a,a]},
 {...input,context:{...input.context,approvedRightsPolicyIds:[rightsId]}},
 {...input,series:[a,{...b,coverageEvidence:null}]},
 {...input,series:[a,{...b,history:{...b.history,points:b.history.points.filter((_,i)=>i!==10)}}]},
 {...input,context:{...input.context,asOf:"2026-12-25T12:00:00.000Z",observedAt:"2026-12-25T12:00:00.000Z"}}]){
 assert.equal(assessConditionalPortfolioRisk(changed).status,"UNAVAILABLE");
 }
});

test("conditional regularized minimum variance improves fixture objective within unchanged caps and class weights",()=>{
 const settings={method:"CLASS_PRESERVING_REGULARIZED_MIN_VARIANCE",diagonalShrinkageBps:1000,maxSweeps:100};
 const result=optimizeConditionalMinimumVariance(input,settings);
 assert.equal(result.status,"CONDITIONAL_RESEARCH");if(result.status!=="CONDITIONAL_RESEARCH")return;
 assert.deepEqual(result.weights.map(w=>w.weightBps),[5000,4000]);
 assert.equal(result.cashWeightBps,1000);assert.ok(result.comparison.candidateRegularizedVariance<result.comparison.baselineRegularizedVariance);
 assert.ok(result.rawSampleRiskImproved);assert.equal(result.globalOptimality,null);assert.equal(result.selectedPortfolio,null);
 assert.equal(result.executionEligibility,"UNAVAILABLE");
 assert.deepEqual(optimizeConditionalMinimumVariance({...input,series:[...input.series].reverse()},settings),result);
 assert.equal(optimizeConditionalMinimumVariance({...input,series:[input.series[0]]},settings).status,"UNAVAILABLE");
 assert.equal(optimizeConditionalMinimumVariance(input,{...settings,diagonalShrinkageBps:0}).status,"UNAVAILABLE");
});

test("risk parity reduces risk-share imbalance, preserves caps and reports unattainable equality",()=>{
 const settings={method:"CLASS_PRESERVING_RISK_PARITY_RESEARCH",diagonalShrinkageBps:1000,maxSweepsPerStep:100,targetMaxDeviationBps:10};
 const r=optimizeConditionalRiskParity(input,settings);
 assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.deepEqual(r.weights.map(w=>w.weightBps),[5000,4000]);assert.equal(r.cashWeightBps,1000);
 assert.ok(r.candidateRegularizedImbalance<r.baselineRegularizedImbalance);
 assert.equal(r.targetToleranceMet,false);assert.equal(r.globalOptimality,null);assert.equal(r.selectedPortfolio,null);
 assert.ok(Math.abs(r.riskShares.reduce((s,x)=>s+x.regularizedRiskShare,0)-1)<1e-9);
 assert.deepEqual(optimizeConditionalRiskParity({...input,series:[...input.series].reverse()},settings),r);
 assert.equal(optimizeConditionalRiskParity({...input,series:[input.series[0]]},settings).status,"UNAVAILABLE");
 const loose={...input,construction:{...input.construction,policy:{...policy,maxSingleInstrumentBps:8000,maxDirectIssuerBps:8000}}};
 const equalized=optimizeConditionalRiskParity(loose,settings);assert.equal(equalized.status,"CONDITIONAL_RESEARCH");
 if(equalized.status==="CONDITIONAL_RESEARCH")assert.equal(equalized.targetToleranceMet,true);
});

test("conditional mean variance trades expected return against variance without relaxing policy",()=>{
 const forecastPolicyId="forecast-policy";
 const settings={method:"CLASS_PRESERVING_REGULARIZED_MEAN_VARIANCE",diagonalShrinkageBps:1000,maxSweeps:100,riskAversionMilli:1000,forecastPolicyId};
 const v={accountId,mandateRevisionId,universeRevisionId:universe.revisionId,currency:"EUR",method:"REVIEWED_CONDITIONAL_EXPECTED_RETURNS",
 horizon:"ONE_YEAR",returnBasis:"NOMINAL_NET_RECURRING_COST_BEFORE_PERSONAL_TAX_AND_TRADES",reviewEvidenceId:"fixture-review",
 forecasts:instruments.map((i,n)=>({instrumentId:i.instrumentId,listingId:i.listingId,annualExpectedReturnBps:n===0?-1000:3000,sourceRevisionId:"estimate-"+n,asKnownAt:at}))};
 const evidence={status:"AVAILABLE",schemaVersion:"1.0",revisionId:"fixture-forecasts",firstSeenAt:at,ingestedAt:at,asKnownAt:at,publishedAt:at,
 sourceRefs:["fixture-review","estimate-0","estimate-1"].map(originalSourceId=>({provider:"TEST_FIXTURE",originalSourceId,requestId:null,sourceDocumentUri:null})),
 quality:{coverage:"FULL",flags:[]},rights:{policyId:forecastPolicyId,display:true,retentionUntil:null},value:v};
 const reviewed={...input,context:{...input.context,approvedRightsPolicyIds:[...input.context.approvedRightsPolicyIds,forecastPolicyId]}};
 const r=optimizeConditionalMeanVariance(reviewed,settings,evidence);
 assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.deepEqual(r.weights.map(w=>w.weightBps),[4000,5000]);assert.equal(r.cashWeightBps,1000);
 assert.ok(r.comparison.candidateConditionalAnnualReturn>r.comparison.baselineConditionalAnnualReturn);
 assert.ok(r.comparison.candidateRegularizedUtility>r.comparison.baselineRegularizedUtility);
 assert.equal(r.validatedExpectedReturn,null);assert.equal(r.selectedPortfolio,null);
 assert.equal(optimizeConditionalMeanVariance(input,settings,evidence).status,"UNAVAILABLE");
 for(const bad of [null,{...evidence,value:{...v,forecasts:v.forecasts.slice(1)}},
 {...evidence,value:{...v,forecasts:v.forecasts.map(f=>({...f,listingId:uuid(999)}))}},
 {...evidence,value:{...v,forecasts:v.forecasts.map(f=>({...f,sourceRevisionId:"unknown"}))}},
 {...evidence,rights:{...evidence.rights,retentionUntil:at}}]){
 assert.equal(optimizeConditionalMeanVariance(reviewed,settings,bad).status,"UNAVAILABLE");
 }
 const neutral=optimizeConditionalMeanVariance(reviewed,settings,{...evidence,value:{...v,forecasts:v.forecasts.map(f=>({...f,annualExpectedReturnBps:0}))}});
 assert.equal(neutral.status,"CONDITIONAL_RESEARCH");if(neutral.status==="CONDITIONAL_RESEARCH")assert.deepEqual(neutral.weights.map(w=>w.weightBps),[5000,4000]);
});

test("Black-Litterman posterior reverts to reference prior with no views and responds to reviewed uncertainty",()=>{
 const viewPolicyId="view-policy",settings={method:"CLASS_PRESERVING_BLACK_LITTERMAN",diagonalShrinkageBps:1000,maxSweeps:100,riskAversionMilli:1000,tauBps:500,viewPolicyId};
 const v={accountId,mandateRevisionId,universeRevisionId:universe.revisionId,currency:"EUR",
 method:"REVIEWED_REFERENCE_WEIGHTS_AND_INDEPENDENT_RETURN_VIEWS",horizon:"ONE_YEAR",returnBasis:"NOMINAL_GROSS_EXCESS_RETURN",
 reviewEvidenceId:"fixture-review",referenceRevisionId:"reference",referenceAsKnownAt:at,equilibriumRiskAversionMilli:1000,
 referenceWeights:instruments.map(i=>({instrumentId:i.instrumentId,listingId:i.listingId,weightBps:5000})),
 views:[{viewId:"view-1",sourceRevisionId:"estimate-1",asKnownAt:at,
 terms:[{instrumentId:instruments[0].instrumentId,coefficientBps:10000}],expectedExcessReturnBps:2000,uncertaintyStdBps:100}]};
 const evidence={status:"AVAILABLE",schemaVersion:"1.0",revisionId:"fixture-views",firstSeenAt:at,ingestedAt:at,asKnownAt:at,publishedAt:at,
 sourceRefs:["fixture-review","reference","estimate-1"].map(originalSourceId=>({provider:"TEST_FIXTURE",originalSourceId,requestId:null,sourceDocumentUri:null})),
 quality:{coverage:"FULL",flags:[]},rights:{policyId:viewPolicyId,display:true,retentionUntil:null},value:v};
 const reviewed={...input,context:{...input.context,approvedRightsPolicyIds:[...input.context.approvedRightsPolicyIds,viewPolicyId]}};
 const r=optimizeConditionalBlackLitterman(reviewed,settings,evidence);
 assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.ok(r.viewDiagnostics[0].posterior>r.viewDiagnostics[0].prior);
 assert.ok(r.viewDiagnostics[0].posterior<r.viewDiagnostics[0].target);
 assert.equal(r.cashWeightBps,1000);assert.equal(r.weights.reduce((s,w)=>s+w.weightBps,0),9000);
 assert.ok(r.weights.every(w=>w.weightBps<=5000));assert.equal(r.validatedExpectedReturn,null);assert.equal(r.selectedPortfolio,null);
 const uncertain=optimizeConditionalBlackLitterman(reviewed,settings,{...evidence,value:{...v,views:v.views.map(x=>({...x,uncertaintyStdBps:5000}))}});
 assert.equal(uncertain.status,"CONDITIONAL_RESEARCH");if(uncertain.status==="CONDITIONAL_RESEARCH")assert.ok(uncertain.viewDiagnostics[0].posterior<r.viewDiagnostics[0].posterior);
 const prior=optimizeConditionalBlackLitterman(reviewed,settings,{...evidence,value:{...v,views:[]}});
 assert.equal(prior.status,"CONDITIONAL_RESEARCH");if(prior.status==="CONDITIONAL_RESEARCH")assert.ok(prior.conditionalExcessReturns.every(x=>x.prior===x.posterior));
 for(const bad of [null,{...evidence,value:{...v,referenceWeights:v.referenceWeights.slice(1)}},
 {...evidence,value:{...v,views:v.views.map(x=>({...x,uncertaintyStdBps:0}))}},
 {...evidence,value:{...v,views:v.views.map(x=>({...x,sourceRevisionId:"unknown"}))}},
 {...evidence,value:{...v,views:[...v.views,{...v.views[0],viewId:"duplicate"}]}}]){
 assert.equal(optimizeConditionalBlackLitterman(reviewed,settings,bad).status,"UNAVAILABLE");
 }
 assert.equal(optimizeConditionalBlackLitterman(input,settings,evidence).status,"UNAVAILABLE");
});

test("HRP groups correlated assets and recursively allocates inverse cluster variance",()=>{
 const matrix=[[.04,.036,.001,.001],[.036,.04,.001,.001],[.001,.001,.01,.009],[.001,.001,.009,.01]];
 const h=hierarchicalSleeve(matrix,[0,1,2,3]);assert.ok(h);
 assert.deepEqual(h.order,[0,1,2,3]);
 assert.deepEqual(h.merges.slice(0,2).map(m=>[m.left,m.right]),[[[0],[1]],[[2],[3]]]);
 assert.ok(Math.abs(h.relative[0]-.1)<1e-10);assert.ok(Math.abs(h.relative[1]-.1)<1e-10);
 assert.ok(Math.abs(h.relative[2]-.4)<1e-10);assert.ok(Math.abs(h.relative[3]-.4)<1e-10);
 const reversed=hierarchicalSleeve(matrix,[3,2,1,0]);assert.ok(reversed);assert.deepEqual(reversed.order,h.order);
 assert.equal(hierarchicalSleeve([[0]],[0]),null);
});
test("HRP uses existing return evidence and rejects candidate exceeding policy caps",()=>{
 const settings={method:"CLASS_PRESERVING_HRP_SINGLE_LINKAGE",diagonalShrinkageBps:1000};
 const blocked=optimizeConditionalHierarchicalRiskParity(input,settings);
 assert.equal(blocked.status,"UNAVAILABLE");if(blocked.status==="UNAVAILABLE")assert.match(blocked.reason,/HRP_POLICY_CONSTRAINT/);
 const loose={...input,construction:{...input.construction,policy:{...policy,maxSingleInstrumentBps:8000,maxDirectIssuerBps:8000}}};
 const r=optimizeConditionalHierarchicalRiskParity(loose,settings);
 assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 assert.equal(r.weights.reduce((s,w)=>s+w.weightBps,0),9000);assert.equal(r.cashWeightBps,1000);
 assert.ok(r.weights[0].weightBps>r.weights[1].weightBps);
 assert.equal(r.hierarchies.length,1);assert.equal(r.hierarchies[0].merges.length,1);
 assert.equal(r.selectedPortfolio,null);assert.equal(r.executionEligibility,"UNAVAILABLE");
 assert.deepEqual(optimizeConditionalHierarchicalRiskParity({...loose,series:[...loose.series].reverse()},settings),r);
 assert.equal(optimizeConditionalHierarchicalRiskParity({...loose,series:[loose.series[0]]},settings).status,"UNAVAILABLE");
 assert.equal(optimizeConditionalHierarchicalRiskParity(loose,{...settings,diagonalShrinkageBps:0}).status,"UNAVAILABLE");
});

test("meta comparison invokes existing methods and abstains from automatic selection",()=>{
 const settings={diagonalShrinkageBps:1000,maxSweeps:100,riskParityToleranceBps:10,meanVariance:null,blackLitterman:null};
 const r=comparePortfolioResearchMethods(input,settings);
 assert.equal(r.status,"CONDITIONAL_COMPARISON");assert.equal(r.candidates.length,7);
 assert.equal(r.candidates.find(c=>c.method==="MINIMUM_VARIANCE")?.status,"CONDITIONAL_RESEARCH");
 assert.equal(r.candidates.find(c=>c.method==="RISK_PARITY")?.status,"CONDITIONAL_RESEARCH");
 assert.equal(r.candidates.find(c=>c.method==="HIERARCHICAL_RISK_PARITY")?.status,"UNAVAILABLE");
 assert.equal(r.candidates.find(c=>c.method==="BLACK_LITTERMAN")?.reason,"REVIEWED_REFERENCE_AND_VIEWS_REQUIRED");
 assert.equal(r.selectedMethod,null);assert.equal(r.selectedStrategy,null);assert.equal(r.executionEligibility,"UNAVAILABLE");
 assert.deepEqual(comparePortfolioResearchMethods({...input,series:[...input.series].reverse()},settings),r);
 const missing=comparePortfolioResearchMethods({...input,series:[]},settings);
 assert.equal(missing.status,"ABSTAIN");assert.ok(missing.candidates.every(c=>c.status==="UNAVAILABLE"));
 const breached=comparePortfolioResearchMethods({...input,context:{...input.context,maxAnnualizedVolatilityBps:0}},settings);
 assert.equal(breached.status,"ABSTAIN");assert.deepEqual(breached.historicalRiskParetoMethods,[]);
});

test("buy-and-hold path exposes drift and drawdown hidden by daily rebalancing",()=>{
 const a=series(0),b=series(1);
 const withPrices=(s:ReturnType<typeof series>,peak:string)=>({...s,history:{...s.history,points:s.history.points.map((p,i)=>({...p,close:i===1?peak:"100"}))}});
 const data={...input,series:[withPrices(a,"200"),withPrices(b,"101")],context:{...input.context,maxHistoricalDrawdownBps:2500}};
 const r=assessConditionalPortfolioRisk(data);
 assert.equal(r.status,"CONDITIONAL_RESEARCH");if(r.status!=="CONDITIONAL_RESEARCH")return;
 // Independent direct sleeve-value calculation from unadjusted fixture closes.
 // At t1: .45*2 + .45*1.01 + .10 = 1.4545, then all revert to initial prices.
 const peak=.45*2+.45*1.01+.1;
 const expectedDrawdown=1-1/peak;
 const first=peak-1,second=1/peak-1;
 const daily=[first,second,...Array(dates.length-3).fill(0)],avg=daily.reduce((s,v)=>s+v,0)/daily.length;
 const vol=Math.sqrt(daily.reduce((s,v)=>s+(v-avg)**2,0)/(daily.length-1)*252);
 const held=r.metrics.buyAndHold;
 assert.ok(Math.abs(held.historicalGrossReturn)<1e-10);
 assert.ok(Math.abs(held.maximumHistoricalDrawdown-expectedDrawdown)<1e-10);
 assert.ok(Math.abs(held.annualizedHistoricalVolatility-vol)<1e-10);
 assert.ok(r.metrics.maximumHistoricalDrawdown<.25);
 assert.ok(r.metrics.robustHistoricalRisk.maximumHistoricalDrawdown>.25);
 assert.ok(r.breaches.includes("BUY_AND_HOLD_HISTORICAL_DRAWDOWN_LIMIT"));
 assert.ok(!r.breaches.includes("HISTORICAL_DRAWDOWN_LIMIT"));
 assert.ok(held.weightDriftFindings.some(x=>x.code==="INSTRUMENT_WEIGHT_DRIFT"&&x.scope===instruments[0].instrumentId&&x.firstDate===dates[1]&&x.lastDate===dates[1]));
 assert.ok(held.weightDriftFindings.some(x=>x.code==="ASSET_CLASS_WEIGHT_DRIFT"&&x.scope==="CASH"));
 assert.ok(Math.abs(held.weightRanges[0].maxWeightBps-(.9/peak*10000))<1e-8);
 assert.deepEqual(assessConditionalPortfolioRisk({...data,series:[...data.series].reverse()}),r);
 const comparison=comparePortfolioResearchMethods(data,{diagonalShrinkageBps:1000,maxSweeps:100,riskParityToleranceBps:10,meanVariance:null,blackLitterman:null});
 const baseline=comparison.candidates.find(x=>x.method==="EQUAL_WEIGHT_WITH_CASH_RESERVE");
 assert.ok(baseline?.breaches?.includes("BUY_AND_HOLD_HISTORICAL_DRAWDOWN_LIMIT"));
 assert.ok(!comparison.historicalRiskParetoMethods.includes("EQUAL_WEIGHT_WITH_CASH_RESERVE"));
 assert.equal(comparison.selectedMethod,null);
});

import {solveClassPreservingQuadratic} from "../portfolio/quadraticResearchSolver";
import {constructConditionalPortfolio,portfolioResearchPolicySchema} from "../portfolio/portfolioConstruction";
import {regularizeResearchCovariance} from "../portfolio/researchCovariance";
test("quadratic allocation reports an independently checkable bound against exhaustive two-asset feasible weights",()=>{
 const portfolio=constructConditionalPortfolio(input.construction);
 assert.equal(portfolio.status,"CONDITIONAL_RESEARCH");if(portfolio.status!=="CONDITIONAL_RESEARCH")return;
 const p=portfolioResearchPolicySchema.parse(policy),rows=portfolio.weights;
 const matrix=[[.04,.01],[.01,.09]],linear=[.03,.04];
 const r=solveClassPreservingQuadratic(rows,p,matrix,linear,100);assert.ok(r);
 let best=Infinity;
 for(let a=4000;a<=5000;a++){
  const x=a/10000,y=(9000-a)/10000;
  best=Math.min(best,.04*x*x+.02*x*y+.09*y*y-.03*x-.04*y);
 }
 assert.ok(r.final>=best-1e-12);assert.ok(r.final<=best+1e-12);
 const d=r.optimalityDiagnostic;
 assert.ok(d.continuousRelaxationLowerBound<=best+1e-12);
 assert.ok(r.final-best<=d.numericalGapUpperEstimate+1e-12);
 assert.ok(d.numericalGapUpperEstimate<.00001);
 assert.equal(d.exactGlobalOptimality,null);
 assert.equal(d.linearMinimizer.reduce((s,w)=>s+w.weightBps,0),9000);
 for(const invalid of [[[1,2],[2,1]],[[1,0],[.1,1]],[[1,NaN],[NaN,1]],[[1]]]){
  assert.equal(solveClassPreservingQuadratic(rows,p,invalid,linear,100),null);
 }
 assert.equal(solveClassPreservingQuadratic(rows,p,matrix,linear,0),null);
 assert.equal(solveClassPreservingQuadratic(rows,p,matrix,[Infinity,0],100),null);
 assert.equal(solveClassPreservingQuadratic(rows.map((r,i)=>({...r,weightBps:i===0?5500:3500})),p,matrix,linear,100),null);
 assert.equal(regularizeResearchCovariance(matrix,2,10001),null);
});
test("linear lower-bound allocation preserves issuer concentration and strategic class budgets",()=>{
 const p=portfolioResearchPolicySchema.parse({...policy,cashTargetBps:1000,method:"STRATEGIC_EQUAL_WITHIN_CLASS",
  strategicTargets:[{assetClass:"EQUITY",weightBps:6000},{assetClass:"FIXED_INCOME",weightBps:3000}],
  maxSingleInstrumentBps:4000,maxDirectIssuerBps:4000,maxSingleFundBps:2500});
 const inst=[...instruments.map((r,i)=>({...r,issuerId:uuid(30)})),
  {...instruments[0],instrumentId:uuid(12),listingId:uuid(22),issuerId:uuid(32)},
  {...instruments[0],instrumentId:uuid(13),listingId:uuid(23),issuerId:uuid(33),kind:"ETF",assetClass:"FIXED_INCOME"},
  {...instruments[0],instrumentId:uuid(14),listingId:uuid(24),issuerId:uuid(34),kind:"ETF",assetClass:"FIXED_INCOME"}];
 const construction={...input.construction,policy:p,universe:{...universe,instruments:inst}};
 const b=constructConditionalPortfolio(construction);assert.equal(b.status,"CONDITIONAL_RESEARCH");if(b.status!=="CONDITIONAL_RESEARCH")return;
 const matrix=Array.from({length:5},(_,i)=>Array.from({length:5},(_,j)=>i===j?.04:0));
 const r=solveClassPreservingQuadratic(b.weights,p,matrix,[.1,.09,0,.1,0],100);assert.ok(r);
 assert.equal(constructConditionalPortfolio(construction,r.weights).status,"CONDITIONAL_RESEARCH");
 assert.equal(constructConditionalPortfolio(construction,r.optimalityDiagnostic.linearMinimizer).status,"CONDITIONAL_RESEARCH");
 assert.ok(r.optimalityDiagnostic.numericalGapUpperEstimate>=0);
});

test("stress aggregates all direct share classes and remains separate from historical limits",()=>{
 const shared={...universe,instruments:instruments.map(w=>({...w,issuerId:uuid(30)}))};
 const r=assessConditionalPortfolioRisk({...input,construction:{context,policy:{...policy,maxDirectIssuerBps:9000},universe:shared}});
 assert.ok(r.status==="CONDITIONAL_RESEARCH");
 assert.deepEqual(r.directIssuerStress.losses,[{issuerId:uuid(30),lossBps:9000}]);
 assert.equal(r.directIssuerStress.worstLossBps,9000);
 assert.equal(r.executionEligibility,"UNAVAILABLE");
});
test("risk and construction use one observation clock and audit unchanged outcomes under different limits",()=>{
 const changed=assessConditionalPortfolioRisk({...input,context:{...input.context,observedAt:"2026-12-05T12:00:00.001Z"}});
 assert.ok(changed.status==="UNAVAILABLE");
 assert.equal(changed.reason,"RISK_OBSERVATION_CLOCK_MISMATCH");
 const a=assessConditionalPortfolioRisk(input);
 const b=assessConditionalPortfolioRisk({...input,context:{...input.context,maxHistoricalDrawdownBps:9999}});
 assert.ok(a.status==="CONDITIONAL_RESEARCH"&&b.status==="CONDITIONAL_RESEARCH");
 assert.notEqual(a.revisionId,b.revisionId);
});
