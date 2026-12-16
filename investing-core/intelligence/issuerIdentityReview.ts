import {createHash} from "node:crypto";
import {z} from "zod";
import type {SecIssuerSnapshot} from "../../market-data-core/secIssuerCatalog";
import {screenNasdaqResearchUniverse,type NasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {screenNyseCommonStock,type OtherDirectory} from "../../market-data-core/filteredCommonStockDiscovery";
import {readOpenFigiEvidence,corroborateOpenFigiCrosswalk} from "../../market-data-core/openFigiEvidence";
import {planIssuerPage} from "./issuerQueue";

const day=z.iso.date(),time=z.iso.datetime({precision:3});
export const publicIdentities=z.object({
 sourceUri:z.literal("https://www.sec.gov/Archives/edgar/data/919160/000139834426020820/primary_doc.xml"),
 hash:z.string().regex(/^[a-f0-9]{64}$/),observedAt:time,reportDate:day,
 rows:z.array(z.object({ticker:z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),
  isin:z.string().regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/),name:z.string().min(1).max(256),currency:z.literal("USD")}).strict()).min(1).max(10000)
}).strict();

const nameKey=(name:string)=>name.toUpperCase().replace(/[^A-Z0-9]+/g," ").trim();
/** Internal trusted SEC reader only. No listing can be promoted by these comparisons. */
export async function reviewNewIssuerIdentities(sec:SecIssuerSnapshot,nd:NasdaqDirectory,ny:OtherDirectory,raw:unknown,
 options:{asOf:string;registeredCiks:ReadonlySet<string>;cursor?:{snapshot:string;offset:number};transport?:typeof fetch;clock?:()=>Date}){
 const evidence=publicIdentities.parse(raw),at=time.parse(options.asOf);
 const age=(Date.parse(at.slice(0,10))-Date.parse(evidence.reportDate))/86400000;
 if(age<0||age>120||at<evidence.observedAt||Date.parse(at)-Date.parse(evidence.observedAt)>300000)
   throw Error("NPORT_STALE");
 const ids=new Map(evidence.rows.map(r=>[r.ticker,r]));
 if(ids.size!==evidence.rows.length||new Set(evidence.rows.map(r=>r.isin)).size!==ids.size)
   throw Error("NPORT_AMBIGUOUS");
 const eligible=(c:{ticker:string;cik:string;issuerName:string})=>{
   const row=ids.get(c.ticker);
   return row&&!options.registeredCiks.has(c.cik)&&nameKey(row.name)===nameKey(c.issuerName);
 };
 const a=screenNasdaqResearchUniverse(sec,nd,at).candidates.filter(eligible);
 const b=screenNyseCommonStock(sec,ny,at).candidates.filter(eligible);
 const page=planIssuerPage(a,b,[sec.contentHash,nd.contentHash,ny.contentHash,evidence.hash],options.cursor);
 const jobs=page.items.map(i=>({ticker:i.ticker,mic:i.mic,currency:"USD" as const}));
 const response=jobs.length?await readOpenFigiEvidence(sec,[...jobs,...jobs.map(j=>({...j,isin:ids.get(j.ticker)!.isin}))],
  {...(options.clock?{clock:options.clock}:{}),...(options.transport?{transport:options.transport}:{})}):[];
 const rows=page.items.map((item,index)=>{
   const first=response[index],second=response[index+jobs.length];
   const identity=corroborateOpenFigiCrosswalk(first,second);
   const elapsed=Date.parse(first.observedAt)-Date.parse(evidence.observedAt);
   if(identity.status!=="CORROBORATED_FOR_REVIEW"||identity.cik!==item.cik||
     first.observedAt<at||elapsed>300000||second.observedAt!==first.observedAt)
     return {...item,status:"REVIEW_REQUIRED" as const,reasons:[first.reason,second.reason],authority:"NONE" as const};
   const record={...identity,nportHash:evidence.hash,nportObservedAt:evidence.observedAt,
     reportDate:evidence.reportDate,sourceUri:evidence.sourceUri,snapshot:page.snapshot,valuationReady:false as const};
   return {...record,revisionId:createHash("sha256").update(JSON.stringify(record)).digest("hex")};
 });
 return {rows,eligible:page.total,nextCursor:page.next,canonicalPromotions:0 as const};
}
