import {createHash} from "node:crypto";
import {z} from "zod";
import {normalizedIssuerName,screenNasdaqResearchUniverse,type NasdaqDirectory} from "./nasdaqResearchUniverse";
import {readOpenFigiEvidence} from "./openFigiEvidence";
import {SEC_CATALOG_URL,type SecIssuerSnapshot} from "./secIssuerCatalog";
export const OTHER_LISTED_URL="https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt";
const header="ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol";
const time=z.iso.datetime({precision:3}),day=z.iso.date(),hash=z.string().regex(/^[a-f0-9]{64}$/),ticker=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
type OtherRow={actSymbol:string;securityName:string;exchange:string;cqsSymbol:string;etf:string;testIssue:string;nasdaqSymbol:string};
export type OtherDirectory=Readonly<{sourceUri:typeof OTHER_LISTED_URL;observedAt:string;contentHash:string;rows:readonly OtherRow[]}>;
export function parseOtherListedDirectory(raw:string,observedAt:string):OtherDirectory{
 time.parse(observedAt);
 if(Buffer.byteLength(raw)>8000000)throw Error("OTHER_DIRECTORY_TOO_LARGE");
 const lines=raw.trimEnd().split(/\r?\n/);
 if(lines.length<3||lines.length>40000||lines[0]!==header)throw Error("OTHER_DIRECTORY_SCHEMA_INVALID");
 const f=/^File Creation Time: ([0-9]{2})([0-9]{2})([0-9]{4})([0-9]{2}):([0-9]{2})\|{6}$/.exec(lines.at(-1)!);
 if(!f)throw Error("OTHER_DIRECTORY_FOOTER_INVALID");
 const [,m,d,y,h,min]=f, date=y+"-"+m+"-"+d;day.parse(date);
 const local=new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(observedAt));
 const p=(k:string)=>local.find(x=>x.type===k)?.value;
 const current=p("year")+"-"+p("month")+"-"+p("day")+"T"+p("hour")+":"+p("minute");
 const age=(Date.parse(current.slice(0,10))-Date.parse(date))/86400000;
 if(Number(h)>23||Number(min)>59||date+"T"+h+":"+min>current||age<0||age>4)throw Error("OTHER_DIRECTORY_STALE_OR_FUTURE");
 const rows=lines.slice(1,-1).map(line=>{
  const cells=line.split("|"),[actSymbol,securityName,exchange,cqsSymbol,etf,lot,testIssue,nasdaqSymbol]=cells;
  if(cells.length!==8||![actSymbol,cqsSymbol,nasdaqSymbol].every(s=>s.length>0&&s.length<=32)||!securityName||securityName.length>512||!/^[A-Z]$/.test(exchange)||!["Y","N"].includes(etf)||!["Y","N"].includes(testIssue)||!/^\d{1,6}$/.test(lot)||Number(lot)<1)throw Error("OTHER_DIRECTORY_ROW_INVALID");
  return {actSymbol,securityName,exchange,cqsSymbol,etf,testIssue,nasdaqSymbol};
 });
 return {sourceUri:OTHER_LISTED_URL,observedAt,contentHash:createHash("sha256").update(raw).digest("hex"),rows};
}
export async function readOtherListedDirectory(options:{transport?:typeof fetch;clock?:()=>Date}={}){
 const res=await (options.transport??fetch)(OTHER_LISTED_URL,{headers:{Accept:"text/plain"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
 if(!res.ok)throw Error("OTHER_DIRECTORY_HTTP_"+res.status);
 const reader=res.body?.getReader();if(!reader)throw Error("OTHER_DIRECTORY_BODY_MISSING");
 const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8000000){void reader.cancel();throw Error("OTHER_DIRECTORY_TOO_LARGE");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
 return parseOtherListedDirectory(raw,(options.clock??(()=>new Date()))().toISOString());
}
type Candidate={ticker:string;cik:string;mic:"XNGS"|"XNYS";issuerName:string};
const cursorSchema=z.object({secHash:hash,directoryHash:hash,secObservedAt:time,directoryObservedAt:time,market:z.enum(["NASDAQ","NYSE"]),afterTicker:ticker}).strict();
type Cursor=z.infer<typeof cursorSchema>;
export function screenNyseCommonStock(sec:SecIssuerSnapshot,dir:OtherDirectory,asOf:string){
 time.parse(asOf);time.parse(sec.observedAt);time.parse(dir.observedAt);hash.parse(sec.contentHash);hash.parse(dir.contentHash);
 if(sec.sourceUri!==SEC_CATALOG_URL||dir.sourceUri!==OTHER_LISTED_URL||[sec.observedAt,dir.observedAt].some(x=>Date.parse(asOf)-Date.parse(x)<0||Date.parse(asOf)-Date.parse(x)>86400000))throw Error("NYSE_SCREEN_SOURCE_INVALID");
 const candidates:Candidate[]=[],rejected={NO_EXACT_SYMBOL:0,AMBIGUOUS:0,OUTSIDE_SCOPE:0,NAME_MISMATCH:0};
 const index=new Map<string,OtherRow[]>();
 for(const r of dir.rows){if(r.exchange!=="N")continue;const list=index.get(r.actSymbol)??[];list.push(r);index.set(r.actSymbol,list);}
 const source=sec.rows.filter(r=>r.exchange.toUpperCase()==="NYSE");
 for(const s of source){
  const matches=index.get(s.ticker)??[];
  if(!matches.length){rejected.NO_EXACT_SYMBOL++;continue;}
  if(matches.length!==1){rejected.AMBIGUOUS++;continue;}
  const r=matches[0];
  // Do not guess equivalence between CQS/ACT symbol conventions or share classes.
  const common=/^(.*?)\s+(?:-\s+)?Common Stock$/i.exec(r.securityName.trim());
  if(r.cqsSymbol!==s.ticker||r.nasdaqSymbol!==s.ticker||r.etf!=="N"||r.testIssue!=="N"||!common){rejected.OUTSIDE_SCOPE++;continue;}
  if(normalizedIssuerName(common[1])!==normalizedIssuerName(s.name)){rejected.NAME_MISMATCH++;continue;}
  candidates.push({ticker:s.ticker,cik:s.cik,issuerName:s.name,mic:"XNYS"});
 }
 return {candidates:candidates.sort((a,b)=>a.ticker<b.ticker?-1:a.ticker>b.ticker?1:0),rejected,sourceCount:source.length};
}
/** Both catalog and exchange directory must corroborate plain common stock.
 * Nasdaq currently covers Global Select only; other segments remain unclassified.
 * This is a conservative filter, not an investment score or canonical promotion. */
export async function discoverFilteredCommonStockBatch(sec:SecIssuerSnapshot,source:{market:"NASDAQ";directory:NasdaqDirectory}|{market:"NYSE";directory:OtherDirectory},options:{asOf:string;cursor?:Cursor;limit?:number;transport?:typeof fetch;clock?:()=>Date}){
 const screen=source.market==="NASDAQ"?screenNasdaqResearchUniverse(sec,source.directory,options.asOf):screenNyseCommonStock(sec,source.directory,options.asOf);
 const candidates:readonly Candidate[]=screen.candidates;
 const limit=z.number().int().min(1).max(10).parse(options.limit??10);
 const binding={secHash:sec.contentHash,directoryHash:source.directory.contentHash,secObservedAt:sec.observedAt,directoryObservedAt:source.directory.observedAt,market:source.market};
 const cursor=options.cursor===undefined?null:cursorSchema.parse(options.cursor);
 if(cursor&&(Object.entries(binding).some(([k,v])=>cursor[k as keyof typeof binding]!==v)||!candidates.some(r=>r.ticker===cursor.afterTicker)))throw Error("FILTERED_CURSOR_INVALID");
 const remaining=candidates.filter(r=>!cursor||r.ticker>cursor.afterTicker),batch=remaining.slice(0,limit);
 const shared={...(options.transport?{transport:options.transport}:{}),...(options.clock?{clock:options.clock}:{})};
 const evidence=batch.length?await readOpenFigiEvidence(sec,batch.map(r=>({ticker:r.ticker,mic:r.mic,currency:"USD" as const})),shared):[];
 if(evidence.length!==batch.length||evidence.some((e,i)=>e.ticker!==batch[i].ticker||e.issuerCik!==batch[i].cik||e.requestedMic!==batch[i].mic||Date.parse(e.observedAt)<Date.parse(options.asOf)||Date.parse(e.observedAt)-Date.parse(options.asOf)>300000))throw Error("FILTERED_EVIDENCE_INVALID");
 return {status:"REVIEW_REQUIRED" as const,authority:"NONE" as const,market:source.market,eligibleForIdentityReview:candidates.length,rejected:screen.rejected,
  rows:batch.map((candidate,i)=>({candidate,evidence:evidence[i],canonicalIdentity:null,valuationReady:false})),
  nextCursor:remaining.length>batch.length?{...binding,afterTicker:batch.at(-1)!.ticker}:null};
}
