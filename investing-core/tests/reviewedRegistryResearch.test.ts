import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {prepareReviewedPreviewRegistry} from "../../market-data-core/reviewedPreviewRegistry";
import {resolveSecIssuerForListing} from "../../market-data-core/secIssuerIdentity";
import {researchReviewedPreviewRegistry} from "../intelligence/reviewedRegistryResearch";
const data=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
const at=data.observedAt;
test("real Preview registry readback maps both SQL listing-only FIGIs through their instrument foreign keys",()=>{
 const rows=prepareReviewedPreviewRegistry(data,at,at);assert.equal(rows.length,2);
 for(const p of rows){
   const r=resolveSecIssuerForListing({...p,approvedRightsPolicyIds:p.approvedRegistryPolicyIds,asOf:at});
   assert.equal(r.status,"AVAILABLE");if(r.status==="AVAILABLE"){assert.equal(r.evidenceIds.length,3);assert.equal(r.identity.listing.ticker,p.candidate.listing?.ticker);}
 }
});
test("no pre-review quote backdating, expired alias, missing scopes or unapproved rights",()=>{
 assert.throws(()=>prepareReviewedPreviewRegistry(data,"2026-12-04T20:00:00.000Z",at));
 assert.throws(()=>prepareReviewedPreviewRegistry(data,"2026-12-13T00:00:00.000Z","2026-12-13T00:00:00.000Z"));
 for(const bad of [{...data,identifiers:data.identifiers.slice(1)},{...data,reviews:[data.reviews[0],data.reviews[0]]},{...data,policies:data.policies.map((p:Record<string,unknown>)=>({...p,storage:false}))}]){
   assert.throws(()=>prepareReviewedPreviewRegistry(bad,at,at));
 }
});
test("unavailable SEC evidence cannot become valuation",async()=>{
 const rows=await researchReviewedPreviewRegistry(data,{userAgent:"SYNTRAKE Registry Research security@syntrake.com",clock:()=>new Date(at),transport:async()=>new Response("",{status:503})});
 assert.equal(rows.length,2);assert.ok(rows.every(r=>r.status==="UNAVAILABLE"&&r.authority==="NONE"));
});
