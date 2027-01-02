import test from "node:test";
import assert from "node:assert/strict";
import {newEquityBudget,illustrateMix,readEuro,reviewPlan,type Plan} from "../portfolio/personalPlan";
const today="2027-01-01";
const base:Plan={version:"syntrake-plan-1",currency:"EUR",date:today,cash:"100",deposit:"100",
 lines:[{label:"A",value:"700",target:"50",fall:"30"},{label:"B",value:"200",target:"40",fall:"10"}]};
function good(plan:Plan){
 const r=reviewPlan(plan,today);assert.ok(r.ok);return r;
}
test("no selling, proportional deficits, residual cash and simultaneous shock",()=>{
 const r=good(base);
 assert.equal(r.current,100000n);assert.equal(r.after,110000n);
 assert.deepEqual(r.rows.map(x=>x.addition),[0n,9600n,400n]);
 assert.equal(r.loss,23000n);assert.equal(r.afterLoss,23960n);
 assert.equal(r.shortfall,15000n);assert.equal(r.orders,null);
 assert.deepEqual(good(JSON.parse(JSON.stringify(r.plan))),r);
});
test("no capital yet, tie breaks by name, three decimals and indivisible units",()=>{
 const p={...base,cash:"0",deposit:"0,01",lines:base.lines.map(x=>({...x,value:"0",target:"50"}))};
 assert.equal(good(p).rows[0].weight,null);
 assert.equal(good(p).rows[0].addition,1n);
 assert.equal(good({...p,lines:[...p.lines].reverse()}).rows[1].addition,1n);
 assert.equal(good({...p,currency:"KWD",deposit:"0.001"}).after,1n);
 assert.equal(reviewPlan({...p,currency:"JPY"},today).ok,false);
 assert.equal(good({...p,currency:"JPY",deposit:"1"}).after,1n);
});
test("invalid plans and unexpected imported fields are rejected",()=>{
 for(const patch of [{date:"2027-01-02"},{date:"2026-02-29"},{currency:"XXX"},{cash:"-1"},{cash:"1e2"},{deposit:"0.001"},{lines:[]},{orders:[]},{version:"other"},
 {lines:[base.lines[0],{...base.lines[1],label:" a "}]},{lines:base.lines.map(l=>({...l,target:"50.01"}))},
 {lines:[{...base.lines[0],fall:"100.01"}]}])assert.equal(reviewPlan({...base,...patch},today).ok,false);
});
test("capital and weights reconcile through 300 allocations across all supported currencies",()=>{
 for(let i=1;i<=300;i++){
  const currency=(["EUR","USD","KWD","JPY","GBP","CHF"] as const)[i%6];
  const r=good({...base,currency,cash:String(i%13),deposit:String(i%19),lines:Array.from({length:10},(_,j)=>({
   label:"X"+j,value:String(i*j%37),target:String((i+j)%11),fall:String(i*j%101)}))});
  const total=(key:"addition"|"next"|"projected"|"gap")=>r.rows.reduce((s,x)=>s+x[key],0n);
  assert.equal(total("next"),10000n);assert.equal(total("gap"),0n);
  assert.equal(total("addition"),r.deposit);assert.equal(total("projected"),r.after);
  assert.ok(r.rows.every(x=>x.addition>=0n&&x.afterLoss<=x.projected&&x.projected>=x.value));
 }
});

test("guided start and existing portfolio stay within the scenario or flag review",()=>{
 assert.equal(readEuro("250,05"),25005n);
 for(const bad of ["","-2","1.000","2e3","0.001"])assert.equal(readEuro(bad),null);
 assert.deepEqual(illustrateMix(90000n,0n,0n,"long",18000n)?.projected,[0n,30000n,60000n]);
 assert.deepEqual(illustrateMix(90000n,0n,0n,"medium",4500n)?.projected,[45000n,0n,45000n]);
 assert.equal(illustrateMix(0n,90000n,0n,"long",100n)?.above,true);
 assert.equal(illustrateMix(0n,0n,0n,"short",0n),null);
 assert.equal(illustrateMix(1n,0n,0n,"",0n),null);
 assert.equal(illustrateMix(1n,0n,0n,"long",2n),null);
 for(const h of ["short","medium","long"])for(const c of [0n,1n,199n,1234567n])for(const e of [0n,2n,101n])for(const b of [0n,3n,310n]){
  const total=c+e+b;if(!total)continue;
  for(const limit of [0n,1n,total/5n,total]){
   const r=illustrateMix(c,e,b,h,limit);assert.ok(r);
   for(const set of [r.model,r.projected]){
    assert.ok(set.every(n=>n>=0n));assert.equal(set.reduce((x,y)=>x+y),total);
   }
   if(h==="short")assert.equal(r.model[0],total);
   if(h!=="long")assert.equal(r.model[1],0n);
   if(r.mismatch)assert.deepEqual(r.projected,r.current);
   else {assert.deepEqual(r.model,r.projected);assert.ok(r.after<=limit);}
   assert.ok(r.projected[1]>=e&&r.projected[2]>=b);
   assert.equal(r.orders,null);
  }
 }
});

test("EUR 5000 only triggers equity discovery for the incremental amount and never an order",()=>{
 const start=illustrateMix(500000n,0n,0n,"long",125000n);
 assert.ok(start);
 assert.deepEqual(start.projected,[0n,250000n,250000n]);
 assert.equal(start.after,125000n);
 assert.equal(start.orders,null);
 assert.equal(newEquityBudget(start),250000n);
 assert.equal(newEquityBudget(illustrateMix(400000n,100000n,0n,"long",125000n)),150000n);
 assert.equal(newEquityBudget(illustrateMix(100000n,0n,400000n,"long",125000n)),0n);
 assert.equal(newEquityBudget(illustrateMix(500000n,0n,0n,"short",125000n)),0n);
 assert.equal(newEquityBudget(illustrateMix(500000n,0n,0n,"long",0n)),0n);
 assert.equal(newEquityBudget(null),0n);
});
