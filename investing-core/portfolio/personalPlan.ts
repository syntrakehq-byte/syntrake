import {z} from "zod";
import {currencyCode,currencyMinorDigits} from "../domain/money";

const amount=z.string().regex(/^[0-9]{1,12}(?:[.,][0-9]{1,3})?$/);
const pct=z.string().regex(/^[0-9]{1,3}(?:[.,][0-9]{1,2})?$/);
const line=z.object({label:z.string().trim().min(1).max(64).regex(/^[^\p{Cc}\p{Cf}]+$/u),value:amount,target:pct,fall:pct}).strict();
export const planSchema=z.object({version:z.literal("syntrake-plan-1"),currency:currencyCode,
 date:z.iso.date(),cash:amount,deposit:amount,lines:z.array(line).min(1).max(100)}).strict();
export type Plan=z.infer<typeof planSchema>;
function units(value:string,digits:number){
 const [a,b=""]=value.replace(",",".").split(".");
 return b.length>digits?null:BigInt(a+b.padEnd(digits,"0"));
}
function sum(xs:bigint[]){return xs.reduce((a,b)=>a+b,0n);}
const key=(s:string)=>s.normalize("NFKC").trim().replace(/\s+/gu," ").toUpperCase();
// Largest remainder. The stable label breaks equal residuals independently of row order.
function split(value:bigint,weights:bigint[],labels:string[]){
 const total=sum(weights);
 if(value===0n)return weights.map(()=>0n);
 if(total<=0n)throw Error("INVALID_ALLOCATION");
 const shares=weights.map(w=>value*w/total);
 const left=Number(value-sum(shares));
 const ranks=weights.map((w,i)=>({i,r:value*w%total,k:labels[i]}))
  .sort((a,b)=>a.r===b.r?(a.k<b.k?-1:a.k>b.k?1:0):a.r>b.r?-1:1);
 for(const x of ranks.slice(0,left))shares[x.i]+=1n;
 return shares;
}
const fail=(error:"invalid"|"precision"|"duplicate"|"target"|"fall"|"empty"|"future")=>({ok:false as const,error});

// Manual single-currency scenario. No account lookup, suitability decision or execution.
export function reviewPlan(raw:unknown,today:string){
 const parsed=planSchema.safeParse(raw);
 if(!parsed.success||!z.iso.date().safeParse(today).success)return fail("invalid");
 const plan=parsed.data;
 if(plan.date>today)return fail("future");
 const digits=currencyMinorDigits[plan.currency];
 const labels=plan.lines.map(l=>key(l.label));
 if(new Set(labels).size!==labels.length)return fail("duplicate");
 const funds=[...plan.lines.map(l=>l.value),plan.cash,plan.deposit].map(x=>units(x,digits));
 if(funds.some(x=>x===null))return fail("precision");
 const amounts=funds as bigint[];
 const deposit=amounts.pop()!;
 const current=sum(amounts),after=current+deposit;
 if(!after)return fail("empty");
 const targets=plan.lines.map(l=>units(l.target,2)!);
 const cashTarget=10000n-sum(targets);
 if(cashTarget<0n)return fail("target");
 const falls=plan.lines.map(l=>units(l.fall,2)!);
 if(falls.some(x=>x>10000n))return fail("fall");
 labels.push("\u0000cash");targets.push(cashTarget);falls.push(0n);
 const goals=split(after,targets,labels);
 const gaps=goals.map((v,i)=>v>amounts[i]?v-amounts[i]:0n);
 // Existing positions and cash remain intact. Allocate only the new contribution.
 const additions=split(deposit,gaps,labels);
 const weights=current===0n?null:split(10000n,amounts,labels);
 const projected=amounts.map((v,i)=>v+additions[i]);
 const nextWeights=split(10000n,projected,labels);
 const rows=amounts.map((value,i)=>({value,weight:weights?.[i]??null,target:targets[i],
  addition:additions[i],projected:projected[i],next:nextWeights[i],gap:goals[i]-projected[i],
  loss:(value*falls[i]+5000n)/10000n,afterLoss:(projected[i]*falls[i]+5000n)/10000n}));
 const loss=sum(rows.map(r=>r.loss)),afterLoss=sum(rows.map(r=>r.afterLoss));
 const shortfall=sum(rows.map(r=>r.gap>0n?r.gap:0n));
 return {ok:true as const,plan,current,after,rows,loss,afterLoss,shortfall,deposit,
  authority:"NONE" as const,orders:null};
}

// Educational, aggregate EUR scenario only. No instruments, price assumptions or execution.
export function readEuro(s:string){
 return /^[0-9]{1,12}([,.][0-9]{1,2})?$/.test(s)?units(s,2):null;
}
export function illustrateMix(cash:bigint,equity:bigint,bonds:bigint,years:string,budget:bigint){
 const total=cash+equity+bonds;
 if(!["short","medium","long"].includes(years)||!total||budget>total||
  [cash,equity,bonds,budget].some(n=>n<0n||n>99999999999999n))return null;
 // Hypothetical simultaneous shocks of 40% and 10%. Round losses up to cents.
 const loss=(e:bigint,b:bigint)=>(4n*e+b+9n)/10n;
 const before=loss(equity,bonds);
 // With a short horizon, illustrate cash only. Otherwise fill the lower-shock
 // category first, then replace bonds with equity for long horizons only.
 const risk=years==="short"?0n:budget*10n;
 const targetEquity=years==="long"&&risk>total?
  (risk>=4n*total?total:(risk-total)/3n):0n;
 const targetBonds=(risk<total?risk:total)-targetEquity;
 const gap=(target:bigint,current:bigint)=>target>current?target-current:0n;
 const addBonds=gap(targetBonds,bonds);
 const addEquity=gap(targetEquity,equity);
 const mismatch=equity>targetEquity||bonds>targetBonds;
 // No hypothetical purchases if reaching the model would require a sale.
 const nextEquity=mismatch?equity:equity+addEquity;
 const nextBonds=mismatch?bonds:bonds+addBonds;
 return {total,before,mismatch,above:before>budget,after:loss(nextEquity,nextBonds),
  current:[cash,equity,bonds],model:[total-targetEquity-targetBonds,targetEquity,targetBonds],
  projected:[total-nextEquity-nextBonds,nextEquity,nextBonds],authority:"NONE" as const,orders:null};
}

export function newEquityBudget(mix:ReturnType<typeof illustrateMix>){
 if(!mix||mix.mismatch||mix.above)return 0n;
 const amount=mix.projected[1]-mix.current[1];
 return amount>0n&&amount<=mix.current[0]?amount:0n;
}
