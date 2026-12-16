import {z} from "zod";
import {resolveSecIssuerForListing} from "./secIssuerIdentity";
import type {CanonicalIdentity} from "./canonicalIdentityResolver";
import type {CatalogCandidate} from "./instrumentDiscovery";

const time=z.iso.datetime({precision:3}),hash=z.string().regex(/^[a-f0-9]{64}$/),ticker=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
const isin=z.string().refine(s=>{
 if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(s))return false;
 const n=[...s].map(x=>/[0-9]/.test(x)?x:String(x.charCodeAt(0)-55)).join("");
 return [...n].reverse().reduce((sum,x,i)=>{const a=Number(x)*(i%2?2:1);return sum+Math.floor(a/10)+a%10;},0)%10===0;
});
const nportSchema=z.object({sourceUri:z.literal("https://www.sec.gov/Archives/edgar/data/919160/000139834426020820/primary_doc.xml"),
 hash,observedAt:time,reportDate:z.iso.date(),rows:z.array(z.object({ticker,isin,name:z.string().min(1).max(256),currency:z.literal("USD")}).strict()).min(1).max(1000)}).strict();
const crosswalkSchema=z.object({status:z.literal("CORROBORATED_FOR_REVIEW"),authority:z.literal("NONE"),ticker,cik:z.string().regex(/^[0-9]{10}$/),
 isin,listingFigi:z.string().regex(/^[A-Z0-9]{12}$/),shareClassFigi:z.string().regex(/^[A-Z0-9]{12}$/),compositeFigi:z.string().regex(/^[A-Z0-9]{12}$/),
 requestedMic:z.enum(["XNGS","XNYS"]),currencyFilter:z.literal("USD"),secHash:hash,responseHashes:z.array(hash).length(2),observedAt:time}).strict();
type Route=Readonly<{candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRegistryPolicyIds:readonly string[]}>;
const blocked=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Compare a CURRENT public, independently corroborated ISIN crosswalk to
 * a registry identity known at its own cutoff. The caller must supply
 * authenticated producer output (not client JSON). This is not a D1 ISIN,
 * not a license grant, and never authorizes pricing or investment. */
export function comparePublicIsinToRegistry(input:{nport:unknown;crosswalk:unknown;route:Route;registryAsOf:string;asOf:string}){
 try{
 const at=time.parse(input.asOf),registryAt=time.parse(input.registryAsOf);
 const n=nportSchema.parse(input.nport),x=crosswalkSchema.parse(input.crosswalk);
 const age=(Date.parse(at.slice(0,10))-Date.parse(n.reportDate))/86400000;
 if(registryAt>at||n.observedAt>at||x.observedAt>at||Date.parse(at)-Date.parse(x.observedAt)>300000||
    Date.parse(x.observedAt)-Date.parse(n.observedAt)<0||Date.parse(x.observedAt)-Date.parse(n.observedAt)>300000||
    age<0||age>120||new Set(n.rows.map(r=>r.ticker)).size!==n.rows.length||new Set(n.rows.map(r=>r.isin)).size!==n.rows.length)
  return blocked("PUBLIC_CROSSWALK_STALE_OR_FUTURE");
 const rows=n.rows.filter(r=>r.ticker===x.ticker&&r.isin===x.isin&&r.currency===x.currencyFilter);
 if(rows.length!==1)return blocked("PUBLIC_CROSSWALK_CONFLICT");
 const r=input.route;
 if(!r.approvedRegistryPolicyIds.includes(r.candidate.source.licensePolicyId)||
    !r.approvedRegistryPolicyIds.includes("openfigi-public-symbology-v1"))return blocked("REGISTRY_RIGHTS_UNAPPROVED");
 const d=resolveSecIssuerForListing({candidate:r.candidate,registry:r.registry,asOf:registryAt,approvedRightsPolicyIds:r.approvedRegistryPolicyIds});
 if(d.status!=="AVAILABLE")return blocked("REGISTRY_IDENTITY_UNAVAILABLE");
 const i=d.identity,l=i.listing;
 if(d.mapping.cik!==x.cik||l.ticker!==x.ticker||l.mic!==x.requestedMic||l.micRole!==(x.requestedMic==="XNYS"?"OPERATING":"SEGMENT")||l.tradingCurrency!==x.currencyFilter)
  return blocked("PUBLIC_CROSSWALK_IDENTITY_CONFLICT");
 const trusted=i.identifiers.filter(e=>d.evidenceIds.includes(e.evidenceId));
 const instrument=trusted.filter(e=>e.type==="FIGI"&&e.scope==="INSTRUMENT"&&e.instrumentRef===i.instrumentRef&&e.listingRef===null&&e.issuerRef===null);
 const listing=trusted.filter(e=>e.type==="FIGI"&&e.scope==="LISTING"&&e.instrumentRef===i.instrumentRef&&e.listingRef===i.listingRef&&e.issuerRef===null);
 if(instrument.length!==1||listing.length!==1||instrument[0].value!==x.shareClassFigi||listing[0].value!==x.listingFigi)
  return blocked("PUBLIC_CROSSWALK_FIGI_CONFLICT");
 // Never promote historical registry comparison to an active routing decision.
 const sameCutoff=registryAt===at;
 return {status:"CORROBORATED_FOR_REVIEW" as const,scope:sameCutoff?"CURRENT_REGISTRY_COMPARISON" as const:"HISTORICAL_REGISTRY_COMPARISON" as const,
  authority:"NONE" as const,issuerId:i.issuerRef,instrumentId:i.instrumentRef,listingId:i.listingRef,ticker:x.ticker,
  identityEvidenceIds:d.evidenceIds,registryAsOf:registryAt,asOf:at,sourceUri:n.sourceUri,sourceHash:n.hash,
  sourceObservedAt:n.observedAt,crosswalkObservedAt:x.observedAt,responseHashes:x.responseHashes,
  canonicalIsinVerified:false,valuationReady:false,persistence:"NOT_PERFORMED" as const};
 }catch{return blocked("PUBLIC_CROSSWALK_INVALID");}
}
