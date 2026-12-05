import {z} from "zod";
import type {DynamicMarketCandidate} from "./dynamicMarketGateway";
import {readMarketDataForCoreConsumer,type MarketConsumerReader} from "./consumerMarketService";
import {validIsin} from "./openFigiEvidence";
import {compareCorroboratedCommonStockNames} from "./corroboratedCommonStockNames";
import {PUBLIC_IDENTITY_TEST_HINTS} from "./publicIdentityTestHints";
import {validateScreenedListingResearch} from "./nasdaqResearchUniverse";
type Core=MarketConsumerReader&{discover(query:string):Promise<readonly DynamicMarketCandidate[]>};
const time=z.iso.datetime({precision:3}),hex=z.string().regex(/^[a-f0-9]{64}$/);
const evidence=z.object({status:z.literal("CORROBORATED_RESEARCH"),authority:z.literal("NONE"),
 ticker:z.enum(["AAPL","MSFT"]),issuerCik:z.string().regex(/^\d{10}$/),requestedMic:z.literal("XNGS"),
 currency:z.literal("USD"),requestedIsin:z.string().refine(validIsin),observedAt:time,secHash:hex,responseHash:hex,
 revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/),canonicalInstrumentId:z.null(),canonicalListingId:z.null()});
const qSchema=z.object({status:z.literal("AVAILABLE"),kind:z.literal("EQUITY"),symbol:z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),mic:z.literal("XNGS"),
 currency:z.literal("USD"),provider:z.literal("TWELVE_DATA"),priceType:z.literal("DAILY_CLOSE"),interval:z.literal("1day"),
 price:z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/).refine(x=>/[1-9]/.test(x)),
 marketDate:z.iso.date(),observedAt:time,exchangeTimezone:z.string().min(1).max(100)});
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,quote:null,canonicalInstrumentId:null,canonicalListingId:null});
/** Authenticated personal-read diagnostic for fixed PUBLIC test sample only.
 * Never use user holdings, never create aliases, never persist vendor data.
 * The caller uses the existing exact-SHA Market Core gate. A matching vendor
 * description plus a quote does NOT establish registry authority. */
export async function resolvePublicSampleListing(raw:unknown,issuerName:string,core:Pick<Core,"discover">,clock=()=>new Date()){
 const parsed=evidence.safeParse(raw),start=clock().toISOString();
 if(!parsed.success)return fail("IDENTITY_CORROBORATION_REQUIRED");
 const e=parsed.data;
 if(e.requestedIsin!==PUBLIC_IDENTITY_TEST_HINTS[e.ticker]||e.observedAt>start||Date.parse(start)-Date.parse(e.observedAt)>300000||
 (e.ticker==="AAPL"?e.issuerCik!=="0000320193":e.issuerCik!=="0000789019"))return fail("IDENTITY_CORROBORATION_INVALID");
 return resolveMatchingResearchListing(e,issuerName,core,clock,start);
}
type ResearchIdentity=Pick<z.infer<typeof evidence>,"issuerCik"|"requestedMic"|"currency"|"observedAt"|"revisionId">&{ticker:string};
async function resolveMatchingResearchListing<T extends ResearchIdentity>(e:T,issuerName:string,core:Pick<Core,"discover">,clock:()=>Date,start:string){
 const candidates=await core.discover(e.ticker).catch(()=>null);
 if(!candidates)return fail("PROVIDER_DISCOVERY_UNAVAILABLE");
 const matches=candidates.filter(c=>c.symbol===e.ticker&&c.mic===e.requestedMic&&c.currency===e.currency&&c.kind==="EQUITY");
 if(matches.length!==1)return fail(matches.length?"PROVIDER_LISTING_AMBIGUOUS":"PROVIDER_EXACT_MIC_UNAVAILABLE");
 const c=matches[0];
 const comparison=compareCorroboratedCommonStockNames(issuerName,c.name);
 if(comparison.status!=="SUPPORTING_MATCH")return fail("PROVIDER_NAME_CONTRADICTION");
 const completed=clock().toISOString();
 if(completed<start||Date.parse(completed)-Date.parse(e.observedAt)>300000)return fail("IDENTITY_CORROBORATION_STALE");
 return {status:"MATCHED_RESEARCH_LISTING" as const,identity:e,nameMatchMethod:comparison.method,selection:{kind:c.kind,symbol:c.symbol,mic:c.mic,currency:c.currency,name:c.name}};
}

export async function readPublicSampleMarketQuote(raw:unknown,issuerName:string,core:Core,clock=()=>new Date()){
 const start=clock().toISOString();
 const resolved=await resolvePublicSampleListing(raw,issuerName,core,clock);
 return readMatchedResearchQuote(resolved,core,clock,start,"ISIN_TICKER_CROSS_QUERY");
}
/** Generic path accepts only the screened batch's server-produced evidence.
 * The existing personal gate and shared provider consumer remain unchanged. */
export async function readScreenedPublicMarketQuote(raw:unknown,core:Core,clock=()=>new Date()){
 const start=clock().toISOString(),e=validateScreenedListingResearch(raw,start);
 if(!e)return fail("SCREENED_IDENTITY_RESEARCH_REQUIRED");
 const resolved=await resolveMatchingResearchListing(e,e.issuerName,core,clock,start);
 return readMatchedResearchQuote(resolved,core,clock,start,"SEC_NASDAQ_FIGI_SCREEN");
}
async function readMatchedResearchQuote(resolved:Awaited<ReturnType<typeof resolveMatchingResearchListing<ResearchIdentity>>>,core:Core,clock:()=>Date,start:string,identityBasis:"ISIN_TICKER_CROSS_QUERY"|"SEC_NASDAQ_FIGI_SCREEN"){
 if(resolved.status!=="MATCHED_RESEARCH_LISTING")return fail(resolved.reason);
 const e=resolved.identity,c=resolved.selection;
 const batch=await readMarketDataForCoreConsumer({consumer:"INVESTING",interval:"1day",instruments:[{kind:c.kind,symbol:c.symbol,mic:c.mic,currency:c.currency,name:c.name}]},core).catch(()=>null);
 if(!batch||batch.status!=="AVAILABLE")return fail("DAILY_CLOSE_UNAVAILABLE");
 const q=qSchema.safeParse(batch.results[0]?.data),end=clock().toISOString();
 if(!q.success)return fail("DAILY_CLOSE_INVALID");
 const v=q.data;
 try{
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:v.exchangeTimezone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(v.observedAt));
  const local=["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");
  const localAge=(Date.parse(local)-Date.parse(v.marketDate))/86400000;
  if(v.symbol!==e.ticker||v.observedAt>end||end<start||Date.parse(end)-Date.parse(start)>300000||Date.parse(end)-Date.parse(e.observedAt)>300000||
    Date.parse(end)-Date.parse(v.observedAt)>300000||localAge<1||localAge>4)return fail("DAILY_CLOSE_INVALID");
 }catch{return fail("DAILY_CLOSE_INVALID");}
 return {status:"INDICATIVE_RESEARCH_QUOTE" as const,reason:null,authority:"NONE" as const,identityRevisionId:e.revisionId,identityBasis,nameMatchMethod:resolved.nameMatchMethod,
  quote:{ticker:v.symbol,mic:v.mic,currency:v.currency,price:v.price,marketDate:v.marketDate,observedAt:v.observedAt,
   provider:v.provider,priceType:v.priceType},canonicalInstrumentId:null,canonicalListingId:null,
  limitations:["PUBLIC_RESEARCH_NOT_HOLDING","PROVIDER_DESCRIPTION_NOT_CANONICAL_ALIAS","NO_PERSISTENCE","NO_VALUATION_OR_EXECUTION_AUTHORITY"]};
}
