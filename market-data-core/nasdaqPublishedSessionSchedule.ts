import {createHash} from "node:crypto";
import {z} from "zod";
const day=z.iso.date();
const snapshot={
 scope:"NASDAQ_US_EQUITY_PUBLISHED_REGULAR_SESSION_SCHEDULE" as const,
 snapshotDate:"2026-12-05",validFrom:"2025-12-01",validThrough:"2026-12-31",
 sources:["https://www.nasdaqtrader.com/TraderNews.aspx?id=ETA2025-99","https://www.nasdaq.com/market-activity/stock-market-holiday-schedule"],
 closed:["2025-12-25","2026-01-01","2026-01-19","2026-02-16","2026-04-03","2026-05-25","2026-06-19","2026-07-03","2026-09-07","2026-11-26","2026-12-25"],
 earlyClose:["2025-12-24","2026-11-27","2026-12-24"]
};
const revisionId="sha256:"+createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Compare a returned date sequence to a dated transcription of the exchange's
 * published regular session schedule. Not actual market-operation or halt
 * coverage, not a historical knowledge vintage, not a corporate action review.
 * Early-close dates count as sessions. No automatic extrapolation to new years.
 */
export function compareNasdaqPublishedSchedule(input:{mic:string;startDate:string;endDate:string;observedAt:string;dates:readonly string[]}){
 const {mic,startDate,endDate,observedAt,dates}=input;
 if(!["XNAS","XNGS"].includes(mic)||!day.safeParse(startDate).success||!day.safeParse(endDate).success||
 !z.iso.datetime({precision:3}).safeParse(observedAt).success||startDate>endDate||
 startDate<snapshot.validFrom||endDate>snapshot.validThrough||observedAt.slice(0,10)<snapshot.snapshotDate||
 endDate>=observedAt.slice(0,10)||dates.length>400||
 dates.some((d,i)=>!day.safeParse(d).success||d<startDate||d>endDate||(i>0&&d<=dates[i-1])))return unavailable("SCHEDULE_SCOPE_OR_DATES_UNAVAILABLE");
 const holiday=new Set(snapshot.closed),expected:string[]=[];
 for(let t=Date.parse(startDate);t<=Date.parse(endDate);t+=86400000){
  const d=new Date(t),iso=d.toISOString().slice(0,10);
  if(d.getUTCDay()!==0&&d.getUTCDay()!==6&&!holiday.has(iso))expected.push(iso);
 }
 const actual=new Set(dates),scheduled=new Set(expected);
 const missing=expected.filter(d=>!actual.has(d)),unexpected=dates.filter(d=>!scheduled.has(d));
 return {status:missing.length||unexpected.length?"DIFFERENCES_FOUND" as const:"MATCHES_PUBLISHED_SCHEDULE" as const,authority:"NONE" as const,
 scope:snapshot.scope,snapshotDate:snapshot.snapshotDate,sourceUris:[...snapshot.sources],revisionId,
 expectedSessions:expected.length,observedSessions:dates.length,missingDates:missing,unexpectedDates:unexpected,
 earlyCloseDates:snapshot.earlyClose.filter(d=>d>=startDate&&d<=endDate),
 actualSessionCoverage:null,limitations:["PUBLISHED_SCHEDULE_NOT_ACTUAL_MARKET_OPERATIONS","NO_UNSCHEDULED_CLOSURE_OR_HALT_CERTIFICATION","NO_HISTORICAL_PIT_OR_TOTAL_RETURN_AUTHORITY"]};
}
