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
type IssuerCapitalFacts=Readonly<{status:"PARTIAL";cik:string;accession:string;form:string;
 reportDate:string;filingAcceptedAt:string;observedAt:string;revisionId:string;sourceDocumentUri:string;
 facts:readonly Fact[];bridgeAuthority:"NONE";missingReview:readonly string[]}>;
export type SecCapitalInventory=IssuerCapitalFacts & Readonly<{issuerId:string}>;
export type SecIssuerCapitalInventory=IssuerCapitalFacts & Readonly<{scope:"SEC_ISSUER_CAPITAL_RESEARCH";authority:"NONE"}>;
/** Preserve individual standard facts; never sum potentially overlapping debt,
 * infer preferred claim absence or substitute historical diluted EPS shares for
 * point-in-time fully diluted shares. No complete bridge can be certified here. */
function collectIssuerFacts(root:unknown,cik:string,f:SecFiling,observedAt:string):IssuerCapitalFacts{
  const age=(Date.parse(observedAt.slice(0,10))-Date.parse(f.reportDate))/86400000;
  if(!Number.isFinite(age)||age<0||age>120)throw Error("SEC_CAPITAL_STALE");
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

/** The canonical and issuer-only paths share extraction and content revision IDs. */
export function collectCapitalFacts(root:unknown,m:{issuerId:string;cik:string},f:SecFiling,observedAt:string):SecCapitalInventory{
  return {...collectIssuerFacts(root,m.cik,f,observedAt),issuerId:m.issuerId};
}
export function collectIssuerCapitalFacts(root:unknown,cik:string,f:SecFiling,observedAt:string):SecIssuerCapitalInventory{
  return {...collectIssuerFacts(root,cik,f,observedAt),scope:"SEC_ISSUER_CAPITAL_RESEARCH",authority:"NONE"};
}
