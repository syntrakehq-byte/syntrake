import {createHash} from "node:crypto";
import type {normalizeSecIssuerAnnualResearch} from "../../market-data-core/secAnnualStatements";
import {calculateAnnualMetrics} from "./fundamentalAnalysis";
import {reconcileOriginalAnnualResearch} from "./originalAnnualReconciliation";

type Annual=ReturnType<typeof normalizeSecIssuerAnnualResearch>;
type Options={
  asOf:string;
  clock?:()=>Date;
  originalAnnualReader?:(cik:string)=>Promise<unknown>;
};
const required=["operatingMargin","netMargin","freeCashFlow","freeCashFlowMargin","currentRatio","revenueGrowth"] as const;
const conflicts=new Set(["ORIGINAL_FACT_CONFLICT","ORIGINAL_API_VALUE_CONTRADICTION","ORIGINAL_API_FACT_CONFLICT"]);

/** Only for the issuer research lane. Keep the API calculation and any subsequent
 * document-derived calculation distinct. No substitution into valuation inputs. */
export async function assessAnnualResearch(annual:Annual,options:Options){
  const apiMetrics=calculateAnnualMetrics(annual.current,annual.prior);
  const {revenue,operatingIncome,operatingCashFlow,capexOutflow}=annual.current;
  const needsOriginal=[revenue,operatingIncome,operatingCashFlow,capexOutflow].includes(null);
  let reconciliation:ReturnType<typeof reconcileOriginalAnnualResearch>|null=null;
  let review=needsOriginal?"READER_NOT_CONFIGURED":"NOT_REQUIRED";
  if(needsOriginal&&options.originalAnnualReader){
    try{
      const raw=await options.originalAnnualReader(annual.cik);
      const cutoff=(options.clock??(()=>new Date()))().toISOString();
      const elapsed=Date.parse(cutoff)-Date.parse(options.asOf);
      if(elapsed>=0&&elapsed<=300_000&&cutoff>=annual.observedAt){
        reconciliation=reconcileOriginalAnnualResearch(annual,raw,cutoff);
        review=reconciliation.status==="RESEARCH_ONLY"?"RECONCILED":reconciliation.reason;
      }else review="OUTSIDE_RESEARCH_WINDOW";
    }catch{review="DOCUMENT_UNAVAILABLE";}
  }
  const verified=reconciliation?.status==="RESEARCH_ONLY"?reconciliation:null;
  const metrics=verified?.metrics??apiMetrics;
  const blocked=conflicts.has(review);
  const missing=required.filter(key=>metrics[key].value===null).map(key=>({key,reason:metrics[key].reason}));
  const recovered=required.filter(key=>apiMetrics[key].value===null&&metrics[key].value!==null);
  const status=blocked?"RESEARCH_EVIDENCE_CONFLICT" as const:
    missing.length?"RESEARCH_METRICS_PARTIAL" as const:"RESEARCH_METRICS_AVAILABLE" as const;
  const receipt={
    schema:"issuer-annual-research-v1",cik:annual.cik,accession:annual.accession,
    observedAt:verified?.originalSource.observedAt??annual.observedAt,
    annualRevisions:annual.revisionIds,cashFlowRevision:annual.cashFlowFactEvidence.revisionId,
    originalRevision:verified?.revisionId??null,review,status,
    required:required.length,available:required.length-missing.length,missing,recovered,
    authority:"NONE" as const,canonicalPromotion:false as const,
  };
  const revisionId="sha256:"+createHash("sha256").update(JSON.stringify([receipt,metrics])).digest("hex");
  return {status,apiMetrics,metrics:blocked?null:metrics,originalReconciliation:reconciliation,
    assessment:{...receipt,revisionId}};
}
