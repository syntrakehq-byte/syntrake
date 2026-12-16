import type { SecCapitalInventory } from "../../market-data-core/secCapitalFacts";
import {reconcileCapitalNoteEvidence} from "./capitalNoteEvidence";
/** Evidence inventory for review. A subtotal is never labelled comprehensive
 * debt. Combined debt+finance leases and separate debt are alternative bases. */
export function inspectCapitalBridge(inventory:SecCapitalInventory|null){
 const get=(tag:string)=>{const a=inventory?.facts.filter(x=>x.tag===tag&&x.status==="AVAILABLE"&&x.value!==null);return a?.length===1?a[0]:null;};
 const sum=(tags:string[])=>{const facts=tags.map(get);if(facts.some(x=>x===null))return null;
   return {amount:facts.reduce((v,x)=>v+BigInt(x!.value!),0n).toString(),tags};};
 const combined=sum(["LongTermDebtAndFinanceLeaseObligationsCurrent","LongTermDebtAndFinanceLeaseObligationsNoncurrent"]);
 const separate=sum(["LongTermDebtCurrent","LongTermDebtNoncurrent"]);
 const cash=get("CashAndCashEquivalentsAtCarryingValue"),cover=get("EntityCommonStockSharesOutstanding"),eps=get("WeightedAverageNumberOfDilutedSharesOutstanding");
 return {status:inventory?"PARTIAL" as const:"UNAVAILABLE" as const,authority:"NONE" as const,
    sourceRevisionId:inventory?.revisionId??null,accession:inventory?.accession??null,reportDate:inventory?.reportDate??null,
    cash:cash?{amount:cash.value,date:cash.end}:null,
    longTermDebtSubtotal:separate,longTermDebtAndFinanceLeasesSubtotal:combined,
    commercialPaper:get("CommercialPaper")?.value??null,shortTermBorrowings:get("ShortTermBorrowings")?.value??null,
    coverCommonShares:cover?{amount:cover.value,date:cover.end}:null,weightedAverageDilutedShares:eps?{amount:eps.value,start:eps.start,end:eps.end}:null,
    noteReconciliation:reconcileCapitalNoteEvidence(inventory),
    comprehensiveInterestBearingDebt:null,fullyDilutedPointInTimeShares:null,completeEquityBridge:null,
    blockers:inventory?.missingReview??["CAPITAL_EVIDENCE_UNAVAILABLE"]};
}
