"use client";
import {useAuth} from "@clerk/nextjs";
import {useState,useRef,useEffect} from "react";
import type {SiteLang} from "@/lib/i18n/siteLanguage";
import {currencyCode,currencyMinorDigits} from "@/investing-core/domain/money";
import IssuerDashboard from "./IssuerDashboard";
import type {AllocationSample} from "@/investing-core/server/issuerDashboard";
import {newEquityBudget,illustrateMix,readEuro,reviewPlan,type Plan} from "@/investing-core/portfolio/personalPlan";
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

const guide={
 pt:{
 title:"Já tens investimentos?",choices:["Quero começar","Já tenho investimentos"],
 intro:"Diz-nos com quanto contas. O Syntrake mostra uma possível divisão do dinheiro e o que poderia acontecer numa queda.",
 cash:"Quanto tens disponível para investir?",reserve:"Deixa de fora o dinheiro das despesas e a reserva de emergência. Usa euros.",
 held:"Quanto valem hoje os teus investimentos?",hint:"Soma os valores de cada grupo em euros. Usa 0 se não tiveres esse tipo de investimento. Se tiveres fundos mistos ou outros ativos que não sabes classificar, esta análise fica incompleta.",
 types:["Dinheiro disponível","Ações e fundos de ações","Obrigações e fundos de obrigações"],
 when:"Quando podes precisar deste dinheiro?",periods:["Antes de 3 anos","Daqui a 3 a 10 anos","Daqui a mais de 10 anos"],
 risk:"Que perda conseguirias suportar sem comprometer os teus planos?",zero:"Nenhuma",pick:"Escolhe uma opção",go:"Ver a divisão do dinheiro",
 invalid:"Confirma os valores em euros, sem espaços e com até duas casas decimais. O total tem de ser positivo.",missing:"Indica o valor dos investimentos que já tens ou escolhe «Quero começar».",
 review:"A tua carteira merece uma revisão",above:"A queda simulada ultrapassa o que disseste conseguir suportar.",
 mismatch:"Para chegar a esta divisão seria preciso vender parte do que tens. A simulação deixa a carteira como está.",
 same:"A tua carteira já coincide com este exemplo.",model:"Uma divisão possível",now:"Hoje",next:"Na simulação",compare:"Exemplo para comparar",
 short:"Como podes precisar do dinheiro em breve, o exemplo mantém tudo disponível.",safe:"Como não queres suportar perdas, o exemplo mantém tudo em dinheiro.",
 medium:"Neste prazo, o exemplo usa apenas dinheiro e obrigações. As obrigações também podem perder valor.",
 long:"O exemplo parte de obrigações e inclui ações se a perda que escolheste permitir. O restante fica em dinheiro.",
 loss:"Perda simulada",left:"Valor depois da queda",method:"Como fizemos as contas",rule:"Imaginámos uma queda de 40% nas ações e de 10% nas obrigações ao mesmo tempo, com o dinheiro sem variação. Para prazos de pelo menos 3 anos, o exemplo coloca primeiro o máximo possível em obrigações dentro da perda indicada. Acima de 10 anos, troca parte ou a totalidade por ações enquanto a perda simulada couber nesse valor.",
 note:"A perda real pode ser maior. Esta simulação por categorias não avalia títulos individuais, custos ou impostos. Não é uma recomendação nem envia ordens.",
 more:"Outras ferramentas",manual:"Simular uma divisão à minha escolha",research:"Pesquisar uma empresa",total:"Total",only:"Além de ações, obrigações e dinheiro, tens outros investimentos?",incomplete:"A análise não cobre toda a carteira. Não vamos propor uma divisão com dados em falta.",yes:"Sim ou não sei",no:"Não"
 },
 en:{
 title:"Do you already invest?",choices:["I’m starting out","I have investments"],intro:"Enter your amounts to see one possible split and how a downturn could affect it.",
 cash:"How much is available to invest?",reserve:"Exclude living expenses and emergency savings. Use euros.",
 held:"What are your investments worth today?",hint:"Add up each group in euros. Enter 0 for groups you don’t hold. Mixed funds and unclassified assets are outside this model.",
 types:["Available cash","Shares and equity funds","Bonds and bond funds"],
 when:"When might you need this money?",periods:["Under 3 years","In 3 to 10 years","In more than 10 years"],
 risk:"How much could you lose without disrupting your plans?",zero:"Nothing",pick:"Select an option",go:"See simulation",
 invalid:"Enter euros without spaces, with up to two decimals. The total must be positive.",missing:"Enter your existing holdings or select ‘I’m starting out’.",
 review:"Your portfolio needs a closer look",above:"The simulated loss exceeds what you said you could afford.",mismatch:"Matching this example would require selling. The simulation leaves your holdings unchanged.",
 same:"Your holdings already match this example.",model:"One possible split",now:"Today",next:"Simulation",compare:"For comparison",
 short:"You may need the money soon, so this example keeps it in cash.",safe:"You chose no loss, so this example keeps everything in cash.",
 medium:"This example uses only cash and bonds for this period. Bonds can lose value too.",
 long:"The example starts with bonds and includes shares if your chosen loss allows it. The rest stays in cash.",
 loss:"Simulated loss",left:"After the drop",method:"How it works",rule:"We model a simultaneous 40% fall in shares and 10% fall in bonds, with cash unchanged. From three years, the example first allocates as much as possible to bonds within the selected loss. Beyond ten years, it replaces bonds with shares up to that same loss amount.",
 note:"Actual losses may be higher. This category simulation does not assess individual securities, costs or taxes. It offers no investment recommendation and places no orders.",
 more:"Other tools",manual:"Try my own split",research:"Research a company",total:"Total",only:"Besides shares, bonds and cash, do you have other investments?",incomplete:"The model does not cover all your holdings. We won’t suggest a split with incomplete information.",yes:"Yes or unsure",no:"No"
 },
 fr:{
 title:"Avez-vous déjà des placements ?",choices:["Je débute","J’ai déjà des placements"],intro:"Indiquez vos montants pour voir une répartition possible et l’effet d’une baisse.",
 cash:"Combien pouvez-vous investir ?",reserve:"Excluez vos dépenses courantes et votre épargne de précaution. Utilisez des euros.",
 held:"Combien valent vos placements aujourd’hui ?",hint:"Additionnez les montants de chaque groupe en euros. Indiquez 0 si vous n’en avez pas. Les fonds mixtes et les autres actifs ne sont pas couverts.",
 types:["Argent disponible","Actions et fonds actions","Obligations et fonds obligataires"],
 when:"Quand pourriez-vous avoir besoin de cet argent ?",periods:["Dans moins de 3 ans","Dans 3 à 10 ans","Dans plus de 10 ans"],
 risk:"Quelle perte pourriez-vous supporter sans compromettre vos projets ?",zero:"Aucune",pick:"Choisissez une option",go:"Voir la simulation",
 invalid:"Indiquez des euros sans espaces avec deux décimales au maximum. Le total doit être positif.",missing:"Indiquez vos placements ou choisissez « Je débute ».",
 review:"Vos placements méritent un examen",above:"La perte simulée dépasse celle que vous pensez pouvoir supporter.",mismatch:"Il faudrait vendre pour reproduire cet exemple. La simulation conserve vos placements actuels.",
 same:"Votre portefeuille correspond déjà à cet exemple.",model:"Une répartition possible",now:"Aujourd’hui",next:"Simulation",compare:"Exemple comparatif",
 short:"Vous pourriez avoir besoin de cet argent bientôt. Il reste disponible dans cet exemple.",safe:"Vous n’acceptez aucune perte. Cet exemple conserve tout en liquidités.",
 medium:"Cet exemple utilise uniquement des liquidités et des obligations. Les obligations peuvent aussi perdre de la valeur.",
 long:"L’exemple part des obligations et inclut des actions si la perte choisie le permet. Le reste demeure disponible.",
 loss:"Perte simulée",left:"Après la baisse",method:"Comprendre le calcul",rule:"Nous simulons une baisse simultanée de 40 % des actions et de 10 % des obligations, sans variation des liquidités. À partir de trois ans, l’exemple inclut autant d’obligations que possible dans la limite de la perte indiquée. Au-delà de dix ans, il les remplace par des actions dans cette même limite.",
 note:"Les pertes réelles peuvent être supérieures. Cette simulation par catégorie ignore les titres individuels, frais et impôts. Elle ne constitue pas un conseil et ne passe aucun ordre.",
 more:"Autres outils",manual:"Tester ma propre répartition",research:"Étudier une entreprise",total:"Total",only:"Avez-vous d’autres placements que des actions, des obligations et des liquidités ?",incomplete:"La simulation ne couvre pas tous vos placements. Aucune répartition ne sera proposée avec des données incomplètes.",yes:"Oui ou je ne sais pas",no:"Non"
 }
};

export function InvestingStart({lang,today}:Pick<Props,"lang"|"today">){
 const {sessionId,isSignedIn}=useAuth();
 const t=guide[lang];
 if(!isSignedIn||!sessionId)return null;
 return <div key={sessionId}>
  <Journey lang={lang}/>
  <details className="mt-8 text-slate-200">
   <summary className="cursor-pointer">{t.more}</summary>
   <details className="mt-4"><summary className="cursor-pointer">{t.manual}</summary>
    <PersonalPlan lang={lang} today={today}/>
   </details>
   <details className="mt-4"><summary className="cursor-pointer">{t.research}</summary>
    <IssuerDashboard lang={lang}/>
   </details>
  </details>
 </div>;
}

function Journey({lang}:{lang:SiteLang}){
 const t=guide[lang];
 const [mode,choose]=useState(-1);
 return <>
  <h1 className="text-3xl font-semibold text-white">{t.title}</h1>
  <p className="mt-3 max-w-2xl leading-6 text-slate-300">{t.intro}</p>
  <div className="mt-5 grid max-w-2xl gap-3 sm:grid-cols-2">
   {t.choices.map((label,i)=><button key={i} aria-pressed={mode===i}
    className={button+" min-h-14 font-semibold "+(mode===i?"bg-teal-900 border-teal-300":"bg-[#152137]")} onClick={()=>choose(i)}>{label}</button>)}
  </div>
  {mode>=0&&<Allocation key={mode} lang={lang} existing={mode===1}/>}
 </>;
}

function Allocation({lang,existing}:{lang:SiteLang;existing:boolean}){
 const t=guide[lang];
 const [amounts,edit]=useState(existing?["0","",""]:["","0","0"]);
 const [other,declareOther]=useState(existing?"":"no");
 const [years,select]=useState("");
 const [loss,setLoss]=useState("");
 const [submitted,show]=useState(false);
 const cash=readEuro(amounts[0]),stocks=readEuro(amounts[1]),bonds=readEuro(amounts[2]);
 const total=cash===null||stocks===null||bonds===null?null:cash+stocks+bonds;
 const limit=readEuro(loss);
 const empty=existing&&stocks===0n&&bonds===0n;
 const r=submitted&&!empty&&other==="no"&&cash!==null&&stocks!==null&&bonds!==null&&limit!==null?
  illustrateMix(cash,stocks,bonds,years,limit):null;
 const fmt=new Intl.NumberFormat(lang==="pt"?"pt-PT":lang==="fr"?"fr-FR":"en-IE",{style:"currency",currency:"EUR"});
 const money=(n:bigint)=>fmt.format(Number(n)/100);
 function input(value:string,update:(s:string)=>void){
  return <input required inputMode="decimal" autoComplete="off" maxLength={15} placeholder="0,00"
   className={field} value={value} onChange={e=>{show(false);update(e.target.value);}}/>;
 }
 return <section className="mt-6 max-w-2xl rounded-3xl border border-slate-700 bg-[#101e32] p-5 text-slate-200 sm:p-7">
  <form className="space-y-5" onSubmit={e=>{e.preventDefault();show(true);}}>
   {existing&&<label className="block">{t.only}
    <select required className={field} value={other} onChange={e=>{show(false);declareOther(e.target.value);}}>
     <option value="">{t.pick}</option><option value="no">{t.no}</option><option value="yes">{t.yes}</option>
    </select>
   </label>}
   {other==="yes"&&<p role="status" className="text-amber-200">{t.incomplete}</p>}
   {other==="no"&&<>
    {existing&&<fieldset>
     <legend className="font-semibold">{t.held}</legend>
     <p className="my-2 text-sm leading-6 text-slate-300">{t.hint}</p>
     <div className="grid gap-3 sm:grid-cols-2">{[1,2].map(i=><label key={i}>{t.types[i]}
      {input(amounts[i],v=>{edit(amounts.map((x,j)=>i===j?v:x));setLoss("");})}
     </label>)}</div>
    </fieldset>}
    <label className="block">{t.cash}
     <span className="my-1 block text-sm text-slate-300">{t.reserve}</span>
     {input(amounts[0],v=>{edit([v,amounts[1],amounts[2]]);setLoss("");})}
    </label>
    {total!==null&&total>0n&&<p className="font-semibold text-teal-200">{t.total} · {money(total)}</p>}
    <label className="block">{t.when}
     <select required className={field} value={years} onChange={e=>{show(false);select(e.target.value);}}>
      <option value="">{t.pick}</option>
      {["short","medium","long"].map((k,i)=><option value={k} key={k}>{t.periods[i]}</option>)}
     </select>
    </label>
    <label className="block">{t.risk} (€)
     {input(loss,setLoss)}
    </label>
    <button type="submit" className="w-full rounded-xl bg-[#ebcb94] px-5 py-3 font-semibold text-slate-950">{t.go}</button>
   </>}
  </form>
  <div aria-live="polite">
   {submitted&&!r&&<p role="alert" className="mt-4 text-amber-200">{empty?t.missing:limit!==null&&total!==null&&limit>total?t.risk+" ≤ "+money(total):t.invalid}</p>}
   {r&&<article className="mt-6 border-t border-slate-600 pt-5">
    <h2 className="text-xl font-semibold text-white">{r.mismatch?t.review:existing&&r.projected.every((v,i)=>v===r.current[i])?t.same:t.model}</h2>
    {r.above&&<p className="mt-2 text-amber-200">{t.above}</p>}
    {r.mismatch&&<p className="mt-2 text-amber-200">{t.mismatch}</p>}
    <p className="my-3 text-sm leading-6">{years==="short"?t.short:limit===0n?t.safe:years==="medium"?t.medium:t.long}</p>
    <dl>{t.types.map((name,i)=><div key={i} className="border-b border-slate-700 py-3">
     <dt className="font-semibold">{name}</dt>
     <dd className="mt-1 flex flex-wrap justify-between gap-2 text-sm tabular-nums">
      {existing&&<span>{t.now} · {money(r.current[i])}</span>}
      <span className="text-teal-200">{r.mismatch?t.compare:t.next} · {money(r.model[i])}</span>
     </dd>
    </div>)}</dl>
    <p className="mt-4">{t.loss} {r.mismatch?"("+t.now+")":""} · {money(r.after)}</p>
    <p>{t.left} {r.mismatch?"("+t.now+")":""} · {money(r.total-r.after)}</p>
    {newEquityBudget(r)>0n&&<MarketSample lang={lang} budget={money(newEquityBudget(r))}/>}
    <details className="mt-3 text-sm leading-6"><summary className="cursor-pointer text-teal-200">{t.method}</summary>{t.rule}</details>
    <p className="mt-3 text-sm leading-6 text-slate-300">{t.note}</p>
   </article>}
  </div>
 </section>;
}

const scanText={
 pt:{title:"Dinheiro novo para ações na simulação",busy:"A consultar as contas das empresas…",failed:"Não foi possível concluir a pesquisa. A divisão acima continua a ser apenas uma simulação.",retry:"Tentar novamente",
 scope:"Amostra de empresas da Nasdaq e da NYSE",of:"de",summary:"com dados para estudar o preço",none:"Nenhuma passou à análise de preço neste grupo.",
 stop:"Este valor continua sem destino definido. Faltam preços e avaliações confirmados para escolher ações.",details:"Ver as empresas e os motivos",
 PRICE:"Os resultados permitem estudar o preço da ação.",CHECK:"Há indicadores fracos ou em queda que precisam de revisão.",INCOMPLETE:"Faltam dados ou uma análise própria para este setor.",
 growth:"Variação das vendas",margin:"Margem de lucro",source:"Relatório anual",expired:"A pesquisa expirou.",again:"Atualizar pesquisa"},
 en:{title:"New money for shares in the simulation",busy:"Checking company reports…",failed:"Research could not be completed. The split above remains a simulation.",retry:"Try again",
 scope:"Sample of Nasdaq and NYSE companies",of:"of",summary:"ready for price research",none:"No company in this sample passed to price research.",
 stop:"This amount remains unassigned. Selecting shares requires verified prices and valuations.",details:"See companies and reasons",
 PRICE:"The results support further price research.",CHECK:"Weak or worsening figures need review.",INCOMPLETE:"Missing data or sector-specific analysis.",
 growth:"Revenue change",margin:"Profit margin",source:"Annual filing",expired:"Research expired.",again:"Refresh research"},
 fr:{title:"Nouveau montant simulé pour les actions",busy:"Consultation des comptes des entreprises…",failed:"Recherche impossible. La répartition reste une simulation.",retry:"Réessayer",
 scope:"Échantillon d’entreprises du Nasdaq et du NYSE",of:"sur",summary:"à étudier pour leur prix",none:"Aucune entreprise de cet échantillon ne passe à l’étude du prix.",
 stop:"Ce montant reste sans affectation. Il manque des cours et des évaluations vérifiés pour choisir les actions.",details:"Voir les entreprises et les raisons",
 PRICE:"Les résultats permettent d’étudier le cours.",CHECK:"Des indicateurs faibles ou en baisse nécessitent un examen.",INCOMPLETE:"Données ou analyse sectorielle manquantes.",
 growth:"Évolution des ventes",margin:"Marge nette",source:"Rapport annuel",expired:"La recherche a expiré.",again:"Actualiser"}
};
const comparisonText={
 pt:{COMPARED:"Preço de fecho comparado com a estimativa por ação",BELOW_RANGE:"Abaixo do intervalo estimado",WITHIN_RANGE:"Dentro do intervalo estimado",ABOVE_RANGE:"Acima do intervalo estimado",
 UNMAPPED:"Falta confirmar a ação e a bolsa.",UNVERIFIED:"Há um preço de fecho, mas falta confirmar a qualidade dos dados.",UNAVAILABLE:"Não foi possível confirmar o preço de fecho.",note:"A estimativa depende de hipóteses. O dinheiro continua sem atribuição a empresas.",count:"com preço e avaliação comparados"},
 en:{COMPARED:"Closing price compared with estimated value per share",BELOW_RANGE:"Below the estimated range",WITHIN_RANGE:"Within the estimated range",ABOVE_RANGE:"Above the estimated range",
 UNMAPPED:"Share and exchange need verification.",UNVERIFIED:"A closing price exists but data quality is unverified.",UNAVAILABLE:"Closing price could not be verified.",note:"Estimates depend on assumptions. No money has been assigned to individual companies.",count:"with a price comparison"},
 fr:{COMPARED:"Cours de clôture comparé à la valeur estimée par action",BELOW_RANGE:"Sous la fourchette estimée",WITHIN_RANGE:"Dans la fourchette estimée",ABOVE_RANGE:"Au-dessus de la fourchette estimée",
 UNMAPPED:"L’action et la place de cotation restent à confirmer.",UNVERIFIED:"Un cours de clôture existe mais sa qualité reste à vérifier.",UNAVAILABLE:"Cours de clôture non vérifié.",note:"Les estimations dépendent des hypothèses. Aucun montant ne sera affecté à ces entreprises.",count:"avec comparaison du cours"}
};
function MarketSample({lang,budget}:{lang:SiteLang;budget:string}){
 const t=scanText[lang],explain=comparisonText[lang];
 const [sample,setSample]=useState<AllocationSample|null>(null);
 const [state,setState]=useState<"busy"|"failed"|"expired"|"done">("busy");
 const [attempt,retry]=useState(0);
 useEffect(()=>{
  let active=true;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),55000);
  let expiry:ReturnType<typeof setTimeout>|undefined;
  async function loadSample(){
   try{
    const response=await fetch("/api/investing/research",{method:"POST",cache:"no-store",redirect:"error",credentials:"same-origin",
     headers:{"Content-Type":"application/json"},body:JSON.stringify({discover:true}),signal:controller.signal});
    if(!response.ok)throw Error();
    const data:AllocationSample=await response.json();
    if(!active)return;
    if(data.authority!=="NONE"||data.decision!=="ABSTAIN"||data.orders!==null||data.allocation!==null||
      !Array.isArray(data.cards)||!data.cards.length||data.cards.length>4||
      data.cards.some(c=>!["PRICE","CHECK","INCOMPLETE","COMPARED"].includes(c.stage)||
        (c.stage==="COMPARED")!==Boolean(c.comparison)||
        (c.source!==null&&!c.source.startsWith("https://www.sec.gov/Archives/edgar/data/"))))throw Error();
    setSample(data);setState("done");
    expiry=setTimeout(()=>{setSample(null);setState("expired");},120000);
   }catch{if(active)setState("failed");}finally{clearTimeout(timeout);}
  }
  const start=setTimeout(()=>void loadSample(),100);
  return ()=>{active=false;controller.abort();clearTimeout(start);clearTimeout(timeout);clearTimeout(expiry);};
 },[attempt]);
 const count=sample?.cards.filter(c=>c.stage==="PRICE").length??0;
 const compared=sample?.cards.filter(c=>c.stage==="COMPARED").length??0;
 const pct=new Intl.NumberFormat(lang,{style:"percent",maximumFractionDigits:2});
 return <section className="my-5 rounded-xl border border-slate-600 bg-slate-950/30 p-4 text-sm leading-6">
  <h3 className="font-semibold text-teal-200">{t.title} · {budget}</h3>
  {state!=="done"&&<p role="status">{t[state]}</p>}
  {state!=="done"&&state!=="busy"&&<button className={button} onClick={()=>{setState("busy");retry(n=>n+1);}}>{state==="failed"?t.retry:t.again}</button>}
  {sample&&<>
   <p>{t.scope} · {sample.cards.length} {t.of} {sample.total}</p>
   <p>{compared?compared+" "+explain.count:count?count+" "+t.summary:t.none}</p>
   <p className="my-2 text-amber-200">{compared?explain.note:t.stop}</p>
   <details><summary className="cursor-pointer text-teal-200">{t.details}</summary>
    {sample.cards.map(c=><article key={c.company.cik} className="mt-3 border-t border-slate-600 pt-3">
     <strong>{c.company.issuerName} ({c.company.ticker})</strong>
     <p>{c.stage==="COMPARED"?explain.COMPARED:t[c.stage]}</p>
     {c.comparison&&<p>{explain[c.comparison.position]} · {c.comparison.marketDate}</p>}
     {c.market&&<p>{explain[c.market]}</p>}
     {c.growth!==null&&<p>{t.growth} · {pct.format(Number(c.growth))}</p>}
     {c.margin!==null&&<p>{t.margin} · {pct.format(Number(c.margin))}</p>}
     {c.source&&<a className="text-teal-200 underline" href={c.source} target="_blank" rel="noreferrer">{t.source} · {c.period}</a>}
    </article>)}
   </details>
  </>}
 </section>;
}
