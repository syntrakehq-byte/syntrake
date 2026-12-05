import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecIssuerSnapshot } from "./secIssuerCatalog";

export const OPENFIGI_MAPPING_URL="https://api.openfigi.com/v3/mapping";
export const OPENFIGI_POLICY="openfigi-public-symbology-v1";
const time=z.iso.datetime({precision:3});
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
const hex=z.string().regex(/^[a-f0-9]{64}$/);
/** ISO 6166 checksum. A valid checksum is syntax, not identity proof. */
export function validIsin(s:string){
 if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(s))return false;
 const digits=[...s].map(c=>/[0-9]/.test(c)?c:String(c.charCodeAt(0)-55)).join("");
 let sum=0;for(let i=digits.length-1;i>=0;i--){const n=Number(digits[i])*((digits.length-1-i)%2?2:1);sum+=Math.floor(n/10)+n%10;}
 return sum%10===0;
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
 ticker:string;issuerCik:string;requestedMic:string;currency:"USD";secName:string;requestedIsin?:string;
 figi:Row|null;secHash:string;secObservedAt:string;observedAt:string;responseHash:string;authority:"NONE";
}>;
export function parseOpenFigiEvidence(sec:SecIssuerSnapshot,queries:readonly Query[],raw:string,observedAt:string):readonly Evidence[]{
 const jobs=validateQueries(sec,queries);time.parse(observedAt);
 const age=Date.parse(observedAt)-Date.parse(sec.observedAt);
 if(age<0||age>86400000||Buffer.byteLength(raw)>2000000)throw Error("OPENFIGI_OBSERVATION_INVALID");
 const response=z.array(z.unknown()).length(jobs.length).parse(JSON.parse(raw));
 const responseHash=createHash("sha256").update(raw).digest("hex");
 return jobs.map(({query:q,sec:r},i)=>{
  const base={status:"REVIEW_REQUIRED" as const,ticker:q.ticker,issuerCik:r.cik,requestedMic:q.mic,currency:q.currency,secName:r.name,
   secHash:sec.contentHash,secObservedAt:sec.observedAt,observedAt,responseHash,authority:"NONE" as const,...(q.isin?{requestedIsin:q.isin}:{})};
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

/** Both jobs must refer to the same observation and exact FIGI tuple.
 * The ISIN is an INPUT, not an identifier returned or independently assigned
 * by OpenFIGI. Both answers are from one provider; this is corroboration,
 * not independent certification of rights, venue, or canonical identity. */
export function compareIsinTickerEvidence(ticker:Evidence|undefined,isin:Evidence|undefined,expectedIsin:string){
 const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const,canonicalInstrumentId:null,canonicalListingId:null});
 if(!validIsin(expectedIsin)||!ticker||!isin||ticker.requestedIsin!==undefined||isin.requestedIsin!==expectedIsin||
 ticker.ticker!==isin.ticker||ticker.issuerCik!==isin.issuerCik||ticker.requestedMic!==isin.requestedMic||ticker.currency!==isin.currency||
 ticker.secHash!==isin.secHash||ticker.secObservedAt!==isin.secObservedAt||ticker.responseHash!==isin.responseHash||ticker.observedAt!==isin.observedAt)
  return unavailable("CROSS_QUERY_LINEAGE_MISMATCH");
 if(ticker.reason!=="SUPPORTING_MATCH"||isin.reason!=="SUPPORTING_MATCH"||!ticker.figi||!isin.figi)return unavailable("CROSS_QUERY_NOT_UNIQUE");
 if(JSON.stringify(ticker.figi)!==JSON.stringify(isin.figi))return unavailable("CROSS_QUERY_CONTRADICTION");
 const value={status:"CORROBORATED_RESEARCH" as const,authority:"NONE" as const,reason:null,
  ticker:ticker.ticker,issuerCik:ticker.issuerCik,requestedMic:ticker.requestedMic,currency:ticker.currency,requestedIsin:expectedIsin,
  figi:ticker.figi.figi,shareClassFIGI:ticker.figi.shareClassFIGI,compositeFIGI:ticker.figi.compositeFIGI,
  observedAt:ticker.observedAt,secHash:ticker.secHash,responseHash:ticker.responseHash,
  canonicalInstrumentId:null,canonicalListingId:null,limitations:["INPUT_ISIN_NOT_INDEPENDENTLY_ASSIGNED","SAME_PROVIDER_CROSS_QUERY","VENUE_AND_ALIAS_REVIEW_REQUIRED","REGISTRY_PROMOTION_REQUIRED"]};
 return {...value,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(value)).digest("hex")};
}
