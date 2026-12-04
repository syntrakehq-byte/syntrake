import assert from "node:assert/strict";
import { readSecAnnualStatements,SEC_ANNUAL_POLICY } from "../market-data-core/secAnnualStatements";
import { analyzeAnnualFundamentals } from "../investing-core/intelligence/fundamentalAnalysis";
async function main(){
  for(const m of [
    {issuerId:"11111111-1111-4111-8111-111111111111",cik:"0000320193",reportingCurrency:"USD" as const,identityEvidence:"SEC Apple verification fixture"},
    {issuerId:"22222222-2222-4222-8222-222222222222",cik:"0000789019",reportingCurrency:"USD" as const,identityEvidence:"SEC Microsoft verification fixture"},
  ]){
    const e=await readSecAnnualStatements(m,{userAgent:"SYNTRAKE Annual Research security@syntrake.com"});
    const a=analyzeAnnualFundamentals(e.current,e.prior,{issuerId:m.issuerId,asOf:e.observedAt,observedAt:e.observedAt,approvedRightsPolicyId:SEC_ANNUAL_POLICY});
    assert.notEqual(a.status,"UNAVAILABLE");
    assert.ok(a.metrics.operatingMargin.value!==null&&a.metrics.freeCashFlow.value!==null);
    console.log("SEC_ANNUAL_LIVE_PASS",{cik:m.cik,accession:e.accession,filingAcceptedAt:e.filingAcceptedAt,periodEnd:a.periodEnd,metrics:Object.entries(a.metrics).filter(([,v])=>v.value!==null).map(([k])=>k),revisionIds:a.revisionIds});
    assert.ok(e.capital,"SEC_CAPITAL_NOT_AVAILABLE");
    const capital=e.capital;
    assert.equal(capital.status,"PARTIAL");assert.equal(capital.bridgeAuthority,"NONE");
    assert.ok(capital.facts.some(f=>f.tag==="CashAndCashEquivalentsAtCarryingValue"&&f.status==="AVAILABLE"));
    assert.ok(capital.facts.some(f=>f.tag==="EntityCommonStockSharesOutstanding"&&f.status==="AVAILABLE"));
    console.log("SEC_CAPITAL_LIVE_PASS",{cik:m.cik,accession:capital.accession,reportDate:capital.reportDate,form:capital.form,available:capital.facts.filter(f=>f.status==="AVAILABLE").map(f=>({tag:f.tag,value:f.value,end:f.end,unit:f.unit})),bridgeAuthority:capital.bridgeAuthority});
    await new Promise(resolve=>setTimeout(resolve,200));
  }
}
main().catch(e=>{console.error("SEC_ANNUAL_LIVE_FAILED",e instanceof Error&&/^SEC_[A-Z0-9_]+$/.test(e.message)?e.message:"VALIDATION_FAILED");process.exitCode=1;});
