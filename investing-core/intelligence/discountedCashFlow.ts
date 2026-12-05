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
type Result=Readonly<{status:"AVAILABLE";method:"FCFF_DCF_GORDON_V1";issuerId:string;asOf:string;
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
  if(base.status==="UNAVAILABLE"||base.reportingCurrency===null||!base.periodEnd||
     (Date.parse(x.asOf.slice(0,10))-Date.parse(base.periodEnd))/86400000>450||
     base.revisionIds[0]!==x.baseRevisionId||base.metrics.freeCashFlow.value===null)
    return {status:"UNAVAILABLE",reason:"BASE_EVIDENCE_UNAVAILABLE",authority:"NONE"};
  const byName=new Map(x.scenarios.map(s=>[s.name,calculate(s)]));
  const low=byName.get("CONSERVATIVE")!,mid=byName.get("CENTRAL")!,high=byName.get("OPTIMISTIC")!;
  if([low,mid,high].some(s=>s.enterprise<=0n))
    return {status:"UNAVAILABLE",reason:"NONPOSITIVE_ENTERPRISE_VALUE",authority:"NONE"};
  if(low.enterprise>mid.enterprise||mid.enterprise>high.enterprise)
    return {status:"UNAVAILABLE",reason:"SCENARIO_ORDER_INVALID",authority:"NONE"};
  return {status:"AVAILABLE",method:"FCFF_DCF_GORDON_V1",issuerId:x.issuerId,asOf:x.asOf,
    currency:base.reportingCurrency,sourceRevisionId:x.baseRevisionId,scenarios:[low.value,mid.value,high.value],
    range:{low:low.value.enterpriseValue,central:mid.value.enterpriseValue,high:high.value.enterpriseValue},
    equityValue:null,valuePerShare:null,marginOfSafety:null,authority:"NONE"};
}

const sensitivityGrid=z.object({
  waccOffsetsBps:z.array(z.number().int().min(-2000).max(2000)).min(3).max(9),
  terminalGrowthOffsetsBps:z.array(z.number().int().min(-1000).max(1000)).min(3).max(9),
}).strict().refine(g=>[g.waccOffsetsBps,g.terminalGrowthOffsetsBps].every(a=>
  a.includes(0)&&a.some(x=>x<0)&&a.some(x=>x>0)&&new Set(a).size===a.length));
const sensitivityUnavailable=(reason:"INVALID_REQUEST"|"BASE_DCF_UNAVAILABLE")=>({status:"UNAVAILABLE" as const,reason,authority:"NONE" as const});
/** Conditional sensitivity around the central FCFF path. Reuses the same exact
 * DCF arithmetic and base validation; offsets are explicit stress inputs, not
 * estimates of a distribution. Invalid cells remain visible, never clipped.
 * No confidence interval, equity valuation, recommendation or decision authority. */
export function analyzeEnterpriseDcfSensitivity(annualEvidence:unknown,request:unknown,grid:unknown){
  const x=inputSchema.safeParse(request),g=sensitivityGrid.safeParse(grid);
  if(!x.success||!g.success)return sensitivityUnavailable("INVALID_REQUEST");
  if(Date.parse(x.data.asOf)>Date.parse(x.data.observedAt))return sensitivityUnavailable("INVALID_REQUEST");
  const baseline=evaluateEnterpriseDcf(annualEvidence,x.data);
  if(baseline.status!=="AVAILABLE")return sensitivityUnavailable("BASE_DCF_UNAVAILABLE");
  const central=x.data.scenarios.find(s=>s.name==="CENTRAL")!;
  const centralValue=atoms(baseline.range.central);
  // The baseline can round to zero even with a strictly positive rational EV.
  if(centralValue<=0n)return sensitivityUnavailable("BASE_DCF_UNAVAILABLE");
  const waccOffsets=[...g.data.waccOffsetsBps].sort((a,b)=>a-b);
  const growthOffsets=[...g.data.terminalGrowthOffsetsBps].sort((a,b)=>a-b);
  const cells=waccOffsets.flatMap(w=>growthOffsets.map(g=>{
    const params={...central,waccBps:central.waccBps+w,terminalGrowthBps:central.terminalGrowthBps+g};
    const base={waccOffsetBps:w,terminalGrowthOffsetBps:g,waccBps:params.waccBps,terminalGrowthBps:params.terminalGrowthBps};
    const checked=scenario.safeParse(params);
    if(!checked.success)return {...base,status:"UNAVAILABLE" as const,reason:"PARAMETER_OUTSIDE_MODEL_DOMAIN" as const,enterpriseValue:null,relativeChange:null,terminalValueFraction:null};
    const result=calculate(checked.data);
    if(result.enterprise<=0n)return {...base,status:"UNAVAILABLE" as const,reason:"NONPOSITIVE_ENTERPRISE_VALUE" as const,enterpriseValue:null,relativeChange:null,terminalValueFraction:null};
    return {...base,status:"AVAILABLE" as const,reason:null,enterpriseValue:result.value.enterpriseValue,
      relativeChange:format(rounded((result.enterprise-centralValue)*scale,centralValue)),terminalValueFraction:result.value.terminalValueFraction};
  }));
  const valid=cells.filter(c=>c.status==="AVAILABLE");
  const ordered=valid.map(c=>atoms(c.enterpriseValue!)).sort((a,b)=>a<b?-1:a>b?1:0);
  return {status:valid.length===cells.length?"AVAILABLE" as const:"PARTIAL" as const,authority:"NONE" as const,
    method:"CENTRAL_FCFF_WACC_TERMINAL_GROWTH_GRID_V1" as const,issuerId:baseline.issuerId,currency:baseline.currency,asOf:baseline.asOf,
    sourceRevisionId:baseline.sourceRevisionId,assumptionId:central.assumptionId,centralEnterpriseValue:baseline.range.central,
    scenarioRange:baseline.range,scenarioSpread:format(rounded((atoms(baseline.range.high)-atoms(baseline.range.low))*scale,centralValue)),
    centralTerminalValueFraction:baseline.scenarios.find(s=>s.name==="CENTRAL")!.terminalValueFraction,
    waccOffsetsBps:waccOffsets,terminalGrowthOffsetsBps:growthOffsets,cells,
    stressRange:{low:format(ordered[0]),high:format(ordered[ordered.length-1])},
    validCells:valid.length,totalCells:cells.length,probability:null,confidenceInterval:null,
    limitations:["CENTRAL_FCFF_HELD_FIXED","STRESS_GRID_NOT_PROBABILITY_DISTRIBUTION","ASSUMPTIONS_NOT_EMPIRICALLY_VALIDATED","NO_EQUITY_BRIDGE"]};
}

/** Reverse DCF: solve the constant growth of FCFF AFTER the first projected
 * year, keeping that first-year FCFF, WACC and terminal growth fixed.
 * Reuses the existing exact DCF calculation. This is a grid bracket, not
 * an empirical forecast or the unique expectations of the market.
 * Target EV must come from the same reviewed equity/quote bridge in the
 * calling orchestration. No conversion of a share price directly into EV.
 */
export function solveConditionalFcffGrowth(annualEvidence:unknown,request:unknown,targetEnterpriseValue:unknown){
 const fail=(reason:string)=>({status:"UNAVAILABLE" as const,authority:"NONE" as const,reason,impliedGrowthBps:null});
 const x=inputSchema.safeParse(request);
 const target=z.string().regex(/^(?:0|[1-9][0-9]{0,29})(?:[.][0-9]{1,6})?$/).safeParse(targetEnterpriseValue);
 if(!x.success||!target.success||x.data.asOf>x.data.observedAt||atoms(target.data)<=0n)return fail("INVALID_REVERSE_DCF_INPUT");
 const baseline=evaluateEnterpriseDcf(annualEvidence,x.data);
 if(baseline.status!=="AVAILABLE")return fail("BASE_DCF_UNAVAILABLE");
 const central=x.data.scenarios.find(s=>s.name==="CENTRAL")!;
 const first=atoms(central.annualFcff[0]),goal=atoms(target.data);
 if(first<=0n)return fail("POSITIVE_FIRST_YEAR_FCFF_REQUIRED");
 const low=-9000,high=10000;
 const at=(growth:number)=>{
  const flows=Array.from({length:central.annualFcff.length},(_,i)=>format(rounded(first*(bps+BigInt(growth))**BigInt(i),bps**BigInt(i))));
  const s=scenario.safeParse({...central,annualFcff:flows});
  return s.success?calculate(s.data).enterprise:null;
 };
 const minimum=at(low),maximum=at(high);
 if(minimum===null||maximum===null||minimum>maximum)return fail("REVERSE_DCF_DOMAIN_INVALID");
 const shared={authority:"NONE" as const,method:"CONSTANT_FCFF_GROWTH_AFTER_YEAR_ONE_V1" as const,asOf:baseline.asOf,
  issuerId:baseline.issuerId,currency:baseline.currency,sourceRevisionId:baseline.sourceRevisionId,
  assumptionId:central.assumptionId,firstYearFcff:central.annualFcff[0],forecastYears:central.annualFcff.length,
  waccBps:central.waccBps,terminalGrowthBps:central.terminalGrowthBps,targetEnterpriseValue:format(goal),
  searchDomainBps:{low,high},domainEnterpriseValue:{low:format(minimum),high:format(maximum)},
  impliedGrowthBps:null,limitations:["CONDITIONAL_ON_FIXED_FCFF_WACC_TERMINAL_GROWTH","TECHNICAL_SEARCH_DOMAIN_NOT_EMPIRICAL_RANGE","NOT_REVENUE_GROWTH_OR_EXPECTED_RETURN","NO_UNIQUE_MARKET_EXPECTATIONS_OR_ORDER_AUTHORITY"]};
 if(goal<minimum||goal>maximum)return {...shared,status:"OUTSIDE_SEARCH_DOMAIN" as const,reason:goal<minimum?"TARGET_BELOW_DOMAIN":"TARGET_ABOVE_DOMAIN",bracket:null};
 let left=low,right=high;
 while(left<right){
  const mid=Math.floor((left+right)/2),value=at(mid);
  if(value===null)return fail("REVERSE_DCF_DOMAIN_INVALID");
  if(value>=goal)right=mid;else left=mid+1;
 }
 const upper=at(left);
 if(upper===null)return fail("REVERSE_DCF_DOMAIN_INVALID");
 const lowerBps=upper===goal?left:left-1;
 const lower=at(lowerBps);
 if(lower===null||lower>goal||upper<goal||lowerBps<low)return fail("REVERSE_DCF_BRACKET_INVALID");
 return {...shared,status:"CONDITIONAL_BRACKET" as const,reason:null,
  bracket:{lowerGrowthBps:lowerBps,upperGrowthBps:left,lowerEnterpriseValue:format(lower),upperEnterpriseValue:format(upper),
   lowerResidual:format(lower-goal),upperResidual:format(upper-goal)},
  gridExact:upper===goal};
}
