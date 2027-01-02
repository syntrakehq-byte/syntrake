import { z } from "zod";
import type { CanonicalIdentity, RegistryEvidence } from "./canonicalIdentityResolver";
import type { CatalogCandidate, CatalogSource } from "./instrumentDiscovery";
import { resolveSecIssuerForListing } from "./secIssuerIdentity";
const uuid=z.uuid(), day=z.iso.date(), time=z.iso.datetime({precision:3}), ticker=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/), figi=z.string().regex(/^[A-Z0-9]{12}$/), cik=z.string().regex(/^[0-9]{10}$/);
const policy=z.object({id:uuid,key:z.enum(["sec-public-issuer-catalog-v1","openfigi-public-symbology-v1"]),storage:z.literal(true),display:z.literal(false),retentionUntil:time.nullable()}).strict();
const identifier=z.object({id:uuid,type:z.enum(["CIK","FIGI"]),scope:z.enum(["ISSUER","INSTRUMENT","LISTING"]),value:z.string(),issuerId:uuid.nullable(),instrumentId:uuid.nullable(),listingId:uuid.nullable(),sourceId:uuid,snapshotId:uuid,policyId:uuid,verified:z.literal(true),observedAt:time,validFrom:day.nullable(),validTo:day.nullable()}).strict();
const alias=z.object({aliasId:uuid,listingId:uuid,instrumentId:uuid,issuerId:uuid,ticker,providerReference:ticker,mic:z.enum(["XNGS","XNYS"]),micRole:z.enum(["SEGMENT","OPERATING"]),currency:z.literal("USD"),denominationCurrency:z.literal("USD"),assetClass:z.literal("EQUITY"),listingFrom:day,listingTo:day.nullable(),aliasFrom:day,aliasTo:day,provider:z.literal("TWELVE_DATA"),providerStatus:z.literal("REVIEW_REQUIRED")}).strict();
const review=z.object({id:uuid,ticker,cik,instrumentFigi:figi,listingFigi:figi,mic:z.enum(["XNGS","XNYS"]),micRole:z.enum(["SEGMENT","OPERATING"]),hash:z.string().regex(/^[a-f0-9]{64}$/),observedAt:time,snapshotId:uuid}).strict();
const renewal=z.object({id:uuid,aliasId:uuid,ticker,cik,instrumentFigi:figi,listingFigi:figi,mic:z.enum(["XNGS","XNYS"]),micRole:z.enum(["SEGMENT","OPERATING"]),hash:z.string().regex(/^[a-f0-9]{64}$/),observedAt:time,snapshotId:uuid}).strict();
const snapshotSchema=z.object({observedAt:time,aliases:z.array(alias).min(1).max(1000),identifiers:z.array(identifier).min(3).max(3000),reviews:z.array(review).min(1).max(1000),policies:z.array(policy).length(2),renewals:z.array(renewal).max(10000).optional()}).strict();
export const REVIEWED_ROUTING_POLICY="preview-reviewed-alias-routing-v1";
export const PREVIEW_REGISTRY_POLICIES=[REVIEWED_ROUTING_POLICY,"sec-public-issuer-catalog-v1","openfigi-public-symbology-v1"] as const;
type Row={candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[];reviewId:string;reviewHash:string};
/** Internal reviewed registry boundary for up to 1000 distinct USD common-stock issuers
 * within the currently supported XNGS and XNYS listing scope. Not a browser input. The reviewed decision supplies routing
 * metadata; it is NOT a Twelve Data license or a price snapshot. */
export function prepareReviewedPreviewRegistry(raw:unknown,asOf:string,observedAt:string):readonly Row[]{
 const d=snapshotSchema.parse(raw);time.parse(asOf);time.parse(observedAt);
 const at=Date.parse(asOf),read=Date.parse(d.observedAt),now=Date.parse(observedAt);
 if(at>now||read>at||now-read>86400000)throw Error("PREVIEW_REGISTRY_STALE_OR_FUTURE");
 for(const [items,key] of [[d.aliases,"aliasId"],[d.identifiers,"id"],[d.reviews,"id"],[d.policies,"id"],[d.renewals??[],"id"],[d.renewals??[],"aliasId"]] as const){
   const ids=items.map(x=>(x as unknown as Record<string,string>)[key]);
   if(new Set(ids).size!==ids.length)throw Error("PREVIEW_REGISTRY_DUPLICATE");
 }
 const n=d.aliases.length;
 if(d.reviews.length!==n||d.identifiers.length!==3*n||new Set(d.aliases.map(x=>x.ticker)).size!==n||new Set(d.aliases.map(x=>x.listingId)).size!==n||
    new Set(d.aliases.map(x=>x.instrumentId)).size!==n||new Set(d.aliases.map(x=>x.issuerId)).size!==n||new Set(d.reviews.map(x=>x.cik)).size!==n||new Set(d.reviews.map(x=>x.instrumentFigi)).size!==n||new Set(d.reviews.map(x=>x.listingFigi)).size!==n||
    new Set(d.policies.map(x=>x.key)).size!==2)throw Error("PREVIEW_REGISTRY_AMBIGUOUS");
 const dayAt=asOf.slice(0,10);
 const active=(from:string|null,to:string|null)=>(from===null||from<=dayAt)&&(to===null||dayAt<to)&&(from===null||to===null||from<to);
 return d.aliases.map(a=>{
   const matches=d.reviews.filter(r=>r.ticker===a.ticker);
   if(matches.length!==1)throw Error("PREVIEW_REGISTRY_REVIEW_MISSING");
   const r=matches[0];
   if(a.mic!==r.mic||a.micRole!==r.micRole||a.micRole!==(a.mic==="XNYS"?"OPERATING":"SEGMENT"))
     throw Error("PREVIEW_REGISTRY_VENUE_MISMATCH");
   const renewed=(d.renewals??[]).find(x=>x.aliasId===a.aliasId);
   const routing=renewed??r;
   const routingDay=routing.observedAt.slice(0,10);
   if(renewed&&(renewed.ticker!==r.ticker||renewed.cik!==r.cik||renewed.instrumentFigi!==r.instrumentFigi||renewed.listingFigi!==r.listingFigi||
     renewed.mic!==r.mic||renewed.micRole!==r.micRole||renewed.snapshotId!==r.snapshotId||renewed.observedAt<=r.observedAt||
     routingDay>a.aliasFrom||Date.parse(a.aliasFrom)-Date.parse(routingDay)>86400000||
     Date.parse(a.aliasTo)-Date.parse(routingDay)>7*86400000))throw Error("PREVIEW_REGISTRY_RENEWAL_INVALID");
   if(r.observedAt>d.observedAt||routing.observedAt>d.observedAt||routing.observedAt>asOf||(!renewed&&r.observedAt.slice(0,10)!==a.aliasFrom)||a.providerReference!==a.ticker||
      !active(a.listingFrom,a.listingTo)||!active(a.aliasFrom,a.aliasTo)||a.aliasFrom<a.listingFrom||
      (a.listingTo!==null&&a.aliasTo>a.listingTo))throw Error("PREVIEW_REGISTRY_ALIAS_INVALID");
   const evidence=d.identifiers.filter(e=>e.issuerId===a.issuerId||e.instrumentId===a.instrumentId||e.listingId===a.listingId);
   if(evidence.length!==3)throw Error("PREVIEW_REGISTRY_SCOPE_INCOMPLETE");
   const expected=[["CIK","ISSUER",r.cik,a.issuerId,null,null,"sec-public-issuer-catalog-v1"],["FIGI","INSTRUMENT",r.instrumentFigi,null,a.instrumentId,null,"openfigi-public-symbology-v1"],["FIGI","LISTING",r.listingFigi,null,null,a.listingId,"openfigi-public-symbology-v1"]] as const;
   const identifiers:RegistryEvidence[]=expected.map(([type,scope,value,issuerId,instrumentId,listingId,policyKey])=>{
     const list=evidence.filter(e=>e.type===type&&e.scope===scope&&e.value===value&&e.issuerId===issuerId&&e.instrumentId===instrumentId&&e.listingId===listingId);
     if(list.length!==1)throw Error("PREVIEW_REGISTRY_SCOPE_CONFLICT");
     const e=list[0],p=d.policies.find(p=>p.id===e.policyId&&p.key===policyKey);
     if(!p||e.observedAt>d.observedAt||e.observedAt>asOf||!active(e.validFrom,e.validTo)||
        (p.retentionUntil!==null&&Date.parse(p.retentionUntil)<=now)||
        (type==="FIGI"&&(e.snapshotId!==r.snapshotId||e.observedAt!==r.observedAt)))throw Error("PREVIEW_REGISTRY_RIGHTS_OR_LINEAGE");
     // SQL listing identifiers have only listing_id; derive instrumentRef
     // from the actual listing foreign-key join, not from ticker text.
     return {evidenceId:e.id,type,value,scope,source:"D1_REGISTRY",verified:true,sourceId:e.sourceId,snapshotId:e.snapshotId,
       rightsPolicyId:p.key,observedAt:e.observedAt,issuerRef:e.issuerId,instrumentRef:scope==="LISTING"?a.instrumentId:e.instrumentId,
       listingRef:e.listingId,validity:{validFrom:e.validFrom,validTo:e.validTo}};
   });
   const validity={validFrom:a.listingFrom,validTo:a.listingTo},aliasValidity={validFrom:a.aliasFrom,validTo:a.aliasTo};
   const listing={listingRef:a.listingId,ticker:a.ticker,mic:a.mic,micRole:a.micRole,tradingCurrency:a.currency,validity};
   const identity:CanonicalIdentity={issuerRef:a.issuerId,instrumentRef:a.instrumentId,instrumentIssuerRef:a.issuerId,listingRef:a.listingId,
     assetClass:a.assetClass,denominationCurrency:a.denominationCurrency,listing,validity,identifiers,
     aliases:[{providerKey:a.provider,providerReference:a.providerReference,listingRef:a.listingId,validity:aliasValidity,observedAt:routing.observedAt}]};
   const source:CatalogSource={providerKey:a.provider,snapshotId:routing.id,snapshotVersion:"operator-reviewed-alias-v1:"+routing.hash,
     observedAt:routing.observedAt,licensePolicyId:REVIEWED_ROUTING_POLICY,storageAllowed:false,sharingAllowed:false};
   const candidate:CatalogCandidate={issuer:null,instrument:null,listing,source,descriptiveAssetClass:"EQUITY",descriptiveCurrency:"USD",
     providerReference:{providerKey:a.provider,providerReference:a.providerReference,identifierType:"TICKER",scope:"LISTING",source,validity:aliasValidity},
     identifiers:[{type:"TICKER",value:a.ticker,scope:"LISTING",source,evidenceKind:"IDENTIFIER_RECORD",strength:"SUPPORTING",verified:false,validity:aliasValidity,marketMic:a.mic}]};
   const resolved=resolveSecIssuerForListing({candidate,registry:[identity],asOf,approvedRightsPolicyIds:PREVIEW_REGISTRY_POLICIES});
   if(resolved.status!=="AVAILABLE")throw Error("PREVIEW_REGISTRY_D3_UNAVAILABLE");
   return {candidate,registry:[identity],approvedRegistryPolicyIds:PREVIEW_REGISTRY_POLICIES,reviewId:routing.id,reviewHash:routing.hash};
 });
}
