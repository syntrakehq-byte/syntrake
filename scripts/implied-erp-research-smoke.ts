import assert from "node:assert/strict";
import {readPublishedImpliedErp,IMPLIED_ERP_RESEARCH_POLICY} from "../market-data-core/publishedImpliedErp";
import {assessCostOfCapitalEvidence} from "../investing-core/intelligence/costOfCapitalEvidence";
async function main(){
 const rights=[IMPLIED_ERP_RESEARCH_POLICY];
 const e=await readPublishedImpliedErp({approvedRightsPolicyIds:rights});
 assert.ok(e,"DATED_IMPLIED_ERP_SOURCE_UNAVAILABLE");
 const r=assessCostOfCapitalEvidence(e,new Date().toISOString(),rights);
 assert.equal(r.status,"PARTIAL");assert.equal(r.waccBps,null);
 console.log("IMPLIED_ERP_RESEARCH_LIVE_PASS",JSON.stringify({estimateDate:e.estimateDate,method:e.method,revisionId:e.revisionId,sourceUri:e.sourceUri,authority:r.authority,waccBps:r.waccBps}));
}
main().catch(e=>{console.error("IMPLIED_ERP_RESEARCH_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
