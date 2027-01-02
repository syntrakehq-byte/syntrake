import {createHash} from "node:crypto";
import type {SecFiling} from "./secAnnualStatements";
export const ANNUAL_CAPITAL_TAGS=["Assets","LiabilitiesCurrent","Liabilities","StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest","DebtLongtermAndShorttermCombinedAmount","LongTermDebtCurrent","LongTermDebtNoncurrent","LongTermDebt","ShortTermBorrowings","CommercialPaper","LongTermDebtAndFinanceLeaseObligationsCurrent","LongTermDebtAndFinanceLeaseObligationsNoncurrent","FinanceLeaseLiabilityCurrent","FinanceLeaseLiabilityNoncurrent","OperatingLeaseLiabilityCurrent","OperatingLeaseLiabilityNoncurrent","CashAndCashEquivalentsAtCarryingValue"] as const;
export type AnnualCapitalTag=typeof ANNUAL_CAPITAL_TAGS[number];
type Fact={tag:AnnualCapitalTag;status:"AVAILABLE"|"MISSING"|"CONFLICT"|"INVALID";value:string|null};
type Balance={date:string;facts:readonly Fact[]};
export type AnnualCapitalResearchEvidence=Readonly<{scope:"SEC_ANNUAL_CAPITAL_RESEARCH_V1";authority:"NONE";cik:string;accession:string;observedAt:string;periodStart:string;periodEnd:string;revisionId:string;opening:Balance;closing:Balance}>;
type Obj=Record<string,unknown>;
function obj(x:unknown):Obj{return x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Obj:{};}
/** Current-filing comparative balances. Exact US GAAP concepts only, never
 * infer missing claims from their omission, never merge accessions. */
export function collectAnnualCapitalResearch(gaap:Obj,f:SecFiling,cik:string,observedAt:string,periodStart:string):AnnualCapitalResearchEvidence{
 const read=(date:string):Balance=>({date,facts:ANNUAL_CAPITAL_TAGS.map(tag=>{
  const unit=obj(obj(gaap[tag]).units).USD;
  if(unit===undefined)return {tag,status:"MISSING",value:null};
  if(!Array.isArray(unit)||unit.length>20000)return {tag,status:"INVALID",value:null};
  const rows=unit.map(obj).filter(x=>x.accn===f.accn&&x.form===f.form&&x.filed===f.filed&&x.start===undefined&&x.end===date);
  if(!rows.length)return {tag,status:"MISSING",value:null};
  if(rows.some(x=>typeof x.val!=="number"||!Number.isSafeInteger(x.val)||(tag!=="StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"&&x.val<0)))return {tag,status:"INVALID",value:null};
  const vals=[...new Set(rows.map(x=>String(x.val)))];
  return vals.length===1?{tag,status:"AVAILABLE",value:vals[0]}:{tag,status:"CONFLICT",value:null};
 })});
 const opening=read(new Date(Date.parse(periodStart)-86400000).toISOString().slice(0,10)),closing=read(f.reportDate);
 return {scope:"SEC_ANNUAL_CAPITAL_RESEARCH_V1",authority:"NONE",cik,accession:f.accn,observedAt,periodStart,periodEnd:f.reportDate,opening,closing,
  revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(["SEC_ANNUAL_CAPITAL_RESEARCH_V1",cik,f.accn,periodStart,f.reportDate,opening,closing])).digest("hex")};
}
