import {createHash} from "node:crypto";
import {z} from "zod";
export const SPF_POLICY="philadelphia-fed-public-survey-current-research-v1";
const prefix="https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/spf-q1-";
const time=z.iso.datetime({precision:3});
const pct=/^-?(?:0|[1-9][0-9]?)(?:\.\d{1,2})?$/;
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");
function plain(html:string){
 return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ")
 .replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/&amp;|&#38;/gi,"&").replace(/&rsquo;|&#8217;|&#x2019;/gi,"’")
 .replace(/&ndash;|&#8211;|&#x2013;/gi,"–").replace(/\s+/g," ").trim();
}
function bps(v:string){if(!pct.test(v))throw Error("SPF_PERCENT_INVALID");const [a,b=""]=v.replace(/^-/,"").split(".");return (Number(a)*100+Number(b.padEnd(2,"0")))*(v.startsWith("-")?-1:1);}
function one(text:string,re:RegExp){const rows=[...text.matchAll(re)];if(rows.length!==1)throw Error("SPF_FIELD_UNRESOLVED");return rows[0];}
/** Exact Q1 release, survey medians (not forecasts by the Federal Reserve).
 * No independent assertion of historical publication availability. No storage.
 * Select Q1 of current year only after March; otherwise previous Q1.
 * Delayed/missing release is unavailable, never silently replaced. */
export function spfSurveyYear(at:string){time.parse(at);const year=Number(at.slice(0,4));return Number(at.slice(5,7))>=4?year:year-1;}
export function parseSpfLongHorizon(html:string,year:number,observedAt:string){
 time.parse(observedAt);if(year!==spfSurveyYear(observedAt)||Buffer.byteLength(html)>3000000)throw Error("SPF_SCOPE_INVALID");
 const text=plain(html),title="First Quarter "+year+" Survey of Professional Forecasters";
 if(!text.includes(title))throw Error("SPF_TITLE_INVALID");
 const date=one(text,new RegExp(title+"\\s+(\\d{1,2})\\s+(Jan|Feb|Mar|Apr)\\s+['’]"+String(year).slice(-2)+"\\b","g"));
 const m=["Jan","Feb","Mar","Apr"].indexOf(date[2])+1;
 const releaseDate=year+"-"+String(m).padStart(2,"0")+"-"+date[1].padStart(2,"0");
 z.iso.date().parse(releaseDate);
 const age=(Date.parse(observedAt.slice(0,10))-Date.parse(releaseDate))/86400000;
 if(age<0||age>450)throw Error("SPF_RELEASE_STALE");
 const tables=[...html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)].map(x=>plain(x[0]));
 const target=tables.filter(t=>t.includes("First Quarter "+(year-1))&&t.includes("Current Survey")&&t.includes("Real GDP Growth")&&t.includes("Stock Returns (S&P 500)")&&t.includes("Rate on 10-Year Treasury Bonds")&&t.includes("Bill Returns (3-Month)"));
 if(target.length!==1)throw Error("SPF_TABLE_UNRESOLVED");
 const extract=(label:string)=>bps(one(target[0],new RegExp(label+"\\s+(-?\\d{1,2}(?:\\.\\d{1,2})?)\\s+(-?\\d{1,2}(?:\\.\\d{1,2})?)(?=\\s|$)","g"))[2]);
 const realGdpBps=extract("Real GDP Growth"),stockReturnBps=extract("Stock Returns \\(S&P 500\\)"),treasuryYieldBps=extract("Rate on 10-Year Treasury Bonds"),billReturnBps=extract("Bill Returns \\(3-Month\\)");
 const inflation=one(text,new RegExp("Over the next 10 years, "+year+" to "+(year+9)+", the forecasters predict headline CPI inflation will be (?:at )?an annual-average rate of (\\d{1,2}(?:\\.\\d{1,2})?) percent\\. The corresponding estimate for 10-year annual-average PCE inflation is (\\d{1,2}(?:\\.\\d{1,2})?) percent","g"));
 const cpiBps=bps(inflation[1]),pceBps=bps(inflation[2]);
 if([realGdpBps,cpiBps,pceBps,stockReturnBps,treasuryYieldBps,billReturnBps].some(x=>x< -1000||x>3000))throw Error("SPF_VALUE_OUTSIDE_DOMAIN");
 const v={scope:"US_Q1_TEN_YEAR_SURVEY_MEDIANS" as const,authority:"NONE" as const,year,horizonEndYear:year+9,releaseDate,observedAt,sourceUri:prefix+year,sourceHash:hash(html),policyId:SPF_POLICY,
 realGdpBps,cpiBps,pceBps,stockReturnBps,treasuryYieldBps,billReturnBps};
 return {...v,revisionId:"sha256:"+hash(JSON.stringify(v))};
}
export async function readSpfLongHorizon(options:{approvedRightsPolicyIds:readonly string[];transport?:typeof fetch;clock?:()=>Date}){
 if(!options.approvedRightsPolicyIds.includes(SPF_POLICY))return null;
 const clock=options.clock??(()=>new Date()),year=spfSurveyYear(clock().toISOString());
 try{
  const res=await (options.transport??fetch)(prefix+year,{headers:{Accept:"text/html"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!res.ok)return null;
  const reader=res.body?.getReader();if(!reader)return null;
  const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
  try{while(true){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>3000000){void reader.cancel();return null;}raw+=decoder.decode(x.value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  return parseSpfLongHorizon(raw,year,clock().toISOString());
 }catch{return null;}
}
