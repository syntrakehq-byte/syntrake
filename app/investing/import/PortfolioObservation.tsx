"use client";

import PersonalPlan from "../PersonalPlan";
import { useRef, useState } from "react";
import { z } from "zod";
import type { SiteLang } from "@/lib/i18n/siteLanguage";
import { currencyCode, currencyMinorDigits } from "@/investing-core/domain/money";

const copy = {
  pt: { run: "Analisar declaração", cutoff: "Dados conhecidos até", fx: "Estimativa do saldo declarado", facts: "Revisões factuais globais recolhidas", missing: "Indisponível", partial: "Cobertura parcial", positions: "Posições sem cotação verificada", saved: "Recibo recuperado. As estimativas cambiais são temporárias.", error: "Não foi possível obter o recibo. Podes repetir o pedido.", stale: "Cotação desatualizada" },
  fr: { run: "Analyser la déclaration", cutoff: "Données connues au", fx: "Estimation du solde déclaré", facts: "Révisions factuelles mondiales collectées", missing: "Indisponible", partial: "Couverture partielle", positions: "Positions sans cotation vérifiée", saved: "Reçu récupéré. Les estimations de change sont temporaires.", error: "Impossible de récupérer le reçu. Vous pouvez réessayer.", stale: "Cours périmé" },
  en: { run: "Analyse declaration", cutoff: "Data known by", fx: "Estimated declared balance", facts: "Global fact revisions collected", missing: "Unavailable", partial: "Partial coverage", positions: "Positions without verified quotes", saved: "Receipt retrieved. FX estimates are temporary.", error: "Could not retrieve the receipt. You can retry.", stale: "Stale quote" },
};

const valuationLabels={
 pt:{total:"Total indicativo da declaração",notice:"Valores declarados sem confirmação da corretora. Os fechos diários podem ter atraso. Não usar como saldo disponível.",identity:"ISIN ou bolsa por confirmar",registry:"Registo indisponível",fx:"Câmbio em falta ou de outra data",incomplete:"Declaração incompleta",dates:"Fechos de datas diferentes",missing:"Faltam valores para calcular o total",refresh:"Atualizar análise"},
 fr:{total:"Total indicatif déclaré",notice:"Déclaration non confirmée par le courtier. Les cours de clôture peuvent être différés. Ce montant ne représente pas un solde disponible.",identity:"ISIN ou place à confirmer",registry:"Registre indisponible",fx:"Change absent ou de date différente",incomplete:"Déclaration incomplète",dates:"Dates de clôture différentes",missing:"Valeurs manquantes pour le total",refresh:"Actualiser l’analyse"},
 en:{total:"Indicative declared total",notice:"Holdings are unconfirmed by the broker. Daily closes may be delayed. Do not treat this as available funds.",identity:"ISIN or venue unconfirmed",registry:"Registry unavailable",fx:"Missing or misaligned FX rate",incomplete:"Incomplete declaration",dates:"Different closing dates",missing:"Missing values prevent a total",refresh:"Refresh analysis"}
};
const minor=z.string().regex(/^[0-9]+$/).nullable();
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
  transientValuation:z.object({
    reason:z.enum(["INDICATIVE","DATES","MISSING","INCOMPLETE"]),totalMinor:minor,marketDate:z.iso.date().nullable(),
    lines:z.array(z.object({isin:z.string(),mic:z.string(),minor,marketDate:z.iso.date().nullable(),reason:z.string()}))
  }).nullish(),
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
  const v=result.transientValuation,labels=valuationLabels[lang];
  const date=result.receipt.cutoff.slice(0,10);
  const major=(n:bigint)=>{
    const digits=currencyMinorDigits[coverage.baseCurrency];
    const raw=n.toString().padStart(digits+1,"0");
    return digits?raw.slice(0,-digits)+"."+raw.slice(-digits):raw;
  };
  const cash=result.transientEstimates?.reduce((sum,b)=>sum+BigInt(b.estimatedMinor??"0"),0n);
  const ready=v?.reason==="INDICATIVE"&&v.totalMinor!==null&&cash!==undefined&&v.lines.length>0&&v.lines.length<=100&&
    v.lines.every(l=>l.minor!==null)&&result.transientEstimates?.every(l=>l.estimatedMinor!==null)&&
    cash+v.lines.reduce((sum,l)=>sum+BigInt(l.minor!),0n)===BigInt(v.totalMinor)&&BigInt(v.totalMinor)<10n**BigInt(12+currencyMinorDigits[coverage.baseCurrency]);
  function lineReason(code:string){
    if(code==="STALE")return t.stale;
    if(code==="REGISTRY_UNAVAILABLE")return labels.registry;
    if(code==="FX_UNALIGNED")return labels.fx;
    return code==="QUOTE_UNAVAILABLE"?t.missing:labels.identity;
  }
  return <div className="mt-4 space-y-2" role="status">
    <p>{t.cutoff} <time dateTime={result.receipt.cutoff}>{new Date(result.receipt.cutoff).toLocaleString(lang, {timeZone:"UTC"})} UTC</time></p>
    {result.transientEstimates === null && <p>{t.saved}</p>}
    {result.transientEstimates?.map(line => <p key={line.currency}>{t.fx} ({line.currency}) · {
      line.estimatedMinor === null ? (line.status === "STALE" ? t.stale : t.missing) : amount(line.estimatedMinor, coverage.baseCurrency, lang)
    }</p>)}
    <p>{t.facts} · {news.facts?.length ?? t.missing}
      {news.status !== "UNAVAILABLE" && (news.status === "PARTIAL" || !news.paginationComplete) && " · " + t.partial}</p>
    {v?<section className="space-y-2 border-t border-slate-700 pt-3">
      <p className="font-semibold">{labels.total} · {v.totalMinor!==null?amount(v.totalMinor,coverage.baseCurrency,lang):
       v.reason==="INCOMPLETE"?labels.incomplete:v.reason==="DATES"?labels.dates:labels.missing}
       {v.totalMinor!==null&&v.marketDate&&" · "+v.marketDate}</p>
      <p>{labels.notice}</p>
      <ul className="max-h-72 overflow-auto">{v.lines.map((line,i)=><li key={i} className="flex flex-wrap justify-between gap-2 py-1">
       <span>{line.isin} · {line.mic}</span><span>{line.minor===null?lineReason(line.reason):
         amount(line.minor,coverage.baseCurrency,lang)+" · "+line.marketDate}</span>
      </li>)}</ul>
    </section>:<p>{t.positions} · {coverage.unresolvedPositions}</p>}
    {ready&&v&&cash!==undefined&&<PersonalPlan lang={lang} today={date} start={{
      version:"syntrake-plan-1",currency:coverage.baseCurrency,date:v.marketDate??date,cash:major(cash),deposit:"0",
      lines:v.lines.map(l=>({label:l.isin+" · "+l.mic,value:major(BigInt(l.minor!)),target:"",fall:"0"}))
    }}/>}
    <button type="button" className="text-sky-300 underline" disabled={state==="pending"}
      onClick={()=>{observationId.current=null;setResult(null);void observe();}}>{labels.refresh}</button>
  </div>;
}
