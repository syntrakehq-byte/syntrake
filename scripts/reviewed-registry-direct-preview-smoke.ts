import assert from "node:assert/strict";
import {makeReviewedRegistryPool,isReviewedRegistryReaderReady,readReviewedPreviewRegistry} from "../market-data-core/readReviewedPreviewRegistry";
import {researchReviewedPreviewRegistry} from "../investing-core/intelligence/reviewedRegistryResearch";
async function main(){
 const env=process.env;
 if(!isReviewedRegistryReaderReady(env))return;
 const pool=makeReviewedRegistryPool(env);
 try{
  const raw=await readReviewedPreviewRegistry(pool,env);
  const rows=await researchReviewedPreviewRegistry(raw,{userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
  assert.equal(rows.length,2);
  for(const r of rows){
   assert.equal(r.status,"RESEARCH_ONLY");
   if(r.status!=="RESEARCH_ONLY")throw Error("PREVIEW_REGISTRY_RESEARCH_UNAVAILABLE");
   assert.ok(r.fundamental.metrics.freeCashFlow.value!==null);assert.ok(r.capital);
   assert.equal(r.valuation,null);
   assert.equal(r.reviewedValuation.status,"UNAVAILABLE");
   console.log("REGISTRY_LIVE_VALUATION_BOUNDARY",JSON.stringify({ticker:r.ticker,conditional:r.conditionalDcf.status,reviewed:r.reviewedValuation}));
   console.log("REGISTRY_DIRECT_SEC_PASS",JSON.stringify({ticker:r.ticker,issuerId:r.issuerId,instrumentId:r.instrumentId,listingId:r.listingId,accession:r.accession,capitalReview:r.capitalReview,authority:r.authority}));
  }
  console.log("REGISTRY_DIRECT_READ_PASS",{count:rows.length,sha:env.VERCEL_GIT_COMMIT_SHA});
 }finally{await pool.end();}
}
main().catch(e=>{console.error("REGISTRY_DIRECT_READ_FAILED",e instanceof Error&&/^[A-Z_]{1,80}$/.test(e.message)?e.message:"UNCLASSIFIED");process.exitCode=1;});
