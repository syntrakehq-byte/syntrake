import test from "node:test";
import assert from "node:assert/strict";
import {describeFinancialQuality,compareFinancialQuality,type FinancialQualityInput} from "../intelligence/financialQuality";
const at="2026-12-05T07:55:00.000Z";
const rev=(x:string)=>"sha256:"+x.repeat(64);
const m=(value:string)=>({value,reason:null});
const missing={value:null,reason:"MISSING_INPUT" as const};
const metrics={operatingMargin:m("0.200000"),netMargin:m("0.100000"),freeCashFlow:m("100.000000"),freeCashFlowMargin:m("0.080000"),currentRatio:m("0.900000"),netDebt:missing,revenueGrowth:m("0.150000")};
function profile(cik:string):FinancialQualityInput{
 return {cik,accountingBasis:"US_GAAP",reportingCurrency:"USD",periodEnd:"2026-06-30",observedAt:at,revisionIds:[rev("a"),rev("b")],metrics,
 industry:{system:"SEC_SIC",code:"7372",description:"Services-prepackaged software",observedAt:at,sourceUri:"https://data.sec.gov/submissions/CIK"+cik+".json",revisionId:rev("c")}};
}
test("diagnostics preserve missing leverage and distinguish signs without investment ranking",()=>{
 const r=describeFinancialQuality(metrics);
 assert.equal(r.profitability,"POSITIVE");assert.equal(r.currentAssetsCoverage,"BELOW_ONE");assert.equal(r.netDebtAvailable,false);
 assert.equal(describeFinancialQuality({...metrics,freeCashFlow:m("-1.000000")}).cashGeneration,"NEGATIVE");
 assert.equal(describeFinancialQuality({...metrics,netMargin:missing}).profitability,null);
});
test("same SIC indicators compare exactly, mixed results are not ranked",()=>{
 const a=profile("0000320193"),b=profile("0000789019");
 const r=compareFinancialQuality(a,{...b,metrics:{...b.metrics,operatingMargin:m("0.200001"),revenueGrowth:m("0.149999")}},at);
 assert.equal(r.status,"COMPARABLE_INDICATORS");assert.equal(r.relationship,"MIXED");assert.equal(r.investmentRanking,null);
 assert.equal(r.dimensions?.find(d=>d.metric==="operatingMargin")?.direction,"RIGHT_HIGHER");
 assert.equal(compareFinancialQuality(a,b,at).relationship,"EQUAL_ON_OBSERVED_AXES");
 assert.equal(compareFinancialQuality(a,{...b,metrics:{...b.metrics,netMargin:m("0.090000")}},at).relationship,"LEFT_HIGHER_ON_OBSERVED_AXES");
});
test("refuses different or missing SIC, fiscal/basis mismatch, stale/future evidence and missing indicators",()=>{
 const a=profile("0000320193"),b=profile("0000789019");
 for(const [x,reason] of [
  [{...b,industry:{...b.industry,code:"3571"}},"DIFFERENT_SEC_SIC"],
  [{...b,industry:null},"INDUSTRY_UNAVAILABLE"],
  [{...b,reportingCurrency:"EUR"},"ACCOUNTING_BASIS_OR_CURRENCY_MISMATCH"],
  [{...b,periodEnd:"2025-12-31"},"FISCAL_PERIOD_MISMATCH"],
  [{...b,metrics:{...b.metrics,revenueGrowth:missing}},"INCOMPLETE_COMPARISON_METRICS"],
  [{...b,revisionIds:[rev("b")]},"PRIOR_PERIOD_UNAVAILABLE"],
  [{...b,observedAt:"2026-12-05T07:55:00.001Z"},"EVIDENCE_INVALID_OR_STALE"],
  [{...b,industry:{...b.industry,sourceUri:a.industry?.sourceUri}},"EVIDENCE_INVALID_OR_STALE"],
  [a,"SAME_ISSUER"],
 ] as const){
  const r=compareFinancialQuality(a,x,at);assert.equal(r.status,"NOT_COMPARABLE");assert.equal(r.reason,reason);assert.equal(r.investmentRanking,null);
 }
});
