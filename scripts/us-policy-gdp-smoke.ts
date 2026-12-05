import assert from "node:assert/strict";
import {readUsPolicyGdp,NYFED_POLICY,BEA_POLICY} from "../market-data-core/usPolicyGdp";
import {describeUsPolicyGdp} from "../investing-core/intelligence/usPolicyGdpIntelligence";
async function main(){const rights=[NYFED_POLICY,BEA_POLICY];const key=process.env.BEA_API_KEY;
 const result=await readUsPolicyGdp({approvedRightsPolicyIds:rights,beaApiKey:key});const a=describeUsPolicyGdp(result.evidence,result.observedAt,rights);
 console.log("US_POLICY_GDP_LIVE_RECEIPT",JSON.stringify({sources:result.sources,observations:result.evidence.length,analysis:a}));
 assert.ok(a.policyRate,"real NY Fed data required");
 if(key){assert.ok(a.realGdpGrowthAnnualized,"configured BEA key must deliver real GDP");}
 else{assert.equal(a.realGdpGrowthAnnualized,null);assert.equal(result.sources.find(s=>s.provider==="US_BEA")?.reason,"BEA_KEY_NOT_CONFIGURED");console.log("BEA_LIVE_NOT_VALIDATED_KEY_MISSING");}
}
main().catch(e=>{console.error("US_POLICY_GDP_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
