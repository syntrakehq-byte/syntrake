import {createHash} from "node:crypto";
import type {SecCapitalInventory,SecIssuerCapitalInventory} from "../../market-data-core/secCapitalFacts";

/** Operator-assisted transcription from the exact published SEC filing, not
 * independent capital approval. New accessions require new review.
 * Values are USD major units, not millions. No retroactive availability. */
const OBSERVED_AT="2026-12-09T18:47:47.000Z";
const notes=[
 {cik:"0000320193",accession:"0000320193-26-000026",reportDate:"2026-09-26",
  uri:"https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl-20260926.htm",
  locations:["Note 9 - Leases","Note 10 - Debt"],currentDebt:"9906000000",noncurrentDebt:"68208000000",
  commercialPaper:"1997000000",financeLeaseCurrent:"700000000",financeLeaseNoncurrent:"756000000",termDebtFairValue:"64000000000",
  shortTermDebtCoverage:"COMMERCIAL_PAPER_REPORTED" as const},
 {cik:"0000789019",accession:"0001193125-26-436133",reportDate:"2026-09-30",
  uri:"https://www.sec.gov/Archives/edgar/data/789019/000119312526436133/msft-20260930.htm",
  locations:["Note 9 - Debt","Note 12 - Leases"],currentDebt:"4391000000",noncurrentDebt:"31090000000",
  commercialPaper:null,financeLeaseCurrent:"5005000000",financeLeaseNoncurrent:"65968000000",termDebtFairValue:"29300000000",
  shortTermDebtCoverage:"NOT_SEPARATELY_REPORTED" as const}
] as const;
const unavailable=(reason:string)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,reason,reportedFinancingSubtotal:null});
/** Reconcile transcribed note facts against the current exact-accession SEC
 * inventory. Do not equate reported financing subtotal with comprehensive
 * debt or fair value of all debt; operating leases remain separately treated. */
export function reconcileCapitalNoteEvidence(inventory:SecCapitalInventory|SecIssuerCapitalInventory|null){
 if(!inventory)return unavailable("CAPITAL_INVENTORY_UNAVAILABLE");
 const n=notes.find(x=>x.cik===inventory.cik&&x.accession===inventory.accession&&x.reportDate===inventory.reportDate);
 if(!n)return unavailable("NOTE_REVIEW_REQUIRED_FOR_ACCESSION");
 const observed=Date.parse(inventory.observedAt),accepted=Date.parse(inventory.filingAcceptedAt);
 const age=(Date.parse(inventory.observedAt.slice(0,10))-Date.parse(n.reportDate))/86400000;
 if(!Number.isFinite(observed)||!Number.isFinite(accepted)||observed<Date.parse(OBSERVED_AT)||accepted>Date.parse(OBSERVED_AT)||age<0||age>120||
   inventory.sourceDocumentUri!=="https://www.sec.gov/Archives/edgar/data/"+String(Number(n.cik))+"/"+n.accession.replaceAll("-","")+"/"+n.accession+"-index.htm")
   return unavailable("NOTE_TEMPORAL_OR_SOURCE_MISMATCH");
 const check=(tag:string,expected:string|null,required:boolean)=>{
   const rows=inventory.facts.filter(x=>x.tag===tag);
   if(rows.length!==1)return !required&&rows.length===0;
   const f=rows[0];
   if(f.status==="MISSING")return !required&&f.value===null;
   return f.status==="AVAILABLE"&&f.taxonomy==="us-gaap"&&f.unit==="USD"&&f.kind==="BALANCE"&&f.start===null&&f.end===n.reportDate&&f.value===expected;
 };
 if(!check("LongTermDebtCurrent",n.currentDebt,true)||!check("LongTermDebtNoncurrent",n.noncurrentDebt,true)||
   !check("CommercialPaper",n.commercialPaper,n.commercialPaper!==null)||
   !check("FinanceLeaseLiabilityCurrent",n.financeLeaseCurrent,false)||!check("FinanceLeaseLiabilityNoncurrent",n.financeLeaseNoncurrent,false))
   return unavailable("NOTE_FACT_CONFLICT");
 // Combined debt-and-finance-lease values must not conflict with the separate basis.
 for(const [tag,amount] of [["LongTermDebtAndFinanceLeaseObligationsCurrent",(BigInt(n.currentDebt)+BigInt(n.financeLeaseCurrent)).toString()],
  ["LongTermDebtAndFinanceLeaseObligationsNoncurrent",(BigInt(n.noncurrentDebt)+BigInt(n.financeLeaseNoncurrent)).toString()]] as const)
  if(!check(tag,amount,false))return unavailable("OVERLAPPING_DEBT_CONFLICT");
 // Never infer that missing short-term borrowings are zero. Any additional
 // reported short-term borrowing is a potential overlap requiring fresh review.
 const short=inventory.facts.filter(x=>x.tag==="ShortTermBorrowings");
 if(short.some(x=>x.status!=="MISSING"||x.value!==null))return unavailable("SHORT_TERM_BORROWINGS_REVIEW_REQUIRED");
 const termDebt=BigInt(n.currentDebt)+BigInt(n.noncurrentDebt),leases=BigInt(n.financeLeaseCurrent)+BigInt(n.financeLeaseNoncurrent);
 const subtotal=termDebt+leases+(n.commercialPaper===null?0n:BigInt(n.commercialPaper));
 return {status:"RECONCILED_REPORTED_COMPONENTS" as const,authority:"NONE" as const,scope:"REPORTED_COMPONENTS_ONLY" as const,
  sourceUri:n.uri,sourceLocations:n.locations,observedAt:OBSERVED_AT,reportDate:n.reportDate,accession:n.accession,
  sourceRevisionId:inventory.revisionId,noteRevisionId:"sha256:"+createHash("sha256").update(JSON.stringify([OBSERVED_AT,n])).digest("hex"),
  termDebtCarryingAmount:termDebt.toString(),termDebtFairValue:n.termDebtFairValue,
  financeLeaseCurrent:n.financeLeaseCurrent,financeLeaseNoncurrent:n.financeLeaseNoncurrent,financeLeaseTotal:leases.toString(),
  reportedCommercialPaper:n.commercialPaper,shortTermDebtCoverage:n.shortTermDebtCoverage,reportedFinancingSubtotal:subtotal.toString(),
  comprehensiveInterestBearingDebt:null,completeEquityBridge:null,marketValueOfTotalDebt:null,
  blockers:["ADDITIONAL_FINANCING_CLAIMS_REVIEW","OPERATING_LEASE_FCFF_CONVENTION","DEBT_MARKET_VALUE_REVIEW","NONOPERATING_ASSET_CLASSIFICATION","FULLY_DILUTED_POINT_IN_TIME_SHARES"]};
}
