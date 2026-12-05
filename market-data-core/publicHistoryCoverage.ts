import {z} from "zod";
import type {DynamicMarketCandidate,DynamicMarketHistory} from "./dynamicMarketGateway";
import {resolvePublicSampleListing} from "./publicSampleMarketQuote";
import {compareNasdaqPublishedSchedule} from "./nasdaqPublishedSessionSchedule";
import {readIssuerActionDates,ISSUER_ACTION_RESEARCH_POLICY} from "./issuerActionDates";

type Core={discover(query:string):Promise<readonly DynamicMarketCandidate[]>;readHistory(selected:Omit<DynamicMarketCandidate,"token">,startDate:string,endDate:string):Promise<DynamicMarketHistory>};
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const positive=z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/).refine(v=>/[1-9]/.test(v));
const bar=z.object({marketDate:day,open:positive,high:positive,low:positive,close:positive,volume:z.string().nullable()});
const history=z.object({status:z.literal("AVAILABLE"),symbol:z.enum(["AAPL","MSFT"]),mic:z.literal("XNGS"),kind:z.literal("EQUITY"),currency:z.literal("USD"),
 interval:z.literal("1day"),adjustment:z.literal("none"),startDate:day,endDate:day,observedAt:time,provider:z.literal("TWELVE_DATA"),
 source:z.enum(["PROVIDER","MEMORY_CACHE","SHARED_CACHE"]),providerCalls:z.number().int().min(0).max(1),candles:z.array(bar).min(1).max(366)});
const days=(a:string,b:string)=>(Date.parse(a)-Date.parse(b))/86400000;
const fail=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,history:null,actions:null,totalReturn:null,beta:null});
const atoms=(v:string)=>{const [w,f=""]=v.split(".");return BigInt(w)*1000000000000n+BigInt(f.padEnd(12,"0"));};
/** A single date-bounded historical request for a corroborated PUBLIC sample.
 * Only run from the exact-SHA Preview smoke, not on every user's research request.
 * No private holdings, persistence, price payload, synthetic sessions, inferred
 * ex-dates, or claims of complete corporate action/session coverage. */
export async function probePublicHistoryCoverage(raw:unknown,issuerName:string,core:Core,options:{approvedRightsPolicyIds:readonly string[];clock?:()=>Date;transport?:typeof fetch}){
 const clock=options.clock??(()=>new Date()),start=clock().toISOString();
 const resolved=await resolvePublicSampleListing(raw,issuerName,core,clock);
 if(resolved.status!=="MATCHED_RESEARCH_LISTING")return fail(resolved.reason);
 const e=resolved.identity;
 // Use the previous New York calendar day, regardless of clock UTC date.
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(start));
 const local=["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");
 const endDate=new Date(Date.parse(local)-86400000).toISOString().slice(0,10),startDate=new Date(Date.parse(endDate)-364*86400000).toISOString().slice(0,10);
 const h=await core.readHistory(resolved.selection,startDate,endDate).catch(()=>null);
 const end=clock().toISOString(),parsed=history.safeParse(h);
 if(!parsed.success)return fail("HISTORICAL_PRICES_UNAVAILABLE_OR_INVALID");
 const v=parsed.data;
 if(v.symbol!==e.ticker||v.startDate!==startDate||v.endDate!==endDate||v.observedAt>end||end<start||days(end,start)>300000/86400000||
 Date.parse(end)-Date.parse(v.observedAt)>300000||v.candles.some((b,i)=>b.marketDate<startDate||b.marketDate>endDate||
 (i>0&&b.marketDate<=v.candles[i-1].marketDate)||atoms(b.low)>atoms(b.high)||atoms(b.open)<atoms(b.low)||atoms(b.open)>atoms(b.high)||atoms(b.close)<atoms(b.low)||atoms(b.close)>atoms(b.high)))return fail("HISTORICAL_PRICES_INVALID");
 const dates=v.candles.map(b=>b.marketDate),set=new Set(dates);
 const first=dates[0],last=dates.at(-1)!;
 const publishedSchedule=compareNasdaqPublishedSchedule({mic:v.mic,startDate,endDate,observedAt:end,dates});
 const gap=dates.slice(1).reduce((max,d,i)=>Math.max(max,days(d,dates[i])),0);
 const prices={provider:v.provider,startDate,endDate,observedAt:v.observedAt,source:v.source,providerCalls:v.providerCalls,firstSession:first,lastSession:last,
 candles:dates.length,maximumCalendarGapDays:gap,weekdayOnly:dates.every(d=>![0,6].includes(new Date(d+"T00:00:00Z").getUTCDay())),
 meetsPreliminarySample:dates.length>=121&&days(first,startDate)<=7&&days(endDate,last)<=7&&gap<=7,sessionCoverage:"UNVERIFIED" as const,publishedSchedule,adjustmentRequested:v.adjustment};
 const a=await readIssuerActionDates(e.ticker,{approvedRightsPolicyIds:options.approvedRightsPolicyIds,clock,...(options.transport?{transport:options.transport}:{})});
 const actions=a.status==="PARTIAL"&&a.cik===e.issuerCik?(()=>{
  const relevant=a.events.filter(r=>r.exDate!==null?r.exDate>=startDate&&r.exDate<=endDate:r.recordDate>=startDate&&r.recordDate<=endDate);
  const known=relevant.filter(r=>r.exDate!==null);
  return {status:"PARTIAL" as const,sourceUri:a.sourceUri,sourceRevisionId:a.revisionId,
   disclosedEventsInWindow:relevant.length,missingExplicitExDate:relevant.length-known.length,
   explicitExDatesInReturnedSessions:known.filter(r=>set.has(r.exDate!)).length,explicitExDatesOutsideReturnedSessions:known.filter(r=>!set.has(r.exDate!)).length,coverage:"UNVERIFIED" as const};
 })():{status:"UNAVAILABLE" as const,reason:a.status==="PARTIAL"?"ISSUER_IDENTITY_CONTRADICTION":a.reason,coverage:"UNVERIFIED" as const};
 return {status:"PARTIAL_RESEARCH" as const,authority:"NONE" as const,reason:null,ticker:e.ticker,identityRevisionId:e.revisionId,nameMatchMethod:resolved.nameMatchMethod,
 history:prices,actions,totalReturn:null,beta:null,
 blockers:["CANONICAL_LISTING_UNVERIFIED","COMPLETE_EXCHANGE_CALENDAR_REQUIRED","CORPORATE_ACTION_COVERAGE_UNVERIFIED","BENCHMARK_TOTAL_RETURN_REQUIRED"]};
}
