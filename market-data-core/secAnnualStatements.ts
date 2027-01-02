import { createHash } from "node:crypto";
import { z } from "zod";
import { annualFactsSchema, statementSchema, annualSupplementSchema, annualCapitalEfficiencySchema, type AnnualFacts, type AnnualStatement, type AnnualSupplement, type AnnualCapitalEfficiency, annualProjectionDriverSchema, type AnnualProjectionDriver } from "./annualStatement";
import { validateEnvelope, type DataEnvelope } from "./contracts";
import {collectAnnualCapitalResearch,type AnnualCapitalResearchEvidence} from "./secAnnualCapitalResearch";
import { collectCapitalFacts, collectIssuerCapitalFacts, type SecCapitalInventory, type SecIssuerCapitalInventory } from "./secCapitalFacts";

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
function rows(gaap:Obj,tag:string,f:Filing,unitName="USD"):Obj[]{
  const unit=obj(obj(gaap[tag]).units)[unitName];
  if(!Array.isArray(unit)||unit.length>20000)return [];
  return unit.map(obj).filter(x=>x.accn===f.accn&&x.form===f.form&&x.filed===f.filed);
}
function days(start:string,end:string){return (Date.parse(end)-Date.parse(start))/86400000+1;}
function starts(gaap:Obj,f:Filing,end:string){
  return [...new Set(durationTags.flatMap(tag=>rows(gaap,tag,f)).filter(x=>x.end===end&&day.safeParse(x.start).success&&days(String(x.start),end)>=350&&days(String(x.start),end)<=380).map(x=>String(x.start)))];
}
function value(gaap:Obj,tags:readonly string[],f:Filing,start:string|null,end:string,nonnegative=false,unitName="USD"):string|null{
  const matches=tags.flatMap(tag=>rows(gaap,tag,f,unitName)).filter(x=>x.end===end&&(start===null?x.start===undefined:x.start===start));
  if(!matches.length||matches.some(x=>typeof x.val!=="number"||!Number.isSafeInteger(x.val)||(nonnegative&&x.val<0)))return null;
  const values=[...new Set(matches.map(x=>String(x.val)))];
  return values.length===1?values[0]:null;
}
export type AnnualFactStatus="AVAILABLE"|"MISSING"|"CONFLICT"|"INVALID";
type ReportedFact=Readonly<{tag:string;status:AnnualFactStatus;value:string|null}>;
export type AnnualCashFlowFactEvidence=Readonly<{scope:"SEC_ANNUAL_CASH_FLOW_REVIEW";authority:"NONE";cik:string;accession:string;observedAt:string;periodStart:string;periodEnd:string;revisionId:string;facts:readonly ReportedFact[]}>;
export const cashFlowReviewTags=[
 "NetCashProvidedByUsedInOperatingActivities","PaymentsToAcquirePropertyPlantAndEquipment",
 "PaymentsToAcquireProductiveAssets","PaymentsToAcquireIntangibleAssets",
 "OperatingIncomeLoss","GrossProfit","RevenueFromContractWithCustomerExcludingAssessedTax","Revenues","SalesRevenueNet"
] as const;
function inspectAnnualCashFlowFacts(gaap:Obj,f:Filing,cik:string,observedAt:string,periodStart:string):AnnualCashFlowFactEvidence{
 const facts:ReportedFact[]=cashFlowReviewTags.map(tag=>{
  const m=rows(gaap,tag,f).filter(x=>x.start===periodStart&&x.end===f.reportDate);
  if(!m.length)return {tag,status:"MISSING",value:null};
  if(m.some(x=>typeof x.val!=="number"||!Number.isSafeInteger(x.val)||(tag.startsWith("PaymentsToAcquire")&&x.val<0)))return {tag,status:"INVALID",value:null};
  const v=[...new Set(m.map(x=>String(x.val)))];
  return v.length===1?{tag,status:"AVAILABLE",value:v[0]}:{tag,status:"CONFLICT",value:null};
 });
 return {scope:"SEC_ANNUAL_CASH_FLOW_REVIEW",authority:"NONE",cik,accession:f.accn,observedAt,periodStart,periodEnd:f.reportDate,facts,
  revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(["SEC_ANNUAL_CASH_FLOW_REVIEW_V1",cik,f.accn,periodStart,f.reportDate,facts])).digest("hex")};
}

export type SecIndustryEvidence=Readonly<{scope:"SEC_CURRENT_ISSUER_CLASSIFICATION";authority:"NONE";cik:string;observedAt:string;sic:string|null;description:string|null;revisionId:string;sourceUri:string;status:"REPORTED"|"UNAVAILABLE"}>;
/** Current SEC issuer classification, NOT a historical classification or proof
 * that every subsidiary belongs to the same industry. No inference from names. */
function extractIndustry(submissions:unknown,cik:string,observedAt:string):SecIndustryEvidence{
 const s=obj(submissions);
 const sic=typeof s.sic==="string"&&/^[0-9]{4}$/.test(s.sic)&&s.sic!=="0000"?s.sic:null;
 const desc=typeof s.sicDescription==="string"&&s.sicDescription.trim().length>0&&s.sicDescription.length<=256&&!/[\x00-\x1f]/.test(s.sicDescription)?s.sicDescription.trim():null;
 const valid=!!sic&&!!desc;
 const evidence={scope:"SEC_CURRENT_ISSUER_CLASSIFICATION" as const,authority:"NONE" as const,cik,observedAt,sic:valid?sic:null,description:valid?desc:null,
  sourceUri:"https://data.sec.gov/submissions/CIK"+cik+".json",status:valid?"REPORTED" as const:"UNAVAILABLE" as const};
 return {...evidence,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(evidence)).digest("hex")};
}

type AnnualSupplementEvidence=Readonly<{schemaVersion:"1.0";current:AnnualSupplement;prior:AnnualSupplement|null;revisionId:string;scope:"SEC_ANNUAL_SUPPLEMENT";authority:"NONE"}>;
type CapitalEfficiencyEvidence=Readonly<{schemaVersion:"1.0";current:AnnualCapitalEfficiency;prior:AnnualCapitalEfficiency|null;revisionId:string;scope:"SEC_ANNUAL_CAPITAL_EFFICIENCY";authority:"NONE"}>;
type ProjectionHistory=Readonly<{scope:"SEC_CURRENT_FILING_COMPARATIVES";authority:"NONE";observedAt:string;accession:string;revisionId:string;periods:readonly AnnualProjectionDriver[]}>;
type Evidence=Readonly<{current:DataEnvelope<AnnualStatement>;prior:DataEnvelope<AnnualStatement>|null;accession:string;filingAcceptedAt:string;observedAt:string;capital:SecCapitalInventory|null;supplement:AnnualSupplementEvidence;capitalEfficiency:CapitalEfficiencyEvidence;projectionHistory:ProjectionHistory;cashFlowFactEvidence:AnnualCashFlowFactEvidence;industry:SecIndustryEvidence;annualCapitalResearch:AnnualCapitalResearchEvidence}>;
/** Shared extraction keyed only by official SEC issuer identity. */
function extractAnnualFacts(companyFacts:unknown,submissions:unknown,cik:string,observedAt:string){
  if(!/^[0-9]{10}$/.test(cik)||cik==="0000000000")throw Error("SEC_CIK_INVALID");
  time.parse(observedAt);
  const root=obj(companyFacts);
  if(!cikMatches(root.cik,cik))throw Error("SEC_IDENTITY_MISMATCH");
  const f=filing(submissions,cik,observedAt);
  const gaap=obj(obj(root.facts)["us-gaap"]);
  const currentStarts=starts(gaap,f,f.reportDate);
  if(currentStarts.length!==1)throw Error("SEC_ANNUAL_PERIOD_UNRESOLVED");
  const make=(start:string,end:string):AnnualFacts=>{
    const v=(tags:readonly string[],instant=false,positive=false)=>value(gaap,tags,f,instant?null:start,end,positive);
    return annualFactsSchema.parse({reportingCurrency:"USD",accountingBasis:"US_GAAP",
      periodStart:start,periodEnd:end,periodKind:"ANNUAL",scope:"CONSOLIDATED",
      revenue:v(revenueTags),operatingIncome:v(["OperatingIncomeLoss"]),netIncome:v(["NetIncomeLoss"]),
      operatingCashFlow:v(["NetCashProvidedByUsedInOperatingActivities"]),capexOutflow:v(["PaymentsToAcquirePropertyPlantAndEquipment"],false,true),
      currentAssets:v(["AssetsCurrent"],true,true),currentLiabilities:v(["LiabilitiesCurrent"],true,true),
      // Do not infer total debt from potentially overlapping or incomplete subtotals.
      totalDebt:null,cashAndEquivalents:v(["CashAndCashEquivalentsAtCarryingValue"],true,true)});
  };
  const start=currentStarts[0];
  const priorEnd=new Date(Date.parse(start)-86400000).toISOString().slice(0,10);
  const priorStarts=starts(gaap,f,priorEnd);
  const current=make(start,f.reportDate),prior=priorStarts.length===1?make(priorStarts[0],priorEnd):null;
  const extra=(s:AnnualFacts):AnnualSupplement=>annualSupplementSchema.parse({periodEnd:s.periodEnd,
    grossProfit:value(gaap,["GrossProfit"],f,s.periodStart,s.periodEnd),
    totalAssets:value(gaap,["Assets"],f,null,s.periodEnd,true),
    parentEquity:value(gaap,["StockholdersEquity"],f,null,s.periodEnd),
    // ProfitLoss includes noncontrolling interests; NetIncomeLoss is attributable to parent.
    consolidatedNetIncome:value(gaap,["ProfitLoss"],f,s.periodStart,s.periodEnd)});
  const extraCurrent=extra(current),extraPrior=prior?extra(prior):null;
  const supplement:AnnualSupplementEvidence={schemaVersion:"1.0",scope:"SEC_ANNUAL_SUPPLEMENT",authority:"NONE",current:extraCurrent,prior:extraPrior,
    revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(["SEC_ANNUAL_SUPPLEMENT_V1",cik,f.accn,current,prior,extraCurrent,extraPrior])).digest("hex")};
  const efficiency=(s:AnnualFacts):AnnualCapitalEfficiency=>annualCapitalEfficiencySchema.parse({periodEnd:s.periodEnd,
    // Do not add potentially overlapping depreciation and amortization tags.
    reportedDepreciationAndAmortization:value(gaap,["DepreciationDepletionAndAmortization"],f,s.periodStart,s.periodEnd,true),
    weightedAverageDilutedShares:value(gaap,["WeightedAverageNumberOfDilutedSharesOutstanding"],f,s.periodStart,s.periodEnd,true,"shares"),
    totalLiabilities:value(gaap,["Liabilities"],f,null,s.periodEnd,true)});
  const efficiencyCurrent=efficiency(current),efficiencyPrior=prior?efficiency(prior):null;
  const capitalEfficiency:CapitalEfficiencyEvidence={schemaVersion:"1.0",scope:"SEC_ANNUAL_CAPITAL_EFFICIENCY",authority:"NONE",current:efficiencyCurrent,prior:efficiencyPrior,
    revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(["SEC_ANNUAL_CAPITAL_EFFICIENCY_V1",cik,f.accn,current,prior,supplement.revisionId,efficiencyCurrent,efficiencyPrior])).digest("hex")};
  // Three comparative income/cash-flow periods when present in the same filing.
  // Never merge another accession, fill a missing year, or backdate observation.
  const olderEnd=prior?new Date(Date.parse(prior.periodStart)-86400000).toISOString().slice(0,10):null;
  const olderStarts=olderEnd?starts(gaap,f,olderEnd):[];
  const older=olderEnd&&olderStarts.length===1?make(olderStarts[0],olderEnd):null;
  const periods=[current,prior,older].filter((s):s is AnnualFacts=>s!==null).map(s=>annualProjectionDriverSchema.parse({
    periodStart:s.periodStart,periodEnd:s.periodEnd,revenue:s.revenue,operatingIncome:s.operatingIncome,
    pretaxIncome:value(gaap,["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest"],f,s.periodStart,s.periodEnd),
    incomeTaxExpense:value(gaap,["IncomeTaxExpenseBenefit"],f,s.periodStart,s.periodEnd),
    reportedDepreciationAndAmortization:value(gaap,["DepreciationDepletionAndAmortization"],f,s.periodStart,s.periodEnd,true),
    noteDepreciation:value(gaap,["Depreciation"],f,s.periodStart,s.periodEnd,true),
    noteIntangibleAmortization:value(gaap,["AmortizationOfIntangibleAssets"],f,s.periodStart,s.periodEnd,true),
    capexOutflow:s.capexOutflow,operatingCashFlow:s.operatingCashFlow,currentAssets:s.currentAssets,currentLiabilities:s.currentLiabilities}));
  const projectionHistory:ProjectionHistory={scope:"SEC_CURRENT_FILING_COMPARATIVES",authority:"NONE",observedAt,accession:f.accn,periods,
    revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(["SEC_PROJECTION_HISTORY_V2",cik,f.accn,periods])).digest("hex")};
  return {root,filing:f,current,prior,supplement,capitalEfficiency,projectionHistory,cashFlowFactEvidence:inspectAnnualCashFlowFacts(gaap,f,cik,observedAt,start),industry:extractIndustry(submissions,cik,observedAt),annualCapitalResearch:collectAnnualCapitalResearch(gaap,f,cik,observedAt,start)};
}
/** Caller must supply a server-reviewed issuer/CIK mapping, never a ticker guess or client-supplied identity. */
export function normalizeSecAnnualStatements(companyFacts:unknown,submissions:unknown,mapping:Mapping,observedAt:string):Evidence{
  const m=mappingSchema.parse(mapping);time.parse(observedAt);
  const extracted=extractAnnualFacts(companyFacts,submissions,m.cik,observedAt);
  const {root,filing:f}=extracted;
  const make=(facts:AnnualFacts):DataEnvelope<AnnualStatement>=>{
    const statement=statementSchema.parse({...facts,issuerId:m.issuerId});
    const revisionId="sha256:"+createHash("sha256").update(JSON.stringify([m.cik,f.accn,statement])).digest("hex");
    return validateEnvelope({status:"AVAILABLE",value:statement,revisionId,schemaVersion:"1.0",
      // Current observation only: the API is mutable and cannot establish historical knowledge.
      publishedAt:observedAt,firstSeenAt:observedAt,ingestedAt:observedAt,asKnownAt:observedAt,
      sourceRefs:[{provider:"SEC_EDGAR",originalSourceId:f.accn,requestId:null,
        sourceDocumentUri:"https://www.sec.gov/Archives/edgar/data/"+String(Number(m.cik))+"/"+f.accn.replaceAll("-","")+"/"+f.accn+"-index.htm"}],
      quality:{flags:[],coverage:"FULL"},rights:{policyId:SEC_ANNUAL_POLICY,display:true,retentionUntil:null}},
      (x):x is AnnualStatement=>statementSchema.safeParse(x).success);
  };
  let capital:SecCapitalInventory|null=null;
  try { capital=collectCapitalFacts(root,m,filing(submissions,m.cik,observedAt,true),observedAt); } catch { /* No fallback to old capital or guessed facts. */ }
  return {current:make(extracted.current),prior:extracted.prior?make(extracted.prior):null,
    accession:f.accn,filingAcceptedAt:f.acceptedAt,observedAt,capital,supplement:extracted.supplement,capitalEfficiency:extracted.capitalEfficiency,projectionHistory:extracted.projectionHistory,cashFlowFactEvidence:extracted.cashFlowFactEvidence,industry:extracted.industry,annualCapitalResearch:extracted.annualCapitalResearch};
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
/** Current issuer-level research only. No canonical UUID or investment authority. */
export function normalizeSecIssuerAnnualResearch(companyFacts:unknown,submissions:unknown,cik:string,observedAt:string){
  const e=extractAnnualFacts(companyFacts,submissions,cik,observedAt);
  const revision=(facts:AnnualFacts)=>"sha256:"+createHash("sha256").update(JSON.stringify([cik,e.filing.accn,facts])).digest("hex");
  // Same accession, unit and annual duration as the income statement.
  // Never substitute quarterly, segment, or issuer-specific concepts.
  const gaap=obj(obj(e.root.facts)["us-gaap"]);
  const expense=(tag:string)=>value(gaap,[tag],e.filing,e.current.periodStart,e.current.periodEnd,true);
  const sectorInputs={
    ResearchAndDevelopmentExpense:expense("ResearchAndDevelopmentExpense"),
    InterestExpense:expense("InterestExpense"),
    OperatingLeaseCost:expense("OperatingLeaseCost"),
  };
  const sectorRevisionId="sha256:"+createHash("sha256").update(JSON.stringify([
    "SEC_SECTOR_INPUTS_V1",cik,e.filing.accn,e.current.periodStart,e.current.periodEnd,sectorInputs
  ])).digest("hex");
  let capital:SecIssuerCapitalInventory|null=null;
  try{capital=collectIssuerCapitalFacts(e.root,cik,filing(submissions,cik,observedAt,true),observedAt);}catch{ /* Annual evidence remains useful; do not fall back to older capital. */ }
  return {scope:"SEC_ISSUER_RESEARCH" as const,authority:"NONE" as const,cik,observedAt,capital,sectorInputs,sectorRevisionId,
    accession:e.filing.accn,filingAcceptedAt:e.filing.acceptedAt,
    sourceUri:"https://www.sec.gov/Archives/edgar/data/"+String(Number(cik))+"/"+e.filing.accn.replaceAll("-","")+"/"+e.filing.accn+"-index.htm",
    rightsPolicyId:SEC_ANNUAL_POLICY,current:e.current,prior:e.prior,supplement:e.supplement,capitalEfficiency:e.capitalEfficiency,projectionHistory:e.projectionHistory,cashFlowFactEvidence:e.cashFlowFactEvidence,industry:e.industry,annualCapitalResearch:e.annualCapitalResearch,
    annualHistory:[{facts:e.current,revisionId:revision(e.current)},...(e.prior?[{facts:e.prior,revisionId:revision(e.prior)}]:[])],
    revisionIds:e.prior?[revision(e.current),revision(e.prior)]:[revision(e.current)]};
}
type ReadOptions={userAgent:string;transport?:Transport;clock?:()=>Date};
async function readIssuerFacts(cik:string,options:ReadOptions){
  if(!/^[0-9]{10}$/.test(cik)||cik==="0000000000")throw Error("SEC_CIK_INVALID");
  if(!/^[A-Za-z0-9 ._/-]{3,100} [A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/.test(options.userAgent))throw Error("SEC_USER_AGENT_REQUIRED");
  const transport=options.transport??fetch;
  const submissions=await readJson("https://data.sec.gov/submissions/CIK"+cik+".json",options.userAgent,transport);
  await new Promise(resolve=>setTimeout(resolve,150));
  const facts=await readJson("https://data.sec.gov/api/xbrl/companyfacts/CIK"+cik+".json",options.userAgent,transport);
  return {facts,submissions,observedAt:(options.clock??(()=>new Date()))().toISOString()};
}
/** Bounded current-time read; two fixed-host requests, no retries, no database writes. */
export async function readSecAnnualStatements(mapping:Mapping,options:ReadOptions):Promise<Evidence>{
  const m=mappingSchema.parse(mapping);
  const e=await readIssuerFacts(m.cik,options);
  return normalizeSecAnnualStatements(e.facts,e.submissions,m,e.observedAt);
}
export async function readSecIssuerAnnualResearch(cik:string,options:ReadOptions){
  const e=await readIssuerFacts(cik,options);
  return normalizeSecIssuerAnnualResearch(e.facts,e.submissions,cik,e.observedAt);
}
