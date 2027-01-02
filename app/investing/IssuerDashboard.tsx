"use client";
import {useAuth} from "@clerk/nextjs";
import {useState,useRef} from "react";
import type {Company,ResearchReport} from "@/investing-core/server/issuerDashboard";
import type {SiteLang} from "@/lib/i18n/siteLanguage";
const words={
 pt:["Análise de empresas","Procura por nome ou símbolo na Nasdaq e na NYSE.","Pesquisar","A consultar as fontes…","Sem correspondência no universo analisado.","Não foi possível consultar os dados. Tenta novamente.","Aguarda uns segundos antes de repetir.","Sem decisão de investimento","Dados anuais parciais","Exercício terminado em","Relatório na SEC","Margem operacional","Margem líquida","Crescimento das receitas","Margem de fluxo de caixa livre","Fluxo de caixa livre","Liquidez corrente","Dívida líquida","Verificar a deterioração dos indicadores ou a liquidez.","Há indicadores fundamentais nulos ou negativos.","Faltam dados fundamentais.","Faltam uma cotação validada e pressupostos revistos para avaliar a ação.","A identidade da empresa precisa de confirmação.","Os dados estão incompletos, em conflito ou desatualizados.","É necessário rever o modelo aplicável a este setor.","Remover","Mostram-se até 12 resultados de","posições cotadas abrangidas.","Os períodos podem diferir. Um traço indica dados em falta. Fluxo de caixa livre corresponde ao fluxo operacional menos investimento em ativos fixos.","Consulta","A seleção mudou. Repete a pesquisa.","Analisamos até duas empresas lado a lado. Ao escolheres outra, substituis a mais antiga.","Símbolo ou nome","Ano anterior"],
 en:["Company research","Search by name or ticker on Nasdaq and NYSE.","Search","Checking sources…","No match in the screened universe.","Unable to retrieve data. Please try again.","Please wait a few seconds and retry.","No investment decision","Partial annual data","Year ended","SEC filing","Operating margin","Net margin","Revenue growth","Free cash flow margin","Free cash flow","Current ratio","Net debt","Review deteriorating indicators or liquidity.","Some fundamental indicators are zero or negative.","Fundamental data is missing.","A validated price and reviewed assumptions are required for valuation.","Issuer identity requires review.","Evidence is incomplete, inconsistent or stale.","The sector model requires review.","Remove","Showing up to 12 matches from","screened listings.","Periods may differ. A dash means missing data. Free cash flow is operating cash flow less capital expenditure.","Retrieved","The selection changed. Search again.","Compare up to two companies. Selecting another replaces the oldest.","Ticker or name","Prior year"],
 fr:["Analyse des entreprises","Recherchez un nom ou un symbole sur le Nasdaq et le NYSE.","Rechercher","Consultation des sources…","Aucun résultat dans la sélection.","Données indisponibles. Veuillez réessayer.","Patientez quelques secondes avant de réessayer.","Aucune décision d’investissement","Données annuelles partielles","Exercice clos le","Rapport SEC","Marge opérationnelle","Marge nette","Croissance du chiffre d’affaires","Marge de flux de trésorerie disponible","Flux de trésorerie disponible","Liquidité générale","Dette nette","Vérifier la dégradation des indicateurs ou la liquidité.","Certains indicateurs sont nuls ou négatifs.","Données fondamentales incomplètes.","Un cours validé et des hypothèses revues sont nécessaires.","Identité à confirmer.","Données incomplètes, contradictoires ou périmées.","Le modèle sectoriel doit être revu.","Retirer","Jusqu’à 12 résultats sur","cotations examinées.","Les périodes peuvent différer. Un tiret indique une valeur manquante. Le flux disponible correspond au flux opérationnel diminué des investissements.","Consulté le","Sélection modifiée. Relancez la recherche.","Comparez deux entreprises. Une nouvelle sélection remplace la plus ancienne.","Symbole ou nom","Année précédente"]
};
const explanations:Record<string,number>={DETERIORATION_OR_LIQUIDITY_REVIEW:18,CONTRARY_FUNDAMENTAL_EVIDENCE:19,
 INCOMPLETE_FUNDAMENTALS:20,REVIEWED_INPUTS_REQUIRED:21,IDENTITY_REVIEW_REQUIRED:22,SECTOR_MODEL_REVIEW_REQUIRED:24};
const axes=["operatingMargin","netMargin","revenueGrowth","cashFlowMargin","freeCashFlow","currentRatio","netDebt"] as const;
export default function IssuerDashboard({lang}:{lang:SiteLang}){
 const {sessionId,isSignedIn}=useAuth();
 return isSignedIn&&sessionId?<Panel lang={lang} key={sessionId}/>:null;
}
function Panel({lang}:{lang:SiteLang}){
 const t=words[lang],input=useRef<HTMLInputElement>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(0);
 const [list,setList]=useState<{matches:Company[];total:number}|null>(null);
 const [cards,setCards]=useState<ResearchReport[]>([]);
 const locale=lang==="pt"?"pt-PT":lang==="fr"?"fr-FR":"en-GB";
 async function run(company?:Company){
  const search=input.current?.value.trim();
  if(busy||(!company&&!search))return;
  setBusy(true);setError(0);
  if(!company)setList(null);
  try{
   const body=company?{ticker:company.ticker,cik:company.cik,mic:company.mic}:{search};
   const res=await fetch("/api/investing/research",{method:"POST",cache:"no-store",redirect:"error",credentials:"same-origin",
     headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(55000)});
   if(!res.ok){setError(res.status===429?6:res.status===409?30:5);return;}
   const data=await res.json();
   if(company){
    const row:ResearchReport=data.report;
    if(row.company.cik!==company.cik||row.company.ticker!==company.ticker||row.company.mic!==company.mic||row.decision!=="ABSTAIN")throw Error();
    setCards(old=>[...old.filter(r=>r.company.cik!==company.cik),row].slice(-2));
   }else setList(data);
  }catch{setError(5);}finally{setBusy(false);}
 }
 return <section className="mt-6 min-w-0 rounded-3xl border border-[#354960] bg-[#101e32] p-4 text-slate-200 sm:p-7">
  <h2 className="text-2xl font-semibold text-white">{t[0]}</h2>
  <p className="mt-2 text-sm leading-6 text-slate-300">{t[1]} {t[31]}</p>
  <form className="mt-4 flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void run();}}>
   <input ref={input} aria-label={t[32]} placeholder={t[32]} maxLength={64} required disabled={busy} autoComplete="off"
     onChange={()=>{setList(null);setError(0);}} className="min-w-0 flex-1 rounded-xl border border-slate-600 bg-[#0b1628] px-4 py-3 text-white"/>
   <button disabled={busy} className="rounded-xl bg-[#ebcb94] px-5 py-3 font-semibold text-slate-950 disabled:opacity-50">{t[2]}</button>
  </form>
  <p role="status" className="mt-3 text-sm text-amber-100">{busy?t[3]:error?t[error]:list?list.matches.length?t[26]+" "+list.total+" "+t[27]:t[4]:""}</p>
  <div className="mt-2 grid max-h-60 gap-2 overflow-auto sm:grid-cols-2">{list?.matches.map(c=>
   <button key={c.cik+c.mic+c.ticker} disabled={busy} onClick={()=>void run(c)} className="rounded-lg border border-slate-600 p-3 text-left hover:border-teal-300 disabled:opacity-50">
    <strong className="text-teal-200">{c.ticker}</strong> · {c.mic}<span className="block truncate text-sm">{c.issuerName}</span>
   </button>)}</div>
  <div className="mt-4 grid gap-4 lg:grid-cols-2">{cards.map(r=>{
   const a=r.annual;
   function format(v:string|null,i:number){
    if(v===null||!a)return "—";
    const n=Number(v);
    return n.toLocaleString(locale,i<4?{style:"percent",maximumFractionDigits:2}:i===5?{maximumFractionDigits:2}:
     {style:"currency",currency:a.currency,currencyDisplay:"code",maximumFractionDigits:2});
   }
   return <article className="min-w-0 rounded-2xl border border-slate-600 bg-[#14263d] p-4" key={r.company.cik}>
    <div className="flex items-center justify-between gap-2"><h3 className="text-xl font-semibold text-white">{r.company.ticker} · {r.company.mic}</h3>
     <button className="text-sm text-sky-200 underline" onClick={()=>setCards(old=>old.filter(c=>c!==r))}>{t[25]}</button></div>
    <p className="mt-1 break-words text-sm">{r.company.issuerName}</p>
    <div className="my-4 rounded-lg bg-slate-950/40 p-3 text-sm"><strong className="text-amber-200">{t[7]}</strong><p>{t[explanations[r.reason]??23]}</p></div>
    {a&&<>
     <p className="text-sm">{t[9]} {a.period}</p>
     {a.partial&&<p className="text-xs text-amber-200">{t[8]}</p>}
     <dl className="my-3 divide-y divide-slate-600">{axes.map((k,i)=>{
      const o=a.observations.find(x=>x.metric===k);
      return <div key={k} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
       <dt>{t[11+i]}</dt><dd className="text-right font-medium tabular-nums text-white">{format(a.metrics[k],i)}
        {o?.previous!=null&&<span className="block text-xs text-slate-400">{t[33]} · {format(o.previous,i)}</span>}</dd>
      </div>;
     })}</dl>
     <a className="text-sm text-teal-200 underline" href={a.source} target="_blank" rel="noreferrer">{t[10]} · {a.accession}</a>
    </>}
    <p className="mt-2 text-xs text-slate-400">{t[29]} · {new Date(r.at).toLocaleString(locale,{timeZone:"UTC"})} UTC</p>
   </article>;
  })}</div>
  {cards.length>0&&<p className="mt-3 text-xs leading-5 text-slate-300">{t[28]}</p>}
 </section>;
}
