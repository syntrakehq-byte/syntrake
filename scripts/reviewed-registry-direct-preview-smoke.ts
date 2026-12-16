import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory} from "../market-data-core/nasdaqResearchUniverse";
import {readOtherListedDirectory} from "../market-data-core/filteredCommonStockDiscovery";
import {OPENFIGI_POLICY} from "../market-data-core/openFigiEvidence";
import {SEC_ANNUAL_POLICY} from "../market-data-core/secAnnualStatements";
import {researchCandidateMarketPage} from "../investing-core/intelligence/candidateMarketReview";
import {prepareReviewedPreviewRegistry} from "../market-data-core/reviewedPreviewRegistry";
import assert from "node:assert/strict";
import {makeReviewedRegistryPool,isReviewedRegistryReaderReady,readReviewedPreviewRegistry} from "../market-data-core/readReviewedPreviewRegistry";
import {researchReviewedPreviewRegistry} from "../investing-core/intelligence/reviewedRegistryResearch";
async function main(){
 const env=process.env;
 if(!isReviewedRegistryReaderReady(env))return;
 const pool=makeReviewedRegistryPool(env);
 try{
  const raw=await readReviewedPreviewRegistry(pool,env);
  const rows=await researchReviewedPreviewRegistry(raw,{...(env.SYNTRAKE_MARKET_APPROVED_SHA===env.VERCEL_GIT_COMMIT_SHA?{market:{env,checkoutSha:env.VERCEL_GIT_COMMIT_SHA!}}:{}),userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
  const now=new Date().toISOString();
  const registry=prepareReviewedPreviewRegistry(raw,now,now);
  assert.ok(rows.length>0);
  assert.equal(rows.length,registry.length);
  for(const r of rows){
   assert.equal(r.status,"RESEARCH_ONLY");
   if(r.status!=="RESEARCH_ONLY")throw Error("PREVIEW_REGISTRY_RESEARCH_UNAVAILABLE");
   assert.ok(r.fundamental.metrics.freeCashFlow.value!==null);assert.ok(r.capital);
   assert.equal(r.valuation,null);
   assert.equal(r.opportunityReview.decision,"ABSTAIN");
   const q=r.marketReview;
   console.log("MARKET_RESEARCH_RECEIPT",JSON.stringify({ticker:r.ticker,status:q.status,
     ...(q.status==="OBSERVED"?{marketDate:q.marketDate,flags:q.flags,blocker:q.blocker}:{reason:q.reason}),
     valuationReady:q.valuationReady,decision:r.opportunityReview.decision}));
   assert.equal(r.reviewedValuation.status,"UNAVAILABLE");
   console.log("REGISTRY_LIVE_VALUATION_BOUNDARY",JSON.stringify({ticker:r.ticker,conditional:r.conditionalDcf?.status??"UNAVAILABLE",reviewed:r.reviewedValuation}));
   console.log("REGISTRY_DIRECT_SEC_PASS",JSON.stringify({ticker:r.ticker,issuerId:r.issuerId,instrumentId:r.instrumentId,listingId:r.listingId,accession:r.accession,capitalReview:r.capitalReview,authority:r.authority}));
  }
  if(env.SYNTRAKE_MARKET_APPROVED_SHA===env.VERCEL_GIT_COMMIT_SHA){
   const excluded=new Set(registry.flatMap(p=>p.registry.flatMap(i=>i.identifiers.filter(e=>e.type==="CIK").map(e=>e.value))));
   const userAgent="SYNTRAKE Registry Research security@syntrake.com";
   const [sec,nd,ny]=await Promise.all([readSecIssuerCatalog({userAgent}),readNasdaqDirectory(),readOtherListedDirectory()]);
   const page=await researchCandidateMarketPage(sec,nd,ny,{userAgent,asOf:new Date().toISOString(),
     approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY]},{env,checkoutSha:env.VERCEL_GIT_COMMIT_SHA!},excluded);
   console.log("NEW_ISSUER_OBSERVATIONS",JSON.stringify(page.observations));
   for(const row of page.observations){
     assert.ok(!excluded.has(row.cik));assert.equal(row.valuation,null);
     assert.equal(row.observation.valuationReady,false);assert.equal(row.observation.canonicalIdentity,null);
   }
  }
  console.log("REGISTRY_DIRECT_READ_PASS",{count:rows.length,sha:env.VERCEL_GIT_COMMIT_SHA});
 }finally{await pool.end();}
}
main().catch(e=>{console.error("REGISTRY_DIRECT_READ_FAILED",e instanceof Error&&/^[A-Z_]{1,80}$/.test(e.message)?e.message:"UNCLASSIFIED");process.exitCode=1;});
