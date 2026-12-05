import {createHash} from "node:crypto";
import {z} from "zod";
import {readSecIssuerCatalog} from "../../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory} from "../../market-data-core/nasdaqResearchUniverse";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {OPENFIGI_POLICY} from "../../market-data-core/openFigiEvidence";
import {PUBLIC_IDENTITY_TEST_HINTS,PUBLIC_IDENTITY_TEST_SOURCE} from "../../market-data-core/publicIdentityTestHints";
import {readPublicSampleMarketQuote,readScreenedPublicMarketQuote} from "../../market-data-core/publicSampleMarketQuote";
import {probePublicHistoryCoverage} from "../../market-data-core/publicHistoryCoverage";
import {ISSUER_ACTION_RESEARCH_POLICY} from "../../market-data-core/issuerActionDates";
import {readEuroAreaMacro,ECB_POLICY,EUROSTAT_POLICY} from "../../market-data-core/euroAreaMacro";
import {readUsMacroEvidence,BLS_MACRO_POLICY,TREASURY_MACRO_POLICY} from "../../market-data-core/usMacroEvidence";
import {researchNasdaqIssuerBatch} from "../intelligence/issuerResearch";
import {describeEuroAreaMacro} from "../intelligence/euroAreaMacroIntelligence";
import {describeUsMacro} from "../intelligence/usMacroIntelligence";
import {readSpfLongHorizon,SPF_POLICY} from "../../market-data-core/spfLongHorizon";
import {describeLongHorizonValuationContext} from "../intelligence/longHorizonValuationContext";
import {readPublishedImpliedErp,IMPLIED_ERP_RESEARCH_POLICY} from "../../market-data-core/publishedImpliedErp";
import {assessCostOfCapitalEvidence} from "../intelligence/costOfCapitalEvidence";
import {describePublicResearchReadiness} from "../strategy/metaIntelligence";
import type {UnverifiedImportReadback} from "./readOwnPortfolioImport";
import type {observationReceipt} from "./observationReceipt";
type Receipt=NonNullable<Awaited<ReturnType<typeof observationReceipt>>["receipt"]>;
const time=z.iso.datetime({precision:3}),sha=z.string().regex(/^[a-f0-9]{40}$/);
const receiptSchema=z.object({version:z.literal("investing-observation-v1"),portfolioId:z.uuid(),snapshotId:z.uuid(),observationId:z.uuid(),
 declarationAsOf:time,evidence:z.literal("UNVERIFIED"),baseCurrency:z.string().regex(/^[A-Z]{3}$/),
 cash:z.array(z.object({currency:z.string().regex(/^[A-Z]{3}$/),status:z.enum(["INDICATIVE","BASE_CURRENCY","STALE","UNAVAILABLE"])})).max(20),
 unresolvedPositions:z.number().int().nonnegative(),marketRequested:z.boolean(),nav:z.null(),buyingPower:z.null(),
 globalNews:z.object({status:z.enum(["AVAILABLE","PARTIAL","UNAVAILABLE"]),paginationComplete:z.boolean(),
 facts:z.array(z.object({factRevisionId:z.string().min(1)})).nullable(),
 publicationRevisionIds:z.array(z.string().min(1)).nullable()})});
const hash=(v:unknown)=>"sha256:"+createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** Validate a previously saved owner-scoped receipt against the independently
 * read immutable snapshot. The route MUST enforce Clerk and RLS before calling.
 * No private snapshot data is sent to any external research source. */
export function bindObservationForResearch(snapshot:UnverifiedImportReadback,receipt:Receipt,observationId:string,sourceSha:string,asOf:string){
 const r=receiptSchema.safeParse(receipt.coverage);
 if(!r.success||!sha.safeParse(sourceSha).success||receipt.sourceSha!==sourceSha||
 !time.safeParse(receipt.cutoff).success||!time.safeParse(asOf).success||
 receipt.cutoff>asOf||Date.parse(asOf)-Date.parse(receipt.cutoff)>300000)return null;
 const v=r.data;
 if(snapshot.evidenceStatus!=="UNVERIFIED"||v.portfolioId!==snapshot.portfolioId||v.snapshotId!==snapshot.snapshotId||
 v.observationId!==observationId||v.declarationAsOf!==snapshot.provenance.asOf||v.declarationAsOf>receipt.cutoff||
 v.baseCurrency!==snapshot.baseCurrency||v.unresolvedPositions!==snapshot.positions.length||
 v.cash.length!==snapshot.cashBalances.length||new Set(v.cash.map(c=>c.currency)).size!==v.cash.length||
 snapshot.cashBalances.some(c=>!v.cash.some(x=>x.currency===c.currency&&(c.currency===v.baseCurrency?x.status==="BASE_CURRENCY":x.status!=="BASE_CURRENCY")))||
 v.marketRequested!==snapshot.cashBalances.some(c=>c.currency!==snapshot.baseCurrency))return null;
 return {portfolioId:v.portfolioId,snapshotId:v.snapshotId,observationId:v.observationId,
  sourceSha,cutoff:receipt.cutoff,evidence:"UNVERIFIED" as const,baseCurrency:v.baseCurrency,cash:v.cash,
  unresolvedPositions:v.unresolvedPositions,marketRequested:v.marketRequested,
  news:{status:v.globalNews.status,paginationComplete:v.globalNews.paginationComplete,
   factCount:v.globalNews.facts?.length??null,publicationCount:v.globalNews.publicationRevisionIds?.length??null},
  nav:null,buyingPower:null,receiptRevisionId:hash([receipt.sourceSha,receipt.cutoff,receipt.coverage])};
}
type BoundObservation=NonNullable<ReturnType<typeof bindObservationForResearch>>;
const RIGHTS=[SEC_ANNUAL_POLICY,OPENFIGI_POLICY,ECB_POLICY,EUROSTAT_POLICY,BLS_MACRO_POLICY,TREASURY_MACRO_POLICY,SPF_POLICY] as const;
const cursorSchema=z.object({afterTicker:z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),secHash:z.string().regex(/^[a-f0-9]{64}$/),nasdaqHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const publicResearchSelectionSchema=z.discriminatedUnion("mode",[z.object({mode:z.literal("SAMPLE")}).strict(),z.object({mode:z.literal("DISCOVERY"),cursor:cursorSchema.optional()}).strict()]);
export type PublicResearchSelection=z.infer<typeof publicResearchSelectionSchema>;
/** Bounded public research batch, no private holdings or arbitrary symbol
 * requests sent to sources, no persistence, no raw provider response redistribution.
 * The sample mode is retained for exact-SHA live diagnostics. Discovery uses
 * the existing screened universe, never an investment ranking.
 * The rights listed are the existing research-only adapters' policies. This
 * function is invoked only on the exact approved isolated Preview, not public
 * production. A shared deadline preserves partial results on provider failure. */
export async function readIntegratedPublicResearch(core?:Parameters<typeof readPublicSampleMarketQuote>[2],historyProbe?:Parameters<typeof probePublicHistoryCoverage>[2],selection:PublicResearchSelection={mode:"SAMPLE"}){
 const requested=publicResearchSelectionSchema.parse(selection);
 let issuerFailure:"SNAPSHOT_CHANGED"|"UNAVAILABLE"|null=null;
 const deadline=AbortSignal.timeout(45000);
 const transport:typeof fetch=(url,init)=>fetch(url,{...init,signal:init?.signal?AbortSignal.any([deadline,init.signal]):deadline});
 const issuer=async()=>{
  const userAgent="SYNTRAKE Registry Research security@syntrake.com";
  const [sec,directory]=await Promise.all([readSecIssuerCatalog({userAgent,transport}),readNasdaqDirectory({transport})]);
  return researchNasdaqIssuerBatch(sec,directory,{...(requested.mode==="SAMPLE"?{tickers:["AAPL","MSFT"],researchIsinHints:PUBLIC_IDENTITY_TEST_HINTS}:requested.cursor?{afterTicker:requested.cursor.afterTicker,expectedSnapshot:{secHash:requested.cursor.secHash,nasdaqHash:requested.cursor.nasdaqHash}}:{}),asOf:new Date().toISOString(),userAgent,approvedRightsPolicyIds:RIGHTS,transport});
 };
 const [issuers,euro,us,spf,erp]=await Promise.all([
  issuer().catch(e=>{issuerFailure=e instanceof Error&&e.message==="ISSUER_RESEARCH_SNAPSHOT_CHANGED"?"SNAPSHOT_CHANGED":"UNAVAILABLE";return null;}),readEuroAreaMacro({approvedRightsPolicyIds:RIGHTS,transport}).catch(()=>null),
  readUsMacroEvidence({approvedRightsPolicyIds:RIGHTS,transport}).catch(()=>null),
  readSpfLongHorizon({approvedRightsPolicyIds:RIGHTS,transport}),
  readPublishedImpliedErp({approvedRightsPolicyIds:[IMPLIED_ERP_RESEARCH_POLICY],transport})
 ]);
 const sampleQuotes:Record<string,Awaited<ReturnType<typeof readPublicSampleMarketQuote>>>={};
 if(core&&issuers)for(const r of issuers.rows){
  // At most two on-demand quote reads; keep the stronger sample proof separate.
  // Never query a private position or a ticker directly supplied by the browser.
  sampleQuotes[r.ticker]=requested.mode==="SAMPLE"?await readPublicSampleMarketQuote(r.identityCorroboration,r.identityEvidence.secName,core):await readScreenedPublicMarketQuote(r.listingResearchEvidence,core);
 }
 const historyDiagnostics:Record<string,Awaited<ReturnType<typeof probePublicHistoryCoverage>>>={};
 if(requested.mode==="SAMPLE"&&historyProbe&&issuers)for(const r of issuers.rows){historyDiagnostics[r.ticker]=await probePublicHistoryCoverage(r.identityCorroboration,r.identityEvidence.secName,historyProbe,{approvedRightsPolicyIds:[ISSUER_ACTION_RESEARCH_POLICY],transport});}
 const completedAt=new Date().toISOString();
 const ea=euro?describeEuroAreaMacro(euro.evidence,completedAt,RIGHTS):null;
 const usa=us?describeUsMacro(us.evidence,completedAt,RIGHTS):null;
 const readiness=issuers?describePublicResearchReadiness(issuers.opportunities):null;
 return {scope:requested.mode==="SAMPLE"?"FIXED_PUBLIC_SAMPLE_NOT_PORTFOLIO_HOLDINGS" as const:"BOUNDED_PUBLIC_DISCOVERY_NOT_PORTFOLIO_HOLDINGS" as const,completedAt,
  discovery:{mode:requested.mode,status:issuers?(issuers.rows.length?"AVAILABLE" as const:"END_OF_UNIVERSE" as const):issuerFailure??"UNAVAILABLE" as const,
   universeCount:issuers?.universeCount??null,nextCursor:requested.mode==="DISCOVERY"&&issuers?.nextCursor?{afterTicker:issuers.nextCursor,secHash:issuers.secHash,nasdaqHash:issuers.nasdaqHash}:null},
  issuers:issuers?.rows.map(r=>({ticker:r.ticker,status:r.status,periodEnd:r.financials?.periodEnd??null,
   sourceUri:r.financials?.sourceUri??null,observedAt:r.financials?.observedAt??null,
   revisions:r.financials?.revisionIds??[],operatingMargin:r.financials?.metrics.operatingMargin.value??null,
   revenueGrowth:r.financials?.metrics.revenueGrowth.value??null,
   netMargin:r.financials?.metrics.netMargin.value??null,freeCashFlow:r.financials?.metrics.freeCashFlow.value??null,
   thesis:r.financials?.thesis??null,
   historyDiagnostics:historyDiagnostics[r.ticker]??null,
   reportedDebtFinancing:r.financials?.debtFinancing??null,
   operatingValuationAnchors:r.financials?.historicalAssumptionAnchors.status==="PARTIAL"?r.financials.historicalAssumptionAnchors.operatingInputs:null,
   currency:r.financials?.reportingCurrency??null,indicativeQuote:sampleQuotes[r.ticker]??null,identityCorroboration:r.identityCorroboration?{status:r.identityCorroboration.status,source:PUBLIC_IDENTITY_TEST_SOURCE,revisionId:r.identityCorroboration.status==="CORROBORATED_RESEARCH"?r.identityCorroboration.revisionId:null}:null}))??null,
  researchQueue:issuers?.researchQueue??null,
  costOfCapitalEvidence:assessCostOfCapitalEvidence(erp,completedAt,[IMPLIED_ERP_RESEARCH_POLICY]),
  macro:{euroArea:ea,us:usa,longHorizon:describeLongHorizonValuationContext(spf,us?.evidence??[],completedAt,RIGHTS)},meta:readiness?{status:readiness.status,revisionId:readiness.revisionId,
   methods:readiness.portfolioMethods.map(m=>({method:m.method,runtimeEligibility:m.runtimeEligibility})),
   blockers:readiness.blockers}:null,
  sourceStatus:{issuer:issuers?issuers.rows.length===0?"END_OF_UNIVERSE":issuers.rows.every(r=>r.financials!==null)?"AVAILABLE":"PARTIAL":issuerFailure??"UNAVAILABLE",
   euroArea:ea?.status??"UNAVAILABLE",us:usa?.status??"UNAVAILABLE"}};
}
export function composeIntegratedResearchReview(observation:BoundObservation,research:Awaited<ReturnType<typeof readIntegratedPublicResearch>>){
 const result={scope:"OWNED_DECLARATION_AND_SEPARATE_PUBLIC_RESEARCH" as const,status:"PARTIAL_RESEARCH_ONLY" as const,authority:"NONE" as const,
  observation,research,valuation:null,portfolioRisk:null,allocation:null,selectedStrategy:null,orders:null,executionEligibility:"UNAVAILABLE" as const,
  blockers:["DECLARATION_NOT_RECONCILED","CANONICAL_POSITION_MAPPING_REQUIRED","AUTHORIZED_CANONICAL_QUOTES_REQUIRED",
   "REVIEWED_CAPITAL_BRIDGE_AND_VALUATION_REQUIRED","REVIEWED_TOTAL_RETURN_COVERAGE_REQUIRED","AUTHENTICATED_ACTIVE_MANDATE_REQUIRED",
   "INDEPENDENT_MODEL_VALIDATION_REQUIRED","NEWS_PORTFOLIO_MATERIALITY_UNVERIFIED"]};
 return {...result,revisionId:hash(result)};
}
