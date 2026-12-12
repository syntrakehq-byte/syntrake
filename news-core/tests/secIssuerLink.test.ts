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
 for(const bad of [{...input,registry:[]},{...input,approvedRegistryPolicyIds:[]},{...input,publication:{...publication,originalUrl:publication.originalUrl.replace("320193","789019")}},{...input,observation:{...observation,providerObservationKey:"0000789019:0000320193-26-000026"}},{...input,revision:{...revision,asKnownAt:asOf}}])assert.equal(resolveSecFilingIssuer(bad).status,"UNAVAILABLE");
});
