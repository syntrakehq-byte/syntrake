import { z } from "zod";
import { analyzeAnnualFundamentals } from "./fundamentalAnalysis";

const fixed = z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})(?:[.][0-9]{1,6})?$/);
const scale = 1000000n;
const bps = 10000n;
function atoms(s:string):bigint {
  const [whole,fraction=""] = s.replace(/^-/,"").split(".");
  return (BigInt(whole)*scale+BigInt(fraction.padEnd(6,"0")))*(s.startsWith("-")?-1n:1n);
}
function format(n:bigint):string {
  const m=n<0n?-n:n;
  return (n<0n?"-":"")+(m/scale).toString()+"."+(m%scale).toString().padStart(6,"0");
}
function rounded(n:bigint,d:bigint):bigint {
  if(d<=0n)throw Error("DCF_DENOMINATOR_INVALID");
  const m=n<0n?-n:n;
  return ((2n*m+d)/(2n*d))*(n<0n?-1n:1n);
}
const scenario = z.object({
  name:z.enum(["CONSERVATIVE","CENTRAL","OPTIMISTIC"]),
  // Explicit projected unlevered cash flows, not CFO minus capex or a share price.
  annualFcff:z.array(fixed).min(3).max(10),
  waccBps:z.number().int().min(100).max(5000),
  terminalGrowthBps:z.number().int().min(-1000).max(500),
  assumptionId:z.string().min(1).max(128),
  rationale:z.string().min(1).max(2000),
}).strict().refine(s=>s.waccBps-s.terminalGrowthBps>=100 &&
  atoms(s.annualFcff[s.annualFcff.length-1])>0n,"terminal spread and positive terminal cash flow required");
const inputSchema=z.object({
  issuerId:z.uuid(),
  asOf:z.iso.datetime({precision:3}),
  observedAt:z.iso.datetime({precision:3}),
  approvedRightsPolicyId:z.string().min(1).max(256),
  baseRevisionId:z.string().min(1).max(256),
  scenarios:z.array(scenario).length(3),
}).strict().refine(s=>new Set(s.scenarios.map(x=>x.name)).size===3 &&
  s.scenarios.every(x=>x.annualFcff.length===s.scenarios[0].annualFcff.length),
  "three distinct equal-horizon scenarios required");
type Scenario=z.infer<typeof scenario>;
type Value=Readonly<{name:Scenario["name"];enterpriseValue:string;terminalValueFraction:string|null;assumptionId:string;waccBps:number;terminalGrowthBps:number}>;
/** Evaluate end-of-year FCFF and Gordon terminal value as exact rational
 * arithmetic. Round once at output, not once per discounted annual amount. */
function calculate(s:Scenario):{value:Value;enterprise:bigint}{
  const n=s.annualFcff.length,w=BigInt(s.waccBps),g=BigInt(s.terminalGrowthBps);
  const factor=bps+w, spread=w-g;
  const denominator=factor**BigInt(n)*spread;
  let explicit=0n;
  s.annualFcff.forEach((v,i)=>{
    const year=BigInt(i+1);
    explicit+=atoms(v)*bps**year*factor**(BigInt(n)-year)*spread;
  });
  const terminal=atoms(s.annualFcff[n-1])*(bps+g)*bps**BigInt(n);
  const numerator=explicit+terminal,enterprise=rounded(numerator,denominator);
  return {enterprise,value:{name:s.name,enterpriseValue:format(enterprise),
    terminalValueFraction:numerator>0n?format(rounded(terminal*scale,numerator)):null,
    assumptionId:s.assumptionId,waccBps:s.waccBps,terminalGrowthBps:s.terminalGrowthBps}};
}
type Result=Readonly<{status:"AVAILABLE";method:"FCFF_DCF_GORDON_V1";issuerId:string;asOf:string;observedAt:string;
  currency:string;sourceRevisionId:string;scenarios:readonly Value[];
  range:{low:string;central:string;high:string};equityValue:null;valuePerShare:null;marginOfSafety:null;
  authority:"NONE"}|{status:"UNAVAILABLE";reason:"BASE_EVIDENCE_UNAVAILABLE"|"SCENARIO_ORDER_INVALID"|"NONPOSITIVE_ENTERPRISE_VALUE";authority:"NONE"}>;
/** Scenario arithmetic only. Requires dated, licensed base evidence. Does not
 * generate, validate empirically or recommend the supplied forecast assumptions.
 * An enterprise DCF is NOT equity valuation. Debt, nonoperating assets,
 * share class/count and an identity-matched quote must be independently proven
 * before computing per-share value or a price margin of safety. */
export function evaluateEnterpriseDcf(currentAnnualEvidence:unknown,request:unknown):Result{
  const x=inputSchema.parse(request);
  const base=analyzeAnnualFundamentals(currentAnnualEvidence,null,{
    issuerId:x.issuerId,asOf:x.asOf,observedAt:x.observedAt,approvedRightsPolicyId:x.approvedRightsPolicyId,
  });
  if(base.status==="UNAVAILABLE"||base.reportingCurrency===null||
     base.revisionIds[0]!==x.baseRevisionId||base.metrics.freeCashFlow.value===null)
    return {status:"UNAVAILABLE",reason:"BASE_EVIDENCE_UNAVAILABLE",authority:"NONE"};
  const byName=new Map(x.scenarios.map(s=>[s.name,calculate(s)]));
  const low=byName.get("CONSERVATIVE")!,mid=byName.get("CENTRAL")!,high=byName.get("OPTIMISTIC")!;
  if([low,mid,high].some(s=>s.enterprise<=0n))
    return {status:"UNAVAILABLE",reason:"NONPOSITIVE_ENTERPRISE_VALUE",authority:"NONE"};
  if(low.enterprise>mid.enterprise||mid.enterprise>high.enterprise)
    return {status:"UNAVAILABLE",reason:"SCENARIO_ORDER_INVALID",authority:"NONE"};
  return {status:"AVAILABLE",method:"FCFF_DCF_GORDON_V1",issuerId:x.issuerId,asOf:x.asOf,observedAt:x.observedAt,
    currency:base.reportingCurrency,sourceRevisionId:x.baseRevisionId,scenarios:[low.value,mid.value,high.value],
    range:{low:low.value.enterpriseValue,central:mid.value.enterpriseValue,high:high.value.enterpriseValue},
    equityValue:null,valuePerShare:null,marginOfSafety:null,authority:"NONE"};
}
