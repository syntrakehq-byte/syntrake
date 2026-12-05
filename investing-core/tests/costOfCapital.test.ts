import test from "node:test";
import assert from "node:assert/strict";
import {evaluateUsdCostOfCapital} from "../intelligence/costOfCapital";
import {parseTreasuryMacro,TREASURY_MACRO_POLICY} from "../../market-data-core/usMacroEvidence";
const asOf="2026-12-05T12:00:00.000Z",issuerId="11111111-1111-4111-8111-111111111111",instrumentId="fixture-instrument";
const componentPolicyId="reviewed-components-fixture";
const context={issuerId,instrumentId,baseRevisionId:"annual",asOf,observedAt:asOf,approvedRightsPolicyIds:[TREASURY_MACRO_POLICY,componentPolicyId],componentPolicyId};
const macro=parseTreasuryMacro("Date,2 Yr,10 Yr\n12/04/2026,3.8,4.0",asOf,2026);
const ref=(revisionId:string)=>({revisionId,asKnownAt:asOf,period:"2026-12-04"});
const value={issuerId,instrumentId,currency:"USD",baseRevisionId:"annual",modelScope:"REVIEWED_NONFINANCIAL_USD_ENTERPRISE",
 modelSuitabilityEvidenceId:"suitability",
 equityRiskPremium:{basisPoints:500,method:"IMPLIED_ERP",evidence:ref("erp")},
 beta:{millionths:1200000,method:"REVIEWED_LEVERED_TOTAL_RETURN_BETA",evidence:ref("beta")},
 debtCost:{basisPoints:600,method:"OBSERVED_MARGINAL_BORROWING_YIELD",evidence:ref("debt")},
 tax:{basisPoints:2500,method:"REVIEWED_MARGINAL_INTEREST_TAX_SHIELD",evidence:ref("tax")},
 capital:{equityMarketValue:"800",debtMarketValue:"200",method:"REVIEWED_MARKET_VALUE_CAPITAL_WEIGHTS",evidence:ref("weights")}};
const components={status:"AVAILABLE",value,revisionId:"reviewed-fixture",schemaVersion:"1.0",firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,publishedAt:asOf,
 sourceRefs:["suitability","erp","beta","debt","tax","weights"].map(originalSourceId=>({provider:"TEST_FIXTURE",originalSourceId,requestId:null,sourceDocumentUri:null})),
 quality:{coverage:"FULL",flags:[]},rights:{policyId:componentPolicyId,display:true,retentionUntil:null}};
test("CAPM market-weight WACC uses treasury proxy and marginal after-tax debt cost",()=>{
 const r=evaluateUsdCostOfCapital({usMacro:macro,components,context});
 assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
 assert.equal(r.riskFreeProxy.basisPoints,"400");assert.equal(r.equityCostBps,"1000");assert.equal(r.afterTaxDebtCostBps,"450");
 assert.equal(r.equityWeightBps,"8000");assert.equal(r.debtWeightBps,"2000");assert.equal(r.waccBps,890);assert.equal(r.authority,"NONE");
});
test("no default rates or book weights, rejects missing, stale and inconsistent reviewed evidence",()=>{
 for(const bad of [null,{...components,value:{...value,beta:null}},
 {...components,value:{...value,currency:"EUR"}},{...components,value:{...value,baseRevisionId:"other"}},
 {...components,value:{...value,capital:{...value.capital,method:"BOOK_VALUES"}}},
 {...components,value:{...value,debtCost:null}},
 {...components,value:{...value,capital:{...value.capital,evidence:{...ref("weights"),period:"2026-11-01"}}}},
 {...components,sourceRefs:components.sourceRefs.filter(s=>s.originalSourceId!=="erp")},
 {...components,rights:{...components.rights,retentionUntil:asOf}}]){
 assert.equal(evaluateUsdCostOfCapital({usMacro:macro,components:bad,context}).status,"UNAVAILABLE");
 }
 assert.equal(evaluateUsdCostOfCapital({usMacro:[],components,context}).waccBps,null);
});
test("explicit reviewed zero debt supports equity-only capital without inventing debt inputs",()=>{
 const r=evaluateUsdCostOfCapital({usMacro:macro,context,components:{...components,value:{...value,debtCost:null,tax:null,capital:{...value.capital,debtMarketValue:"0"}}}});
 assert.equal(r.status,"AVAILABLE");if(r.status==="AVAILABLE"){assert.equal(r.waccBps,1000);assert.equal(r.afterTaxDebtCostBps,null);}
});

test("displayed WACC capital weights sum to 10000 even at exact half-basis-point ties",()=>{
 const r=evaluateUsdCostOfCapital({usMacro:macro,context,components:{...components,value:{...value,capital:{...value.capital,equityMarketValue:"10001",debtMarketValue:"9999"}}}});
 assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
 assert.equal(r.equityWeightBps,"5001");assert.equal(r.debtWeightBps,"4999");
 assert.equal(Number(r.equityWeightBps)+Number(r.debtWeightBps),10000);
 assert.equal(r.waccBps,725);
});
