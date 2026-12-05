import assert from "node:assert/strict";
import {readSpfLongHorizon,SPF_POLICY} from "../market-data-core/spfLongHorizon";
import {readUsMacroEvidence,TREASURY_MACRO_POLICY,BLS_MACRO_POLICY} from "../market-data-core/usMacroEvidence";
import {describeLongHorizonValuationContext} from "../investing-core/intelligence/longHorizonValuationContext";
async function main(){
 const rights=[SPF_POLICY,TREASURY_MACRO_POLICY,BLS_MACRO_POLICY];
 const [survey,macro]=await Promise.all([readSpfLongHorizon({approvedRightsPolicyIds:rights}),readUsMacroEvidence({approvedRightsPolicyIds:rights})]);
 assert.ok(survey,"SPF Q1 official release unavailable");
 const r=describeLongHorizonValuationContext(survey,macro.evidence,new Date().toISOString(),rights);
 assert.equal(r.status,"PARTIAL");if(r.status!=="PARTIAL")throw Error("SPF_CONTEXT_UNAVAILABLE");
 assert.ok(r.currentTreasuryParYield);assert.equal(r.waccBps,null);assert.equal(r.equityRiskPremiumBps,null);
 console.log("LONG_HORIZON_VALUATION_CONTEXT_LIVE",JSON.stringify(r));
}
main().catch(e=>{console.error("LONG_HORIZON_VALUATION_CONTEXT_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
