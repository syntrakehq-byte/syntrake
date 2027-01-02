import {illustrateMix,newEquityBudget} from "../investing-core/portfolio/personalPlan";
import {report,researchRequest} from "../investing-core/server/issuerDashboard";
import {runListedIssuerResearch} from "./listed-issuer-run";
import {readOtherListedDirectory} from "../market-data-core/filteredCommonStockDiscovery";

import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory,screenNasdaqResearchUniverse} from "../market-data-core/nasdaqResearchUniverse";
import {SEC_ANNUAL_POLICY} from "../market-data-core/secAnnualStatements";
import {OPENFIGI_POLICY} from "../market-data-core/openFigiEvidence";
import {researchNasdaqIssuerBatch} from "../investing-core/intelligence/issuerResearch";
async function main(){
 const userAgent="SYNTRAKE Registry Research security@syntrake.com";
 const sec=await readSecIssuerCatalog({userAgent});
 const directory=await readNasdaqDirectory();
 const r=await researchNasdaqIssuerBatch(sec,directory,{asOf:new Date().toISOString(),tickers:["AAPL","MSFT"],approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],userAgent});
 assert.equal(r.rows.length,2);
 assert.equal(r.researchQueue.status,"RESEARCH_QUEUE");
 assert.equal(r.researchQueue.queue?.length,2);
 assert.equal(r.opportunities.eligibleCount,0);
 console.log("RESEARCH_QUEUE_LIVE",JSON.stringify(r.researchQueue.queue));
 for(const row of r.rows){
  console.log("ISSUER_RESEARCH_LIVE",JSON.stringify(row));
  const card=report({ticker:row.ticker,cik:row.cik,mic:row.mic,issuerName:row.identityEvidence.secName},r,new Date().toISOString());
  assert.equal(card.decision,"ABSTAIN");
  assert.ok(card.annual);
  assert.equal(card.annual.metrics.netMargin,row.financials?.metrics.netMargin.value);
  assert.equal(card.annual.source,row.financials?.sourceUri);
  assert.equal("identityEvidence" in card,false);
  console.log("ISSUER_CARD_VERIFIED",row.ticker,card.annual.period,card.reason);
  assert.ok(row.financials);assert.ok(row.financials.metrics.operatingMargin.value!==null);
  assert.equal(row.financials.thesis.status,"RESEARCH_THESIS");
  assert.equal(row.financials.quality.authority,"NONE");
  assert.equal(row.financials.factors.features?.find(f=>f.id==="OPERATING_MARGIN")?.value,row.financials.metrics.operatingMargin.value);
  assert.ok(row.financials.metrics.freeCashFlow.value!==null);
  assert.ok(row.financials.supplementaryMetrics.grossMargin.value!==null);
  assert.ok(row.financials.supplementaryMetrics.assetTurnover.value!==null);
  assert.match(row.financials.supplementRevisionId,/^sha256:[a-f0-9]{64}$/);
  assert.ok(row.financials.capitalInventory);const capital=row.financials.capitalInventory;
  assert.equal(capital.cik,row.cik);assert.equal(capital.bridgeAuthority,"NONE");assert.equal("issuerId" in capital,false);
  assert.ok(capital.facts.some(f=>f.tag==="CashAndCashEquivalentsAtCarryingValue"&&f.status==="AVAILABLE"));
  assert.ok(capital.facts.some(f=>f.tag==="EntityCommonStockSharesOutstanding"&&f.status==="AVAILABLE"));
  assert.equal(row.financials.projectionHistory.status,"RESEARCH_ONLY");
  if(row.financials.projectionHistory.status!=="RESEARCH_ONLY")throw Error("PROJECTION_HISTORY_UNAVAILABLE");
  assert.ok(row.financials.projectionHistory.periods.length>=2);
  console.log("ISSUER_PROJECTION_HISTORY_LIVE_PASS",JSON.stringify({ticker:row.ticker,history:row.financials.projectionHistory}));
  const notes=row.financials.capitalNoteReconciliation;
  console.log("ISSUER_CAPITAL_NOTE_RECONCILIATION",JSON.stringify({ticker:row.ticker,notes}));
  if(notes.status==="RECONCILED_REPORTED_COMPONENTS"){assert.equal(notes.authority,"NONE");assert.equal(notes.completeEquityBridge,null);}
  assert.equal(row.financials.valuationReadiness.status,"BLOCKED");
  console.log("ANNUAL_CAPITAL_RESEARCH_LIVE",JSON.stringify({ticker:row.ticker,capital:row.financials.annualCapitalResearch}));
  console.log("ISSUER_CAPITAL_RESEARCH_LIVE_PASS",{ticker:row.ticker,accession:capital.accession,availableFacts:capital.facts.filter(f=>f.status==="AVAILABLE").length,blockers:row.financials.valuationReadiness.blockers});
  assert.equal(row.instrumentEligibility,"UNAVAILABLE");assert.equal(row.authority,"NONE");assert.equal(row.valuation,null);
 }
 console.log("ISSUER_RESEARCH_LIVE_PASS",{count:r.rows.length,eligible:0});
 // Select the next two eligible issuers dynamically, excluding regression targets.
 const selected=screenNasdaqResearchUniverse(sec,directory,new Date().toISOString()).candidates.filter(x=>!["AAPL","MSFT"].includes(x.ticker)).slice(0,2).map(x=>x.ticker);
 assert.equal(selected.length,2);
 const expanded=await researchNasdaqIssuerBatch(sec,directory,{asOf:new Date().toISOString(),tickers:selected,approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],userAgent});
 assert.equal(expanded.rows.length,2);
 for(const row of expanded.rows){assert.equal(row.authority,"NONE");assert.equal(row.valuation,null);
  console.log("ADDITIONAL_ISSUER_RESEARCH_LIVE",JSON.stringify({ticker:row.ticker,cik:row.cik,status:row.status,identity:row.identityEvidence.reason,periodEnd:row.financials?.periodEnd??null,freeCashFlow:row.financials?.metrics.freeCashFlow.value??null,operatingMargin:row.financials?.metrics.operatingMargin.value??null,annualCapitalResearch:row.financials?.annualCapitalResearch??null,industry:row.financials?.industry??null,industryApplicability:row.financials?.industryApplicability??null,cashFlowFactEvidence:row.financials?.cashFlowFactEvidence??null,productiveAssetCashFlow:row.financials?.productiveAssetCashFlow??null}));}

 const nyse=await readOtherListedDirectory();
 const seen=new Set<string>();
 await new Promise(resolve=>setTimeout(resolve,2500));
 for await(const result of runListedIssuerResearch(sec,directory,nyse,{userAgent,pages:2})){
  assert.equal(result.rows.length,4);
  assert.equal(result.decisions.length,result.rows.length);
  assert.ok(result.decisions.every(d=>d.status==="BLOCKED"&&d.orders===null&&d.decision==="ABSTAIN"));
  console.log("LISTED_RESEARCH_DECISIONS",JSON.stringify(result.decisions));
  const c=result.coverage;
  assert.equal(c.processed,c.complete+c.partial+c.blocked);
  console.log("LISTED_COVERAGE",JSON.stringify(c));
  for(const row of result.rows){
   assert.equal(row.authority,"NONE");assert.equal(row.valuation,null);
   assert.ok(!seen.has(row.cik));seen.add(row.cik);
   const sector=row.financials?.sectorResearch;
   if(sector?.status==="RESEARCH_ONLY"){
     assert.equal(sector.cik,row.cik);
     assert.equal(sector.authority,"NONE");
     assert.equal(sector.valuation,null);
     assert.equal(sector.available,sector.measures.filter(m=>m.value!==null).length);
     console.log("SECTOR_RESEARCH",JSON.stringify({ticker:row.ticker,sector:sector.sector,sic:sector.sic,
       available:sector.available,total:sector.required,keys:sector.measures.filter(m=>m.value!==null).map(m=>m.key)}));
   }
   if("assessment" in row){
    const a=row.assessment;
    assert.equal(a.cik,row.cik);
    assert.equal(a.available+a.missing.length,a.required);
    assert.equal(a.status,row.status);
    assert.equal(a.canonicalPromotion,false);
    console.log("LISTED_EVIDENCE",JSON.stringify({ticker:row.ticker,review:a.review,available:a.available,
     missing:a.missing.map(m=>m.key),recovered:a.recovered,revision:a.revisionId}));
   }
   console.log("LISTED_RESEARCH_ROW",JSON.stringify({total:result.totalIssuers,mic:row.mic,ticker:row.ticker,
    cik:row.cik,status:row.status,identity:row.identityEvidence.reason,period:row.financials?.periodEnd,
    operatingMargin:row.financials?.metrics.operatingMargin.value,freeCashFlow:row.financials?.metrics.freeCashFlow.value}));
  }
  assert.ok(result.nextCursor);
 }
 assert.equal(seen.size,8);
 const mix=illustrateMix(500000n,0n,0n,"long",125000n);
 assert.equal(newEquityBudget(mix),250000n);
 await new Promise(resolve=>setTimeout(resolve,3000));
 const sample=await researchRequest({discover:true});
 assert.ok("cards" in sample);
 assert.equal(sample.decision,"ABSTAIN");
 assert.equal(sample.orders,null);
 assert.equal(sample.allocation,null);
 assert.ok(sample.cards.length>0&&sample.cards.length<=4);
 assert.equal(new Set(sample.cards.map(c=>c.company.cik)).size,sample.cards.length);
 for(const card of sample.cards){
  assert.ok(!("identityEvidence" in card)&&!("price" in card));
  if(card.stage==="PRICE")assert.ok(card.source&&card.period&&card.reason==="REVIEWED_INPUTS_REQUIRED");
 }
 console.log("GUIDED_DISCOVERY_VERIFIED",sample.total,sample.cards.map(c=>c.company.ticker+"="+c.stage).join(","));
}
main().catch(e=>{console.error("ISSUER_RESEARCH_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
