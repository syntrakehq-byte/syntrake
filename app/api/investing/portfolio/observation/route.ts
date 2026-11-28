import type { Pool } from "pg";
import { observationReceipt } from "@/investing-core/server/observationReceipt";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { isR2DImportReady, makeImportPool } from "@/investing-core/server/importPreviewRuntime";
import { assertPreviewImportCatalogReady } from "@/investing-core/server/verifyPreviewImportCatalog";
import { readOwnPortfolioImport, PortfolioImportReadBlocked } from "@/investing-core/server/readOwnPortfolioImport";
import { observeDeclaredCash } from "@/investing-core/portfolio/declaredCashObservation";
import { readMarketDataForCoreConsumer } from "@/market-data-core/consumerMarketService";
import { getDynamicMarketCore } from "@/market-data-core/dynamicMarketServer";
import { readInvestingNewsV1 } from "@/news-core/engineNewsReader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function reply(status: number, data: unknown) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", "Vary": "Cookie, Authorization" } });
}

// The cutoff is chosen after reading the immutable declaration and receiving quotes.
// This entry point cannot backdate a newly observed price to a historic market date.
export async function POST(request: Request) {
  const env = process.env;
  if (env.VERCEL_ENV !== "preview" || !isR2DImportReady(env) ||
      env.INVESTING_OBSERVATION_APPROVED_SHA !== env.VERCEL_GIT_COMMIT_SHA || !env.INVESTING_OBSERVATION_APPROVED_SHA)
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
    const pairs = snapshot.cashBalances.filter(line => line.currency !== snapshot.baseCurrency)
      .map(line => ({ kind: "FX" as const, symbol: line.currency + "/" + snapshot.baseCurrency,
        mic: null, currency: snapshot.baseCurrency, name: line.currency + "/" + snapshot.baseCurrency }));
    const batch = pairs.length ? await readMarketDataForCoreConsumer({
      interval: "1day", consumer: "INVESTING", instruments: pairs,
    }, getDynamicMarketCore()) : null;
    const cutoff = new Date().toISOString();
    const news = await readInvestingNewsV1({ asOf: cutoff, publications: { limit: 20 }, events: { limit: 20 } }).catch(() => null);
    const facts = news?.events.news.data.map(row => z.object({
      factEventId: z.string().min(1), factRevisionId: z.string().min(1), confirmationStatus: z.string().min(1),
      lifecycleStatus: z.string().min(1), asKnownAt: z.string(),
    }).parse(row));
    const estimates = snapshot.cashBalances.map(line => ({
      currency: line.currency, ...observeDeclaredCash(line, snapshot.baseCurrency, cutoff,
        batch?.results.find(row => row.instrument.symbol === line.currency + "/" + snapshot.baseCurrency)?.data),
    }));
    const coverage = {
      version: "investing-observation-v1", portfolioId: snapshot.portfolioId, snapshotId: snapshot.snapshotId,
      observationId: command.observationId, declarationAsOf: snapshot.provenance.asOf,
      evidence: snapshot.evidenceStatus, coverage: snapshot.reportedCoverage,
      baseCurrency: snapshot.baseCurrency, cash: estimates.map(line => ({currency: line.currency, status: line.status})),
      unresolvedPositions: snapshot.positions.length, positionPricing: snapshot.positions.length ? "ISIN_MAPPING_REQUIRED" : "NO_DECLARED_LINES",
      marketRequested: pairs.length > 0, nav: null, buyingPower: null,
      globalNews: { status: news?.status ?? "UNAVAILABLE", paginationComplete: news?.paginationComplete ?? false,
        facts: news?.events.news.status === "UNAVAILABLE" ? null : facts ?? null,
        publicationRevisionIds: news && news.publications.news.status !== "UNAVAILABLE"
          ? news.publications.news.data.map(row => row.publicationRevisionId) : null },
    };
    const saved = await observationReceipt(pool, command, { cutoff, sourceSha: env.INVESTING_OBSERVATION_APPROVED_SHA, coverage });
    return reply(200, { receipt: saved.receipt, transientEstimates: saved.inserted ? estimates : null });
  } catch (error) {
    if (error instanceof PortfolioImportReadBlocked && ["NOT_AUTHORIZED","NOT_FOUND"].includes(error.code))
      return reply(404, { error: "NOT_FOUND" });
    return reply(503, { error: "OBSERVATION_UNAVAILABLE" });
  } finally { await pool?.end().catch(() => undefined); }
}
