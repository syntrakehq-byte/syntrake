import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {prepareReviewedPreviewRegistry} from "../../market-data-core/reviewedPreviewRegistry";
import {resolveDeclaredPosition,resolveDeclaredPositions} from "../portfolio/resolveDeclaredPosition";
const asOf="2026-12-06T10:12:31.000Z";
const raw=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
const routes=prepareReviewedPreviewRegistry(raw,asOf,asOf);
const p=routes.find(x=>x.candidate.listing?.ticker==="AAPL")!;
const declared={isin:"US0378331005",mic:"XNGS",quoteCurrency:"USD" as const};
test("actual pilot registry contains no verified ISIN and cannot resolve imported position",()=>{
 const r=resolveDeclaredPosition(declared,routes,asOf);
 assert.equal(r.status,"UNAVAILABLE");if(r.status==="UNAVAILABLE")assert.equal(r.reason,"ISIN_EVIDENCE_REQUIRED");
});
function fixture(){
 const i=p.registry[0],original=i.identifiers.find(x=>x.scope==="INSTRUMENT")!;
 // Test-only verified ISIN. No registry mutation or license claim.
 return {...p,registry:[{...i,identifiers:[...i.identifiers,{...original,type:"ISIN" as const,value:declared.isin,evidenceId:"fixture-isin"}]}]};
}
test("exact verified instrument ISIN and listing resolve without verifying ownership",()=>{
 const route=fixture(),r=resolveDeclaredPosition({...declared,quantityAtoms:20n},[route],asOf);
 assert.equal(r.status,"IDENTITY_RESOLVED");if(r.status!=="IDENTITY_RESOLVED")return;
 assert.equal(r.listingId,p.registry[0].listingRef);assert.equal(r.holdingVerification,"UNVERIFIED");assert.ok(r.identityEvidenceIds.includes("fixture-isin"));assert.equal("quantityAtoms" in r,false);
 const rows=resolveDeclaredPositions([declared,{...declared,mic:"XNYS"}],[route],asOf);
 assert.deepEqual(rows.map(x=>x.resolution.status),["IDENTITY_RESOLVED","UNAVAILABLE"]);
});
test("rejects MIC/currency substitutions, duplicate routes, invalid or expired or unlicensed ISIN evidence",()=>{
 const r=fixture();
 for(const input of [{...declared,mic:"XNAS"},{...declared,quoteCurrency:"EUR"},{...declared,isin:"US0378331006"}])assert.equal(resolveDeclaredPosition(input,[r],asOf).status,"UNAVAILABLE");
 assert.equal(resolveDeclaredPosition(declared,[r,r],asOf).status,"UNAVAILABLE");
 assert.equal(resolveDeclaredPosition(declared,[r],"2026-12-13T00:00:00.000Z").status,"UNAVAILABLE");
 const mutate=(patch:object)=>({...r,registry:r.registry.map(i=>({...i,identifiers:i.identifiers.map(e=>e.evidenceId==="fixture-isin"?{...e,...patch}:e)}))});
 for(const patch of [{verified:false},{observedAt:"2026-12-07T00:00:00.000Z"},{rightsPolicyId:"unapproved"}])assert.equal(resolveDeclaredPosition(declared,[mutate(patch)],asOf).status,"UNAVAILABLE");
});

import {positionRegistry} from "../portfolio/positionRegistry";
import {estimateDeclaration,collectCloses} from "../portfolio/declaredPortfolioEstimate";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const security=p.registry[0];
const evidence={evidenceId:id(1),value:declared.isin,instrumentRef:security.instrumentRef,sourceId:id(2),
 snapshotId:id(3),policyId:id(4),validFrom:null,validTo:null,observedAt:asOf};
const data={raw,isins:[evidence],policies:[{id:id(4),key:"test-only"}]};
const approved=positionRegistry(data,asOf,id(2),"test-only");
const line={...declared,quantityAtoms:1500000000000n,reportedCostBasis:null,verification:"UNVERIFIED" as const};
const snapshot={positions:[line],cashBalances:[{currency:"EUR" as const,minor:100n,verification:"UNVERIFIED" as const}],
 baseCurrency:"EUR" as const,reportedCoverage:{positions:"ASSERTED_COMPLETE" as const,cash:"ASSERTED_COMPLETE" as const}};
const close={issuerId:security.issuerRef,listingId:security.listingRef,instrumentId:security.instrumentRef,
 symbol:"AAPL",price:"10.01",priceType:"DAILY_CLOSE",marketDate:"2026-12-04",observedAt:asOf,currency:"USD",mic:"XNGS",
 identityEvidenceIds:[security.identifiers.find(x=>x.scope==="LISTING")!.evidenceId]};
const rate={status:"AVAILABLE",symbol:"USD/EUR",name:"USD/EUR",currency:"EUR",mic:null,kind:"FX",price:"0.90",marketDate:close.marketDate,
 observedAt:asOf,provider:"TWELVE_DATA",interval:"1day",priceType:"DAILY_CLOSE",source:"PROVIDER",providerCalls:1} as const;
test("unapproved ISINs cannot trigger a provider call or a partial total",async()=>{
 let calls=0;
 const base=positionRegistry(data,asOf);
 const quotes=await collectCloses(snapshot,base,asOf,async()=>{calls++;return close;});
 assert.equal(calls,0);
 assert.equal(estimateDeclaration(snapshot,asOf,base,quotes,()=>rate).totalMinor,null);
 for(const patch of [{sourceId:id(5)},{policyId:id(6)},{observedAt:"2026-12-07T00:00:00.000Z"},{validTo:"2026-12-06"}]){
  assert.throws(()=>positionRegistry({...data,isins:[{...evidence,...patch}]},asOf,id(2),"test-only"));
 }
 assert.throws(()=>positionRegistry({...data,isins:[evidence,evidence]},asOf,id(2),"test-only"));
});
test("fractional units and FX round once, with no private fields crossing into quotes",async()=>{
 const seen:string[]=[];
 const quotes=await collectCloses(snapshot,approved,asOf,async route=>{seen.push(JSON.stringify(route));return close;});
 assert.equal(seen.length,1);
 assert.doesNotMatch(seen[0],/quantityAtoms|cashBalances|reportedCostBasis/);
 const result=estimateDeclaration(snapshot,asOf,approved,quotes,()=>rate);
 assert.equal(result.lines[0].minor,"1351");
 assert.equal(result.totalMinor,"1451");
 assert.equal(estimateDeclaration({...snapshot,reportedCoverage:{cash:"PARTIAL",positions:"ASSERTED_COMPLETE"}},asOf,approved,quotes,()=>rate).totalMinor,null);
 assert.equal(estimateDeclaration(snapshot,asOf,approved,quotes,()=>({...rate,marketDate:"2026-12-03"})).totalMinor,null);
 for(const patch of [{listingId:id(7)},{instrumentId:id(8)},{observedAt:"2026-12-06T10:12:31.001Z"},{marketDate:"2026-11-25"},{price:"0"},{price:"1e9"}]){
  assert.equal(estimateDeclaration(snapshot,asOf,approved,new Map([[close.listingId,{...close,...patch}]]),()=>rate).totalMinor,null);
 }
});

test("valuation preserves ambiguity, rejects substituted evidence and reports cash separately",async()=>{
 const quotes=new Map([[close.listingId,close]]);
 const duplicate=estimateDeclaration(snapshot,asOf,[...approved,...approved],quotes,()=>rate);
 assert.equal(duplicate.lines[0].reason,"AMBIGUOUS_LISTING");
 assert.equal(duplicate.totalMinor,null);
 const wrong=new Map([[close.listingId,{...close,identityEvidenceIds:[evidence.evidenceId]}]]);
 assert.equal(estimateDeclaration(snapshot,asOf,approved,wrong,()=>rate).totalMinor,null);
 const cash={...snapshot,positions:[]};
 assert.equal(estimateDeclaration(cash,asOf,[],new Map(),()=>null).totalMinor,"100");
 const more={...snapshot,cashBalances:[...snapshot.cashBalances,{currency:"GBP" as const,minor:500n,verification:"UNVERIFIED" as const}]};
 const mixed=estimateDeclaration(more,asOf,approved,quotes,c=>c==="GBP"?{...rate,symbol:"GBP/EUR",marketDate:"2026-12-03"}:rate);
 assert.equal(mixed.lines[0].minor,"1351");
 assert.equal(mixed.reason,"DATES");
 assert.equal(mixed.totalMinor,null);
});
