import test from "node:test";
import assert from "node:assert/strict";
import {reconstructReviewedTotalReturn} from "../../market-data-core/totalReturnSeries";
import type {HistoricalMarketDataResult} from "../../market-data-core/contracts";
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const asOf="2026-12-05T12:00:00.000Z",dates=["2026-12-01","2026-12-02","2026-12-03","2026-12-04"];
const history:HistoricalMarketDataResult={request:{listingId:uuid(1),startDate:dates[0],endDate:dates[3],asOf,interval:"1day",adjustment:"none"},
 status:"AVAILABLE",listingId:uuid(1),instrumentId:uuid(2),providerId:uuid(3),rightsPolicyId:uuid(4),currency:"USD",interval:"1day",adjustment:"none",
 points:dates.map((marketDate,i)=>({marketDate,close:["100","50","49","51"][i],revisionId:uuid(10+i),asKnownAt:asOf,sourceRevision:"a".repeat(64),qualityFlags:[]}))};
const value={instrumentId:uuid(2),listingId:uuid(1),currency:"USD",startDate:dates[0],endDate:dates[3],
 coverage:"REVIEWED_COMPLETE_SESSIONS_AND_CORPORATE_ACTIONS",reviewEvidenceId:"review",sessionCalendarRevisionId:"calendar",
 sessions:dates,priceBasis:"UNADJUSTED_CLOSES_VERIFIED",distributionBasis:"GROSS_CASH_PER_PRE_ACTION_SHARE",unsupportedActions:false,
 actions:[{kind:"SPLIT",eventId:"split",exDate:dates[1],newShares:"2",oldShares:"1",sourceRevisionId:"split-source"},
 {kind:"CASH_DISTRIBUTION",eventId:"cash",exDate:dates[2],amountPerPreActionShare:"1",sourceRevisionId:"cash-source"}]};
const coverageEvidence={status:"AVAILABLE",revisionId:"reviewed-actions",schemaVersion:"1.0",firstSeenAt:asOf,ingestedAt:asOf,asKnownAt:asOf,
 sourceRefs:["review","calendar","split-source","cash-source"].map(originalSourceId=>({provider:"TEST_FIXTURE",originalSourceId,requestId:null,sourceDocumentUri:null})),
 quality:{coverage:"FULL",flags:[]},rights:{policyId:"actions-policy",display:true,retentionUntil:null},value};
const context={asOf,observedAt:asOf,approvedRightsPolicyIds:[uuid(4),"actions-policy"],coveragePolicyId:"actions-policy",
 historyRights:{policyId:uuid(4),display:true,retentionUntil:null}};
const input={history,coverageEvidence,context};
test("reviewed split and cash dividend do not create false drawdowns on ex-date",()=>{
 const r=reconstructReviewedTotalReturn(input);assert.equal(r.status,"AVAILABLE");if(r.status!=="AVAILABLE")return;
 assert.equal(r.points[1].grossFactor,"1.000000000000");assert.equal(r.points[2].grossFactor,"1.000000000000");
 assert.equal(r.points[2].totalReturnIndex,"100.000000000000");assert.equal(r.totalReturn,"0.040816326531");
 assert.equal(r.authority,"NONE");
});
test("rejects absent review, wrong identity, missing sessions, unsupported actions and unlicensed inputs",()=>{
 for(const bad of [null,{...coverageEvidence,value:{...value,unsupportedActions:true}},
 {...coverageEvidence,value:{...value,listingId:uuid(8)}},{...coverageEvidence,value:{...value,sessions:dates.slice(1)}},
 {...coverageEvidence,value:{...value,actions:[...value.actions,value.actions[0]]}},
 {...coverageEvidence,sourceRefs:coverageEvidence.sourceRefs.filter(s=>s.originalSourceId!=="split-source")},
 {...coverageEvidence,rights:{...coverageEvidence.rights,retentionUntil:asOf}}]){
 assert.equal(reconstructReviewedTotalReturn({...input,coverageEvidence:bad}).status,"UNAVAILABLE");
 }
 assert.equal(reconstructReviewedTotalReturn({...input,context:{...context,approvedRightsPolicyIds:[]}}).status,"UNAVAILABLE");
 assert.equal(reconstructReviewedTotalReturn({...input,history:{...history,points:history.points.slice(1)}}).status,"UNAVAILABLE");
});
