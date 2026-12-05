import test from "node:test";
import assert from "node:assert/strict";
import {bindObservationForResearch,composeIntegratedResearchReview} from "../server/integratedResearchPreview";
import type {UnverifiedImportReadback} from "../server/readOwnPortfolioImport";
const sha="a".repeat(40),cutoff="2026-12-05T10:00:00.000Z",at="2026-12-05T10:02:00.000Z";
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const snapshot:UnverifiedImportReadback={kind:"UNVERIFIED_IMPORT",evidenceStatus:"UNVERIFIED",snapshotId:uuid(1),portfolioId:uuid(2),schemaVersion:"R2_IMPORT_DRAFT_V1",
 provenance:{source:"MANUAL_ENTRY",sourceReference:"fixture",asOf:"2026-12-04T10:00:00.000Z"},portfolioName:"Fixture",baseCurrency:"EUR",
 reportedCoverage:{cash:"PARTIAL",positions:"NOT_REPORTED"},cashBalances:[{currency:"USD",minor:100n,verification:"UNVERIFIED"}],positions:[],plannedContributions:[],
 verifiedCash:"UNAVAILABLE",valuation:"UNAVAILABLE",performance:"UNAVAILABLE",ledgerChanged:false};
const observationId=uuid(3),coverage={version:"investing-observation-v1",portfolioId:snapshot.portfolioId,snapshotId:snapshot.snapshotId,observationId,
 declarationAsOf:snapshot.provenance.asOf,evidence:"UNVERIFIED",baseCurrency:"EUR",cash:[{currency:"USD",status:"INDICATIVE"}],unresolvedPositions:0,
 marketRequested:true,nav:null,buyingPower:null,globalNews:{status:"AVAILABLE",paginationComplete:false,facts:[{factRevisionId:"fact"}],publicationRevisionIds:["pub"]}};
const receipt={sourceSha:sha,cutoff,coverage};
test("bind only a recent exact-SHA immutable owner-scoped observation; no amount is upgraded",()=>{
 const b=bindObservationForResearch(snapshot,receipt,observationId,sha,at);assert.ok(b);
 assert.equal(b.news.factCount,1);assert.equal(b.nav,null);assert.equal(b.buyingPower,null);assert.equal(b.evidence,"UNVERIFIED");
 assert.equal(bindObservationForResearch(snapshot,{...receipt,sourceSha:"b".repeat(40)},observationId,sha,at),null);
 assert.equal(bindObservationForResearch(snapshot,receipt,observationId,sha,"2026-12-05T10:06:00.000Z"),null);
 assert.equal(bindObservationForResearch(snapshot,receipt,uuid(4),sha,at),null);
 assert.equal(bindObservationForResearch({...snapshot,portfolioId:uuid(4)},receipt,observationId,sha,at),null);
 assert.equal(bindObservationForResearch(snapshot,{...receipt,coverage:{...coverage,nav:"123"}},observationId,sha,at),null);
 const r=composeIntegratedResearchReview(b,{scope:"FIXED_PUBLIC_SAMPLE_NOT_PORTFOLIO_HOLDINGS",completedAt:at,issuers:null,
 macro:{euroArea:null,us:null},meta:null,sourceStatus:{issuer:"UNAVAILABLE",euroArea:"UNAVAILABLE",us:"UNAVAILABLE"}});
 assert.equal(r.portfolioRisk,null);assert.equal(r.valuation,null);assert.equal(r.orders,null);assert.equal(r.executionEligibility,"UNAVAILABLE");
});
