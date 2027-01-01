"use client";
import {useAuth} from "@clerk/nextjs";
import {useState,useRef} from "react";
import type {SiteLang} from "@/lib/i18n/siteLanguage";
import {currencyCode,currencyMinorDigits} from "@/investing-core/domain/money";
import {reviewPlan,type Plan} from "@/investing-core/portfolio/personalPlan";
const labels={
 pt:{
 title:"Plano da carteira",intro:"Introduz o valor de mercado de cada posição na mesma data e moeda. Escolhe os pesos pretendidos e a queda que queres testar em cada posição.",
 note:"A simulação usa os teus valores. Não consulta a corretora, não envia ordens e não inclui impostos ou comissões. As quedas são simultâneas e o dinheiro mantém o valor.",
 currency:"Moeda",date:"Data dos valores",cash:"Dinheiro",deposit:"Novo reforço",asset:"Ativo ou grupo",value:"Valor atual",targetLabel:"Objetivo %",shock:"Queda %",add:"Adicionar posição",remove:"Remover",cashTarget:"Peso restante em dinheiro",total:"Carteira atual",next:"Após reforço",loss:"Perda simulada",left:"Após a queda",now:"Hoje",weight:"Peso atual",share:"Reforço",projected:"Peso final",gap:"Diferença para o objetivo",explain:"O reforço é dividido proporcionalmente pelos défices, sem vendas nem utilização do dinheiro existente. A diferença positiva indica quanto falta e a negativa indica excesso.",unfilled:"Falta para atingir os pesos definidos",save:"Guardar plano",open:"Abrir plano",print:"Imprimir análise",clear:"Limpar",confirm:"Substituir os valores atuais?",local:"Os valores ficam nesta página até saíres. Guarda o ficheiro JSON para continuar mais tarde. O ficheiro contém dados financeiros sem encriptação.",file:"Ficheiro inválido ou superior a 100 KB.",invalid:"Preenche os campos de cada posição. Usa 0 quando aplicável e não uses separadores de milhares.",precision:"Verifica as casas decimais da moeda.",duplicate:"Agrupa as posições com o mesmo nome.",target:"A soma dos objetivos ultrapassa 100%.",fall:"Cada queda tem de estar entre 0 e 100%.",empty:"Introduz capital ou um reforço positivo.",future:"A data dos valores não pode ser futura.",change:"Alterar a moeda mantém os números sem conversão. Continuar?",row:"Posição",zero:"Sem vendas",reset:"Começar novo plano"},
 en:{
 title:"Portfolio plan",intro:"Enter market values for a single date in one currency. Set the target weight and the decline you want to test for each holding.",
 note:"This simulation uses your inputs. It does not access a broker, send orders or include taxes or fees. All declines occur together and cash stays flat.",
 currency:"Currency",date:"Valuation date",cash:"Cash",deposit:"New contribution",asset:"Asset or group",value:"Current value",targetLabel:"Target %",shock:"Decline %",add:"Add holding",remove:"Remove",cashTarget:"Remaining cash target",total:"Current portfolio",next:"After contribution",loss:"Simulated loss",left:"After the decline",now:"Current",weight:"Current weight",share:"Contribution",projected:"Final weight",gap:"Gap to target",explain:"New money is split in proportion to shortfalls, without selling or spending existing cash. Positive gaps indicate shortfalls and negative gaps indicate excess.",unfilled:"Remaining shortfalls",save:"Save plan",open:"Open plan",print:"Print analysis",clear:"Clear",confirm:"Replace the current values?",local:"Values stay on this page until you leave. Save the JSON file to continue later. It contains unencrypted financial data.",file:"Invalid file or larger than 100 KB.",invalid:"Complete every holding. Use 0 where relevant and omit thousands separators.",precision:"Check decimal places for this currency.",duplicate:"Group holdings with the same name.",target:"Target weights exceed 100%.",fall:"Each decline must be between 0 and 100%.",empty:"Enter capital or a positive contribution.",future:"The valuation date cannot be in the future.",change:"Changing currency keeps the numbers without converting them. Continue?",row:"Holding",zero:"No sales",reset:"Start a new plan"},
 fr:{
 title:"Plan du portefeuille",intro:"Saisissez les valeurs de marché à une même date dans une seule devise. Définissez le poids cible et la baisse à simuler pour chaque ligne.",
 note:"La simulation utilise vos chiffres. Elle ne consulte aucun courtier, ne passe aucun ordre et exclut frais et impôts. Les baisses sont simultanées et les liquidités restent stables.",
 currency:"Devise",date:"Date des valeurs",cash:"Liquidités",deposit:"Nouveau versement",asset:"Actif ou groupe",value:"Valeur actuelle",targetLabel:"Cible %",shock:"Baisse %",add:"Ajouter une ligne",remove:"Retirer",cashTarget:"Part restante en liquidités",total:"Portefeuille actuel",next:"Après versement",loss:"Perte simulée",left:"Après la baisse",now:"Actuel",weight:"Poids actuel",share:"Versement",projected:"Poids final",gap:"Écart à la cible",explain:"Le versement est réparti au prorata des déficits, sans vente ni utilisation des liquidités existantes. Un écart positif indique un manque et un écart négatif un excédent.",unfilled:"Déficits restants",save:"Enregistrer",open:"Ouvrir un plan",print:"Imprimer",clear:"Effacer",confirm:"Remplacer les valeurs actuelles ?",local:"Les valeurs restent sur cette page jusqu’à votre départ. Enregistrez le fichier JSON pour continuer plus tard. Il contient des données financières non chiffrées.",file:"Fichier invalide ou supérieur à 100 Ko.",invalid:"Complétez chaque ligne. Utilisez 0 si nécessaire et évitez les séparateurs de milliers.",precision:"Vérifiez les décimales de la devise.",duplicate:"Regroupez les lignes de même nom.",target:"Les poids cibles dépassent 100 %.",fall:"Chaque baisse doit être comprise entre 0 et 100 %.",empty:"Saisissez un capital ou un versement positif.",future:"La date ne peut pas être future.",change:"Le changement de devise conserve les chiffres sans conversion. Continuer ?",row:"Ligne",zero:"Sans vente",reset:"Nouveau plan"}
} as const;

const line=()=>({label:"",value:"",target:"",fall:"0"});
function initial(date:string):Plan{return {version:"syntrake-plan-1",currency:"EUR",cash:"0",deposit:"0",date,lines:[line()]};}
const field="mt-1 block w-full min-w-0 rounded-lg border border-slate-600 bg-[#0b1628] px-3 py-2 text-base text-white focus:border-teal-300 focus:outline-none";
const button="rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-100 hover:border-teal-300 focus-visible:outline focus-visible:outline-teal-300 disabled:opacity-40";
type Props={lang:SiteLang;today:string;start?:Plan};
export default function PersonalPlan(props:Props){
 const {isLoaded,isSignedIn,sessionId}=useAuth();
 if(!isLoaded||!isSignedIn||!sessionId)return null;
 return <PlanEditor key={sessionId} {...props}/>;
}
function PlanEditor({lang,today,start}:Props){
 const t=labels[lang],upload=useRef<HTMLInputElement>(null);
 const [plan,setPlan]=useState<Plan>(()=>start??initial(today));
 const [error,setError]=useState(false);
 const result=reviewPlan(plan,today);
 const fmt=new Intl.NumberFormat(lang==="pt"?"pt-PT":lang==="fr"?"fr-FR":"en-GB");
 function decimal(n:bigint,digits:number){
  const abs=n<0n?-n:n,base=10n**BigInt(digits);
  return (n<0n?"−":"")+fmt.format(abs/base)+(digits?(lang==="en"?".":",")+(abs%base).toString().padStart(digits,"0"):"");
 }
 const money=(n:bigint)=>decimal(n,currencyMinorDigits[plan.currency])+" "+plan.currency;
 const percent=(n:bigint|null)=>n===null?"—":decimal(n,2)+"%";
 function save(){
  if(!result.ok)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(result.plan,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="syntrake-"+plan.date+".json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
 }
 async function open(file:File){
  try{
   if(file.size>100000)throw Error();
   const next=reviewPlan(JSON.parse(await file.text()),today);
   if(!next.ok)throw Error();
   if(window.confirm(t.confirm)){setPlan(next.plan);setError(false);}
  }catch{setError(true);}
 }
 return <section className="mt-6 min-w-0 rounded-3xl border border-[#354960] bg-[#101e32] p-4 text-slate-200 sm:p-7" aria-labelledby="plan-title">
  <div className="flex flex-wrap items-center justify-between gap-3">
   <h2 id="plan-title" className="text-2xl font-semibold text-white">{t.title}</h2>
   <div className="flex flex-wrap gap-2 print:hidden">
    <input hidden ref={upload} type="file" accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void open(f);}}/>
    <button className={button} onClick={()=>upload.current?.click()}>{t.open}</button>
    <button className={button} disabled={!result.ok} onClick={save}>{t.save}</button>
   </div>
  </div>
  {error&&<p role="alert" className="text-amber-200">{t.file}</p>}
  <p className="my-4 max-w-3xl text-sm leading-6 text-slate-300">{t.intro}</p>
  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
   <label>{t.currency}<select value={plan.currency} className={field} onChange={e=>{
    if((!plan.lines.some(l=>l.value)&&plan.cash==="0"&&plan.deposit==="0")||window.confirm(t.change))setPlan({...plan,currency:currencyCode.parse(e.target.value)});
   }}>{currencyCode.options.map(c=><option key={c}>{c}</option>)}</select></label>
   <label>{t.date}<input className={field} type="date" max={today} value={plan.date} onChange={e=>setPlan({...plan,date:e.target.value})}/></label>
   {(["cash","deposit"] as const).map(k=><label key={k}>{t[k]}<input className={field} inputMode="decimal" autoComplete="off" maxLength={16} value={plan[k]} onChange={e=>setPlan({...plan,[k]:e.target.value})}/></label>)}
  </div>
  {plan.lines.map((l,i)=><fieldset key={i} className="mt-5 grid min-w-0 grid-cols-2 items-end gap-3 border-t border-slate-700 pt-4 md:grid-cols-[2fr_1.5fr_1fr_1fr_auto]">
   <legend className="sr-only">{t.row} {i+1}</legend>
   {(["label","value","target","fall"] as const).map(k=><label className="min-w-0 text-sm" key={k}>
    {k==="label"?t.asset:k==="value"?t.value:k==="target"?t.targetLabel:t.shock}
    <input className={field} autoComplete="off" maxLength={k==="label"?64:16} inputMode={k==="label"?"text":"decimal"} value={l[k]}
     onChange={e=>setPlan({...plan,lines:plan.lines.map((x,j)=>i===j?{...x,[k]:e.target.value}:x)})}/>
   </label>)}
   <button className={button+" print:hidden"} disabled={plan.lines.length===1} aria-label={t.remove+" "+(i+1)} onClick={()=>setPlan({...plan,lines:plan.lines.filter((_,j)=>i!==j)})}>{t.remove}</button>
  </fieldset>)}
  <div className="my-4 flex flex-wrap items-center justify-between gap-2">
   <button className={button+" print:hidden"} disabled={plan.lines.length>=100} onClick={()=>setPlan({...plan,lines:[...plan.lines,line()]})}>+ {t.add}</button>
   {result.ok&&<p>{t.cashTarget} · {percent(result.rows[result.rows.length-1].target)}</p>}
  </div>
  {result.ok===false?<p role="status" className="text-sm text-amber-200">{t[result.error]}</p>:<>
   <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-live="polite">
    {([[t.total,result.current],[t.next,result.after],[t.loss+" · "+t.next,result.afterLoss],[t.left,result.after-result.afterLoss]] as const).map(([label,n])=>
     <div key={label} className="rounded-xl bg-[#1a3045] p-4"><p className="text-xs text-slate-300">{label}</p>
      <p className="mt-2 break-words text-xl font-semibold tabular-nums text-white">{money(n)}</p></div>)}
   </div>
   <div className="my-5 space-y-4">{result.rows.map((r,i)=><article key={i} className="break-inside-avoid rounded-xl border border-slate-700 p-3">
    <div className="flex flex-wrap justify-between gap-1"><strong className="break-all">{result.plan.lines[i]?.label??t.cash}</strong><span>{money(r.projected)}</span></div>
    <div className="relative my-3 h-2 rounded-full bg-slate-700" aria-hidden="true">
     <div className="h-full rounded-full bg-teal-300" style={{width:Number(r.next)/100+"%"}}/>
     <div className="absolute -top-1 h-4 w-0.5 bg-amber-200" style={{left:Number(r.target)/100+"%"}}/>
    </div>
    <dl className="grid grid-cols-2 gap-3 text-sm tabular-nums sm:grid-cols-3 lg:grid-cols-6">
     {[[t.weight,percent(r.weight)],[t.share,money(r.addition)],[t.projected,percent(r.next)],[t.targetLabel,percent(r.target)],[t.gap,money(r.gap)],[t.loss,money(r.afterLoss)]].map(([label,n])=>
      <div key={label}><dt className="text-xs text-slate-400">{label}</dt><dd className="break-words">{n}</dd></div>)}
    </dl>
   </article>)}</div>
   <p className="font-semibold text-teal-200">{t.unfilled} · {money(result.shortfall)}</p>
   <p className="mt-2 text-sm leading-6">{t.explain}</p>
   <p className="mt-2 text-sm">{t.loss} · {t.now} {money(result.loss)} / {t.next} {money(result.afterLoss)}</p>
  </>}
  <p className="mt-4 text-xs leading-5 text-slate-300">{t.note}</p>
  <p className="mt-1 text-xs leading-5 text-slate-300">{t.local}</p>
  <div className="mt-4 flex flex-wrap gap-3 print:hidden">
   <button className={button} disabled={!result.ok} onClick={()=>window.print()}>{t.print}</button>
   <button className={button} onClick={()=>{if(window.confirm(t.confirm)){setPlan(initial(today));setError(false);}}}>{t.reset}</button>
  </div>
 </section>;
}
