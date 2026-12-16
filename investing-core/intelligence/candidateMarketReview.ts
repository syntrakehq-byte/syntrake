import {inspectCandidateClose} from "../../market-data-core/dynamicMarketGateway";
import {researchListedIssuerPage} from "./issuerResearch";

type Inputs=Parameters<typeof researchListedIssuerPage>;
type Market=Pick<Parameters<typeof inspectCandidateClose>[0],"env"|"checkoutSha"|"transport"|"clock">;

/** At most one observation per venue per page, independent of how many
 * issuers are already registered. Keep the existing source-bound cursor. */
export async function researchCandidateMarketPage(sec:Inputs[0],nasdaq:Inputs[1],nyse:Inputs[2],
 options:Inputs[3],market:Market,registeredCiks:ReadonlySet<string>){
 const page=await researchListedIssuerPage(sec,nasdaq,nyse,options);
 const venues=new Set<string>();
 const observations=[];
 for(const row of page.rows){
   if(!row.financials||row.identityEvidence.reason!=="SUPPORTING_MATCH"||
      registeredCiks.has(row.cik)||venues.has(row.mic))continue;
   venues.add(row.mic);
   const observation=await inspectCandidateClose({...market,ticker:row.ticker,mic:row.mic});
   observations.push({ticker:row.ticker,cik:row.cik,mic:row.mic,accession:row.financials.accession,
     financialRevision:row.assessment.revisionId,observation,valuation:null,decision:"ABSTAIN" as const});
 }
 return {snapshot:page.snapshot,totalIssuers:page.totalIssuers,nextCursor:page.nextCursor,
   coverage:page.coverage,observations,authority:"NONE" as const};
}
