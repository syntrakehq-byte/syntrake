import assert from "node:assert/strict";
import {readEuroAreaMacro,ECB_POLICY,EUROSTAT_POLICY} from "../market-data-core/euroAreaMacro";
import {describeEuroAreaMacro} from "../investing-core/intelligence/euroAreaMacroIntelligence";
async function main(){const rights=[ECB_POLICY,EUROSTAT_POLICY];const r=await readEuroAreaMacro({approvedRightsPolicyIds:rights});const a=describeEuroAreaMacro(r.evidence,r.observedAt,rights);
 console.log("EURO_MACRO_LIVE_RECEIPT",JSON.stringify({sources:r.sources,observations:r.evidence.length,analysis:a}));
 assert.ok(r.sources.every(s=>s.status==="AVAILABLE"));assert.ok(a.inflationYoY);assert.ok(a.realGdpGrowthQoQ);assert.ok(a.ecbDepositRate);}
main().catch(e=>{console.error("EURO_MACRO_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
