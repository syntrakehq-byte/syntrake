import {createHash} from "node:crypto";
import {z} from "zod";
import {validateEnvelope,type DataEnvelope} from "./contracts";
export const BLS_MACRO_POLICY="bls-public-statistics-current-read-v1";
export const TREASURY_MACRO_POLICY="us-treasury-public-yield-current-read-v1";
const BLS="https://api.bls.gov/publicAPI/v1/timeseries/data/";
const CPI="CUUR0000SA0",UNEMPLOYMENT="LNS14000000";
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const decimal=z.string().regex(/^(?:0|[1-9][0-9]{0,8})(?:[.][0-9]{1,6})?$/);
const valueSchema=z.object({region:z.literal("US"),series:z.enum(["CPI_U_ALL_ITEMS_NSA","UNEMPLOYMENT_SA","TREASURY_2Y_PAR","TREASURY_10Y_PAR"]),
 unit:z.enum(["INDEX_1982_84_100","PERCENT"]),frequency:z.enum(["MONTHLY","DAILY"]),period:day,value:decimal,
 observationScope:z.literal("CURRENT_REVISION_ONLY")}).strict();
export type MacroValue=z.infer<typeof valueSchema>;
export type MacroEvidence=DataEnvelope<MacroValue>;
const hash=(x:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(x)).digest("hex");
function envelope(value:MacroValue,observedAt:string,provider:string,sourceId:string,uri:string,policyId:string):MacroEvidence{
 return validateEnvelope({status:"AVAILABLE",value,revisionId:hash([provider,sourceId,value]),schemaVersion:"1.0",firstSeenAt:observedAt,
 ingestedAt:observedAt,asKnownAt:observedAt,sourceRefs:[{provider,originalSourceId:sourceId,requestId:null,sourceDocumentUri:uri}],
 quality:{coverage:"FULL",flags:[]},rights:{policyId,display:true,retentionUntil:null}},(x):x is MacroValue=>valueSchema.safeParse(x).success);
}
// No publishedAt is fabricated: the API returns current revisions, not publication timestamps.
const blsSchema=z.object({status:z.literal("REQUEST_SUCCEEDED"),Results:z.object({series:z.array(z.object({seriesID:z.enum([CPI,UNEMPLOYMENT]),
 data:z.array(z.object({year:z.string().regex(/^[0-9]{4}$/),period:z.string().regex(/^M(?:0[1-9]|1[0-3])$/),value:z.string()})).max(40)})).length(2)})});
export function parseBlsMacro(raw:unknown,observedAt:string):MacroEvidence[]{
 time.parse(observedAt);const data=blsSchema.parse(raw).Results.series;
 if(new Set(data.map(s=>s.seriesID)).size!==2)throw Error("BLS_SERIES_MISMATCH");
 const result:MacroEvidence[]=[];
 for(const s of data){
  const seen=new Set<string>();
  for(const row of s.data){
   if(row.period==="M13")continue; // annual average is not a monthly observation
   const period=day.parse(row.year+"-"+row.period.slice(1)+"-01");
   if(seen.has(period)||period>=observedAt.slice(0,7)+"-01")throw Error("BLS_PERIOD_INVALID");
   seen.add(period);
   if(row.value==="-")continue;
   const val=decimal.parse(row.value);
   if(s.seriesID===CPI?Number(val)<=0:Number(val)>100)throw Error("BLS_VALUE_INVALID");
   result.push(envelope({region:"US",series:s.seriesID===CPI?"CPI_U_ALL_ITEMS_NSA":"UNEMPLOYMENT_SA",unit:s.seriesID===CPI?"INDEX_1982_84_100":"PERCENT",
    frequency:"MONTHLY",period,value:val,observationScope:"CURRENT_REVISION_ONLY"},observedAt,"US_BLS",s.seriesID,"https://data.bls.gov/timeseries/"+s.seriesID,BLS_MACRO_POLICY));
  }
 }
 return result;
}
function treasuryUrl(year:number){return "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"+year+"/all?type=daily_treasury_yield_curve&field_tdr_date_value="+year+"&page&_format=csv";}
function csvRow(line:string){return line.split(",").map(x=>x.trim().replace(/^"([^"]*)"$/,"$1"));}
export function parseTreasuryMacro(raw:string,observedAt:string,year:number):MacroEvidence[]{
 time.parse(observedAt);
 const lines=raw.replace(/^\uFEFF/,"").trim().split(/\r?\n/);if(lines.length<2||lines.length>370)throw Error("TREASURY_ROWS_INVALID");
 const header=csvRow(lines[0]),dateIndex=header.indexOf("Date"),two=header.indexOf("2 Yr"),ten=header.indexOf("10 Yr");
 if([dateIndex,two,ten].some(i=>i<0)||new Set(header).size!==header.length)throw Error("TREASURY_HEADER_INVALID");
 const seen=new Set<string>(),result:MacroEvidence[]=[];
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(observedAt));
 const local=["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");
 for(const line of lines.slice(1)){
  const cols=csvRow(line),m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(cols[dateIndex]??"");
  if(cols.length!==header.length||!m||Number(m[3])!==year)throw Error("TREASURY_ROW_INVALID");
  const period=day.parse(m[3]+"-"+m[1].padStart(2,"0")+"-"+m[2].padStart(2,"0"));
  if(seen.has(period)||period>local)throw Error("TREASURY_DATE_INVALID");seen.add(period);
  if(period===local)continue; // current-day completion not certified
  for(const [idx,series] of [[two,"TREASURY_2Y_PAR"],[ten,"TREASURY_10Y_PAR"]] as const){
   if(["","N/A"].includes(cols[idx]))continue;
   const value=decimal.parse(cols[idx]);if(Number(value)>100)throw Error("TREASURY_VALUE_INVALID");
   result.push(envelope({region:"US",series,unit:"PERCENT",frequency:"DAILY",period,value,observationScope:"CURRENT_REVISION_ONLY"},
     observedAt,"US_TREASURY",series,treasuryUrl(year),TREASURY_MACRO_POLICY));
  }
 }
 return result;
}
async function bounded(url:string,init:RequestInit,transport:typeof fetch){
 const r=await transport(url,{...init,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error("MACRO_HTTP_"+r.status);
 const reader=r.body?.getReader();if(!reader)throw Error("MACRO_BODY_MISSING");
 let bytes=0,raw="";const decoder=new TextDecoder("utf-8",{fatal:true});
 try{while(true){const p=await reader.read();if(p.done)break;bytes+=p.value.byteLength;if(bytes>1000000){void reader.cancel();throw Error("MACRO_BODY_TOO_LARGE");}raw+=decoder.decode(p.value,{stream:true});}return raw+decoder.decode();}finally{reader.releaseLock();}
}
/** Fixed official sources; explicit policy approval, current observations only.
 * One BLS batch plus one Treasury year (two Treasury years in early January).
 * Each source fails independently. No database or paid API credentials. */
export async function readUsMacroEvidence(options:{approvedRightsPolicyIds:readonly string[];transport?:typeof fetch;clock?:()=>Date}){
 const now=()=> (options.clock??(()=>new Date()))().toISOString();
 const start=now(),year=Number(start.slice(0,4)),transport=options.transport??fetch;
 const evidence:MacroEvidence[]=[],sources:{provider:string;status:"AVAILABLE"|"UNAVAILABLE"|"LICENSE_BLOCKED";reason:string|null}[]=[];
 const read=async(provider:string,policy:string,fn:()=>Promise<MacroEvidence[]>)=>{
   if(!options.approvedRightsPolicyIds.includes(policy)){sources.push({provider,status:"LICENSE_BLOCKED",reason:"RIGHTS_UNAPPROVED"});return;}
   try{const values=await fn();if(!values.length)throw Error("MACRO_EMPTY");evidence.push(...values);sources.push({provider,status:"AVAILABLE",reason:null});}
   catch(e){const code=e instanceof Error?e.message:"";sources.push({provider,status:"UNAVAILABLE",reason:/^MACRO_HTTP_[0-9]{3}$/.test(code)?code:"SOURCE_INVALID_OR_UNAVAILABLE"});}
 };
 await read("US_BLS",BLS_MACRO_POLICY,async()=>{
  const raw=await bounded(BLS,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify({seriesid:[CPI,UNEMPLOYMENT],startyear:String(year-1),endyear:String(year)})},transport);
  return parseBlsMacro(JSON.parse(raw),now());
 });
 await read("US_TREASURY",TREASURY_MACRO_POLICY,async()=>{
   const years=start.slice(5,7)==="01"&&Number(start.slice(8,10))<=7?[year-1,year]:[year];
   const values:MacroEvidence[]=[];
   for(const y of years){const raw=await bounded(treasuryUrl(y),{headers:{Accept:"text/csv"}},transport);values.push(...parseTreasuryMacro(raw,now(),y));}
   return values;
 });
 return {scope:"US_CURRENT_MACRO_RESEARCH" as const,observedAt:now(),sources,evidence};
}
