import type {UnverifiedImportReadback} from "../server/readOwnPortfolioImport";
import type {DynamicMarketQuote} from "../../market-data-core/dynamicMarketGateway";
import {currencyMinorDigits} from "../domain/money";
import {validMarketDate} from "../../market-data-core/identity";
import {observeDeclaredCash} from "./declaredCashObservation";
import {QUANTITY_UNIT} from "./portfolioImportDraft";
import {resolveDeclaredPosition} from "./resolveDeclaredPosition";

type Snapshot=Pick<UnverifiedImportReadback,"positions"|"baseCurrency"|"reportedCoverage"|"cashBalances">;
type Routes=Parameters<typeof resolveDeclaredPosition>[1];
type Match=Extract<ReturnType<typeof resolveDeclaredPosition>,{status:"IDENTITY_RESOLVED"}>;
type Close={issuerId:string;instrumentId:string;listingId:string;mic:string|null;currency:string;symbol:string;
 price:string;priceType:string;marketDate:string;observedAt:string;identityEvidenceIds:readonly string[]};
const decimal=(s:string)=>{
 if(typeof s!=="string"||!/^(?:0|[1-9][0-9]{0,19})(?:[.][0-9]{1,18})?$/.test(s))return null;
 const [a,b=""]=s.split("."),n=BigInt(a+b);
 return n>0n?{n,d:10n**BigInt(b.length)}:null;
};
const blocked=(reason:string)=>({reason,minor:null,marketDate:null});
// Index the server-owned registry once per pass. Keep every matching route so
// ambiguity is still rejected. Never send the declared ISIN to a provider.
function localResolver(routes:Routes,at:string){
 const index=new Map<string,Routes[number][]>();
 for(const route of routes){
  const ids=new Set(route.registry.flatMap(i=>i.identifiers.filter(x=>x.type==="ISIN").map(x=>x.value)));
  for(const id of ids){
   const rows=index.get(id)??[];rows.push(route);index.set(id,rows);
  }
 }
 return (line:Snapshot["positions"][number])=>{
  const rows=index.get(line.isin);
  if(!rows&&routes.length)return {status:"UNAVAILABLE" as const,reason:"ISIN_EVIDENCE_REQUIRED" as const};
  return resolveDeclaredPosition(line,rows??[],at);
 };
}
export function estimateDeclaration(snapshot:Snapshot,cutoff:string,routes:Routes,quotes:ReadonlyMap<string,Close>,
 fx:(currency:string)=>DynamicMarketQuote|null|undefined){
 const base=snapshot.baseCurrency,at=Date.parse(cutoff);
 if(!Number.isFinite(at)||new Date(at).toISOString()!==cutoff)throw Error("INVALID_CUTOFF");
 const resolve=localResolver(routes,cutoff);
 function position(line:Snapshot["positions"][number]){
  const m=resolve(line);
  if(m.status!=="IDENTITY_RESOLVED")return blocked(m.reason);
  const q=quotes.get(m.listingId);
  if(!q||q.instrumentId!==m.instrumentId||q.issuerId!==m.issuerId||q.listingId!==m.listingId||
   q.symbol!==m.route.candidate.listing?.ticker||q.currency!==line.quoteCurrency||q.mic!==line.mic||
   q.priceType!=="DAILY_CLOSE"||!q.identityEvidenceIds.length||
   !q.identityEvidenceIds.every(id=>m.identityEvidenceIds.includes(id)&&m.route.registry.some(i=>i.listingRef===m.listingId&&i.identifiers.some(e=>e.evidenceId===id&&e.scope==="LISTING"&&e.listingRef===m.listingId))))return blocked("QUOTE_UNAVAILABLE");
  const observed=Date.parse(q.observedAt);
  if(!validMarketDate(q.marketDate)||!Number.isFinite(observed)||new Date(observed).toISOString()!==q.observedAt||
    observed>at||at-observed>300000||q.marketDate>=q.observedAt.slice(0,10)||
    Date.parse(cutoff.slice(0,10))-Date.parse(q.marketDate)>4*86400000)return blocked("STALE");
  const isin=m.route.registry.flatMap(i=>i.identifiers).find(e=>e.type==="ISIN"&&e.value===line.isin&&m.identityEvidenceIds.includes(e.evidenceId));
  if(!isin||(isin.validity.validFrom&&q.marketDate<isin.validity.validFrom)||(isin.validity.validTo&&q.marketDate>=isin.validity.validTo))
    return blocked("ISIN_EVIDENCE_REQUIRED");
  const price=decimal(q.price);
  if(!price||line.quantityAtoms<=0n)return blocked("QUOTE_UNAVAILABLE");
  let rate={n:1n,d:1n};
  if(line.quoteCurrency!==base){
   const f=fx(line.quoteCurrency);
   const check=observeDeclaredCash({currency:line.quoteCurrency,minor:1n},base,cutoff,f);
   if(!f||check.status!=="INDICATIVE"||check.marketDate!==q.marketDate)return blocked("FX_UNALIGNED");
   const value=decimal(f.price);if(!value)return blocked("FX_UNALIGNED");
   rate=value;
  }
  const n=line.quantityAtoms*price.n*rate.n*10n**BigInt(currencyMinorDigits[base]);
  const d=QUANTITY_UNIT*price.d*rate.d;
  return {reason:"INDICATIVE",minor:((2n*n+d)/(2n*d)).toString(),marketDate:q.marketDate};
 }
 const lines=snapshot.positions.map(line=>({isin:line.isin,mic:line.mic,...position(line)}));
 const cash=snapshot.cashBalances.map(b=>observeDeclaredCash(b,base,cutoff,fx(b.currency)));
 const dates=new Set([...lines.map(x=>x.marketDate),...cash.map(x=>x.status==="INDICATIVE"?x.marketDate:null)].filter(Boolean));
 const values=[...lines.map(x=>x.minor),...cash.map(x=>x.estimatedMinor)];
 const reason=snapshot.reportedCoverage.cash!=="ASSERTED_COMPLETE"||snapshot.reportedCoverage.positions!=="ASSERTED_COMPLETE"?
  "INCOMPLETE":!values.length||values.includes(null)?"MISSING":dates.size>1?"DATES":"INDICATIVE";
 return {lines,reason,marketDate:dates.size===1?[...dates][0]:null,
  totalMinor:reason==="INDICATIVE"?values.reduce<bigint>((sum,v)=>sum+BigInt(v!),0n).toString():null};
}

// Resolve locally first. The reader receives only reviewed public routing data.
export async function collectCloses(snapshot:Snapshot,routes:Routes,at:string,
 read:(route:Match["route"])=>Promise<Close|null>){
 const out=new Map<string,Close>(),targets=new Map<string,Match["route"]>();
 const resolve=localResolver(routes,at);
 for(const line of snapshot.positions){
  const m=resolve(line);
  if(m.status==="IDENTITY_RESOLVED")targets.set(m.listingId,m.route);
 }
 for(const [id,route] of targets){
  const q=await read(route).catch(()=>null);
  if(q&&q.listingId===id)out.set(id,q);
 }
 return out;
}
