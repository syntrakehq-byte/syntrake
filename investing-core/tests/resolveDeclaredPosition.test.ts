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
