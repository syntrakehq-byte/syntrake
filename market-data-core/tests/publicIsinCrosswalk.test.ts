import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {prepareReviewedPreviewRegistry} from "../reviewedPreviewRegistry";
import {comparePublicIsinToRegistry} from "../publicIsinCrosswalk";
const raw=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
const registryAsOf=raw.observedAt as string,asOf="2026-12-12T09:00:00.000Z";
const route=prepareReviewedPreviewRegistry(raw,registryAsOf,registryAsOf).find(r=>r.candidate.listing?.ticker==="AAPL")!;
const nport={sourceUri:"https://www.sec.gov/Archives/edgar/data/919160/000139834426020820/primary_doc.xml",hash:"a".repeat(64),observedAt:"2026-12-12T08:59:30.000Z",reportDate:"2026-09-30",rows:[{ticker:"AAPL",isin:"US0378331005",name:"APPLE INC",currency:"USD"},{ticker:"MSFT",isin:"US5949181045",name:"MICROSOFT CORP",currency:"USD"}]};
const crosswalk={status:"CORROBORATED_FOR_REVIEW",authority:"NONE",ticker:"AAPL",cik:"0000320193",isin:"US0378331005",listingFigi:"BBG000B9Y5X2",shareClassFigi:"BBG001S5N8V8",compositeFigi:"BBG000B9XRY4",requestedMic:"XNGS",currencyFilter:"USD",secHash:"b".repeat(64),responseHashes:["c".repeat(64),"c".repeat(64)],observedAt:asOf};
const input={nport,crosswalk,route,registryAsOf,asOf};
test("public crosswalk corroborates both stored FIGI scopes without licensing or canonical ISIN promotion",()=>{
 const r=comparePublicIsinToRegistry(input);assert.equal(r.status,"CORROBORATED_FOR_REVIEW");
 if(r.status!=="CORROBORATED_FOR_REVIEW")return;
 assert.equal(r.scope,"HISTORICAL_REGISTRY_COMPARISON");assert.equal(r.canonicalIsinVerified,false);assert.equal(r.valuationReady,false);assert.equal("isin" in r,false);
});
test("rejects conflicting CIK, FIGI, ISIN, scope, rights and chronology",()=>{
 for(const patch of [{cik:"0000789019"},{shareClassFigi:"BBG001S5TD05"},{listingFigi:"BBG000BPHFS9"},{isin:"US5949181045"},{requestedMic:"XNAS"},{observedAt:"2026-12-12T09:01:00.000Z"}])
  assert.equal(comparePublicIsinToRegistry({...input,crosswalk:{...crosswalk,...patch}}).status,"UNAVAILABLE");
 assert.equal(comparePublicIsinToRegistry({...input,route:{...route,approvedRegistryPolicyIds:[]}}).status,"UNAVAILABLE");
 assert.equal(comparePublicIsinToRegistry({...input,asOf:"2026-12-12T09:06:00.000Z"}).status,"UNAVAILABLE");
});
