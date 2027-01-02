import {refreshReviewedFilings} from "../secRefresh";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {prepareReviewedPreviewRegistry} from "../../market-data-core/reviewedPreviewRegistry";
import {fetchSecFilings} from "../secAdapter";
import {resolveSecFilingIssuer} from "../secIssuerLink";
const raw=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
const registry=prepareReviewedPreviewRegistry(raw,raw.observedAt,raw.observedAt).flatMap(x=>x.registry);
const approvedRegistryPolicyIds=["sec-public-issuer-catalog-v1","openfigi-public-symbology-v1"];
test("SEC-origin linkage is issuer-only and independent of expiring quote alias",async()=>{
 const asOf="2026-12-14T10:00:00.000Z";
 // Fixed past cutoff relative to the runtime is required; use Dec 12 while CI
 // runs before Dec 14. Separately expire aliases in the test registry.
 const now="2026-12-12T09:00:00.000Z";
 const batch=await fetchSecFilings({cik:"0000320193",userAgent:"fixture",now:new Date(now),fetchImpl:async()=>Response.json({cik:"0000320193",filings:{recent:{form:["10-K"],accessionNumber:["0000320193-26-000026"],filingDate:["2026-10-30"],primaryDocument:["aapl-20260926.htm"],primaryDocDescription:["Annual Report"]}}})});
 const publication=batch.publications[0],observation=batch.observations[0];
 const revision={publicationId:publication.publicationId,publicationRevisionId:publication.publicationId+":revision:1",revisionNo:1,title:publication.title,publishedAt:null,form:"10-K",contentFingerprint:null,sourceDocumentRef:publication.originalUrl,qualityFlags:[],supersedesRevisionId:null,ingestedAt:now,asKnownAt:now};
 const input={publication,observation,revision,registry:registry.map(x=>({...x,aliases:[]})),approvedRegistryPolicyIds,asOf:now};
 const r=resolveSecFilingIssuer(input);assert.equal(r.status,"EXACT_ISSUER");if(r.status!=="EXACT_ISSUER")return;
 assert.equal(r.resolution.candidates[0].targetScope,"ISSUER");assert.equal(r.resolution.candidates[0].listingId,null);
 const doc={...revision,revisionNo:2,publicationRevisionId:publication.publicationId+":revision:2",
   supersedesRevisionId:revision.publicationRevisionId,contentFingerprint:"a".repeat(64)};
 assert.equal(resolveSecFilingIssuer({...input,revision:doc}).status,"UNAVAILABLE");
 assert.equal(resolveSecFilingIssuer({...input,revisionNo:2,revision:{...doc,supersedesRevisionId:null}}).status,"UNAVAILABLE");
 const writes:string[]=[];
 const recovery=await refreshReviewedFilings({registry,policies:approvedRegistryPolicyIds,
   signal:new AbortController().signal,poll:async()=>{throw Error("SEC_OFFLINE");},
   pending:async cik=>cik==="0000320193"?[{publication,observation,revisionNo:2}]:[],
   writer:{async readPublicationRevisionById(id){return id===doc.publicationRevisionId?doc:null;},
     async ingestEntityResolution(id,result){
       assert.equal(result.selectedCandidateRef,r.resolution.selectedCandidateRef);
       writes.push(id);return {inserted:true,entityLinkRevisionId:"test"};}}});
 assert.equal(recovery.partial,true);assert.equal(recovery.linked,1);
 assert.deepEqual(writes,[doc.publicationRevisionId]);
 for(const bad of [{...input,registry:[]},{...input,approvedRegistryPolicyIds:[]},{...input,publication:{...publication,originalUrl:publication.originalUrl.replace("320193","789019")}},{...input,observation:{...observation,providerObservationKey:"0000789019:0000320193-26-000026"}},{...input,revision:{...revision,asKnownAt:asOf}}])assert.equal(resolveSecFilingIssuer(bad).status,"UNAVAILABLE");
});

