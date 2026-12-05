import assert from "node:assert/strict";
import {BLS_MACRO_POLICY,TREASURY_MACRO_POLICY,readUsMacroEvidence} from "../market-data-core/usMacroEvidence";
import {describeUsMacro} from "../investing-core/intelligence/usMacroIntelligence";
async function main(){
 const approvedRightsPolicyIds=[BLS_MACRO_POLICY,TREASURY_MACRO_POLICY];
 const result=await readUsMacroEvidence({approvedRightsPolicyIds});
 const analysis=describeUsMacro(result.evidence,result.observedAt,approvedRightsPolicyIds);
 console.log("US_MACRO_LIVE_RECEIPT",JSON.stringify({sources:result.sources,observations:result.evidence.length,analysis}));
 assert.ok(result.sources.every(s=>s.status==="AVAILABLE"),"Both official providers must deliver real data");
 assert.ok(analysis.latestComparableInflationYoY,"An actual comparable CPI pair is required");
 if(!analysis.inflationYoY){assert.ok(analysis.latestCpiPeriod);assert.ok(analysis.latestComparableInflationYoY.period<analysis.latestCpiPeriod!);}assert.ok(analysis.unemployment);assert.ok(analysis.treasury10Year);assert.ok(analysis.yieldCurve10YMinus2Y);
 assert.equal(analysis.waccBps,null);
}
main().catch(e=>{console.error("US_MACRO_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
