import { createHash } from "node:crypto";
import { z } from "zod";
import { statementSchema, type AnnualStatement } from "./annualStatement";
import { validateEnvelope, type DataEnvelope } from "./contracts";
import { collectCapitalFacts, type SecCapitalInventory } from "./secCapitalFacts";

export const SEC_ANNUAL_POLICY = "sec-public-filing-facts-current-read-v1";
const mappingSchema = z.object({issuerId:z.uuid(),cik:z.string().regex(/^[0-9]{10}$/).refine(x=>x!=="0000000000"),
  reportingCurrency:z.literal("USD"),identityEvidence:z.string().min(1).max(256)}).strict();
type Mapping=z.infer<typeof mappingSchema>;
type Obj=Record<string,unknown>;
function obj(x:unknown):Obj {return x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Obj:{};}
const day=z.iso.date();
const time=z.iso.datetime({precision:3});
const accession=z.string().regex(/^[0-9]{10}-[0-9]{2}-[0-9]{6}$/);
export type SecFiling={accn:string;reportDate:string;filed:string;acceptedAt:string;form:string};
type Filing=SecFiling;
function cikMatches(x:unknown,cik:string){return (typeof x==="number"&&Number.isSafeInteger(x)||typeof x==="string"&&/^[0-9]{1,10}$/.test(x))&&String(x).padStart(10,"0")===cik;}
function filing(submissions:unknown,cik:string,observedAt:string,includeQuarterly=false):Filing{
  const root=obj(submissions);
  if(!cikMatches(root.cik,cik))throw Error("SEC_IDENTITY_MISMATCH");
  const recent=obj(obj(root.filings).recent);
  const fields=["accessionNumber","reportDate","filingDate","acceptanceDateTime","form"] as const;
  const count=Array.isArray(recent.form)?recent.form.length:0;
  if(count===0||count>10000||!fields.every(k=>Array.isArray(recent[k])&&(recent[k] as unknown[]).length===count))throw Error("SEC_FILINGS_INVALID");
  const records:Filing[]=[];
  for(let i=0;i<count;i++){
    const [accn,reportDate,filed,acceptedAt,form]=fields.map(k=>(recent[k] as unknown[])[i]);
    if(form!=="10-K"&&form!=="10-K/A"&&!(includeQuarterly&&(form==="10-Q"||form==="10-Q/A")))continue;
    if(!accession.safeParse(accn).success||!day.safeParse(reportDate).success||!day.safeParse(filed).success||typeof acceptedAt!=="string"||
       !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,3})?Z$/.test(acceptedAt)||
       !Number.isFinite(Date.parse(acceptedAt))||Date.parse(acceptedAt)>Date.parse(observedAt)||
       String(reportDate)>String(filed)||String(filed)>observedAt.slice(0,10))throw Error("SEC_FILING_TIME_INVALID");
    records.push({accn:String(accn),reportDate:String(reportDate),filed:String(filed),acceptedAt:new Date(acceptedAt).toISOString(),form});
  }
  records.sort((a,b)=>b.reportDate.localeCompare(a.reportDate)||b.acceptedAt.localeCompare(a.acceptedAt));
  const latest=records[0];if(!latest||(latest.form!=="10-K"&&!(includeQuarterly&&latest.form==="10-Q")))throw Error("SEC_LATEST_FILING_UNRESOLVED");
  return latest;
}
const revenueTags=["RevenueFromContractWithCustomerExcludingAssessedTax","Revenues","SalesRevenueNet"] as const;
const durationTags=[...revenueTags,"OperatingIncomeLoss","NetIncomeLoss","NetCashProvidedByUsedInOperatingActivities","PaymentsToAcquirePropertyPlantAndEquipment"];
function rows(gaap:Obj,tag:string,f:Filing):Obj[]{
  const unit=obj(obj(gaap[tag]).units).USD;
  if(!Array.isArray(unit)||unit.length>20000)return [];
  return unit.map(obj).filter(x=>x.accn===f.accn&&x.form===f.form&&x.filed===f.filed);
}
function days(start:string,end:string){return (Date.parse(end)-Date.parse(start))/86400000+1;}
function starts(gaap:Obj,f:Filing,end:string){
  return [...new Set(durationTags.flatMap(tag=>rows(gaap,tag,f)).filter(x=>x.end===end&&day.safeParse(x.start).success&&days(String(x.start),end)>=350&&days(String(x.start),end)<=380).map(x=>String(x.start)))];
}
function value(gaap:Obj,tags:readonly string[],f:Filing,start:string|null,end:string,nonnegative=false):string|null{
  const matches=tags.flatMap(tag=>rows(gaap,tag,f)).filter(x=>x.end===end&&(start===null?x.start===undefined:x.start===start));
  if(!matches.length||matches.some(x=>typeof x.val!=="number"||!Number.isSafeInteger(x.val)||(nonnegative&&x.val<0)))return null;
  const values=[...new Set(matches.map(x=>String(x.val)))];
  return values.length===1?values[0]:null;
}
type Evidence=Readonly<{current:DataEnvelope<AnnualStatement>;prior:DataEnvelope<AnnualStatement>|null;accession:string;filingAcceptedAt:string;observedAt:string;capital:SecCapitalInventory|null}>;
/** Caller must supply a server-reviewed issuer/CIK mapping, never a ticker guess or client-supplied identity. */
export function normalizeSecAnnualStatements(companyFacts:unknown,submissions:unknown,mapping:Mapping,observedAt:string):Evidence{
  const m=mappingSchema.parse(mapping);time.parse(observedAt);
  const root=obj(companyFacts);
  if(!cikMatches(root.cik,m.cik))throw Error("SEC_IDENTITY_MISMATCH");
  const f=filing(submissions,m.cik,observedAt);
  const gaap=obj(obj(root.facts)["us-gaap"]);
  const currentStarts=starts(gaap,f,f.reportDate);
  if(currentStarts.length!==1)throw Error("SEC_ANNUAL_PERIOD_UNRESOLVED");
  const make=(start:string,end:string):DataEnvelope<AnnualStatement>=>{
    const v=(tags:readonly string[],instant=false,positive=false)=>value(gaap,tags,f,instant?null:start,end,positive);
    const statement=statementSchema.parse({issuerId:m.issuerId,reportingCurrency:m.reportingCurrency,accountingBasis:"US_GAAP",
      periodStart:start,periodEnd:end,periodKind:"ANNUAL",scope:"CONSOLIDATED",
      revenue:v(revenueTags),operatingIncome:v(["OperatingIncomeLoss"]),netIncome:v(["NetIncomeLoss"]),
      operatingCashFlow:v(["NetCashProvidedByUsedInOperatingActivities"]),capexOutflow:v(["PaymentsToAcquirePropertyPlantAndEquipment"],false,true),
      currentAssets:v(["AssetsCurrent"],true,true),currentLiabilities:v(["LiabilitiesCurrent"],true,true),
      // Do not infer total debt from potentially overlapping or incomplete subtotals.
      totalDebt:null,cashAndEquivalents:v(["CashAndCashEquivalentsAtCarryingValue"],true,true)});
    const revisionId="sha256:"+createHash("sha256").update(JSON.stringify([m.cik,f.accn,statement])).digest("hex");
    return validateEnvelope({status:"AVAILABLE",value:statement,revisionId,schemaVersion:"1.0",
      // Current observation only: the API is mutable and cannot establish historical knowledge.
      publishedAt:observedAt,firstSeenAt:observedAt,ingestedAt:observedAt,asKnownAt:observedAt,
      sourceRefs:[{provider:"SEC_EDGAR",originalSourceId:f.accn,requestId:null,
        sourceDocumentUri:"https://www.sec.gov/Archives/edgar/data/"+String(Number(m.cik))+"/"+f.accn.replaceAll("-","")+"/"+f.accn+"-index.htm"}],
      quality:{flags:[],coverage:"FULL"},rights:{policyId:SEC_ANNUAL_POLICY,display:true,retentionUntil:null}},
      (x):x is AnnualStatement=>statementSchema.safeParse(x).success);
  };
  const start=currentStarts[0];
  const priorEnd=new Date(Date.parse(start)-86400000).toISOString().slice(0,10);
  const priorStarts=starts(gaap,f,priorEnd);
  let capital:SecCapitalInventory|null=null;
  try { capital=collectCapitalFacts(root,m,filing(submissions,m.cik,observedAt,true),observedAt); } catch { /* No fallback to old capital or guessed facts. */ }
  return {current:make(start,f.reportDate),prior:priorStarts.length===1?make(priorStarts[0],priorEnd):null,
    accession:f.accn,filingAcceptedAt:f.acceptedAt,observedAt,capital};
}
type Transport=(url:string,init:RequestInit)=>Promise<Response>;
async function readJson(url:string,ua:string,transport:Transport):Promise<unknown>{
  const response=await transport(url,{headers:{"User-Agent":ua,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error("SEC_HTTP_"+response.status);
  const reader=response.body?.getReader();if(!reader)throw Error("SEC_BODY_MISSING");
  const decoder=new TextDecoder();let size=0,raw="";
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
    if(size>24_000_000){void reader.cancel();throw Error("SEC_BODY_TOO_LARGE");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}
  finally{reader.releaseLock();}
  return JSON.parse(raw);
}
/** Bounded current-time read; two fixed-host requests, no retries, no database writes. */
export async function readSecAnnualStatements(mapping:Mapping,options:{userAgent:string;transport?:Transport;clock?:()=>Date}):Promise<Evidence>{
  const m=mappingSchema.parse(mapping);
  if(!/^[A-Za-z0-9 ._/-]{3,100} [A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/.test(options.userAgent))throw Error("SEC_USER_AGENT_REQUIRED");
  const transport=options.transport??fetch;
  const submissions=await readJson("https://data.sec.gov/submissions/CIK"+m.cik+".json",options.userAgent,transport);
  await new Promise(resolve=>setTimeout(resolve,150));
  const facts=await readJson("https://data.sec.gov/api/xbrl/companyfacts/CIK"+m.cik+".json",options.userAgent,transport);
  return normalizeSecAnnualStatements(facts,submissions,m,(options.clock??(()=>new Date()))().toISOString());
}
