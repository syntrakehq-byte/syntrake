import type {SecIssuerCapitalInventory} from "../../market-data-core/secCapitalFacts";

/** Accounting subtotals only. Neither completeness nor economic classification
 * is established by XBRL tag arithmetic. Do not feed this into the equity bridge. */
type Status="AVAILABLE"|"MISSING"|"CONFLICT";
type Metric=Readonly<{status:Status;value:string|null;sourceTags:readonly string[]}>;
function pick(e:SecIssuerCapitalInventory,tag:string,kind:"BALANCE"|"COVER"|"DURATION",unit:"USD"|"shares"):Metric{
 const taxonomy=kind==="COVER"?"dei":"us-gaap";
 const rows=e.facts.filter(f=>f.tag===tag&&f.taxonomy===taxonomy);
 const result=(status:Status,value:string|null=null):Metric=>({status,value,sourceTags:[tag]});
 if(rows.length===0)return result("MISSING");
 if(rows.length!==1)return result("CONFLICT");
 const f=rows[0];
 if(f.status!=="AVAILABLE")return result(f.status);
 if(f.kind!==kind||f.unit!==unit||f.value===null||!/^(0|[1-9][0-9]{0,29})$/.test(f.value)||
    !f.end|| (kind==="BALANCE"&&(f.end!==e.reportDate||f.start!==null))||
    (kind==="COVER"&&(f.start!==null||f.end<e.reportDate||f.end>e.filingAcceptedAt.slice(0,10)))||
    (kind==="DURATION"&&(!f.start||f.start>f.end||f.end!==e.reportDate))||
    (unit==="shares"&&BigInt(f.value)===0n))return result("CONFLICT");
 return result("AVAILABLE",f.value);
}
function sum(a:Metric,b:Metric):Metric{
 const sourceTags=[...a.sourceTags,...b.sourceTags];
 if(a.status==="CONFLICT"||b.status==="CONFLICT")return {status:"CONFLICT",value:null,sourceTags};
 if(a.value===null||b.value===null)return {status:"MISSING",value:null,sourceTags};
 return {status:"AVAILABLE",value:(BigInt(a.value)+BigInt(b.value)).toString(),sourceTags};
}
function consistency(a:Metric,b:Metric,c:Metric){
 if([a,b,c].some(x=>x.status==="CONFLICT"))return "CONFLICT" as const;
 if(a.value===null||b.value===null||c.value===null)return "UNRESOLVED" as const;
 return BigInt(a.value)+BigInt(b.value)===BigInt(c.value)?"ARITHMETIC_MATCH" as const:"ARITHMETIC_MISMATCH" as const;
}
export function reconcileReportedCapital(e:SecIssuerCapitalInventory){
 const balance=(tag:string)=>pick(e,tag,"BALANCE","USD");
 const pair=(current:string,noncurrent:string)=>sum(balance(current),balance(noncurrent));
 const longTermDebt=pair("LongTermDebtCurrent","LongTermDebtNoncurrent");
 const debtAndFinanceLeases=pair("LongTermDebtAndFinanceLeaseObligationsCurrent","LongTermDebtAndFinanceLeaseObligationsNoncurrent");
 const financeLeases=pair("FinanceLeaseLiabilityCurrent","FinanceLeaseLiabilityNoncurrent");
 return {status:"PARTIAL" as const,authority:"NONE" as const,cik:e.cik,accession:e.accession,
  reportDate:e.reportDate,observedAt:e.observedAt,sourceRevisionId:e.revisionId,currency:"USD" as const,
  reportedLongTermDebt:longTermDebt,reportedDebtAndFinanceLeases:debtAndFinanceLeases,
  reportedFinanceLeases:financeLeases,reportedOperatingLeases:pair("OperatingLeaseLiabilityCurrent","OperatingLeaseLiabilityNoncurrent"),
  reportedCommercialPaper:balance("CommercialPaper"),reportedShortTermBorrowings:balance("ShortTermBorrowings"),
  reportedCash:balance("CashAndCashEquivalentsAtCarryingValue"),reportedEquity:balance("StockholdersEquity"),
  reportedBalanceDateShares:pick(e,"CommonStockSharesOutstanding","BALANCE","shares"),
  reportedCoverShares:pick(e,"EntityCommonStockSharesOutstanding","COVER","shares"),
  reportedWeightedAverageDilutedShares:pick(e,"WeightedAverageNumberOfDilutedSharesOutstanding","DURATION","shares"),
  debtComponentConsistency:consistency(longTermDebt,financeLeases,debtAndFinanceLeases),
  // These are intentionally null even when all subtotals are present.
  totalDebt:null,netDebt:null,fullyDilutedPointInTimeShares:null,equityBridge:null,
  missingReview:e.missingReview};
}
