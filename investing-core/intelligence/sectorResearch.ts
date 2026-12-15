import {createHash} from "node:crypto";
import type {normalizeSecIssuerAnnualResearch} from "../../market-data-core/secAnnualStatements";
import {assessIndustryMetricApplicability} from "./industryMetricApplicability";
import {calculateAnnualSupplementMetrics,calculateSectorRatios,isCurrentAnnualPeriod} from "./fundamentalAnalysis";

type Annual=ReturnType<typeof normalizeSecIssuerAnnualResearch>;
function profile(sic:string){
 const code=Number(sic);
 if(code>=6000&&code<=6799)return "FINANCE_INSURANCE_REAL_ESTATE";
 if(code>=2830&&code<=2839)return "PHARMACEUTICALS";
 if(code>=4000&&code<=4799)return "TRANSPORT";
 if(code>=2000&&code<=3999)return "MANUFACTURING";
 return "GENERAL";
}

/** Current SIC is a routing hint only. Use reported annual inputs, keeping
 * comparisons separate from the generic six-metric completeness count. */
export function assessSectorResearch(annual:Annual,asOf:string){
 const gate=assessIndustryMetricApplicability(annual.industry,{cik:annual.cik,asOf});
 const scope={authority:"NONE" as const,valuation:null,peerRanking:null};
 if(!gate.industry||annual.industry.observedAt!==annual.observedAt||
    annual.observedAt>asOf||!isCurrentAnnualPeriod(annual.current.periodEnd,asOf))
   return {...scope,status:"UNAVAILABLE" as const,reason:"INDUSTRY_OR_ANNUAL_EVIDENCE_UNAVAILABLE"};
 const sector=profile(gate.industry.sic);
 const ratios=calculateSectorRatios(annual);
 const extra=calculateAnnualSupplementMetrics(annual.current,annual.prior,annual.supplement.current,annual.supplement.prior);
 const all={...ratios,...extra};
 const selected={
   FINANCE_INSURANCE_REAL_ESTATE:["returnOnParentEquity","returnOnAssets","parentEquityToAssets"],
   PHARMACEUTICALS:["researchExpenseToClosingAssets","cashToClosingAssets","netOperatingCashUse","researchExpenseToRevenue"],
   TRANSPORT:["operatingLeaseCostToRevenue","operatingCashFlowMargin","operatingIncomeToInterestExpense","assetTurnover"],
   MANUFACTURING:["grossMargin","assetTurnover","operatingCashFlowToClosingAssets","researchExpenseToRevenue"],
   GENERAL:["returnOnAssets","returnOnParentEquity","operatingCashFlowMargin"],
 } as const;
 const measures=selected[sector].map(key=>({key,...all[key]}));
 const available=measures.filter(m=>m.value!==null).length;
 const evidence={schema:"issuer-sector-v1",cik:annual.cik,accession:annual.accession,
   observedAt:annual.observedAt,periodEnd:annual.current.periodEnd,currency:annual.current.reportingCurrency,
   sector,sic:gate.industry.sic,industryRevision:gate.industry.revisionId,
   annualRevisions:annual.revisionIds,supplementRevision:annual.supplement.revisionId,
   inputs:annual.sectorInputs,inputsRevision:annual.sectorRevisionId,measures};
 return {...scope,...evidence,status:"RESEARCH_ONLY" as const,available,required:measures.length,
   modelReview:gate.dcfApplicability,
   revisionId:"sha256:"+createHash("sha256").update(JSON.stringify(evidence)).digest("hex")};
}
