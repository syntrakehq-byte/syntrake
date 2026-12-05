import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecFiling } from "./secAnnualStatements";
type Obj=Record<string,unknown>;
function obj(x:unknown):Obj{return x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Obj:{};}
const day=z.iso.date();
const tags=[
  ["us-gaap","CashAndCashEquivalentsAtCarryingValue","USD","BALANCE"],
  ["us-gaap","ShortTermBorrowings","USD","BALANCE"],
  ["us-gaap","CommercialPaper","USD","BALANCE"],
  ["us-gaap","LongTermDebtCurrent","USD","BALANCE"],
  ["us-gaap","LongTermDebtNoncurrent","USD","BALANCE"],
  ["us-gaap","LongTermDebtAndFinanceLeaseObligationsCurrent","USD","BALANCE"],
  ["us-gaap","LongTermDebtAndFinanceLeaseObligationsNoncurrent","USD","BALANCE"],
  ["us-gaap","FinanceLeaseLiabilityCurrent","USD","BALANCE"],
  ["us-gaap","FinanceLeaseLiabilityNoncurrent","USD","BALANCE"],
  ["us-gaap","OperatingLeaseLiabilityCurrent","USD","BALANCE"],
  ["us-gaap","OperatingLeaseLiabilityNoncurrent","USD","BALANCE"],
  ["us-gaap","ShortTermInvestments","USD","BALANCE"],
  ["us-gaap","MarketableSecuritiesCurrent","USD","BALANCE"],
  ["us-gaap","MarketableSecuritiesNoncurrent","USD","BALANCE"],
  ["us-gaap","StockholdersEquity","USD","BALANCE"],
  ["us-gaap","MinorityInterest","USD","BALANCE"],
  ["us-gaap","PreferredStockValue","USD","BALANCE"],
  ["us-gaap","CommonStockSharesOutstanding","shares","BALANCE"],
  ["dei","EntityCommonStockSharesOutstanding","shares","COVER"],
  ["us-gaap","WeightedAverageNumberOfDilutedSharesOutstanding","shares","DURATION"],
] as const;
type Fact=Readonly<{taxonomy:string;tag:string;unit:string;kind:string;start:string|null;end:string|null;
 value:string|null;status:"AVAILABLE"|"MISSING"|"CONFLICT"}>;
export type SecCapitalInventory=Readonly<{status:"PARTIAL";issuerId:string;cik:string;accession:string;form:string;
 reportDate:string;filingAcceptedAt:string;observedAt:string;revisionId:string;sourceDocumentUri:string;
 facts:readonly Fact[];bridgeAuthority:"NONE";missingReview:readonly string[]}>;
export type SecIssuerCapitalInventory=Omit<SecCapitalInventory,"issuerId">;
/** Preserve individual standard facts; never sum potentially overlapping debt,
 * infer preferred claim absence or substitute historical diluted EPS shares for
 * point-in-time fully diluted shares. No complete bridge can be certified here. */
export function collectIssuerCapitalFacts(root:unknown,cik:string,f:SecFiling,observedAt:string):SecIssuerCapitalInventory{
  if(!/^[0-9]{10}$/.test(cik)||cik==="0000000000")throw Error("SEC_CIK_INVALID");
  const rootCik=obj(root).cik;
  if(!(typeof rootCik==="number"&&Number.isSafeInteger(rootCik)||typeof rootCik==="string"&&/^[0-9]{1,10}$/.test(rootCik))||String(rootCik).padStart(10,"0")!==cik)throw Error("SEC_IDENTITY_MISMATCH");
  const age=(Date.parse(observedAt.slice(0,10))-Date.parse(f.reportDate))/86400000;
  if(age<0||age>120)throw Error("SEC_CAPITAL_STALE");
  const source=obj(obj(root).facts);
  const facts:Fact[]=tags.map(([taxonomy,tag,unit,kind])=>{
    const candidates=obj(obj(obj(source[taxonomy])[tag]).units)[unit];
    const rows=Array.isArray(candidates)&&candidates.length<=20000?candidates.map(obj).filter(x=>x.accn===f.accn&&x.form===f.form&&x.filed===f.filed&&day.safeParse(x.end).success):[];
    let selected=rows.filter(x=>kind==="BALANCE"?x.end===f.reportDate&&x.start===undefined:
      kind==="COVER"?x.start===undefined&&String(x.end)>=f.reportDate&&String(x.end)<=f.filed:
      x.end===f.reportDate&&day.safeParse(x.start).success&&
      (Date.parse(String(x.end))-Date.parse(String(x.start)))/86400000+1>=(f.form==="10-K"?350:75)&&
      (Date.parse(String(x.end))-Date.parse(String(x.start)))/86400000+1<=(f.form==="10-K"?380:105));
    if(kind==="COVER"&&selected.length){const latest=selected.map(x=>String(x.end)).sort().at(-1);selected=selected.filter(x=>x.end===latest);}
    const signatures=new Set(selected.map(x=>JSON.stringify([x.start??null,x.end,x.val])));
    const base={taxonomy,tag,unit,kind};
    if(!selected.length)return {...base,start:null,end:null,value:null,status:"MISSING"};
    const row=selected[0];
    if(signatures.size!==1||typeof row.val!=="number"||!Number.isSafeInteger(row.val)||row.val<0||
       (unit==="shares"&&row.val===0))return {...base,start:null,end:null,value:null,status:"CONFLICT"};
    return {...base,start:typeof row.start==="string"?row.start:null,end:String(row.end),value:String(row.val),status:"AVAILABLE"};
  });
  return {status:"PARTIAL",cik,accession:f.accn,form:f.form,reportDate:f.reportDate,
    filingAcceptedAt:f.acceptedAt,observedAt,revisionId:"sha256:"+createHash("sha256").update(JSON.stringify([cik,f.accn,facts])).digest("hex"),
    sourceDocumentUri:"https://www.sec.gov/Archives/edgar/data/"+String(Number(cik))+"/"+f.accn.replaceAll("-","")+"/"+f.accn+"-index.htm",
    facts,bridgeAuthority:"NONE",missingReview:["DEBT_COMPONENT_OVERLAP","NONOPERATING_ASSET_CLASSIFICATION","SENIOR_CLAIMS_COMPLETENESS","FULLY_DILUTED_POINT_IN_TIME_SHARES","CORPORATE_ACTION_AND_CLASS_IDENTITY"]};
}

/** Canonical path retains the reviewed mapping and its original output shape. */
export function collectCapitalFacts(root:unknown,m:{issuerId:string;cik:string},f:SecFiling,observedAt:string):SecCapitalInventory{
  const {status,...e}=collectIssuerCapitalFacts(root,m.cik,f,observedAt);
  return {status,issuerId:m.issuerId,...e};
}
