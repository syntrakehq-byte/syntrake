import { reviewTwelveDataPilotIdentity } from "../market-data-core/twelveData";
async function main(){
 const env=process.env,sha=env.VERCEL_GIT_COMMIT_SHA;
 if(env.VERCEL_ENV!=="preview"||!sha||env.SYNTRAKE_MARKET_IDENTITY_REVIEW_SHA!==sha)return;
 // Fixed regression cases only. The provider adapter accepts any eligible pair.
 const targets=[{symbol:"AAPL",isin:"US0378331005",mic:"XNGS"},{symbol:"MSFT",isin:"US5949181045",mic:"XNGS"}] as const;
 const results=await reviewTwelveDataPilotIdentity({targets,env,checkoutSha:sha});
 for(const row of results)console.log("TWELVE_DATA_IDENTITY_REVIEW",JSON.stringify(row));
 if(results.some(r=>r.status!=="CORROBORATED_FOR_REVIEW"))throw Error("TWELVE_DATA_IDENTITY_REVIEW_INCOMPLETE");
 console.log("TWELVE_DATA_IDENTITY_REVIEW_PASS",{sha,count:results.length,authority:"NONE"});
}
main().catch(e=>{console.error("TWELVE_DATA_IDENTITY_REVIEW_FAILED",e instanceof Error&&/^[A-Z_]{1,80}$/.test(e.message)?e.message:"UNCLASSIFIED");process.exitCode=1;});
