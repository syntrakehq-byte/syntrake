import test from "node:test";
import assert from "node:assert/strict";
import {collectInvestingNewsV1,collectCanonicalAssetNewsV1} from "../portfolio/pagedNewsEvidence";
import type {GlobalNewsApiV1,GlobalNewsPublicationV1,GlobalNewsEnvelopeV1} from "../../news-core/globalNewsApi";
import type {NewsServiceAuthV1} from "../../news-core/n5Api";
import {prepareReviewedPreviewRegistry} from "../../market-data-core/reviewedPreviewRegistry";
import {readFileSync} from "node:fs";
import {projectObservationNewsCoverage} from "../portfolio/observationNewsCoverage";
const asOf="2026-12-06T10:12:31.000Z";
const auth:NewsServiceAuthV1={serviceId:"news_reader",credential:"fixture"};
function page<T>(data:T[],nextCursor:string|null=null,extra:Partial<GlobalNewsEnvelopeV1<T>["news"]>={}):GlobalNewsEnvelopeV1<T>{
 return {contractVersion:"news-global-v1",coverage:"FULL",news:{schemaVersion:"1.0",requestId:"fixture",status:"AVAILABLE",asOf,servedAt:asOf,data,sourceRefs:[],qualityFlags:[],nextCursor,...extra}};
}
const pub=(n:number):GlobalNewsPublicationV1=>({publicationId:"p"+n,publicationRevisionId:"r"+n,revisionNo:1,title:"untrusted text",publishedAt:asOf,form:"10-K",sourceDocumentRef:"https://example.com",contentExcerpt:null,rightsMode:"METADATA_ONLY",qualityFlags:[],ingestedAt:asOf,asKnownAt:asOf,supersedesRevisionId:null});
const fact=(n:number,confirmationStatus="PRIMARY_CONFIRMED",lifecycleStatus="ACTIVE")=>({factEventId:"f"+n,factRevisionId:"fr"+n,category:"FILING",claimType:"EVENT_OCCURRENCE",confirmationStatus,lifecycleStatus,asKnownAt:asOf,committedAt:asOf,statement:"not persisted"});
type Api=Pick<GlobalNewsApiV1,"search"|"events"|"evidence">;
test("independent cursors drain two streams and receipt retains refs only",async()=>{
 const api:Api={async search(_a,i){assert.equal(i?.asOf,asOf);return i?.cursor?page([pub(2)]):page([pub(1)],"p2");},
 async events(_a,i){assert.equal(i?.asOf,asOf);return i?.cursor?page([fact(2)]):page([fact(1)],"f2");},async evidence(){return page([]);}};
 const r=await collectInvestingNewsV1(api,auth,asOf);
 assert.equal(r.status,"AVAILABLE");assert.equal(r.paginationComplete,true);assert.deepEqual(r.pageCounts,{publications:2,events:2});
 const v=projectObservationNewsCoverage(r,asOf);assert.equal(v.status,"AVAILABLE");assert.deepEqual(v.publicationRevisionIds,["r1","r2"]);assert.equal(v.facts?.length,2);assert.equal("statement" in v.facts![0],false);
});
test("duplicate revisions, future data, repeated cursor and budget never become complete",async()=>{
 for(const mode of ["duplicate","future","cycle","budget"]){
 let n=0;
 const api:Api={async search(){n++;return page([mode==="duplicate"?pub(1):mode==="future"&&n===2?{...pub(n),asKnownAt:"2026-12-07T00:00:00.000Z"}:pub(n)],mode==="cycle"?"repeat":"next"+n);},async events(){return page([fact(1)]);},async evidence(){return page([]);}};
 const r=await collectInvestingNewsV1(api,auth,asOf);assert.equal(r.status,"PARTIAL");assert.equal(r.paginationComplete,false);assert.ok(n<=5);assert.equal(r.events.news.data.length,1);
 }
});
test("canonical asset uses exact persisted publication filters and matches facts only through evidence",async()=>{
 const raw=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
 const p=prepareReviewedPreviewRegistry(raw,asOf,asOf)[0];let calls=0;
 const api:Api={async search(_a,i){calls++;assert.equal(i?.filters?.entityIds?.length,3);return page([pub(1)]);},
 async events(_a,i){assert.equal(i?.targets,undefined);return page([fact(1),fact(2,"REPORTED"),fact(3,"PRIMARY_CONFIRMED","RETRACTED"),fact(4)]);},
 async evidence(_a,i){const n=Number(i.eventId.slice(1));return page([{factRevisionId:"fr"+n,evidenceId:"e"+n,publicationRevisionId:n===4?"other":"r1",asKnownAt:asOf}]);}};
 const r=await collectCanonicalAssetNewsV1(api,auth,{...p,asOf});
 assert.equal(r.status,"AVAILABLE");if(!("linkedFacts" in r))throw Error("expected linked facts");
 assert.deepEqual(r.linkedFacts.map(x=>x.classification),["CONFIRMED","REPORTED_OR_DISPUTED","INACTIVE"]);assert.equal(r.materiality,null);assert.equal(r.globalCoverageProven,false);
 const bad=await collectCanonicalAssetNewsV1(api,auth,{...p,registry:[],asOf});assert.equal(bad.status,"UNAVAILABLE");assert.equal(calls,1);
});
