import {z} from "zod";
import {screenNasdaqResearchUniverse,buildScreenedListingResearch,type NasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {readOpenFigiEvidence,compareIsinTickerEvidence,validIsin} from "../../market-data-core/openFigiEvidence";
import type {SecIssuerSnapshot} from "../../market-data-core/secIssuerCatalog";
import {readSecIssuerAnnualResearch,SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {calculateAnnualMetrics} from "./fundamentalAnalysis";
import {reconcileReportedCapital} from "./capitalReconciliation";
import {describeReportedDebtFinancing} from "./reportedDebtFinancing";
import {deriveHistoricalAssumptionAnchors} from "./historicalAssumptionAnchors";
import {describeFinancialQuality,compareFinancialQuality,type FinancialQualityInput} from "./financialQuality";
import {describeIssuerFactors} from "./factorResearch";
import {summarizeOpportunityDiscovery} from "./opportunityResearch";
import {buildIssuerResearchThesis} from "./issuerResearchThesis";
import {prioritizeIssuerResearch} from "./issuerResearchQueue";

const time=z.iso.datetime({precision:3});
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
type Metrics=ReturnType<typeof calculateAnnualMetrics>;
/** Explicit research classification, not a quality score, ranking, or investment eligibility.
 * Current annual evidence is not sufficient to price or allocate a security. */
function classify(metrics:Metrics){
 const required=[metrics.operatingMargin,metrics.netMargin,metrics.freeCashFlow,metrics.freeCashFlowMargin,metrics.currentRatio,metrics.revenueGrowth];
 return required.every(m=>m.value!==null)?"RESEARCH_METRICS_AVAILABLE" as const:"RESEARCH_METRICS_PARTIAL" as const;
}
/** Reuse source-specific pre-screen, FIGI and annual statement adapters. No fake issuer
 * UUID, no Market quote, no broker, no persistence, no recommendation. Sequential
 * batch of at most two issuers, one FIGI request and at most four SEC requests.
 * Deliberately separate current issuer research from canonical instrument eligibility. */
export async function researchNasdaqIssuerBatch(sec:SecIssuerSnapshot,directory:NasdaqDirectory,options:{
 asOf:string;afterTicker?:string;limit?:number;tickers?:readonly string[];researchIsinHints?:Readonly<Record<string,string>>;
 expectedSnapshot?:{secHash:string;nasdaqHash:string};
 approvedRightsPolicyIds:readonly string[];userAgent:string;transport?:typeof fetch;clock?:()=>Date;
}){
 const screen=screenNasdaqResearchUniverse(sec,directory,options.asOf);
 if(options.expectedSnapshot&&(options.expectedSnapshot.secHash!==screen.secHash||options.expectedSnapshot.nasdaqHash!==screen.nasdaqHash))throw Error("ISSUER_RESEARCH_SNAPSHOT_CHANGED");
 const limit=z.number().int().min(1).max(2).parse(options.limit??2);
 if(!options.approvedRightsPolicyIds.includes(SEC_ANNUAL_POLICY)||!options.approvedRightsPolicyIds.includes("openfigi-public-symbology-v1"))
   throw Error("ISSUER_RESEARCH_RIGHTS_UNAPPROVED");
 const after=options.afterTicker===undefined?"":token.parse(options.afterTicker);
 const explicit=options.tickers===undefined?null:z.array(token).min(1).max(2).parse(options.tickers);
 if(explicit&&(options.afterTicker!==undefined||new Set(explicit).size!==explicit.length||explicit.length>limit))throw Error("ISSUER_RESEARCH_SELECTION_INVALID");
 // Issuer analysis must not double count multiple securities of the same issuer.
 // Ambiguous multi-listing issuers remain excluded from automatic discovery;
 // explicit sample research retains the original narrower selection contract.
 const counts=new Map<string,number>();
 for(const row of screen.candidates)counts.set(row.cik,(counts.get(row.cik)??0)+1);
 const universe=screen.candidates.filter(x=>explicit||counts.get(x.cik)===1);
 const remaining=universe.filter(x=>explicit?explicit.includes(x.ticker):x.ticker>after);
 if(explicit&&remaining.length!==explicit.length)throw Error("ISSUER_RESEARCH_CANDIDATE_UNAVAILABLE");
 const batch=remaining.slice(0,limit);
 const shared={...(options.transport?{transport:options.transport}:{}),...(options.clock?{clock:options.clock}:{})};
 if(!batch.length)return {scope:"ISSUER_RESEARCH_ONLY" as const,authority:"NONE" as const,rows:[],researchQueue:prioritizeIssuerResearch([],options.asOf,{secHash:screen.secHash,nasdaqHash:screen.nasdaqHash}),comparison:null,nextCursor:null,universeCount:universe.length,secHash:screen.secHash,nasdaqHash:screen.nasdaqHash,opportunities:summarizeOpportunityDiscovery([],options.asOf,{secHash:screen.secHash,nasdaqHash:screen.nasdaqHash})};
 const hints=options.researchIsinHints??{};
 if(Object.keys(hints).some(k=>!batch.some(x=>x.ticker===k)||!validIsin(hints[k])))throw Error("ISSUER_ISIN_HINT_INVALID");
 const primary=batch.map(x=>({ticker:x.ticker,mic:x.mic,currency:"USD" as const}));
 const secondary=primary.flatMap(q=>hints[q.ticker]?[{...q,isin:hints[q.ticker]}]:[]);
 const figi=await readOpenFigiEvidence(sec,[...primary,...secondary],shared);
 const rows=[];
 const profiles:FinancialQualityInput[]=[];
 for(let i=0;i<batch.length;i++){
   const candidate=batch[i],identity=figi[i];
   const base={ticker:candidate.ticker,cik:candidate.cik,mic:candidate.mic,authority:"NONE" as const,
    instrumentEligibility:"UNAVAILABLE" as const,quote:null,valuation:null,identityEvidence:identity,
    listingResearchEvidence:buildScreenedListingResearch(screen,candidate,identity),
    identityCorroboration:hints[candidate.ticker]?compareIsinTickerEvidence(identity,figi.find(f=>f.ticker===candidate.ticker&&f.requestedIsin===hints[candidate.ticker]),hints[candidate.ticker]):null};
   if(identity.reason!=="SUPPORTING_MATCH"||identity.issuerCik!==candidate.cik||!identity.figi){
     rows.push({...base,status:"IDENTITY_REVIEW_REQUIRED" as const,financials:null});continue;
   }
   try{
    const e=await readSecIssuerAnnualResearch(candidate.cik,{...shared,userAgent:options.userAgent});
    time.parse(e.observedAt);
    const age=(Date.parse(e.observedAt.slice(0,10))-Date.parse(e.current.periodEnd))/86400000;
    if(e.observedAt<identity.observedAt||Date.parse(e.observedAt)-Date.parse(screen.asOf)>300000||age<0||age>450){
      rows.push({...base,status:"FINANCIAL_EVIDENCE_STALE" as const,financials:null});continue;
    }
    const metrics=calculateAnnualMetrics(e.current,e.prior);
    const profile={cik:e.cik,industry:e.industry,accountingBasis:e.current.accountingBasis,reportingCurrency:e.current.reportingCurrency,periodEnd:e.current.periodEnd,observedAt:e.observedAt,revisionIds:e.revisionIds,metrics};
    profiles.push(profile);
    rows.push({...base,status:classify(metrics),financials:{scope:e.scope,industry:e.industry,capital:e.capital,distributions:e.distributions,debtFinancing:describeReportedDebtFinancing(e.debtFinancing,e.observedAt,options.approvedRightsPolicyIds),capitalReconciliation:e.capital?reconcileReportedCapital(e.capital):null,historicalAssumptionAnchors:deriveHistoricalAssumptionAnchors(e,e.observedAt,options.approvedRightsPolicyIds),thesis:buildIssuerResearchThesis(e,e.observedAt,options.approvedRightsPolicyIds),quality:describeFinancialQuality(metrics),factors:describeIssuerFactors(profile,e.observedAt,options.approvedRightsPolicyIds),reportingCurrency:e.current.reportingCurrency,periodEnd:e.current.periodEnd,
     observedAt:e.observedAt,accession:e.accession,sourceUri:e.sourceUri,revisionIds:e.revisionIds,metrics}});
   }catch{
    rows.push({...base,status:"FINANCIAL_EVIDENCE_UNAVAILABLE" as const,financials:null});
   }
   if(i+1<batch.length)await new Promise(resolve=>setTimeout(resolve,200));
 }
 const completedAt=(options.clock??(()=>new Date()))().toISOString();
 return {scope:"ISSUER_RESEARCH_ONLY" as const,authority:"NONE" as const,rows,researchQueue:prioritizeIssuerResearch(rows,completedAt,{secHash:screen.secHash,nasdaqHash:screen.nasdaqHash}),opportunities:summarizeOpportunityDiscovery(rows,completedAt,{secHash:screen.secHash,nasdaqHash:screen.nasdaqHash}),comparison:profiles.length===2?compareFinancialQuality(profiles[0],profiles[1],completedAt):null,
  nextCursor:!explicit&&remaining.length>batch.length?batch.at(-1)!.ticker:null,universeCount:universe.length,secHash:screen.secHash,nasdaqHash:screen.nasdaqHash};
}
