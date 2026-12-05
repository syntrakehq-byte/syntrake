import {z} from "zod";
import {validateEnvelope} from "../../market-data-core/contracts";
import {BLS_MACRO_POLICY,TREASURY_MACRO_POLICY,type MacroValue} from "../../market-data-core/usMacroEvidence";
const time=z.iso.datetime({precision:3}),day=z.iso.date();
const schema=z.object({region:z.literal("US"),series:z.enum(["CPI_U_ALL_ITEMS_NSA","UNEMPLOYMENT_SA","TREASURY_2Y_PAR","TREASURY_10Y_PAR"]),
 unit:z.enum(["INDEX_1982_84_100","PERCENT"]),frequency:z.enum(["MONTHLY","DAILY"]),period:day,
 value:z.string().regex(/^(?:0|[1-9][0-9]{0,8})(?:[.][0-9]{1,6})?$/),observationScope:z.literal("CURRENT_REVISION_ONLY")}).strict();
function atoms(s:string){const [w,f=""]=s.split(".");return BigInt(w)*1000000n+BigInt(f.padEnd(6,"0"));}
function signed(n:bigint,d:bigint){const a=n<0n?-n:n;return (((2n*a+d)/(2n*d))*(n<0n?-1n:1n)).toString();}
const age=(a:string,b:string)=>(Date.parse(a)-Date.parse(b))/86400000;
/** Descriptive macro indicators, not forecasts or inferred WACC. Current
 * revisions cannot establish historical knowledge or publication timing. */
export function describeUsMacro(raw:readonly unknown[],asOf:string,approvedRightsPolicyIds:readonly string[]){
 time.parse(asOf);
 const accepted=raw.flatMap(x=>{try{
   const e=validateEnvelope(x,(v):v is MacroValue=>schema.safeParse(v).success);
   if(e.status!=="AVAILABLE"||e.schemaVersion!=="1.0"||e.quality.flags.length||!e.rights.display||e.publishedAt!==undefined||
      e.firstSeenAt!==e.asKnownAt||e.ingestedAt!==e.asKnownAt||Date.parse(e.asKnownAt)>Date.parse(asOf)||Date.parse(asOf)-Date.parse(e.asKnownAt)>300000||
      (e.rights.retentionUntil!==null&&Date.parse(e.rights.retentionUntil)<=Date.parse(asOf)))return [];
   const v=e.value,bls=v.series==="CPI_U_ALL_ITEMS_NSA"||v.series==="UNEMPLOYMENT_SA";
   const policy=bls?BLS_MACRO_POLICY:TREASURY_MACRO_POLICY;
   if(e.rights.policyId!==policy||!approvedRightsPolicyIds.includes(policy)||!e.sourceRefs.every(s=>s.provider===(bls?"US_BLS":"US_TREASURY"))||
      v.frequency!==(bls?"MONTHLY":"DAILY")||v.unit!==(v.series==="CPI_U_ALL_ITEMS_NSA"?"INDEX_1982_84_100":"PERCENT")||
      (bls?!v.period.endsWith("-01")||v.period>=e.asKnownAt.slice(0,7)+"-01":v.period>=e.asKnownAt.slice(0,10))||
      (v.series==="CPI_U_ALL_ITEMS_NSA"?atoms(v.value)<=0n:atoms(v.value)>100000000n))return [];
   return [{...v,revisionId:e.revisionId}];
 }catch{return [];}});
 const series=(s:MacroValue["series"])=>{
  const rows=accepted.filter(x=>x.series===s).sort((a,b)=>b.period.localeCompare(a.period));
  if(new Set(rows.map(x=>x.period)).size!==rows.length)return [];
  return rows;
 };
 const cpi=series("CPI_U_ALL_ITEMS_NSA"),u=series("UNEMPLOYMENT_SA"),two=series("TREASURY_2Y_PAR"),ten=series("TREASURY_10Y_PAR");
 const latest=(rows:typeof accepted,max:number)=>rows[0]&&age(asOf.slice(0,10),rows[0].period)>=0&&age(asOf.slice(0,10),rows[0].period)<=max?rows[0]:null;
 const c=latest(cpi,75),unemployment=latest(u,75),y2=latest(two,7),y10=latest(ten,7);
 const yoy=(row:typeof c)=>{
  const prior=row?cpi.find(x=>x.period===(Number(row.period.slice(0,4))-1)+row.period.slice(4)):null;
  return row&&prior?{basisPoints:signed((atoms(row.value)-atoms(prior.value))*10000n,atoms(prior.value)),period:row.period,revisions:[row.revisionId,prior.revisionId]}:null;
 };
 const inflation=yoy(c);
 // Missing prior-year observation is not zero. Older comparable data is explicitly
 // labelled and never substituted for the latest month's unavailable change.
 const lastComparable=cpi.filter(x=>age(asOf.slice(0,10),x.period)>=0&&age(asOf.slice(0,10),x.period)<=120).map(yoy).find(x=>x!==null)??null;
 const slope=y2&&y10&&y2.period===y10.period?{basisPoints:signed(atoms(y10.value)-atoms(y2.value),10000n),period:y10.period,revisions:[y2.revisionId,y10.revisionId]}:null;
 return {status:inflation&&unemployment&&y10&&slope?"PARTIAL" as const:inflation||unemployment||y10?"PARTIAL" as const:"UNAVAILABLE" as const,
   authority:"NONE" as const,region:"US" as const,asOf,inflationYoY:inflation,latestCpiPeriod:c?.period??null,latestComparableInflationYoY:lastComparable,unemployment,
   treasury10Year:y10,treasury2Year:y2,yieldCurve10YMinus2Y:slope,
   realGdpGrowth:null,policyRate:null,waccBps:null,terminalGrowthBps:null,regimeProbability:null,
   limitations:["CURRENT_REVISION_NOT_HISTORICAL_PIT","GDP_AND_POLICY_RATE_UNAVAILABLE","TREASURY_PAR_YIELD_IS_NOT_WACC","NO_GLOBAL_MACRO_COVERAGE"]};
}
