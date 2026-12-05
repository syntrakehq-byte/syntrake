"use client";
import {useState} from "react";
import {z} from "zod";
import type {SiteLang} from "@/lib/i18n/siteLanguage";
const t={
 pt:{run:"Executar investigação real",running:"A consultar fontes…",title:"Investigação em direto — amostra pública, não posições do portfólio",error:"Investigação indisponível. Cria uma nova observação e tenta novamente.",blocked:"Valorização, risco e alocação bloqueados: faltam dados canónicos e reconciliados.",operating:"Margem operacional",growth:"Crescimento das receitas",macro:"Macroeconomia",missing:"Indisponível",news:"Factos no recibo",done:"Resultado parcial — sem ordens",refresh:"Nova observação"},
 en:{run:"Run live research",running:"Reading sources…",title:"Live research — public sample, not portfolio holdings",error:"Research unavailable. Create a fresh observation and retry.",blocked:"Valuation, risk and allocation blocked: canonical and reconciled evidence missing.",operating:"Operating margin",growth:"Revenue growth",macro:"Macro data",missing:"Unavailable",news:"Facts in receipt",done:"Partial result — no orders",refresh:"New observation"},
 fr:{run:"Lancer la recherche réelle",running:"Consultation des sources…",title:"Recherche en direct — échantillon public, pas les positions du portefeuille",error:"Recherche indisponible. Créez une nouvelle observation puis réessayez.",blocked:"Valorisation, risque et allocation bloqués : données canoniques et réconciliées manquantes.",operating:"Marge opérationnelle",growth:"Croissance du chiffre d'affaires",macro:"Macroéconomie",missing:"Indisponible",news:"Faits dans le reçu",done:"Résultat partiel — aucun ordre",refresh:"Nouvelle observation"},
};
const decimal=z.string().regex(/^-?\d+(?:\.\d+)?$/);
const anchor=z.object({sampleSize:z.number().int().positive(),meanBps:z.string().regex(/^-?\d+$/)}).nullable();
const schema=z.object({scope:z.literal("OWNED_DECLARATION_AND_SEPARATE_PUBLIC_RESEARCH"),status:z.literal("PARTIAL_RESEARCH_ONLY"),
 authority:z.literal("NONE"),revisionId:z.string(),executionEligibility:z.literal("UNAVAILABLE"),valuation:z.null(),portfolioRisk:z.null(),allocation:z.null(),orders:z.null(),
 observation:z.object({portfolioId:z.uuid(),snapshotId:z.uuid(),observationId:z.uuid(),cutoff:z.iso.datetime(),news:z.object({factCount:z.number().int().nullable()})}),
 research:z.object({completedAt:z.iso.datetime(),scope:z.literal("FIXED_PUBLIC_SAMPLE_NOT_PORTFOLIO_HOLDINGS"),
 issuers:z.array(z.object({ticker:z.enum(["AAPL","MSFT"]),status:z.string(),periodEnd:z.string().nullable(),operatingMargin:decimal.nullable(),revenueGrowth:decimal.nullable(),sourceUri:z.string().nullable(),thesis:z.object({status:z.literal("RESEARCH_THESIS"),decision:z.literal("ABSTAIN"),hypothesis:z.enum(["FUNDAMENTAL_CONCERNS_REQUIRE_REVIEW","INSUFFICIENT_FUNDAMENTAL_EVIDENCE","PROFITABLE_GROWTH_CASH_GENERATION_REQUIRES_VALUATION"]),observations:z.array(z.object({metric:z.string(),evidence:z.enum(["MISSING","SUPPORTS_HYPOTHESIS","CONTRADICTS_HYPOTHESIS"])})),criticalFindings:z.array(z.object({code:z.string(),metric:z.string()})),revisionId:z.string()}).or(z.object({status:z.literal("UNAVAILABLE"),decision:z.literal("ABSTAIN")})).nullable().optional(),operatingValuationAnchors:z.object({scope:z.literal("REPORTED_ACCOUNTING_RATIOS_ONLY"),reportedIncomeTaxExpenseToPretaxIncome:anchor,reportedPpeCapexToRevenue:anchor,reportedPpeCapexLessDdaToRevenue:anchor,reportedTradeComponents:z.object({scope:z.literal("AR_PLUS_INVENTORY_MINUS_AP_ONLY"),changeToRevenue:anchor,ppeCapexLessDdaPlusTradeChangeToRevenue:anchor}).optional()}).nullable().optional(),identityCorroboration:z.object({status:z.enum(["CORROBORATED_RESEARCH","UNAVAILABLE"]),source:z.string(),revisionId:z.string().nullable()}).nullable().optional(),indicativeQuote:z.object({status:z.enum(["INDICATIVE_RESEARCH_QUOTE","UNAVAILABLE"]),authority:z.literal("NONE"),reason:z.string().nullable(),quote:z.object({ticker:z.string(),mic:z.literal("XNGS"),currency:z.literal("USD"),price:decimal,marketDate:z.iso.date(),observedAt:z.iso.datetime(),provider:z.literal("TWELVE_DATA"),priceType:z.literal("DAILY_CLOSE")}).nullable()}).nullable().optional()})).nullable(),
 macro:z.object({euroArea:z.object({inflationYoY:z.object({value:z.number(),period:z.string(),providerFlag:z.string().nullable()}).nullable(),ecbDepositRate:z.object({value:z.number(),period:z.string()}).nullable()}).nullable(),
 us:z.object({unemployment:z.object({value:decimal,period:z.string()}).nullable(),treasury10Year:z.object({value:decimal,period:z.string()}).nullable()}).nullable()}),
 sourceStatus:z.object({issuer:z.string(),euroArea:z.string(),us:z.string()}),meta:z.object({status:z.literal("ABSTAIN"),methods:z.array(z.object({method:z.string(),runtimeEligibility:z.literal("UNAVAILABLE")}))}).nullable()}),
 blockers:z.array(z.string())});
export default function IntegratedResearchReview({lang,portfolioId,snapshotId,observationId,onRefresh}:{lang:SiteLang;portfolioId:string;snapshotId:string;observationId:string;onRefresh:()=>void}){
 const c=t[lang], [data,setData]=useState<z.infer<typeof schema>|null>(null),[pending,setPending]=useState(false),[error,setError]=useState(false);
 const percent=(v:string|null)=>v===null?c.missing:(100*Number(v)).toLocaleString(lang,{maximumFractionDigits:2})+"%";
 async function run(){
  setPending(true);setError(false);setData(null);
  try{
   const q=new URLSearchParams({portfolioId,snapshotId,observationId});
   const r=await fetch("/api/investing/portfolio/research?"+q,{method:"POST",cache:"no-store",credentials:"same-origin",redirect:"error"});
   if(!r.ok)throw Error("UNAVAILABLE");const result=schema.parse(await r.json());
   if(result.observation.portfolioId!==portfolioId||result.observation.snapshotId!==snapshotId||result.observation.observationId!==observationId)throw Error("MISMATCH");
   setData(result);
  }catch{setError(true);}finally{setPending(false);}
 }
 return <section className="mt-5 space-y-3 rounded-xl border border-slate-600 p-4">
  <button type="button" disabled={pending||!!data} className="text-sky-300 underline disabled:opacity-50" onClick={()=>void run()}>{pending?c.running:c.run}</button>
  <button type="button" disabled={pending} className="ml-4 text-sky-300 underline" onClick={onRefresh}>{c.refresh}</button>
  {error&&<p role="alert">{c.error}</p>}
  {data&&<div role="status" className="space-y-3">
   <h3 className="font-semibold">{c.title}</h3>
   <p>{new Date(data.research.completedAt).toLocaleString(lang)} · {c.done}</p>
   <p>{c.news}: {data.observation.news.factCount??c.missing}</p>
   {data.research.issuers?.map(r=><div key={r.ticker} className="rounded border border-slate-600 p-3">
    <strong>{r.ticker}</strong> · {r.periodEnd??c.missing}<p>{c.operating}: {percent(r.operatingMargin)}</p><p>{c.growth}: {percent(r.revenueGrowth)}</p>
    {r.identityCorroboration&&<p>{lang==="pt"?"Identidade em investigação":lang==="fr"?"Identité en recherche":"Research identity"}: {r.identityCorroboration.status==="CORROBORATED_RESEARCH"?(lang==="pt"?"ISIN e ticker corroborados — revisão canónica pendente":lang==="fr"?"ISIN et ticker corroborés — validation canonique en attente":"ISIN and ticker corroborated — canonical review pending"):c.missing}</p>}
    {r.operatingValuationAnchors&&<div className="space-y-1 text-sm"><p>{lang==="pt"?"Médias históricas contabilísticas (não previsões)":lang==="fr"?"Moyennes comptables historiques (pas de prévisions)":"Historical accounting averages (not forecasts)"}</p><p>{lang==="pt"?"Imposto / resultado antes de imposto":lang==="fr"?"Impôt / résultat avant impôt":"Income tax / pretax income"}: {r.operatingValuationAnchors.reportedIncomeTaxExpenseToPretaxIncome?percent(String(Number(r.operatingValuationAnchors.reportedIncomeTaxExpenseToPretaxIncome.meanBps)/10000)):c.missing}</p><p>CapEx / {lang==="pt"?"receitas":lang==="fr"?"chiffre d’affaires":"revenue"}: {r.operatingValuationAnchors.reportedPpeCapexToRevenue?percent(String(Number(r.operatingValuationAnchors.reportedPpeCapexToRevenue.meanBps)/10000)):c.missing}</p></div>}
    {r.operatingValuationAnchors?.reportedTradeComponents&&<p className="text-sm">{lang==="pt"?"Variação histórica de clientes + inventários − fornecedores / receitas (parcial)":lang==="fr"?"Variation historique clients + stocks − fournisseurs / chiffre d’affaires (partielle)":"Historical receivables + inventory − payables change / revenue (partial)"}: {r.operatingValuationAnchors.reportedTradeComponents.changeToRevenue?percent(String(Number(r.operatingValuationAnchors.reportedTradeComponents.changeToRevenue.meanBps)/10000)):c.missing}</p>}
    {r.thesis?.status==="RESEARCH_THESIS"&&<section className="mt-2 space-y-1 text-sm"><h4 className="font-medium">{lang==="pt"?"Tese fundamental preliminar":lang==="fr"?"Thèse fondamentale préliminaire":"Preliminary fundamental thesis"}</h4><p>{r.thesis.hypothesis==="PROFITABLE_GROWTH_CASH_GENERATION_REQUIRES_VALUATION"?(lang==="pt"?"Crescimento rentável e geração de caixa observados; avaliação ainda necessária.":lang==="fr"?"Croissance rentable et génération de trésorerie observées ; valorisation nécessaire.":"Observed profitable growth and cash generation; valuation still required."):r.thesis.hypothesis==="FUNDAMENTAL_CONCERNS_REQUIRE_REVIEW"?(lang==="pt"?"Existem sinais fundamentais contrários que exigem revisão.":lang==="fr"?"Des signaux fondamentaux contraires nécessitent une revue.":"Contrary fundamental observations require review."):(lang==="pt"?"Evidência fundamental insuficiente.":lang==="fr"?"Données fondamentales insuffisantes.":"Insufficient fundamental evidence.")}</p><p>{lang==="pt"?"Observações favoráveis / contrárias / em falta":lang==="fr"?"Observations favorables / contraires / manquantes":"Supporting / opposing / missing observations"}: {r.thesis.observations.filter(o=>o.evidence==="SUPPORTS_HYPOTHESIS").length} / {r.thesis.observations.filter(o=>o.evidence==="CONTRADICTS_HYPOTHESIS").length} / {r.thesis.observations.filter(o=>o.evidence==="MISSING").length}</p><p>{lang==="pt"?"Decisão: abster-se — investigação, não recomendação.":lang==="fr"?"Décision : abstention — recherche, pas une recommandation.":"Decision: abstain — research, not a recommendation."}</p></section>}
    {r.indicativeQuote&&<p>{lang==="pt"?"Cotação indicativa de fecho":lang==="fr"?"Clôture indicative":"Indicative daily close"}: {r.indicativeQuote.quote?`${r.indicativeQuote.quote.price} USD · ${r.indicativeQuote.quote.marketDate} · Twelve Data`:c.missing}</p>}
    {r.sourceUri?.startsWith("https://www.sec.gov/Archives/")&&<a href={r.sourceUri} target="_blank" rel="noreferrer" className="text-sky-300 underline">SEC</a>}
   </div>)??<p>{c.missing}</p>}
   <h4 className="font-semibold">{c.macro}</h4>
   <p>HICP EA: {data.research.macro.euroArea?.inflationYoY?data.research.macro.euroArea.inflationYoY.value+"% · "+data.research.macro.euroArea.inflationYoY.period+" · "+(data.research.macro.euroArea.inflationYoY.providerFlag??"—"):c.missing}</p>
   <p>ECB: {data.research.macro.euroArea?.ecbDepositRate?data.research.macro.euroArea.ecbDepositRate.value+"% · "+data.research.macro.euroArea.ecbDepositRate.period:c.missing}</p>
   <p>US Treasury 10Y: {data.research.macro.us?.treasury10Year?data.research.macro.us.treasury10Year.value+"% · "+data.research.macro.us.treasury10Year.period:c.missing}</p>
   <p>{data.research.meta?.status??c.missing} · {data.research.meta?.methods.length??c.missing} methods</p>
   <p className="text-amber-200">{c.blocked}</p>
   <details><summary>Evidence / blockers</summary><p className="break-all text-xs">{data.revisionId}</p><ul className="text-xs break-all">{data.blockers.map(b=><li key={b}>{b}</li>)}</ul></details>
  </div>}
 </section>;
}
