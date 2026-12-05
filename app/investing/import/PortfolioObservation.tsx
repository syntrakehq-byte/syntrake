"use client";

import { useRef, useState } from "react";
import IntegratedResearchReview from "./IntegratedResearchReview";
import { z } from "zod";
import type { SiteLang } from "@/lib/i18n/siteLanguage";
import { currencyCode, currencyMinorDigits } from "@/investing-core/domain/money";

const copy = {
  pt: { run: "Analisar declaração", cutoff: "Dados conhecidos até", fx: "Estimativa do saldo declarado", facts: "Revisões factuais globais nesta página", missing: "Indisponível", partial: "Cobertura parcial", positions: "Posições sem cotação verificada", saved: "Recibo recuperado. As estimativas cambiais são temporárias.", error: "Não foi possível obter o recibo. Podes repetir o pedido.", stale: "Cotação desatualizada" },
  fr: { run: "Analyser la déclaration", cutoff: "Données connues au", fx: "Estimation du solde déclaré", facts: "Révisions factuelles mondiales sur cette page", missing: "Indisponible", partial: "Couverture partielle", positions: "Positions sans cotation vérifiée", saved: "Reçu récupéré. Les estimations de change sont temporaires.", error: "Impossible de récupérer le reçu. Vous pouvez réessayer.", stale: "Cours périmé" },
  en: { run: "Analyse declaration", cutoff: "Data known by", fx: "Estimated declared balance", facts: "Global fact revisions on this page", missing: "Unavailable", partial: "Partial coverage", positions: "Positions without verified quotes", saved: "Receipt retrieved. FX estimates are temporary.", error: "Could not retrieve the receipt. You can retry.", stale: "Stale quote" },
};

const responseSchema = z.object({
  receipt: z.object({
    cutoff: z.iso.datetime(),
    coverage: z.object({
      version: z.literal("investing-observation-v1"), evidence: z.literal("UNVERIFIED"),
      portfolioId: z.uuid(), snapshotId: z.uuid(), observationId: z.uuid(),
      baseCurrency: currencyCode, unresolvedPositions: z.number().int().nonnegative(),
      globalNews: z.object({ status: z.enum(["AVAILABLE","PARTIAL","UNAVAILABLE"]),
        paginationComplete: z.boolean(), facts: z.array(z.object({ factRevisionId: z.string().min(1) })).nullable() }),
    }),
  }),
  transientEstimates: z.array(z.object({
    currency: currencyCode, status: z.enum(["INDICATIVE","BASE_CURRENCY","STALE","UNAVAILABLE"]),
    estimatedMinor: z.string().regex(/^\d+$/).nullable(),
  })).nullable(),
});

function amount(value: string, currency: z.infer<typeof currencyCode>, lang: SiteLang) {
  const digits = currencyMinorDigits[currency];
  const padded = value.padStart(digits + 1, "0");
  const decimal = digits ? padded.slice(0,-digits) + (lang === "en" ? "." : ",") + padded.slice(-digits) : padded;
  return decimal + " " + currency;
}

export default function PortfolioObservation({ lang, portfolioId, snapshotId }: {
  lang: SiteLang; portfolioId: string; snapshotId: string;
}) {
  const [result, setResult] = useState<z.infer<typeof responseSchema> | null>(null);
  const [state, setState] = useState<"idle"|"pending"|"error">("idle");
  const observationId = useRef<string | null>(null);
  const t = copy[lang];
  async function observe() {
    observationId.current ??= crypto.randomUUID();
    const query = new URLSearchParams({ portfolioId, snapshotId, observationId: observationId.current });
    setState("pending");
    try {
      const response = await fetch("/api/investing/portfolio/observation?" + query, {
        method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
      });
      if (!response.ok) throw new Error("OBSERVATION_UNAVAILABLE");
      const data = responseSchema.parse(await response.json());
      const coverage = data.receipt.coverage;
      if (coverage.portfolioId !== portfolioId || coverage.snapshotId !== snapshotId ||
          coverage.observationId !== observationId.current) throw new Error("RECEIPT_MISMATCH");
      setResult(data);
      setState("idle");
    } catch { setState("error"); }
  }
  if (!result) return <div className="mt-4">
    <button type="button" className="text-sky-300 underline disabled:opacity-50"
      disabled={state === "pending"} onClick={observe}>{state === "pending" ? "…" : t.run}</button>
    {state === "error" && <p role="alert">{t.error}</p>}
  </div>;
  const coverage = result.receipt.coverage;
  const news = coverage.globalNews;
  return <div className="mt-4 space-y-2" role="status">
    <p>{t.cutoff} <time dateTime={result.receipt.cutoff}>{new Date(result.receipt.cutoff).toLocaleString(lang, {timeZone:"UTC"})} UTC</time></p>
    {result.transientEstimates === null && <p>{t.saved}</p>}
    {result.transientEstimates?.map(line => <p key={line.currency}>{t.fx} ({line.currency}) · {
      line.estimatedMinor === null ? (line.status === "STALE" ? t.stale : t.missing) : amount(line.estimatedMinor, coverage.baseCurrency, lang)
    }</p>)}
    <p>{t.facts} · {news.facts?.length ?? t.missing}
      {news.status !== "UNAVAILABLE" && (news.status === "PARTIAL" || !news.paginationComplete) && " · " + t.partial}</p>
    <p>{t.positions} · {coverage.unresolvedPositions}</p>
    <IntegratedResearchReview lang={lang} portfolioId={portfolioId} snapshotId={snapshotId} observationId={coverage.observationId}
      onRefresh={()=>{observationId.current=null;setResult(null);setState("idle");}}/>
  </div>;
}
