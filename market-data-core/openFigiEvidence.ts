import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecIssuerSnapshot } from "./secIssuerCatalog";

export const OPENFIGI_MAPPING_URL="https://api.openfigi.com/v3/mapping";
export const OPENFIGI_POLICY="openfigi-public-symbology-v1";
const time=z.iso.datetime({precision:3});
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
const hex=z.string().regex(/^[a-f0-9]{64}$/);
function validIsin(s:string){
 if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(s))return false;
 const expanded=[...s].map(x=>/[0-9]/.test(x)?x:String(x.charCodeAt(0)-55)).join("");
 let total=0;[...expanded].reverse().forEach((x,i)=>{const n=Number(x)*(i%2===0?1:2);total+=Math.floor(n/10)+n%10;});
 return total%10===0;
}
const querySchema=z.object({ticker:token,mic:z.enum(["XNAS","XNGS","XNYS"]),currency:z.literal("USD"),isin:z.string().refine(validIsin).optional()}).strict();
type Query=z.infer<typeof querySchema>;
/** ISO 6166-style Luhn check for FIGI's distinct mod-10 alphabet mapping. */
function validFigi(s:string){
 if(!/^[B-DF-HJ-NP-TV-Z]{2}G[B-DF-HJ-NP-TV-Z0-9]{8}[0-9]$/.test(s)||["BS","BM","GG","GB","GH","KY","VG"].includes(s.slice(0,2)))return false;
 let sum=0;
 for(let i=0;i<11;i++){const c=s[i];const n=Number(/[0-9]/.test(c)?c:c.charCodeAt(0)-55)*(i%2===0?1:2);sum+=Math.floor(n/10)+n%10;}
 return (10-sum%10)%10===Number(s[11]);
}
const figi=z.string().refine(validFigi);
const rowSchema=z.object({
 figi,shareClassFIGI:figi,compositeFIGI:figi,ticker:token,name:z.string().min(1).max(256),
 exchCode:z.string().min(1).max(32),marketSector:z.literal("Equity"),
 securityType2:z.literal("Common Stock")
});
type Row=z.infer<typeof rowSchema>;
function nameKey(s:string){
 // Conservative formatting normalization only, no fuzzy or substring matching.
 return s.toUpperCase().replace(/[^A-Z0-9]+/g," ").trim().replace(/\s+/g," ");
}
function validateQueries(sec:SecIssuerSnapshot,queries:readonly Query[]){
 time.parse(sec.observedAt);hex.parse(sec.contentHash);
 if(sec.sourceUri!=="https://www.sec.gov/files/company_tickers_exchange.json"||queries.length<1||queries.length>10)throw Error("OPENFIGI_REQUEST_INVALID");
 const parsed=queries.map(q=>querySchema.parse(q));
 if(new Set(parsed.map(q=>q.ticker+":"+q.mic+":"+(q.isin??"TICKER"))).size!==parsed.length)throw Error("OPENFIGI_DUPLICATE_JOB");
 return parsed.map(q=>{
  const rows=sec.rows.filter(r=>r.ticker===q.ticker);
  // SEC venue names are corroboration only, not a general MIC conversion.
  const expected=q.mic==="XNYS"?"NYSE":"NASDAQ";
  if(rows.length!==1||rows[0].exchange.toUpperCase()!==expected||!/^[0-9]{10}$/.test(rows[0].cik)||rows[0].cik==="0000000000")throw Error("OPENFIGI_SEC_ASSOCIATION_UNRESOLVED");
  return {query:q,sec:rows[0]};
 });
}
type Evidence=Readonly<{
 status:"REVIEW_REQUIRED";reason:"SUPPORTING_MATCH"|"NO_MATCH"|"AMBIGUOUS"|"CONTRADICTION"|"PROVIDER_ERROR";
 ticker:string;issuerCik:string;requestedMic:string;currency:"USD";secName:string;
 figi:Row|null;requestedIsin?:string;secHash:string;secObservedAt:string;observedAt:string;responseHash:string;authority:"NONE";
}>;
export function parseOpenFigiEvidence(sec:SecIssuerSnapshot,queries:readonly Query[],raw:string,observedAt:string):readonly Evidence[]{
 const jobs=validateQueries(sec,queries);time.parse(observedAt);
 const age=Date.parse(observedAt)-Date.parse(sec.observedAt);
 if(age<0||age>86400000||Buffer.byteLength(raw)>2000000)throw Error("OPENFIGI_OBSERVATION_INVALID");
 const response=z.array(z.unknown()).length(jobs.length).parse(JSON.parse(raw));
 const responseHash=createHash("sha256").update(raw).digest("hex");
 return jobs.map(({query:q,sec:r},i)=>{
  const base={status:"REVIEW_REQUIRED" as const,ticker:q.ticker,issuerCik:r.cik,requestedMic:q.mic,currency:q.currency,secName:r.name,
   ...(q.isin?{requestedIsin:q.isin}:{}),secHash:sec.contentHash,secObservedAt:sec.observedAt,observedAt,responseHash,authority:"NONE" as const};
  const item=z.object({data:z.array(z.unknown()).max(2000).optional(),warning:z.string().optional(),error:z.string().optional()}).safeParse(response[i]);
  if(!item.success)return {...base,reason:"PROVIDER_ERROR",figi:null};
  const v=item.data;
  if(v.error!==undefined)return {...base,reason:"PROVIDER_ERROR",figi:null};
  if(v.warning!==undefined)return {...base,reason:"NO_MATCH",figi:null};
  if(!v.data)return {...base,reason:"PROVIDER_ERROR",figi:null};
  if(v.data.length===0)return {...base,reason:"NO_MATCH",figi:null};
  const rows=v.data.map(x=>rowSchema.safeParse(x));
  // Do not filter away competing classes or malformed rows to manufacture uniqueness.
  if(rows.some(x=>!x.success))return {...base,reason:"CONTRADICTION",figi:null};
  const matches=rows.flatMap(x=>x.success?[x.data]:[]);
  if(matches.some(x=>x.ticker!==q.ticker||nameKey(x.name)!==nameKey(r.name)))return {...base,reason:"CONTRADICTION",figi:null};
  const unique=[...new Map(matches.map(x=>[JSON.stringify(x),x])).values()];
  if(unique.length!==1)return {...base,reason:"AMBIGUOUS",figi:null};
  // The result is a supporting mapping from a ticker/MIC request, NOT proof
  // of canonical issuer linkage, currency, venue membership or vendor alias.
  return {...base,reason:"SUPPORTING_MATCH",figi:unique[0]};
 });
}
/** Single bounded unauthenticated batch (<=10), no retry, no secret, no writes. */
export async function readOpenFigiEvidence(sec:SecIssuerSnapshot,queries:readonly Query[],options:{transport?:typeof fetch;clock?:()=>Date}={}){
 const jobs=validateQueries(sec,queries);
 const body=JSON.stringify(jobs.map(({query:q})=>({idType:q.isin?"ID_ISIN":"TICKER",idValue:q.isin??q.ticker,micCode:q.mic,currency:q.currency,marketSecDes:"Equity",securityType2:"Common Stock"})));
 const res=await (options.transport??fetch)(OPENFIGI_MAPPING_URL,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},body,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
 if(!res.ok)throw Error("OPENFIGI_HTTP_"+res.status);
 const reader=res.body?.getReader();if(!reader)throw Error("OPENFIGI_BODY_MISSING");
 const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>2000000){void reader.cancel();throw Error("OPENFIGI_BODY_TOO_LARGE");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}
 finally{reader.releaseLock();}
 return parseOpenFigiEvidence(sec,queries,raw,(options.clock??(()=>new Date()))().toISOString());
}

/** Independently reported ISIN vs ticker crosswalk. Matching all three FIGI
 * levels is required, not just matching the company name. No registry writes. */
export function corroborateOpenFigiCrosswalk(ticker:Evidence,isin:Evidence){
 const a=ticker.figi,b=isin.figi;
 if(ticker.requestedIsin!==undefined||!isin.requestedIsin||!validIsin(isin.requestedIsin)||
   ticker.reason!=="SUPPORTING_MATCH"||isin.reason!=="SUPPORTING_MATCH"||!a||!b||
   ticker.ticker!==isin.ticker||ticker.issuerCik!==isin.issuerCik||ticker.requestedMic!==isin.requestedMic||
   ticker.currency!==isin.currency||ticker.secHash!==isin.secHash||ticker.secObservedAt!==isin.secObservedAt||
   Math.abs(Date.parse(ticker.observedAt)-Date.parse(isin.observedAt))>300000||
   a.figi!==b.figi||a.shareClassFIGI!==b.shareClassFIGI||a.compositeFIGI!==b.compositeFIGI||a.exchCode!==b.exchCode)
   return {status:"UNAVAILABLE" as const,authority:"NONE" as const};
 return {status:"CORROBORATED_FOR_REVIEW" as const,authority:"NONE" as const,ticker:ticker.ticker,cik:ticker.issuerCik,
   isin:isin.requestedIsin,listingFigi:a.figi,shareClassFigi:a.shareClassFIGI,compositeFigi:a.compositeFIGI,
   requestedMic:ticker.requestedMic,currencyFilter:ticker.currency,secHash:ticker.secHash,
   responseHashes:[ticker.responseHash,isin.responseHash],observedAt:isin.observedAt};
}
