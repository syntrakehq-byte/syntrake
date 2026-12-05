import {createHash} from "node:crypto";
import {z} from "zod";
import type {SecIssuerSnapshot} from "./secIssuerCatalog";
import {readOpenFigiEvidence} from "./openFigiEvidence";
import {compareCorroboratedCommonStockNames} from "./corroboratedCommonStockNames";
export const NASDAQ_DIRECTORY_URL="https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt";
const timestamp=z.iso.datetime({precision:3});
const date=z.iso.date();
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const header="Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares";
type Listing=Readonly<{ticker:string;securityName:string;category:string;testIssue:string;financialStatus:string;etf:string;nextShares:string}>;
export type NasdaqDirectory=Readonly<{sourceUri:typeof NASDAQ_DIRECTORY_URL;contentHash:string;observedAt:string;fileLocalTime:string;rows:readonly Listing[]}>;
function localTime(at:string){
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(at));
 const part=(type:string)=>parts.find(p=>p.type===type)?.value;
 return part("year")+"-"+part("month")+"-"+part("day")+"T"+part("hour")+":"+part("minute");
}
/** The footer is exchange-local, not a price timestamp or a publication vintage. */
export function parseNasdaqDirectory(raw:string,observedAt:string):NasdaqDirectory{
 timestamp.parse(observedAt);
 if(Buffer.byteLength(raw)>8_000_000)throw Error("NASDAQ_DIRECTORY_TOO_LARGE");
 const lines=raw.trimEnd().split(/\r?\n/);
 if(lines.length<3||lines.length>30000||lines[0]!==header)throw Error("NASDAQ_DIRECTORY_SCHEMA_INVALID");
 const footer=/^File Creation Time: ([0-9]{2})([0-9]{2})([0-9]{4})([0-9]{2}):([0-9]{2})\|{7}$/.exec(lines.at(-1)!);
 if(!footer)throw Error("NASDAQ_DIRECTORY_FOOTER_INVALID");
 const [,month,day,year,hour,minute]=footer, d=year+"-"+month+"-"+day;
 date.parse(d);
 const fileLocalTime=d+"T"+hour+":"+minute, now=localTime(observedAt);
 const age=(Date.parse(now.slice(0,10))-Date.parse(d))/86400000;
 if(Number(hour)>23||Number(minute)>59||fileLocalTime>now||age<0||age>4)throw Error("NASDAQ_DIRECTORY_STALE_OR_FUTURE");
 const rows:Listing[]=lines.slice(1,-1).map(line=>{
 const cells=line.split("|");
 const [ticker,securityName,category,testIssue,financialStatus,lot,etf,nextShares]=cells;
 if(cells.length!==8||!token.safeParse(ticker).success||!securityName||securityName.length>512||
 !["Q","G","S"].includes(category)||!["Y","N"].includes(testIssue)||!["N","D","E","Q","G","H","J","K"].includes(financialStatus)||
 !/^[0-9]{1,6}$/.test(lot)||Number(lot)<1||!["Y","N"].includes(etf)||!["Y","N"].includes(nextShares))throw Error("NASDAQ_DIRECTORY_ROW_INVALID");
 return {ticker,securityName,category,testIssue,financialStatus,etf,nextShares};
 });
 return {sourceUri:NASDAQ_DIRECTORY_URL,contentHash:createHash("sha256").update(raw).digest("hex"),observedAt,fileLocalTime,rows};
}
export async function readNasdaqDirectory(options:{transport?:typeof fetch;clock?:()=>Date}={}){
 const response=await (options.transport??fetch)(NASDAQ_DIRECTORY_URL,{headers:{Accept:"text/plain"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error("NASDAQ_DIRECTORY_HTTP_"+response.status);
 const reader=response.body?.getReader();if(!reader)throw Error("NASDAQ_DIRECTORY_BODY_MISSING");
 const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8_000_000){void reader.cancel();throw Error("NASDAQ_DIRECTORY_TOO_LARGE");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}
 finally{reader.releaseLock();}
 return parseNasdaqDirectory(raw,(options.clock??(()=>new Date()))().toISOString());
}
function key(s:string){return s.toUpperCase().replace(/[^A-Z0-9]+/g," ").trim().replace(/\s+/g," ").replace(/ CORPORATION$/," CORP").replace(/ INCORPORATED$/," INC");}
type Exclusion="NOT_NASDAQ"|"NO_DIRECTORY_MATCH"|"AMBIGUOUS_LISTING"|"TEST_OR_ABNORMAL_STATUS"|"OUTSIDE_INITIAL_SCOPE"|"ISSUER_NAME_MISMATCH";
type Candidate=Readonly<{ticker:string;cik:string;issuerName:string;mic:"XNGS";currency:null;securityName:string;status:"RESEARCH_CANDIDATE";authority:"NONE"}>;
/** A broad deterministic pre-screen, NOT a portfolio eligibility test. Initial
 * scope is plain common stock on Global Select, not ETFs or other securities.
 * No assumed currency, sole-class status, liquidity, broker access or ranking. */
export function screenNasdaqResearchUniverse(sec:SecIssuerSnapshot,directory:NasdaqDirectory,asOf:string){
 timestamp.parse(asOf);timestamp.parse(sec.observedAt);timestamp.parse(directory.observedAt);hash.parse(sec.contentHash);hash.parse(directory.contentHash);
 if(sec.sourceUri!=="https://www.sec.gov/files/company_tickers_exchange.json"||directory.sourceUri!==NASDAQ_DIRECTORY_URL)throw Error("RESEARCH_SOURCE_INVALID");
 if([sec.observedAt,directory.observedAt].some(x=>Date.parse(asOf)-Date.parse(x)<0||Date.parse(asOf)-Date.parse(x)>86400000))throw Error("RESEARCH_SOURCE_STALE_OR_FUTURE");
 const byTicker=new Map<string,Listing[]>();
 for(const row of directory.rows){const group=byTicker.get(row.ticker)??[];group.push(row);byTicker.set(row.ticker,group);}
 const candidates:Candidate[]=[];const rejected:Record<Exclusion,number>={NOT_NASDAQ:0,NO_DIRECTORY_MATCH:0,AMBIGUOUS_LISTING:0,TEST_OR_ABNORMAL_STATUS:0,OUTSIDE_INITIAL_SCOPE:0,ISSUER_NAME_MISMATCH:0};
 for(const row of sec.rows){
 if(row.exchange.toUpperCase()!=="NASDAQ"){rejected.NOT_NASDAQ++;continue;}
 const matches=byTicker.get(row.ticker)??[];
 if(!matches.length){rejected.NO_DIRECTORY_MATCH++;continue;}
 if(matches.length!==1){rejected.AMBIGUOUS_LISTING++;continue;}
 const listing=matches[0];
 if(listing.testIssue!=="N"||listing.financialStatus!=="N"){rejected.TEST_OR_ABNORMAL_STATUS++;continue;}
 const common=/^(.*?)\s+-\s+Common Stock$/i.exec(listing.securityName);
 if(listing.category!=="Q"||listing.etf!=="N"||listing.nextShares!=="N"||!common){rejected.OUTSIDE_INITIAL_SCOPE++;continue;}
 if(key(common[1])!==key(row.name)){rejected.ISSUER_NAME_MISMATCH++;continue;}
 candidates.push({ticker:row.ticker,cik:row.cik,issuerName:row.name,mic:"XNGS",currency:null,securityName:listing.securityName,status:"RESEARCH_CANDIDATE",authority:"NONE"});
 }
 return {status:"RESEARCH_ONLY" as const,asOf,secHash:sec.contentHash,nasdaqHash:directory.contentHash,
  candidates:candidates.sort((a,b)=>a.ticker<b.ticker?-1:a.ticker>b.ticker?1:0),rejected,canonicalPromotions:0};
}
/** Bounded enrichment only. USD is an explicit OpenFIGI filter, not an observed
 * trading currency. No loops that exhaust provider quotas. Caller supplies a
 * stable screening snapshot and cursor; never use order as investment ranking. */
export async function enrichNasdaqResearchBatch(sec:SecIssuerSnapshot,directory:NasdaqDirectory,asOf:string,options:{afterTicker?:string;limit?:number;transport?:typeof fetch;clock?:()=>Date}={}){
 const result=screenNasdaqResearchUniverse(sec,directory,asOf);
 const limit=z.number().int().min(1).max(10).parse(options.limit??10);
 const after=options.afterTicker===undefined?"":token.parse(options.afterTicker);
 const remaining=result.candidates.filter(x=>x.ticker>after);
 const batch=remaining.slice(0,limit);
 if(!batch.length)return {status:"RESEARCH_ONLY" as const,evidence:[],nextCursor:null,nasdaqHash:result.nasdaqHash,authority:"NONE" as const};
 const evidence=await readOpenFigiEvidence(sec,batch.map(x=>({ticker:x.ticker,mic:x.mic,currency:"USD" as const})),options);
 return {status:"RESEARCH_ONLY" as const,evidence,nextCursor:remaining.length>batch.length?batch.at(-1)!.ticker:null,nasdaqHash:result.nasdaqHash,authority:"NONE" as const};
}

/** Bind only a unique, current, screened common-stock association to its
 * matching FIGI observation. USD and XNGS remain query filters; the Market
 * provider must separately return the exact venue, currency and security.
 * This is weaker than ISIN cross-query corroboration and never canonical. */
const listingResearchBody=z.object({status:z.literal("SUPPORTING_LISTING_RESEARCH"),authority:z.literal("NONE"),
 ticker:token,issuerCik:z.string().regex(/^[0-9]{10}$/).refine(x=>x!=="0000000000"),
 issuerName:z.string().min(1).max(256),securityName:z.string().min(1).max(512),
 requestedMic:z.literal("XNGS"),currency:z.literal("USD"),secHash:hash,nasdaqHash:hash,
 responseHash:hash,screenedAt:timestamp,observedAt:timestamp,
 canonicalInstrumentId:z.null(),canonicalListingId:z.null()}).strict();
const listingResearchSchema=listingResearchBody.extend({revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict();
const digestListing=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function buildScreenedListingResearch(screen:ReturnType<typeof screenNasdaqResearchUniverse>,candidate:Candidate,
 identity:Awaited<ReturnType<typeof readOpenFigiEvidence>>[number]){
 if(screen.candidates.filter(c=>c.ticker===candidate.ticker).length!==1||
 screen.candidates.filter(c=>c.cik===candidate.cik).length!==1||
 !screen.candidates.some(c=>c.ticker===candidate.ticker&&c.cik===candidate.cik&&c.securityName===candidate.securityName&&c.issuerName===candidate.issuerName)||
 identity.status!=="REVIEW_REQUIRED"||identity.reason!=="SUPPORTING_MATCH"||identity.authority!=="NONE"||
 !identity.figi||identity.requestedIsin!==undefined||identity.ticker!==candidate.ticker||identity.issuerCik!==candidate.cik||
 identity.secName!==candidate.issuerName||identity.secHash!==screen.secHash||identity.requestedMic!==candidate.mic||
 identity.currency!=="USD"||identity.figi.ticker!==candidate.ticker||
 identity.figi.marketSector!=="Equity"||identity.figi.securityType2!=="Common Stock"||
 identity.observedAt<screen.asOf||Date.parse(identity.observedAt)-Date.parse(screen.asOf)>300000||
 compareCorroboratedCommonStockNames(candidate.issuerName,candidate.securityName).status!=="SUPPORTING_MATCH")return null;
 const v=listingResearchBody.safeParse({status:"SUPPORTING_LISTING_RESEARCH",authority:"NONE",
 ticker:candidate.ticker,issuerCik:candidate.cik,issuerName:candidate.issuerName,securityName:candidate.securityName,
 requestedMic:candidate.mic,currency:identity.currency,secHash:screen.secHash,nasdaqHash:screen.nasdaqHash,
 responseHash:identity.responseHash,screenedAt:screen.asOf,observedAt:identity.observedAt,canonicalInstrumentId:null,canonicalListingId:null});
 return v.success?{...v.data,revisionId:digestListing(v.data)}:null;
}
export function validateScreenedListingResearch(raw:unknown,at:string){
 const p=listingResearchSchema.safeParse(raw);
 if(!p.success||!timestamp.safeParse(at).success)return null;
 const {revisionId,...v}=p.data;
 if(revisionId!==digestListing(v)||v.screenedAt>v.observedAt||v.observedAt>at||
 Date.parse(at)-Date.parse(v.screenedAt)>300000||
 compareCorroboratedCommonStockNames(v.issuerName,v.securityName).status!=="SUPPORTING_MATCH")return null;
 return p.data;
}
