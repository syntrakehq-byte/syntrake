import assert from "node:assert/strict";
import {readIssuerActionDates,ISSUER_ACTION_RESEARCH_POLICY} from "../market-data-core/issuerActionDates";
async function main(){
 for(const issuer of ["AAPL","MSFT"] as const){
  const r=await readIssuerActionDates(issuer,{approvedRightsPolicyIds:[ISSUER_ACTION_RESEARCH_POLICY]});
  if(r.status!=="PARTIAL"){console.log("ISSUER_ACTION_LIVE",JSON.stringify({issuer,status:r.status,reason:r.reason}));throw Error("ISSUER_LIVE_UNAVAILABLE_"+issuer);}
  const explicit=r.events.filter(e=>e.exDate!==null).length;
  console.log("ISSUER_ACTION_LIVE",JSON.stringify({issuer,status:r.status,observations:r.events.length,explicitDates:explicit,coverage:r.coverage,revisionId:r.revisionId}));
  assert.ok(explicit>0);assert.equal(r.coverage,null);assert.equal(r.totalReturnAuthority,"NONE");
  if(issuer==="AAPL"){assert.ok(r.events.some(e=>e.kind==="SPLIT"&&e.exDate==="2020-08-31"));assert.ok(r.events.some(e=>e.kind==="CASH_DISTRIBUTION"&&e.exDate===null));}
 }
}
main().catch(e=>{console.error("ISSUER_ACTION_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
