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
 const r=composeIntegratedResearchReview(b,{scope:"FIXED_PUBLIC_SAMPLE_NOT_PORTFOLIO_HOLDINGS",completedAt:at,issuers:null,researchQueue:null,discovery:{mode:"SAMPLE",status:"UNAVAILABLE",universeCount:null,nextCursor:null},
 costOfCapitalEvidence:{status:"UNAVAILABLE",authority:"NONE",impliedErpEvidence:null,reviewedIssuerBeta:null,reviewedMarginalDebtCost:null,reviewedTaxShield:null,reviewedMarketCapitalWeights:null,waccBps:null,companyCostOfEquityBps:null,blockers:[]},
 macro:{euroArea:null,us:null,longHorizon:{status:"UNAVAILABLE",authority:"NONE",waccBps:null,equityRiskPremiumBps:null,terminalGrowthBps:null,companyGrowthBps:null}},meta:null,sourceStatus:{issuer:"UNAVAILABLE",euroArea:"UNAVAILABLE",us:"UNAVAILABLE"}});
 assert.equal(r.portfolioRisk,null);assert.equal(r.valuation,null);assert.equal(r.orders,null);assert.equal(r.executionEligibility,"UNAVAILABLE");
});

import {readPublicSampleMarketQuote} from "../../market-data-core/publicSampleMarketQuote";
test("public quote diagnostic requires exact current corroboration and market listing, never canonical authority",async()=>{
 const now="2026-12-05T15:18:00.000Z";
 const e={status:"CORROBORATED_RESEARCH",authority:"NONE",ticker:"AAPL",issuerCik:"0000320193",requestedMic:"XNGS",currency:"USD",requestedIsin:"US0378331005",observedAt:now,secHash:"a".repeat(64),responseHash:"b".repeat(64),revisionId:"sha256:"+"c".repeat(64),canonicalInstrumentId:null,canonicalListingId:null};
 const candidate={name:"Apple Inc",symbol:"AAPL",mic:"XNGS",currency:"USD",kind:"EQUITY" as const,token:"fixture"};
 const quote={status:"AVAILABLE" as const,kind:"EQUITY" as const,symbol:"AAPL",name:"Apple Inc",mic:"XNGS",currency:"USD",price:"100",marketDate:"2026-12-03",observedAt:now,provider:"TWELVE_DATA" as const,interval:"1day" as const,priceType:"DAILY_CLOSE" as const,exchangeTimezone:"America/New_York",source:"PROVIDER" as const,providerCalls:1 as const};
 let discoveryCalls=0,quoteCalls=0;
 const core={discover:async()=>{discoveryCalls++;return [candidate];},readInstrument:async()=>{quoteCalls++;return quote;}};
 const clock=()=>new Date(now);
 assert.equal((await readPublicSampleMarketQuote(null,"Apple Inc",core,clock)).status,"UNAVAILABLE");
 assert.equal(discoveryCalls,0);assert.equal(quoteCalls,0);
 assert.equal((await readPublicSampleMarketQuote(e,"Apple Inc",{...core,discover:async()=>[{...candidate,mic:"XNAS"}]},clock)).status,"UNAVAILABLE");
 assert.equal(quoteCalls,0);
 const result=await readPublicSampleMarketQuote(e,"Apple Inc",core,clock);
 assert.equal(result.status,"INDICATIVE_RESEARCH_QUOTE");assert.equal(result.canonicalInstrumentId,null);assert.equal(result.authority,"NONE");assert.equal(result.quote?.price,"100");
 assert.equal(quoteCalls,1);
 assert.equal((await readPublicSampleMarketQuote(e,"Apple Inc",{...core,readInstrument:async()=>({...quote,marketDate:"2026-12-05"})},clock)).status,"UNAVAILABLE");
});

import {publicResearchSelectionSchema} from "../server/integratedResearchPreview";
import {researchNasdaqIssuerBatch} from "../intelligence/issuerResearch";
import {parseSecIssuerCatalog} from "../../market-data-core/secIssuerCatalog";
import {parseNasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {OPENFIGI_POLICY} from "../../market-data-core/openFigiEvidence";
test("discovery cursor is bounded and tied to both official source snapshots",async()=>{
 const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[1,"Acme Inc","AAA","Nasdaq"],[2,"B Corp","BBB","Nasdaq"],[3,"C Corp","CCC","Nasdaq"],[4,"Dual Corp","DDD","Nasdaq"],[4,"Dual Corp","DDE","Nasdaq"]]}),at);
 const directory=parseNasdaqDirectory(["Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares","AAA|Acme Inc - Common Stock|Q|N|N|100|N|N","BBB|B Corp - Common Stock|Q|N|N|100|N|N","CCC|C Corp - Common Stock|Q|N|N|100|N|N","DDD|Dual Corp - Common Stock|Q|N|N|100|N|N","DDE|Dual Corp - Common Stock|Q|N|N|100|N|N","File Creation Time: 1204202617:03|||||||"].join("\n"),at);
 let calls=0;
 const options={asOf:at,userAgent:"SYNTRAKE Test test@example.com",approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],clock:()=>new Date(at),transport:async(_url:RequestInfo|URL,init?:RequestInit)=>{calls++;return Response.json(JSON.parse(String(init?.body)).map(()=>({warning:"No identifier found."})));}};
 const first=await researchNasdaqIssuerBatch(sec,directory,options);
 assert.deepEqual(first.rows.map(x=>x.ticker),["AAA","BBB"]);assert.equal(first.universeCount,3);assert.equal(first.nextCursor,"BBB");
 const cursor={afterTicker:"BBB",secHash:first.secHash,nasdaqHash:first.nasdaqHash};
 assert.ok(publicResearchSelectionSchema.safeParse({mode:"DISCOVERY",cursor}).success);
 const second=await researchNasdaqIssuerBatch(sec,directory,{...options,afterTicker:cursor.afterTicker,expectedSnapshot:{secHash:cursor.secHash,nasdaqHash:cursor.nasdaqHash}});
 assert.deepEqual(second.rows.map(x=>x.ticker),["CCC"]);assert.equal(second.nextCursor,null);assert.equal(calls,2);
 assert.equal(second.opportunities.eligibleCount,0);
 await assert.rejects(researchNasdaqIssuerBatch(sec,directory,{...options,afterTicker:"BBB",expectedSnapshot:{secHash:"0".repeat(64),nasdaqHash:cursor.nasdaqHash}}),/ISSUER_RESEARCH_SNAPSHOT_CHANGED/);assert.equal(calls,2);
 for(const bad of [{mode:"SAMPLE",cursor},{mode:"DISCOVERY",cursor:{afterTicker:"BBB"}},{mode:"DISCOVERY",cursor:{...cursor,afterTicker:"../../"}},{mode:"DISCOVERY",tickers:["PRIVATE"]}])assert.equal(publicResearchSelectionSchema.safeParse(bad).success,false);
});

import {buildScreenedListingResearch,screenNasdaqResearchUniverse} from "../../market-data-core/nasdaqResearchUniverse";
import {parseOpenFigiEvidence} from "../../market-data-core/openFigiEvidence";
import {readScreenedPublicMarketQuote} from "../../market-data-core/publicSampleMarketQuote";
test("screened discovery connects a non-sample issuer to the same daily quote consumer without promoting identity",async()=>{
 const sec=parseSecIssuerCatalog(JSON.stringify({fields:["cik","name","ticker","exchange"],data:[[1,"Acme Inc","AAA","Nasdaq"]]}),at);
 const directory=parseNasdaqDirectory(["Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares","AAA|Acme Inc - Common Stock|Q|N|N|100|N|N","File Creation Time: 1204202617:03|||||||","BBB|Unused Inc - Common Stock|Q|N|N|100|N|N"].slice(0,3).join("\n"),at);
 const screen=screenNasdaqResearchUniverse(sec,directory,at),candidate=screen.candidates[0];
 assert.equal(candidate.ticker,"AAA");
 // Synthetic mapping fixture: identifiers are syntactically valid; no claim of
 // real assignment to AAA. Real live smoke remains separate.
 const figi={figi:"BBG000B9XRY4",shareClassFIGI:"BBG001S5N8V8",compositeFIGI:"BBG000B9XRY4",ticker:"AAA",name:"ACME INC",exchCode:"US",marketSector:"Equity",securityType2:"Common Stock"};
 const [identity]=parseOpenFigiEvidence(sec,[{ticker:"AAA",mic:"XNGS",currency:"USD"}],JSON.stringify([{data:[figi]}]),at);
 const e=buildScreenedListingResearch(screen,candidate,identity);assert.ok(e);
 const marketCandidate={name:"Acme",symbol:"AAA",mic:"XNGS",currency:"USD",kind:"EQUITY" as const,token:"fixture"};
 const q={status:"AVAILABLE" as const,kind:"EQUITY" as const,symbol:"AAA",name:"Acme",mic:"XNGS",currency:"USD",price:"100",marketDate:"2026-12-04",observedAt:at,provider:"TWELVE_DATA" as const,interval:"1day" as const,priceType:"DAILY_CLOSE" as const,exchangeTimezone:"America/New_York",source:"PROVIDER" as const,providerCalls:1 as const};
 let discoverCalls=0,quoteCalls=0;
 const core={discover:async()=>{discoverCalls++;return [marketCandidate];},readInstrument:async()=>{quoteCalls++;return q;}},clock=()=>new Date(at);
 for(const invalid of [null,{...e,ticker:"BBB"},{...e,canonicalInstrumentId:uuid(1)},{...e,issuerName:"Other Corp"}])assert.equal((await readScreenedPublicMarketQuote(invalid,core,clock)).status,"UNAVAILABLE");
 assert.equal(discoverCalls,0);assert.equal(quoteCalls,0);
 const result=await readScreenedPublicMarketQuote(e,core,clock);
 assert.equal(result.status,"INDICATIVE_RESEARCH_QUOTE");assert.equal(result.identityBasis,"SEC_NASDAQ_FIGI_SCREEN");assert.equal(result.quote?.ticker,"AAA");assert.equal(result.canonicalInstrumentId,null);assert.equal(result.authority,"NONE");assert.equal(quoteCalls,1);
 assert.equal((await readScreenedPublicMarketQuote(e,{...core,discover:async()=>[{...marketCandidate,mic:"XNAS"}]},clock)).status,"UNAVAILABLE");
 assert.equal((await readScreenedPublicMarketQuote(e,{...core,discover:async()=>[{...marketCandidate,name:"Acme Holdings"}]},clock)).status,"UNAVAILABLE");
 assert.equal((await readScreenedPublicMarketQuote(e,core,()=>new Date("2026-12-05T10:08:00.000Z"))).status,"UNAVAILABLE");assert.equal(quoteCalls,1);
 assert.equal(buildScreenedListingResearch(screen,candidate,{...identity,issuerCik:"0000000002"}),null);
 assert.equal(buildScreenedListingResearch(screen,candidate,{...identity,reason:"AMBIGUOUS",figi:null}),null);
});
