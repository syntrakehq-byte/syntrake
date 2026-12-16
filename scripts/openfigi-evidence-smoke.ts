import assert from "node:assert/strict";
import {readSecIssuerCatalog} from "../market-data-core/secIssuerCatalog";
import {readOpenFigiEvidence,corroborateOpenFigiCrosswalk} from "../market-data-core/openFigiEvidence";
import {readNasdaqDirectory,screenNasdaqResearchUniverse} from "../market-data-core/nasdaqResearchUniverse";
import {readFileSync} from "node:fs";
import {publicIdentities,reviewNewIssuerIdentities} from "../investing-core/intelligence/issuerIdentityReview";
import {readOtherListedDirectory,screenNyseCommonStock} from "../market-data-core/filteredCommonStockDiscovery";
import {prepareReviewedPreviewRegistry} from "../market-data-core/reviewedPreviewRegistry";
import {comparePublicIsinToRegistry} from "../market-data-core/publicIsinCrosswalk";
async function main(){
 const sec=await readSecIssuerCatalog({userAgent:"SYNTRAKE Registry Research security@syntrake.com"});
 const evidenceFile=process.argv[2];
 if(!evidenceFile)throw Error("NPORT_EVIDENCE_FILE_REQUIRED");
 const all=publicIdentities.parse(JSON.parse(readFileSync(evidenceFile,"utf8")));
 const recorded=JSON.parse(readFileSync("docs/investing/evidence/preview-registry-readback-20261206.json","utf8"));
 const routes=prepareReviewedPreviewRegistry(recorded,recorded.observedAt,recorded.observedAt);
 const known=new Set(routes.map(r=>r.registry[0].listing.ticker));
 const registeredCiks=new Set(routes.flatMap(r=>r.registry[0].identifiers.filter(e=>e.type==="CIK").map(e=>e.value)));
 const evidence={...all,rows:all.rows.filter(row=>known.has(row.ticker))};
 assert.equal(evidence.rows.length,routes.length);
 const [directory,nyse]=await Promise.all([readNasdaqDirectory(),readOtherListedDirectory()]);
 const screen=screenNasdaqResearchUniverse(sec,directory,new Date().toISOString());
 const jobs=evidence.rows.map(r=>{const x=screen.candidates.find(c=>c.ticker===r.ticker);
   assert.ok(x);return {ticker:r.ticker,mic:x.mic,currency:r.currency};});
 const rows=await readOpenFigiEvidence(sec,[...jobs,...jobs.map((q,i)=>({...q,isin:evidence.rows[i].isin}))]);
 for(const row of rows)console.log("OPENFIGI_LIVE_EVIDENCE",JSON.stringify(row));
 for(const row of rows){
  assert.equal(row.reason,"SUPPORTING_MATCH");assert.equal(row.authority,"NONE");assert.ok(row.figi);
 }
 assert.notEqual(rows[0].figi?.shareClassFIGI,rows[1].figi?.shareClassFIGI);
 const crosswalk=jobs.map((_,i)=>corroborateOpenFigiCrosswalk(rows[i],rows[i+jobs.length]));
 for(const r of crosswalk){assert.equal(r.status,"CORROBORATED_FOR_REVIEW");console.log("CANONICAL_CROSSWALK_REVIEW",JSON.stringify({result:r,nport:evidence.sourceUri,nportHash:evidence.hash,nportObservedAt:evidence.observedAt,reportDate:evidence.reportDate,nasdaqHash:screen.nasdaqHash,authority:"NONE"}));}
 const at=new Date().toISOString();
 for(const x of crosswalk){
  assert.equal(x.status,"CORROBORATED_FOR_REVIEW");if(x.status!=="CORROBORATED_FOR_REVIEW")throw Error("CROSSWALK_UNAVAILABLE");
  const route=routes.find(r=>r.candidate.listing?.ticker===x.ticker);assert.ok(route);
  const matched=comparePublicIsinToRegistry({nport:evidence,crosswalk:x,route,registryAsOf:recorded.observedAt,asOf:at});
  if(matched.status!=="CORROBORATED_FOR_REVIEW")throw Error(matched.reason);
  assert.equal(matched.status,"CORROBORATED_FOR_REVIEW");
  assert.equal(matched.canonicalIsinVerified,false);assert.equal(matched.valuationReady,false);
  console.log("PUBLIC_ISIN_REGISTRY_CORROBORATION",JSON.stringify(matched));
 }
 // The first screened issuer on each venue is a diagnostic probe, never a registration.
 const probes=[screen.candidates,screenNyseCommonStock(sec,nyse,at).candidates]
   .map(group=>group.find(c=>!registeredCiks.has(c.cik)));
 const seen=new Set<string>(),confirmed=new Set<string>();
 let cursor:{snapshot:string;offset:number}|undefined;
 let eligible=0;
 for(let batch=0;batch<5;batch++){
  await new Promise(resolve=>setTimeout(resolve,2500));
  const page=await reviewNewIssuerIdentities(sec,directory,nyse,all,{
    asOf:new Date().toISOString(),registeredCiks,...(cursor?{cursor}:{})});
  eligible=page.eligible;
  for(const row of page.rows){
   assert.ok(!registeredCiks.has(row.cik)&&!seen.has(row.cik));
   seen.add(row.cik);
   assert.equal(row.authority,"NONE");
   if(row.status==="CORROBORATED_FOR_REVIEW")confirmed.add(row.cik);
   console.log("IDENTITY_RESULT",JSON.stringify({
    ticker:row.ticker,cik:row.cik,status:row.status,venue:"requestedMic" in row?row.requestedMic:row.mic,
    ...("reasons" in row?{reasons:row.reasons}:{revision:row.revisionId})
   }));
  }
  assert.equal(page.canonicalPromotions,0);
  cursor=page.nextCursor??undefined;
  if(!cursor)break;
  assert.equal(cursor.offset,seen.size);
 }
 if(!cursor)assert.equal(seen.size,eligible);
 for(const probe of probes){
  if(!probe)continue;
  const hasPublicId=all.rows.some(r=>r.ticker===probe.ticker);
  console.log("IDENTITY_PROBE",JSON.stringify({ticker:probe.ticker,hasPublicId,
    examined:seen.has(probe.cik),confirmed:confirmed.has(probe.cik)}));
 }
 console.log("IDENTITY_TOTALS",JSON.stringify({eligible,examined:seen.size,confirmed:confirmed.size,
   remaining:eligible-seen.size,canonicalPromotions:0}));
 console.log("OPENFIGI_LIVE_PASS",{count:crosswalk.length,canonicalPromotions:0});
}
main().catch(e=>{console.error("OPENFIGI_LIVE_FAILED",e instanceof Error?e.message:"UNKNOWN");process.exitCode=1;});
