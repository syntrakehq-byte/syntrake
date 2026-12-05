import assert from "node:assert/strict";
import {readIntegratedPublicResearch} from "../investing-core/server/integratedResearchPreview";
async function main(){
 const r=await readIntegratedPublicResearch();
 assert.equal(r.scope,"FIXED_PUBLIC_SAMPLE_NOT_PORTFOLIO_HOLDINGS");
 assert.equal(r.issuers?.length,2);assert.ok(r.issuers?.every(x=>x.operatingMargin!==null&&x.revenueGrowth!==null&&x.revisions.length>0));
 assert.ok(r.issuers?.every(x=>x.thesis?.status==="RESEARCH_THESIS"&&x.thesis.decision==="ABSTAIN"&&x.thesis.observations.length===4));
 assert.equal(r.researchQueue?.status,"RESEARCH_QUEUE");
 assert.equal(r.researchQueue.queue.length,2);
 assert.ok(r.researchQueue.queue.every(x=>x.decision==="ABSTAIN"));
 console.log("ISSUER_RESEARCH_QUEUE_LIVE",JSON.stringify(r.researchQueue));
 console.log("ISSUER_RESEARCH_THESIS_LIVE",JSON.stringify(r.issuers?.map(x=>({ticker:x.ticker,thesis:x.thesis}))));
 assert.ok(r.macro.euroArea?.inflationYoY);assert.ok(r.macro.us?.treasury10Year);
 assert.equal(r.meta?.status,"ABSTAIN");assert.equal(r.meta?.methods.length,7);
 console.log("INTEGRATED_PUBLIC_RESEARCH_LIVE_PASS",JSON.stringify({completedAt:r.completedAt,issuers:r.issuers?.map(i=>({ticker:i.ticker,periodEnd:i.periodEnd,observedAt:i.observedAt,sourceUri:i.sourceUri})),sourceStatus:r.sourceStatus,meta:r.meta?.status}));
}
main().catch(()=>{console.error("INTEGRATED_PUBLIC_RESEARCH_LIVE_FAILED");process.exitCode=1;});
