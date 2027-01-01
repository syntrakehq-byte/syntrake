import {reviewListedPage,type ListedReviewReader} from "../investing-core/intelligence/opportunityReview";
import {researchListedIssuerPage} from "../investing-core/intelligence/issuerResearch";
import {readOriginalAnnual} from "./read-original-annual";
import {OPENFIGI_POLICY} from "../market-data-core/openFigiEvidence";
import {SEC_ANNUAL_POLICY} from "../market-data-core/secAnnualStatements";

type Sources=Parameters<typeof researchListedIssuerPage>;
type Cursor=NonNullable<Sources[3]["cursor"]>;

/** Internal bounded worker. The caller owns persistence and must record retries
 * with the page before committing the next cursor. No client-supplied evidence. */
export async function* runListedIssuerResearch(
 sec:Sources[0],nasdaq:Sources[1],nyse:Sources[2],
 options:{userAgent:string;pages:number;readReview?:ListedReviewReader;cursor?:Cursor;signal?:AbortSignal}
){
 if(!Number.isSafeInteger(options.pages)||options.pages<1||options.pages>10)
   throw Error("ISSUER_RUN_BUDGET_INVALID");
 let cursor=options.cursor;
 const seen=new Set<string>();
 for(let page=0;page<options.pages;page++){
   options.signal?.throwIfAborted();
   if(page)await new Promise(resolve=>setTimeout(resolve,2500));
   options.signal?.throwIfAborted();
   const result=await researchListedIssuerPage(sec,nasdaq,nyse,{
     asOf:new Date().toISOString(),userAgent:options.userAgent,
     approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],
     ...(cursor?{cursor}:{}),originalAnnualReader:readOriginalAnnual,
   });
   const {processed,complete,partial,blocked}=result.coverage;
   const offset=cursor?.offset??0;
   if(processed!==complete+partial+blocked||processed!==Math.min(4,result.totalIssuers-offset)||
     (result.nextCursor?.offset??result.totalIssuers)!==offset+processed)
     throw Error("ISSUER_RUN_COVERAGE_INVALID");
   for(const row of result.rows){
     if(seen.has(row.cik)||row.authority!=="NONE"||row.valuation!==null||
        ("assessment" in row&&row.assessment.cik!==row.cik))throw Error("ISSUER_RUN_ROW_INVALID");
     seen.add(row.cik);
   }
   options.signal?.throwIfAborted();
   const next=result.nextCursor?{...result.nextCursor}:null;
   const decisions=await reviewListedPage(result,options.readReview);
   options.signal?.throwIfAborted();
   yield {...result,decisions};
   if(!next)return;
   cursor=next;
 }
}
