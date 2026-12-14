import {withInvestingNewsApiV1} from "../../news-core/engineNewsReader";
import {collectPortfolioNewsV1,collectInvestingNewsV1,collectCanonicalAssetNewsV1} from "../portfolio/pagedNewsEvidence";

/** Internal, read-only server boundary. Never receives browser-defined identities
 * or data from another account. News Core remains consumer-neutral. */
export function readInvestingPagedNewsV1(asOf:string){
 return withInvestingNewsApiV1((api,auth)=>collectInvestingNewsV1(api,auth,asOf));
}
export function readInvestingCanonicalAssetNewsV1(input:Parameters<typeof collectCanonicalAssetNewsV1>[2]){
 return withInvestingNewsApiV1((api,auth)=>collectCanonicalAssetNewsV1(api,auth,input));
}

export function readInvestingPortfolioNewsV1(input:Parameters<typeof collectPortfolioNewsV1>[2]){
 return withInvestingNewsApiV1((api,auth)=>collectPortfolioNewsV1(api,auth,input));
}
