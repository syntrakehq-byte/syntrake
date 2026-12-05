import test from "node:test";
import assert from "node:assert/strict";
import { resolveCanonicalIdentity, type CanonicalIdentity } from "../canonicalIdentityResolver";
import { type CatalogCandidate, type CatalogSource } from "../instrumentDiscovery";
import { resolveSecIssuerForListing } from "../secIssuerIdentity";
import {readCanonicalValuationQuote} from "../../investing-core/intelligence/canonicalValuationQuote";

const source: CatalogSource = { providerKey: "TWELVE_DATA", snapshotId: "snap-1", snapshotVersion: "1", observedAt: "2026-11-01T00:00:00Z", licensePolicyId: "catalog-cache", storageAllowed: true, sharingAllowed: false };
const listing = { listingRef: "listing-xnas", ticker: "AAPL", mic: "XNAS", micRole: "OPERATING" as const, tradingCurrency: "USD", validity: { validFrom: "1980-12-12", validTo: null } };
const identity: CanonicalIdentity = {
  issuerRef: "issuer-apple", instrumentRef: "instrument-apple", instrumentIssuerRef: "issuer-apple", listingRef: "listing-xnas", assetClass: "EQUITY", denominationCurrency: "USD", listing, validity: listing.validity,
  aliases: [{ providerKey: "TWELVE_DATA", providerReference: "AAPL", listingRef: "listing-xnas", validity: listing.validity, observedAt: "2025-01-01T00:00:00Z" }],
  identifiers: [
    { evidenceId: "ev-cik", type: "CIK", value: "0000320193", scope: "ISSUER", source: "D1_REGISTRY", verified: true, sourceId: "source-1", snapshotId: "snapshot-1", rightsPolicyId: "rights-1", observedAt: "2025-01-01T00:00:00Z", issuerRef: "issuer-apple", instrumentRef: null, listingRef: null, validity: listing.validity },
    { evidenceId: "ev-isin", type: "ISIN", value: "US0378331005", scope: "INSTRUMENT", source: "D1_REGISTRY", verified: true, sourceId: "source-1", snapshotId: "snapshot-1", rightsPolicyId: "rights-1", observedAt: "2025-01-01T00:00:00Z", issuerRef: null, instrumentRef: "instrument-apple", listingRef: null, validity: listing.validity },
    { evidenceId: "ev-figi", type: "FIGI", value: "BBG000B9XRY4", scope: "LISTING", source: "D1_REGISTRY", verified: true, sourceId: "source-1", snapshotId: "snapshot-1", rightsPolicyId: "rights-1", observedAt: "2025-01-01T00:00:00Z", issuerRef: null, instrumentRef: "instrument-apple", listingRef: "listing-xnas", validity: listing.validity },
  ],
};
function d2Candidate(overrides: Partial<CatalogCandidate> = {}): CatalogCandidate { return { issuer: null, instrument: null, listing, providerReference: { providerKey: "TWELVE_DATA", providerReference: "AAPL", identifierType: "PROVIDER_NATIVE", scope: "LISTING", source, validity: listing.validity }, identifiers: [{ type: "PROVIDER_NATIVE", value: "AAPL", scope: "LISTING", source, evidenceKind: "PROVIDER_CATALOG", strength: "STRONG", verified: false, validity: listing.validity, marketMic: "XNAS" }], source, ...overrides }; }

test("D3 resolves a genuine D2 partial candidate only through D1 trusted aliases and evidence", () => {
  const result = resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [identity], asOf: "2026-11-01T00:00:00Z" });
  assert.equal(result.status, "EXACT"); assert.deepEqual(result.evidence[0].evidenceIds, ["ev-cik", "ev-isin", "ev-figi"]);
});

test("D3 rejects candidate-supplied verified flags and identifier values that disagree with D1", () => {
  const forged = d2Candidate({ identifiers: [{ type: "CIK", value: "0001067983", scope: "ISSUER", source, evidenceKind: "OFFICIAL_REGISTRY", strength: "STRONG", verified: true, validity: listing.validity, marketMic: null }, { type: "ISIN", value: "US5949181045", scope: "INSTRUMENT", source, evidenceKind: "IDENTIFIER_RECORD", strength: "STRONG", verified: true, validity: listing.validity, marketMic: null }, { type: "FIGI", value: "BBG000BLNNH6", scope: "LISTING", source, evidenceKind: "EXCHANGE_REFERENCE", strength: "STRONG", verified: true, validity: listing.validity, marketMic: "XNAS" }] });
  assert.notEqual(resolveCanonicalIdentity({ candidate: forged, registry: [identity], asOf: "2026-11-01T00:00:00Z" }).status, "EXACT");
});

test("D3 requires all three trusted scopes and never treats issuer evidence as listing proof", () => {
  const incomplete = { ...identity, identifiers: identity.identifiers.slice(0, 2) };
  const result = resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [incomplete], asOf: "2026-11-01T00:00:00Z" });
  assert.equal(result.status, "REVIEW_REQUIRED");
});

test("D3 rejects unverified Registry evidence, provider contradictions and asset-class conflicts", () => {
  const unverified = { ...identity, identifiers: identity.identifiers.map(e => ({ ...e, verified: false })) };
  assert.equal(resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [unverified], asOf: "2026-11-01T00:00:00Z" }).status, "REVIEW_REQUIRED");
  const contradictory = d2Candidate({ identifiers: [{ type: "ISIN", value: "US5949181045", scope: "INSTRUMENT", source, evidenceKind: "PROVIDER_CATALOG", strength: "SUPPORTING", verified: false, validity: listing.validity, marketMic: null }] });
  assert.equal(resolveCanonicalIdentity({ candidate: contradictory, registry: [identity], asOf: "2026-11-01T00:00:00Z" }).status, "REVIEW_REQUIRED");
  const etf = d2Candidate({ descriptiveAssetClass: "ETF" });
  assert.equal(resolveCanonicalIdentity({ candidate: etf, registry: [identity], asOf: "2026-11-01T00:00:00Z" }).status, "REVIEW_REQUIRED");
});

test("D3 separates AAPL XNAS from XNGS and unknown MIC roles", () => {
  const xngs = { ...listing, listingRef: "listing-xngs", mic: "XNGS", micRole: null };
  const result = resolveCanonicalIdentity({ candidate: d2Candidate({ listing: xngs, identifiers: d2Candidate().identifiers.map(e => ({ ...e, marketMic: "XNGS" })) }), registry: [identity], asOf: "2026-11-01T00:00:00Z" });
  assert.equal(result.status, "UNRESOLVED");
});

test("D3 validates as-of and every trusted period, including listing and evidence", () => {
  assert.equal(resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [identity], asOf: "2026-02-30T00:00:00Z" }).status, "REVIEW_REQUIRED");
  const expired = { ...identity, identifiers: identity.identifiers.map(e => ({ ...e, validity: { validFrom: "1980-12-12", validTo: "2025-01-01" } })) };
  assert.equal(resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [expired], asOf: "2026-11-01T00:00:00Z" }).status, "REVIEW_REQUIRED");
});

test("D3 handles ticker rename and delisting without look-ahead", () => {
  const renamed = { ...identity, listing: { ...listing, ticker: "AAPL2" }, aliases: [{ ...identity.aliases[0], validity: { validFrom: "2025-01-01", validTo: null } }] };
  assert.equal(resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [renamed], asOf: "2026-11-01T00:00:00Z" }).status, "UNRESOLVED");
  const delisted = { ...identity, validity: { validFrom: "1980-12-12", validTo: "2025-01-01" }, listing: { ...listing, validity: { validFrom: "1980-12-12", validTo: "2025-01-01" } } };
  assert.equal(resolveCanonicalIdentity({ candidate: d2Candidate(), registry: [delisted], asOf: "2026-11-01T00:00:00Z" }).status, "REVIEW_REQUIRED");
});

test("D3 refuses future catalog observations and unresolved MIC roles",()=>{
  assert.equal(resolveCanonicalIdentity({candidate:d2Candidate(),registry:[identity],asOf:"2026-10-31T23:59:59Z"}).status,"REVIEW_REQUIRED");
  assert.notEqual(resolveCanonicalIdentity({candidate:d2Candidate({listing:{...listing,micRole:null}}),registry:[identity],asOf:"2026-11-01T00:00:00Z"}).status,"EXACT");
  assert.notEqual(resolveCanonicalIdentity({candidate:d2Candidate(),registry:[{...identity,listingRef:"different"}],asOf:"2026-11-01T00:00:00Z"}).status,"EXACT");
});

test("SEC mapping requires reviewed complete registry, exact CIK and approved rights; never a ticker guess",()=>{
 const issuerId="11111111-1111-4111-8111-111111111111";
 const mapped={...identity,issuerRef:issuerId,instrumentIssuerRef:issuerId,identifiers:identity.identifiers.map(e=>e.scope==="ISSUER"?{...e,issuerRef:issuerId}:e)};
 const input={candidate:d2Candidate(),registry:[mapped],asOf:"2026-11-01T00:00:00Z",approvedRightsPolicyIds:["rights-1"]};
 const r=resolveSecIssuerForListing(input);
 assert.equal(r.status,"AVAILABLE");if(r.status==="AVAILABLE"){assert.equal(r.mapping.cik,"0000320193");assert.equal(r.mapping.issuerId,issuerId);}
 assert.equal(resolveSecIssuerForListing({...input,registry:[]}).status,"UNAVAILABLE");
 assert.equal(resolveSecIssuerForListing({...input,approvedRightsPolicyIds:[]}).status,"UNAVAILABLE");
 assert.equal(resolveSecIssuerForListing({...input,registry:[{...mapped,identifiers:mapped.identifiers.slice(0,1)}]}).status,"UNAVAILABLE");
 assert.equal(resolveSecIssuerForListing({...input,registry:[{...mapped,identifiers:[...mapped.identifiers,{...mapped.identifiers[0],evidenceId:"conflicting-cik",value:"0000789019"}]}]}).status,"UNAVAILABLE");
});

test("valuation quote uses the existing consumer only after verified identity and rights",async()=>{
 const issuerId="11111111-1111-4111-8111-111111111111",now="2026-11-02T12:00:00.000Z";
 const mapped={...identity,issuerRef:issuerId,instrumentIssuerRef:issuerId,identifiers:identity.identifiers.map(e=>e.scope==="ISSUER"?{...e,issuerRef:issuerId}:e)};
 const quote={status:"AVAILABLE" as const,kind:"EQUITY" as const,symbol:"AAPL",name:"Apple",mic:"XNAS",currency:"USD",price:"100",
 marketDate:"2026-10-30",observedAt:now,provider:"TWELVE_DATA" as const,interval:"1day" as const,priceType:"DAILY_CLOSE" as const,exchangeTimezone:"America/New_York",source:"PROVIDER" as const,providerCalls:1 as const};
 let calls=0;
 const input={candidate:d2Candidate(),registry:[mapped],approvedRightsPolicyIds:["rights-1","catalog-cache","quote-test"],
  quoteRights:{policyId:"quote-test",display:true,retentionUntil:"2026-11-02T12:05:00.000Z"},clock:()=>new Date(now),
  core:{readInstrument:async()=>{calls++;return quote;}}};
 assert.equal((await readCanonicalValuationQuote({...input,registry:[]})).status,"UNAVAILABLE");
 assert.equal((await readCanonicalValuationQuote({...input,approvedRightsPolicyIds:[]})).status,"UNAVAILABLE");
 assert.equal((await readCanonicalValuationQuote({...input,quoteRights:{...input.quoteRights,retentionUntil:now}})).status,"UNAVAILABLE");
 assert.equal(calls,0);
 const result=await readCanonicalValuationQuote(input);
 assert.equal(calls,1);assert.equal(result.status,"AVAILABLE");
 if(result.status==="AVAILABLE"){assert.equal(result.evidence.value?.price,"100");assert.equal(result.evidence.value?.issuerId,issuerId);assert.equal(result.evidence.asKnownAt,now);assert.equal(result.authority,"NONE");}
 for(const changed of [{...quote,price:"0"},{...quote,mic:"XNYS"},{...quote,marketDate:"2026-11-02"},{...quote,observedAt:"2026-11-02T11:00:00.000Z"},{...quote,observedAt:"2026-11-02T12:01:00.000Z"}]){
  assert.equal((await readCanonicalValuationQuote({...input,core:{readInstrument:async()=>changed}})).status,"UNAVAILABLE");
 }
});
