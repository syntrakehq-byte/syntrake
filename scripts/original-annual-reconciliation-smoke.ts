import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readSecIssuerAnnualResearch} from "../market-data-core/secAnnualStatements";
import {reconcileOriginalAnnualResearch} from "../investing-core/intelligence/originalAnnualReconciliation";
const exec=promisify(execFile);
async function main(){
 const userAgent="SYNTRAKE Registry Research security@syntrake.com";
 for(const cik of ["0000824142","0001675149"]){
  const annual=await readSecIssuerAnnualResearch(cik,{userAgent});
  const result=await exec("python3",["scripts/sec_original_annual_evidence.py",cik],{timeout:60000,maxBuffer:2_000_000});
  const lines=result.stdout.trim().split("\n").filter(x=>x.startsWith("SEC_ORIGINAL_ANNUAL_EVIDENCE "));
  assert.equal(lines.length,1);
  const evidence=JSON.parse(lines[0].slice("SEC_ORIGINAL_ANNUAL_EVIDENCE ".length));
  const reconciled=reconcileOriginalAnnualResearch(annual,evidence,new Date().toISOString());
  console.log("SEC_ORIGINAL_RECONCILIATION_LIVE",JSON.stringify({cik,accession:annual.accession,result:reconciled}));
  assert.equal(reconciled.status,"RESEARCH_ONLY");assert.equal(reconciled.canonicalPromotion,false);
  // Fixed real regression: no gross-tax revenue or machinery capex substitution.
  if(cik==="0000824142"&&reconciled.status==="RESEARCH_ONLY"){
   assert.ok(reconciled.alternativeMetrics.reportedRevenueIncludingAssessedTax);
   assert.ok(reconciled.alternativeMetrics.reportedMachineryAndEquipmentPurchases);
   assert.equal(reconciled.alternativeMetrics.standardFcfSubstitution,false);
  }
 }
}
main().catch(e=>{console.error("ORIGINAL_RECONCILIATION_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
