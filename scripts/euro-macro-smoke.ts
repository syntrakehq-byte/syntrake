import assert from "node:assert/strict";
import {readEuroAreaMacro,ECB_POLICY,EUROSTAT_POLICY} from "../market-data-core/euroAreaMacro";
import {describeEuroAreaMacro} from "../investing-core/intelligence/euroAreaMacroIntelligence";
import {assessMacroConditions} from "../investing-core/intelligence/macroConditionSignals";
async function main(){const rights=[ECB_POLICY,EUROSTAT_POLICY];const r=await readEuroAreaMacro({approvedRightsPolicyIds:rights});const a=describeEuroAreaMacro(r.evidence,r.observedAt,rights);
 console.log("EURO_MACRO_LIVE_RECEIPT",JSON.stringify({sources:r.sources,observations:r.evidence.length,analysis:a}));
 assert.ok(r.sources.every(s=>s.status==="AVAILABLE"));assert.ok(a.inflationYoY);assert.ok(a.realGdpGrowthQoQ);assert.ok(a.ecbDepositRate);
 const conditions=assessMacroConditions({usMacro:[],usPolicyGdp:[],euroArea:r.evidence,asOf:r.observedAt,approvedRightsPolicyIds:rights,policy:{id:"research-reference-example-v1",inflationReferenceBps:200}});
 console.log("EURO_MACRO_CONDITIONS_LIVE",JSON.stringify(conditions));
 assert.ok(conditions.euroArea.growthDirection);assert.ok(conditions.euroArea.inflationPressure);
 assert.equal(conditions.euroArea.regimeProbability,null);assert.equal(conditions.us.status,"UNAVAILABLE");
}
main().catch(e=>{console.error("EURO_MACRO_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
