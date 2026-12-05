import test from "node:test";
import assert from "node:assert/strict";
import {parseEurostatMacro,parseEcbDepositRate,EUROSTAT_POLICY,ECB_POLICY,readEuroAreaMacro} from "../../market-data-core/euroAreaMacro";
import {describeEuroAreaMacro} from "../intelligence/euroAreaMacroIntelligence";
import {assessMacroConditions} from "../intelligence/macroConditionSignals";
const at="2026-12-05T12:00:00.000Z",rights=[EUROSTAT_POLICY,ECB_POLICY];
function fixture(gdp=false){
 const dims=gdp?{freq:"Q",unit:"CLV_PCH_PRE",s_adj:"SCA",na_item:"B1GQ",geo:"EA21"}:{freq:"M",unit:"RCH_A",coicop18:"TOTAL",geo:"EA21"};
 return {class:"dataset",id:[...Object.keys(dims),"time"],size:[...Object.keys(dims).map(()=>1),1],dimension:{...Object.fromEntries(Object.entries(dims).map(([k,v])=>[k,{category:{index:{[v]:0}}}])),time:{category:{index:{[gdp?"2026-Q3":"2026-11"]:0}}}},value:{"0":gdp?-0.2:3.1},status:{"0":"p"}};
}
const csv="KEY,TIME_PERIOD,OBS_VALUE\nFM.D.U2.EUR.4F.KR.DFR.LEV,2026-09-16,2.50";
test("Euro area validates exact series, time index and provisional flag, without inferring WACC",()=>{
 const e=[...parseEurostatMacro(fixture(),"HICP_YOY",at),...parseEurostatMacro(fixture(true),"REAL_GDP_QOQ",at),...parseEcbDepositRate(csv,at)];
 const a=describeEuroAreaMacro(e,at,rights);assert.equal(a.inflationYoY?.value,3.1);assert.equal(a.realGdpGrowthQoQ?.value,-0.2);assert.equal(a.ecbDepositRate?.value,2.5);
 assert.equal(a.inflationYoY?.providerFlag,"p");assert.equal(a.waccBps,null);assert.equal(e[0].publishedAt,undefined);
 assert.equal(describeEuroAreaMacro(e,at,[]).status,"UNAVAILABLE");
 assert.throws(()=>parseEurostatMacro(fixture(true),"HICP_YOY",at));
 assert.throws(()=>parseEcbDepositRate(csv.replace("2026-09-16","2027-01-01"),at));
});
test("source failure is independent and unapproved sources make no requests",async()=>{
 let calls=0;const transport:typeof fetch=async(url)=>{calls++;return String(url).includes("prc_hicp_minr")?Response.json(fixture()):new Response("",{status:429});};
 const r=await readEuroAreaMacro({approvedRightsPolicyIds:rights,clock:()=>new Date(at),transport});
 assert.equal(calls,3);assert.equal(r.sources[0].status,"AVAILABLE");assert.equal(r.sources[1].reason,"MACRO_HTTP_429");
 calls=0;await readEuroAreaMacro({approvedRightsPolicyIds:[],clock:()=>new Date(at),transport});assert.equal(calls,0);
});

test("condition signals preserve adjacent quarters and distinguish negative growth from a certified recession",()=>{
 const g=fixture(true);
 const history={...g,size:[...g.size.slice(0,-1),2],dimension:{...g.dimension,time:{category:{index:{"2026-Q3":0,"2026-Q2":1}}}},value:{"0":-0.2,"1":-0.1},status:{"0":"p"}};
 const e=[...parseEurostatMacro(fixture(),"HICP_YOY",at),...parseEurostatMacro(history,"REAL_GDP_QOQ",at)];
 const input={usMacro:[],usPolicyGdp:[],euroArea:e,asOf:at,approvedRightsPolicyIds:rights,policy:{id:"fixture-reference",inflationReferenceBps:200}};
 const r=assessMacroConditions(input);
 assert.equal(r.euroArea.status,"AVAILABLE");assert.equal(r.euroArea.growthDirection,"NEGATIVE_GROWTH");
 assert.equal(r.euroArea.growthTrend,"DECELERATING");assert.equal(r.euroArea.consecutiveNegativeQuarters,true);
 assert.equal(r.euroArea.contractionWithInflationAboveReference,true);assert.equal(r.euroArea.gdp?.providerFlag,"p");
 assert.equal(r.euroArea.regimeLabel,null);assert.equal(r.euroArea.regimeProbability,null);
 assert.equal(r.us.status,"UNAVAILABLE");assert.equal(r.us.growthDirection,null);assert.equal(r.globalRegime,null);
 const missing=assessMacroConditions({...input,euroArea:parseEurostatMacro(fixture(true),"REAL_GDP_QOQ",at)});
 assert.equal(missing.euroArea.growthTrend,null);assert.equal(missing.euroArea.consecutiveNegativeQuarters,null);
 assert.equal(missing.euroArea.contractionWithInflationAboveReference,null);
 assert.equal(assessMacroConditions({...input,approvedRightsPolicyIds:[]}).euroArea.status,"UNAVAILABLE");
 assert.throws(()=>assessMacroConditions({...input,policy:{id:"invalid",inflationReferenceBps:-100}}));
});
