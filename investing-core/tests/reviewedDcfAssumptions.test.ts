import test from "node:test";
import assert from "node:assert/strict";
import {buildReviewedDcf} from "../intelligence/reviewedDcfAssumptions";
import {inspectCapitalBridge} from "../intelligence/capitalBridgeReview";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import type {SecCapitalInventory} from "../../market-data-core/secCapitalFacts";
const issuerId="11111111-1111-4111-8111-111111111111",asOf="2026-12-06T10:00:00.000Z";
const context={asOf,observedAt:asOf,approvedReviewPolicyId:"reviewed-forecast"};
function env<T>(value:T,revisionId:string,policyId:string){return {status:"AVAILABLE",value,revisionId,schemaVersion:"1.0",publishedAt:asOf,firstSeenAt:asOf,asKnownAt:asOf,ingestedAt:asOf,sourceRefs:[{provider:"TEST_FIXTURE",originalSourceId:revisionId,requestId:null,sourceDocumentUri:null}],quality:{coverage:"FULL",flags:[]},rights:{policyId,display:true,retentionUntil:null}};}
const a=env({issuerId,reportingCurrency:"USD",accountingBasis:"US_GAAP",periodStart:"2025-01-01",periodEnd:"2025-12-31",periodKind:"ANNUAL",scope:"CONSOLIDATED",revenue:"1000",operatingIncome:"200",netIncome:"100",operatingCashFlow:"200",capexOutflow:"100",currentAssets:null,currentLiabilities:null,totalDebt:null,cashAndEquivalents:null},"annual",SEC_ANNUAL_POLICY);
const make=(name:string,margin:number)=>({name,years:Array.from({length:3},()=>({revenueGrowthBps:0,operatingMarginBps:margin,taxRateBps:2500,operatingDaToRevenueBps:500,capexToRevenueBps:500,incrementalOperatingWorkingCapitalBps:1000})),riskFreeBps:400,equityRiskPremiumBps:500,betaMilli:1200,debtSpreadBps:200,debtWeightBps:2000,debtTaxRateBps:2500,terminalGrowthBps:0,rationale:"Synthetic formula validation only",evidenceIds:["fixture-input"]});
const r=env({issuerId,currency:"USD",baseRevisionId:"annual",reviewedAt:asOf,reviewEvidenceId:"fixture-review",coverage:"REVIEWED_FCFF_INPUTS_V1",scenarios:[make("CONSERVATIVE",1000),make("CENTRAL",2000),make("OPTIMISTIC",3000)]},"review","reviewed-forecast");
test("reviewed FCFF and CAPM WACC generate exact DCF scenario inputs",()=>{
 const v=buildReviewedDcf(a,r,context);assert.equal(v.status,"AVAILABLE");if(v.status!=="AVAILABLE")return;
 assert.deepEqual(v.request.scenarios.map(s=>s.waccBps),[890,890,890]);
 assert.deepEqual(v.request.scenarios[1].annualFcff,["150.000000","150.000000","150.000000"]);
 assert.equal(v.result.status,"AVAILABLE");assert.equal(v.authority,"NONE");
});
test("no assumptions or wrong source, expired license or future review means no DCF",()=>{
 for(const bad of [null,{...r,value:{...r.value,baseRevisionId:"other"}},{...r,rights:{...r.rights,retentionUntil:asOf}},{...r,value:{...r.value,reviewedAt:"2026-12-07T10:00:00.000Z"}}])assert.equal(buildReviewedDcf(a,bad,context).status,"UNAVAILABLE");
});
test("capital subtotals remain separate and cover or weighted-average EPS shares never become fully diluted",()=>{
 const fact=(tag:string,value:string)=>({taxonomy:"us-gaap",tag,unit:"USD",kind:"BALANCE",start:null,end:"2026-09-30",value,status:"AVAILABLE" as const});
 const inv:SecCapitalInventory={issuerId,cik:"0000320193",status:"PARTIAL",accession:"fixture",form:"10-K",reportDate:"2026-09-30",filingAcceptedAt:asOf,observedAt:asOf,revisionId:"fixture",sourceDocumentUri:"https://www.sec.gov",bridgeAuthority:"NONE",missingReview:["DEBT_COMPONENT_OVERLAP"],facts:[fact("LongTermDebtCurrent","100"),fact("LongTermDebtNoncurrent","200"),fact("LongTermDebtAndFinanceLeaseObligationsCurrent","110"),fact("LongTermDebtAndFinanceLeaseObligationsNoncurrent","210"),fact("EntityCommonStockSharesOutstanding","1000")]};
 const v=inspectCapitalBridge(inv);assert.equal(v.longTermDebtSubtotal?.amount,"300");assert.equal(v.longTermDebtAndFinanceLeasesSubtotal?.amount,"320");assert.equal(v.comprehensiveInterestBearingDebt,null);assert.equal(v.fullyDilutedPointInTimeShares,null);assert.equal(v.completeEquityBridge,null);
});


test("note reconciliation preserves exact filing scope, separate finance leases and missing short-term debt",async()=>{
 const {reconcileCapitalNoteEvidence}=await import("../intelligence/capitalNoteEvidence");
 const accession="0001193125-26-436133",reportDate="2026-09-30",observedAt="2026-12-09T18:48:00.000Z";
 const f=(tag:string,value:string|null)=>({taxonomy:"us-gaap",tag,unit:"USD",kind:"BALANCE",start:null,end:value===null?null:reportDate,value,status:value===null?"MISSING" as const:"AVAILABLE" as const});
 const inv:SecCapitalInventory={issuerId,cik:"0000789019",status:"PARTIAL",accession,form:"10-Q",reportDate,filingAcceptedAt:"2026-10-28T20:07:39.000Z",observedAt,revisionId:"fixture",sourceDocumentUri:"https://www.sec.gov/Archives/edgar/data/789019/000119312526436133/0001193125-26-436133-index.htm",bridgeAuthority:"NONE",missingReview:[],facts:[f("LongTermDebtCurrent","4391000000"),f("LongTermDebtNoncurrent","31090000000"),f("CommercialPaper",null),f("ShortTermBorrowings",null),f("FinanceLeaseLiabilityCurrent",null),f("FinanceLeaseLiabilityNoncurrent",null)]};
 const r=reconcileCapitalNoteEvidence(inv);assert.equal(r.status,"RECONCILED_REPORTED_COMPONENTS");if(r.status!=="RECONCILED_REPORTED_COMPONENTS")return;
 assert.equal(r.reportedFinancingSubtotal,"106454000000");assert.equal(r.financeLeaseTotal,"70973000000");assert.equal(r.reportedCommercialPaper,null);assert.equal(r.comprehensiveInterestBearingDebt,null);assert.equal(r.marketValueOfTotalDebt,null);
 for(const v of [{...inv,observedAt:"2026-12-08T00:00:00.000Z"},{...inv,accession:"0001193125-26-999999"},{...inv,facts:[...inv.facts,f("LongTermDebtCurrent","1")]},{...inv,facts:inv.facts.map(x=>x.tag==="FinanceLeaseLiabilityCurrent"?f(x.tag,"1"):x)},{...inv,facts:inv.facts.map(x=>x.tag==="ShortTermBorrowings"?f(x.tag,"1"):x)}])assert.equal(reconcileCapitalNoteEvidence(v).status,"UNAVAILABLE");
});
