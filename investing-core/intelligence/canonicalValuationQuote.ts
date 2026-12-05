import {createHash} from "node:crypto";
import {z} from "zod";
import {resolveSecIssuerForListing} from "../../market-data-core/secIssuerIdentity";
import {readMarketDataForCoreConsumer,type MarketConsumerReader} from "../../market-data-core/consumerMarketService";
import {validateEnvelope,type DataEnvelope} from "../../market-data-core/contracts";
import {canonicalIdentity,type RegistryInstrument,type RegistryListing} from "../../market-data-core/identity";
import type {CanonicalIdentity} from "../../market-data-core/canonicalIdentityResolver";
import type {CatalogCandidate} from "../../market-data-core/instrumentDiscovery";

const time=z.iso.datetime({precision:3});
const date=z.iso.date();
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const policy=z.object({policyId:id,display:z.literal(true),retentionUntil:time}).strict();
const quoteSchema=z.object({status:z.literal("AVAILABLE"),kind:z.literal("EQUITY"),symbol:z.string().min(1).max(20),
 mic:z.string().regex(/^[A-Z0-9]{4}$/),currency:z.literal("USD"),price:z.string().regex(/^(?:0|[1-9][0-9]{0,17})(?:[.][0-9]{1,12})?$/).refine(x=>/[1-9]/.test(x)),
 marketDate:date,observedAt:time,provider:z.literal("TWELVE_DATA"),interval:z.literal("1day"),priceType:z.literal("DAILY_CLOSE"),
 exchangeTimezone:z.string().min(1).max(100)}); 
const evidenceSchema=z.object({issuerId:z.uuid(),instrumentId:id,listingId:id,symbol:z.string().min(1).max(20),mic:z.string().regex(/^[A-Z0-9]{4}$/),currency:z.literal("USD"),
 marketDate:date,observedAt:time,price:quoteSchema.shape.price,priceType:z.literal("DAILY_CLOSE"),identityEvidenceId:id}).strict();
type Evidence=z.infer<typeof evidenceSchema>;
type Failure="RIGHTS_UNAPPROVED"|"IDENTITY_UNRESOLVED"|"QUOTE_UNAVAILABLE"|"QUOTE_INVALID";
const unavailable=(reason:Failure)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
const hash=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
function localDate(instant:string,zone:string){
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(instant));
 return ["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");
}
const age=(a:string,b:string)=>(Date.parse(a)-Date.parse(b))/86400000;
/** Server-only current read. Candidate and registry must come from trusted Market Core
 * readers; approved rights must come from server policy, not browser input.
 * No storage, no historical reconstruction, no direct provider access.
 * The existing D3 resolver verifies issuer/instrument/listing evidence before spending credits. */
export async function readCanonicalValuationQuote(input:{
 candidate:CatalogCandidate;registry:readonly CanonicalIdentity[];approvedRightsPolicyIds:readonly string[];
 quoteRights:unknown;core:MarketConsumerReader;clock?:()=>Date;
}){
 const now=()=> (input.clock??(()=>new Date()))().toISOString();
 const start=now(),rights=policy.safeParse(input.quoteRights);
 if(!rights.success||!input.approvedRightsPolicyIds.includes(rights.data.policyId)||
    !input.approvedRightsPolicyIds.includes(input.candidate.source.licensePolicyId)||rights.data.retentionUntil<=start)
   return unavailable("RIGHTS_UNAPPROVED");
 let mapped:ReturnType<typeof resolveSecIssuerForListing>;
 let registry:{instrument:RegistryInstrument;listing:RegistryListing};
 try{
  if(input.candidate.source.providerKey!=="TWELVE_DATA"||input.candidate.providerReference.providerKey!=="TWELVE_DATA"||
     input.candidate.providerReference.scope!=="LISTING"||input.candidate.providerReference.providerReference!==input.candidate.listing?.ticker)
    return unavailable("IDENTITY_UNRESOLVED");
  mapped=resolveSecIssuerForListing({...input,asOf:start});
  if(mapped.status!=="AVAILABLE")return unavailable("IDENTITY_UNRESOLVED");
  const m=mapped;
  const i=input.registry.find(x=>x.issuerRef===m.mapping.issuerId&&x.instrumentRef===m.instrumentId&&x.listingRef===m.listingId);
  if(!i||!i.listing.validity.validFrom||i.listing.tradingCurrency!=="USD")return unavailable("IDENTITY_UNRESOLVED");
  registry={instrument:{issuerId:i.issuerRef,instrumentId:i.instrumentRef,kind:"EQUITY",denominationCurrency:i.denominationCurrency},
   listing:{listingId:i.listingRef,instrumentId:i.instrumentRef,mic:i.listing.mic,tradingCurrency:i.listing.tradingCurrency,ticker:i.listing.ticker,
    validFrom:i.listing.validity.validFrom,validTo:i.listing.validity.validTo}};
  canonicalIdentity(registry);
 }catch{return unavailable("IDENTITY_UNRESOLVED");}
 const {listing,instrument}=registry;
 const response=await readMarketDataForCoreConsumer({consumer:"INVESTING",interval:"1day",instruments:[{
   kind:"EQUITY",symbol:listing.ticker,mic:listing.mic,currency:listing.tradingCurrency,name:input.candidate.descriptiveName??listing.ticker
 }]},input.core).catch(()=>null);
 if(!response||response.status!=="AVAILABLE")return unavailable("QUOTE_UNAVAILABLE");
 const q=quoteSchema.safeParse(response.results[0]?.data);
 if(!q.success)return unavailable("QUOTE_INVALID");
 const v=q.data,asOf=now();
 if(rights.data.retentionUntil<=asOf)return unavailable("RIGHTS_UNAPPROVED");
 try{
  const fresh=resolveSecIssuerForListing({...input,asOf});
  if(fresh.status!=="AVAILABLE"||fresh.mapping.issuerId!==mapped.mapping.issuerId||fresh.instrumentId!==mapped.instrumentId||
    fresh.listingId!==mapped.listingId||JSON.stringify(fresh.evidenceIds)!==JSON.stringify(mapped.evidenceIds))return unavailable("IDENTITY_UNRESOLVED");
  const localAge=age(localDate(v.observedAt,v.exchangeTimezone),v.marketDate),utcAge=age(asOf.slice(0,10),v.marketDate);
  if(asOf<start||Date.parse(asOf)-Date.parse(start)>300000||v.observedAt>asOf||Date.parse(asOf)-Date.parse(v.observedAt)>300000||
    localAge<1||localAge>4||utcAge<1||utcAge>4||v.marketDate>=v.observedAt.slice(0,10)||
    v.marketDate<listing.validFrom||(listing.validTo!==null&&v.marketDate>=listing.validTo)||
    v.symbol!==listing.ticker||v.mic!==listing.mic||v.currency!==listing.tradingCurrency)return unavailable("QUOTE_INVALID");
  // A currently valid alias must also cover the date of the quoted close.
  const current=input.registry.find(i=>i.issuerRef===mapped.mapping.issuerId&&i.instrumentRef===instrument.instrumentId&&i.listingRef===listing.listingId);
  const covers=(w:{validFrom:string|null;validTo:string|null})=>(w.validFrom===null||w.validFrom<=v.marketDate)&&(w.validTo===null||v.marketDate<w.validTo);
  if(!current||!covers(current.validity)||!current.aliases.some(a=>a.providerKey==="TWELVE_DATA"&&a.providerReference===v.symbol&&a.listingRef===listing.listingId&&a.observedAt<=start&&covers(a.validity)))
    return unavailable("IDENTITY_UNRESOLVED");
  const value=evidenceSchema.parse({issuerId:mapped.mapping.issuerId,instrumentId:instrument.instrumentId,listingId:listing.listingId,
    symbol:v.symbol,mic:v.mic,currency:v.currency,marketDate:v.marketDate,observedAt:v.observedAt,price:v.price,priceType:v.priceType,
    identityEvidenceId:hash(mapped.evidenceIds)});
  // Publication time is not inferred from the exchange date: use the actual
  // observation as conservative availability time (current read only).
  const evidence:DataEnvelope<Evidence>=validateEnvelope({status:"AVAILABLE",value,marketDate:v.marketDate,
    revisionId:hash([value,rights.data.policyId]),schemaVersion:"1.0",publishedAt:asOf,firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,
    sourceRefs:[{provider:"TWELVE_DATA",originalSourceId:hash([v.symbol,v.mic,v.marketDate,v.price,v.observedAt]),requestId:null,sourceDocumentUri:null}],
    quality:{coverage:"FULL",flags:[]},rights:rights.data},(x):x is Evidence=>evidenceSchema.safeParse(x).success);
  return {status:"AVAILABLE" as const,authority:"NONE" as const,asOf,registry,evidence};
 }catch{return unavailable("QUOTE_INVALID");}
}
