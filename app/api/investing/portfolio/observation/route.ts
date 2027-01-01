import {isReviewedRegistryReaderReady,makeReviewedRegistryPool,readPositionRegistry} from "@/market-data-core/readReviewedPreviewRegistry";
import {readCanonicalSecDailyClose} from "@/market-data-core/dynamicMarketGateway";
import {positionRegistry} from "@/investing-core/portfolio/positionRegistry";
import {collectCloses,estimateDeclaration} from "@/investing-core/portfolio/declaredPortfolioEstimate";
import type { Pool } from "pg";
import { observationReceipt } from "@/investing-core/server/observationReceipt";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { isPortfolioObservationReady, makeImportPool } from "@/investing-core/server/importPreviewRuntime";
import { assertPreviewImportCatalogReady } from "@/investing-core/server/verifyPreviewImportCatalog";
import { readOwnPortfolioImport, PortfolioImportReadBlocked } from "@/investing-core/server/readOwnPortfolioImport";
import { observeDeclaredCash } from "@/investing-core/portfolio/declaredCashObservation";
import { projectObservationNewsCoverage } from "@/investing-core/portfolio/observationNewsCoverage";
import { readMarketDataForCoreConsumer } from "@/market-data-core/consumerMarketService";
import { getDynamicMarketCore } from "@/market-data-core/dynamicMarketServer";
import { readInvestingPagedNewsV1 } from "@/investing-core/server/pagedNewsReader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function reply(status: number, data: unknown) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", "Vary": "Cookie, Authorization" } });
}

// The cutoff is chosen after reading the immutable declaration and receiving quotes.
// This entry point cannot backdate a newly observed price to a historic market date.
export async function POST(request: Request) {
  const env = process.env;
  if (!isPortfolioObservationReady(env) || !env.INVESTING_OBSERVATION_APPROVED_SHA)
    return reply(404, { error: "NOT_FOUND" });
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return reply(403, { error: "ORIGIN_INVALID" });
  const ids = z.object({ portfolioId: z.string().uuid(), snapshotId: z.string().uuid(), observationId: z.string().uuid() }).strict()
    .safeParse(Object.fromEntries(url.searchParams));
  if (!ids.success || [...url.searchParams].length !== 3) return reply(400, { error: "INVALID_INPUT" });
  let pool: Pool | undefined;
  try {
    const actor = await auth();
    if (!actor.userId || !actor.sessionId) return reply(401, { error: "UNAUTHENTICATED" });
    pool = makeImportPool(env);
    await assertPreviewImportCatalogReady(pool);
    const command = { actor: actor.userId, snapshotId: ids.data.snapshotId, observationId: ids.data.observationId };
    const snapshot = await readOwnPortfolioImport(pool, actor, { portfolioId: ids.data.portfolioId, snapshotId: ids.data.snapshotId });
    const existing = await observationReceipt(pool, command);
    if (existing.receipt) return reply(200, { receipt: existing.receipt, transientEstimates: null });
    if (!(Date.parse(snapshot.provenance.asOf) <= Date.now())) return reply(409, { error: "DECLARATION_IN_FUTURE" });
    let routes:ReturnType<typeof positionRegistry>=[];
    if(snapshot.positions.length&&isReviewedRegistryReaderReady(env)){
      try{
        const registryPool=makeReviewedRegistryPool(env);
        try{
          const data=await readPositionRegistry(registryPool,env);
          routes=positionRegistry(data,new Date().toISOString(),env.INVESTING_ISIN_SOURCE_ID,env.INVESTING_ISIN_POLICY_KEY);
        }finally{await registryPool.end();}
      }catch{routes=[];}
    }
    const started=new Date().toISOString();
    let requestedClose=false;
    const closes=await collectCloses(snapshot,routes,started,async route=>{
      if(Date.now()-Date.parse(started)>30000)return null;
      requestedClose=true;
      const q=await readCanonicalSecDailyClose({candidate:route.candidate,registry:route.registry,
        approvedPolicyIds:[...route.approvedRegistryPolicyIds,"market-authenticated-readthrough"],
        asOf:started,env,checkoutSha:env.VERCEL_GIT_COMMIT_SHA??""});
      if(q.status!=="AVAILABLE"||q.quality.coverage!=="FULL"||q.quality.flags.some(flag=>flag!=="LATENCY_NOT_VERIFIED")||!q.rights.display||q.rights.policyId!=="market-authenticated-readthrough"||
        q.rights.retentionUntil!==null)return null;
      return q;
    });
    const currencies=new Set([...snapshot.cashBalances.map(x=>x.currency),...[...closes.values()].map(q=>q.currency)]);
    const pairs = [...currencies].filter(currency=>currency!==snapshot.baseCurrency)
      .map(currency=>({kind:"FX" as const,symbol:currency+"/"+snapshot.baseCurrency,mic:null,
          currency:snapshot.baseCurrency,name:currency+"/"+snapshot.baseCurrency}));
    const batch = pairs.length ? await Promise.resolve().then(()=>readMarketDataForCoreConsumer({
      interval: "1day", consumer: "INVESTING", instruments: pairs,
    }, getDynamicMarketCore())).catch(() => null) : null;
    const cutoff = new Date().toISOString();
    const news = await readInvestingPagedNewsV1(cutoff).catch(() => null);
    const globalNews = projectObservationNewsCoverage(news, cutoff);
    const estimates = snapshot.cashBalances.map(line => ({
      currency: line.currency, ...observeDeclaredCash(line, snapshot.baseCurrency, cutoff,
        batch?.results.find(row => row.instrument.symbol === line.currency + "/" + snapshot.baseCurrency)?.data),
    }));
    const valuation=estimateDeclaration(snapshot,cutoff,routes,closes,currency=>
      batch?.results.find(row=>row.instrument.symbol===currency+"/"+snapshot.baseCurrency)?.data);
    const coverage = {
      version: "investing-observation-v1", portfolioId: snapshot.portfolioId, snapshotId: snapshot.snapshotId,
      observationId: command.observationId, declarationAsOf: snapshot.provenance.asOf,
      evidence: snapshot.evidenceStatus, coverage: snapshot.reportedCoverage,
      baseCurrency: snapshot.baseCurrency, cash: estimates.map(line => ({currency: line.currency, status: line.status})),
      unresolvedPositions: valuation.lines.filter(x=>x.minor===null).length, positionPricing: snapshot.positions.length ? "INDICATIVE_ONLY" : "NO_DECLARED_LINES",
      marketRequested: requestedClose || pairs.length > 0, nav: null, buyingPower: null,
      globalNews,
    };
    const saved = await observationReceipt(pool, command, { cutoff, sourceSha: env.INVESTING_OBSERVATION_APPROVED_SHA, coverage });
    return reply(200, { receipt: saved.receipt, transientEstimates: saved.inserted ? estimates : null, transientValuation: saved.inserted ? valuation : null });
  } catch (error) {
    if (error instanceof PortfolioImportReadBlocked && ["NOT_AUTHORIZED","NOT_FOUND"].includes(error.code))
      return reply(404, { error: "NOT_FOUND" });
    return reply(503, { error: "OBSERVATION_UNAVAILABLE" });
  } finally { await pool?.end().catch(() => undefined); }
}
