import {buildIssuerResearchThesis} from "./issuerResearchThesis";
import {prioritizeIssuerResearch} from "./issuerResearchQueue";
import {summarizeOpportunityDiscovery} from "./opportunityResearch";
import {describeFinancialQuality} from "./financialQuality";
import {describeIssuerFactors} from "./factorResearch";
import {assessSectorResearch} from "./sectorResearch";
import {planIssuerPage} from "./issuerQueue";
import {z} from "zod";
import {screenNasdaqResearchUniverse,type NasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {readOpenFigiEvidence} from "../../market-data-core/openFigiEvidence";
import {screenNyseCommonStock,type OtherDirectory} from "../../market-data-core/filteredCommonStockDiscovery";
import type {SecIssuerSnapshot} from "../../market-data-core/secIssuerCatalog";
import {readSecIssuerAnnualResearch,SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {calculateAnnualSupplementMetrics,calculateCapitalEfficiencyMetrics,isCurrentAnnualPeriod,calculateReportedProductiveAssetCashFlow} from "./fundamentalAnalysis";
import {analyzeProjectionHistory} from "./projectionHistory";
import {assessAnnualResearch} from "./annualResearchAssessment";
import {analyzeReportedAnnualCapital} from "./reportedAnnualCapitalAnalysis";
import {assessIndustryMetricApplicability} from "./industryMetricApplicability";
import {reconcileCapitalNoteEvidence} from "./capitalNoteEvidence";

const time=z.iso.datetime({precision:3});
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
/** Reuse source-specific pre-screen, FIGI and annual statement adapters. No fake issuer
 * UUID, no Market quote, no broker, no persistence, no recommendation. Sequential
 * batch of at most two issuers, one FIGI request and at most four SEC requests.
 * Deliberately separate current issuer research from canonical instrument eligibility. */
type ResearchOptions={
 asOf:string;afterTicker?:string;limit?:number;tickers?:readonly string[];
 approvedRightsPolicyIds:readonly string[];userAgent:string;transport?:typeof fetch;clock?:()=>Date;
 originalAnnualReader?:(cik:string)=>Promise<unknown>;
};
type ScreenedCandidate=Readonly<{ticker:string;cik:string;mic:"XNGS"|"XNYS"}>;
export async function researchNasdaqIssuerBatch(sec:SecIssuerSnapshot,directory:NasdaqDirectory,options:ResearchOptions){
 const screen=screenNasdaqResearchUniverse(sec,directory,options.asOf);
 const result=await researchScreenedIssuerBatch(sec,screen.candidates,options);
 const at=(options.clock?.()??new Date()).toISOString();
 const source={secHash:screen.secHash,nasdaqHash:screen.nasdaqHash};
 return {...result,researchQueue:prioritizeIssuerResearch(result.rows,at,source),
 opportunities:summarizeOpportunityDiscovery(result.rows,at,source),secHash:screen.secHash,nasdaqHash:screen.nasdaqHash};
}
export async function researchNyseIssuerBatch(sec:SecIssuerSnapshot,directory:OtherDirectory,options:ResearchOptions){
 const screen=screenNyseCommonStock(sec,directory,options.asOf);
 const result=await researchScreenedIssuerBatch(sec,screen.candidates,options);
 const at=(options.clock?.()??new Date()).toISOString();
 const source={secHash:sec.contentHash,nyseHash:directory.contentHash};
 return {...result,secHash:sec.contentHash,nyseDirectoryHash:directory.contentHash,
  researchQueue:prioritizeIssuerResearch(result.rows,at,source),opportunities:summarizeOpportunityDiscovery(result.rows,at,source)};
}
async function researchScreenedIssuerBatch(sec:SecIssuerSnapshot,candidates:readonly ScreenedCandidate[],options:ResearchOptions){
 time.parse(options.asOf);
 const limit=z.number().int().min(1).max(2).parse(options.limit??2);
 if(!options.approvedRightsPolicyIds.includes(SEC_ANNUAL_POLICY)||!options.approvedRightsPolicyIds.includes("openfigi-public-symbology-v1"))
   throw Error("ISSUER_RESEARCH_RIGHTS_UNAPPROVED");
 const after=options.afterTicker===undefined?"":token.parse(options.afterTicker);
 const explicit=options.tickers===undefined?null:z.array(token).min(1).max(2).parse(options.tickers);
 if(explicit&&(options.afterTicker!==undefined||new Set(explicit).size!==explicit.length||explicit.length>limit))throw Error("ISSUER_RESEARCH_SELECTION_INVALID");
 const remaining=candidates.filter(x=>explicit?explicit.includes(x.ticker):x.ticker>after);
 if(explicit&&remaining.length!==explicit.length)throw Error("ISSUER_RESEARCH_CANDIDATE_UNAVAILABLE");
 const batch=remaining.slice(0,limit);
 const shared={...(options.transport?{transport:options.transport}:{}),...(options.clock?{clock:options.clock}:{})};
 if(!batch.length)return {scope:"ISSUER_RESEARCH_ONLY" as const,authority:"NONE" as const,rows:[],nextCursor:null};
 const figi=await readOpenFigiEvidence(sec,batch.map(x=>({ticker:x.ticker,mic:x.mic,currency:"USD" as const})),shared);
 const rows=[];
 for(let i=0;i<batch.length;i++){
   const candidate=batch[i],identity=figi[i];
   const base={ticker:candidate.ticker,cik:candidate.cik,mic:candidate.mic,authority:"NONE" as const,
    instrumentEligibility:"UNAVAILABLE" as const,quote:null,valuation:null,identityEvidence:identity};
   if(identity.reason!=="SUPPORTING_MATCH"||identity.issuerCik!==candidate.cik||identity.ticker!==candidate.ticker||identity.requestedMic!==candidate.mic||identity.secHash!==sec.contentHash||identity.secObservedAt!==sec.observedAt||!identity.figi||
      Date.parse(identity.observedAt)<Date.parse(options.asOf)||Date.parse(identity.observedAt)-Date.parse(options.asOf)>300000){
     rows.push({...base,status:"IDENTITY_REVIEW_REQUIRED" as const,financials:null});continue;
   }
   try{
    const e=await readSecIssuerAnnualResearch(candidate.cik,{...shared,userAgent:options.userAgent});
    time.parse(e.observedAt);
    if(e.observedAt<identity.observedAt||Date.parse(e.observedAt)-Date.parse(options.asOf)>300000||!isCurrentAnnualPeriod(e.current.periodEnd,e.observedAt)){
      rows.push({...base,status:"FINANCIAL_EVIDENCE_STALE" as const,financials:null});continue;
    }

    const supplementaryMetrics=calculateAnnualSupplementMetrics(e.current,e.prior,e.supplement.current,e.supplement.prior);
    const capitalEfficiencyMetrics=calculateCapitalEfficiencyMetrics(e.current,e.prior,e.capitalEfficiency.current,e.capitalEfficiency.prior,e.supplement.current);
    const productiveAssetCashFlow=calculateReportedProductiveAssetCashFlow(e.current,e.cashFlowFactEvidence,{cik:e.cik,accession:e.accession,asOf:e.observedAt});
    const assessmentResult=await assessAnnualResearch(e,options);
    const {metrics,assessment,status,originalReconciliation,apiMetrics}=assessmentResult;
    if(!metrics){
      rows.push({...base,status:"RESEARCH_EVIDENCE_CONFLICT" as const,assessment,financials:null});
      continue;
    }
    const thesis=buildIssuerResearchThesis(e,assessment.observedAt,options.approvedRightsPolicyIds);
    const sector=e.industry;
    const industry=sector.status==="REPORTED"&&sector.cik===e.cik&&sector.observedAt===e.observedAt
      ?{system:"SEC_SIC",code:sector.sic,description:sector.description,sourceUri:sector.sourceUri,
        observedAt:sector.observedAt,revisionId:sector.revisionId}:null;
    const factors=describeIssuerFactors({cik:e.cik,industry,observedAt:e.observedAt,
      reportingCurrency:e.current.reportingCurrency,accountingBasis:e.current.accountingBasis,
      periodEnd:e.current.periodEnd,revisionIds:e.revisionIds,metrics},assessment.observedAt,options.approvedRightsPolicyIds);
    rows.push({...base,status,assessment,financials:{scope:e.scope,thesis,quality:describeFinancialQuality(metrics),factors,sectorResearch:assessSectorResearch(e,assessment.observedAt),reportingCurrency:e.current.reportingCurrency,periodEnd:e.current.periodEnd,
     observedAt:assessment.observedAt,apiObservedAt:e.observedAt,accession:e.accession,sourceUri:e.sourceUri,revisionIds:e.revisionIds,apiMetrics,metrics,originalReconciliation,annualCapitalResearch:analyzeReportedAnnualCapital(e.current,e.annualCapitalResearch,e.industry,{cik:e.cik,accession:e.accession,asOf:e.observedAt}),industry:e.industry,industryApplicability:assessIndustryMetricApplicability(e.industry,{cik:e.cik,asOf:e.observedAt}),cashFlowFactEvidence:e.cashFlowFactEvidence,productiveAssetCashFlow,supplementaryMetrics,supplementRevisionId:e.supplement.revisionId,capitalEfficiencyMetrics,capitalEfficiencyRevisionId:e.capitalEfficiency.revisionId,capitalInventory:e.capital,capitalNoteReconciliation:reconcileCapitalNoteEvidence(e.capital),projectionHistory:analyzeProjectionHistory(e.projectionHistory,e.observedAt),
      valuationReadiness:{status:"BLOCKED" as const,blockers:["CANONICAL_INSTRUMENT_AND_LISTING","APPROVED_CANONICAL_MARKET_QUOTE","REVIEWED_FCFF_ASSUMPTIONS",...(e.capital?e.capital.missingReview:["CURRENT_CAPITAL_EVIDENCE_UNAVAILABLE"])]}}});
   }catch{
    rows.push({...base,status:"FINANCIAL_EVIDENCE_UNAVAILABLE" as const,financials:null});
   }
   if(i+1<batch.length)await new Promise(resolve=>setTimeout(resolve,200));
 }
 return {scope:"ISSUER_RESEARCH_ONLY" as const,authority:"NONE" as const,rows,
  nextCursor:!explicit&&remaining.length>batch.length?batch.at(-1)!.ticker:null};
}

/** Re-screen both markets before resuming. Never advance on a transport error.
 * A returned unavailable row is an explicit research result, not a price. */
export async function researchListedIssuerPage(sec:SecIssuerSnapshot,nasdaq:NasdaqDirectory,nyse:OtherDirectory,
 options:Omit<ResearchOptions,"tickers"|"limit"|"afterTicker">&{cursor?:{snapshot:string;offset:number}}){
 const a=screenNasdaqResearchUniverse(sec,nasdaq,options.asOf);
 const b=screenNyseCommonStock(sec,nyse,options.asOf);
 const page=planIssuerPage(a.candidates,b.candidates,[sec.contentHash,nasdaq.contentHash,nyse.contentHash],options.cursor);
 const rows=[];
 for(let start=0;start<page.items.length;start+=2){
  if(start)await new Promise(resolve=>setTimeout(resolve,2200));
  const part=await researchScreenedIssuerBatch(sec,page.items.slice(start,start+2),
    {...options,limit:2});
  rows.push(...part.rows);
 }
 return {scope:"ISSUER_RESEARCH_ONLY" as const,authority:"NONE" as const,rows,
  ...listedDiagnostics(rows,options,sec.contentHash,nasdaq.contentHash,nyse.contentHash),
  snapshot:page.snapshot,totalIssuers:page.total,nextCursor:page.next,
  coverage:{processed:rows.length,complete:rows.filter(r=>r.status==="RESEARCH_METRICS_AVAILABLE").length,
    partial:rows.filter(r=>r.status==="RESEARCH_METRICS_PARTIAL").length,
    blocked:rows.filter(r=>!r.financials).length,
    retry:rows.filter(r=>r.status==="FINANCIAL_EVIDENCE_UNAVAILABLE"||
      ("assessment" in r&&["DOCUMENT_UNAVAILABLE","OUTSIDE_RESEARCH_WINDOW"].includes(r.assessment.review))).map(r=>r.cik)}};
}

function listedDiagnostics(rows:Awaited<ReturnType<typeof researchScreenedIssuerBatch>>["rows"],options:ResearchOptions,secHash:string,nasdaqHash:string,nyseHash:string){
 const at=(options.clock?.()??new Date()).toISOString();
 const source={secHash,nasdaqHash,nyseHash};
 return {researchQueue:prioritizeIssuerResearch(rows,at,source),opportunities:summarizeOpportunityDiscovery(rows,at,source)};
}
