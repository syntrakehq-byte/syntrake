import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {prepareReviewedPreviewRegistry} from "../market-data-core/reviewedPreviewRegistry";
import {researchReviewedPreviewRegistry} from "../investing-core/intelligence/reviewedRegistryResearch";
async function main(){
 const data=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
 assert.equal(prepareReviewedPreviewRegistry(data,data.observedAt,data.observedAt).length,2);
 const age=Date.now()-Date.parse(data.observedAt);
 if(age<0||age>86400000){console.log("PREVIEW_REGISTRY_HISTORICAL_ONLY");return;}
 const rows=await researchReviewedPreviewRegistry(data,{userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
 assert.equal(rows.length,2);
 for(const r of rows){
  assert.equal(r.status,"RESEARCH_ONLY");
  if(r.status!=="RESEARCH_ONLY")throw Error("PREVIEW_REGISTRY_RESEARCH_UNAVAILABLE");
  assert.ok(r.fundamental.metrics.freeCashFlow.value!==null);assert.ok(r.capital);assert.equal(r.valuation,null);
  console.log("PREVIEW_REGISTRY_SEC_LIVE_PASS",{ticker:r.ticker,issuerId:r.issuerId,instrumentId:r.instrumentId,listingId:r.listingId,accession:r.accession,identityEvidenceIds:r.identityEvidenceIds,valuation:r.valuation,blockers:r.valuationBlockers});
 }
}
main().catch(e=>{console.error("PREVIEW_REGISTRY_SEC_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
