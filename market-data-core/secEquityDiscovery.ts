import {z} from "zod";
import {readOpenFigiEvidence} from "./openFigiEvidence";
import {SEC_CATALOG_URL,type SecIssuerSnapshot} from "./secIssuerCatalog";
const token=z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/);
const hex=z.string().regex(/^[a-f0-9]{64}$/),time=z.iso.datetime({precision:3});
const market=z.enum(["NASDAQ","NYSE"]);
type Market=z.infer<typeof market>;
const cursorSchema=z.object({snapshotHash:hex,snapshotObservedAt:time,market,afterTicker:token}).strict();
type Cursor=z.infer<typeof cursorSchema>;
/** Whole-catalog discovery, not listing verification. SEC's exchange label
 * determines the requested OPERATING MIC filter only. OpenFIGI is supporting
 * evidence; neither trading currency nor common stock is assumed verified.
 * A cursor is tied to exact source bytes AND observation time. No skipping
 * failed pages, automatic retries, price requests, persistence or promotion. */
export async function discoverSecEquityBatch(sec:SecIssuerSnapshot,options:{
 market:Market;asOf:string;cursor?:Cursor;limit?:number;transport?:typeof fetch;clock?:()=>Date;
}){
 const at=time.parse(options.asOf),observed=time.parse(sec.observedAt),snapshotHash=hex.parse(sec.contentHash),venue=market.parse(options.market);
 const age=Date.parse(at)-Date.parse(observed);
 if(sec.sourceUri!==SEC_CATALOG_URL||age<0||age>86400000||sec.rows.length<1||sec.rows.length>40000)throw Error("SEC_DISCOVERY_SNAPSHOT_INVALID");
 const limit=z.number().int().min(1).max(10).parse(options.limit??10);
 const cursor=options.cursor===undefined?null:cursorSchema.parse(options.cursor);
 if(cursor&&(cursor.snapshotHash!==snapshotHash||cursor.snapshotObservedAt!==observed||cursor.market!==venue))throw Error("SEC_DISCOVERY_CURSOR_SNAPSHOT_MISMATCH");
 const rows=sec.rows.filter(r=>r.exchange.toUpperCase()===venue).sort((a,b)=>a.ticker<b.ticker?-1:a.ticker>b.ticker?1:0);
 if(new Set(rows.map(r=>r.ticker)).size!==rows.length||rows.some(r=>!token.safeParse(r.ticker).success))throw Error("SEC_DISCOVERY_AMBIGUOUS");
 if(cursor&&!rows.some(r=>r.ticker===cursor.afterTicker))throw Error("SEC_DISCOVERY_CURSOR_UNKNOWN");
 const remaining=rows.filter(r=>!cursor||r.ticker>cursor.afterTicker),batch=remaining.slice(0,limit);
 const requestedMic=venue==="NASDAQ"?"XNAS" as const:"XNYS" as const;
 const shared={...(options.transport?{transport:options.transport}:{}),...(options.clock?{clock:options.clock}:{})};
 const evidence=batch.length?await readOpenFigiEvidence(sec,batch.map(r=>({ticker:r.ticker,mic:requestedMic,currency:"USD" as const})),shared):[];
 if(evidence.length!==batch.length||evidence.some((e,i)=>e.ticker!==batch[i].ticker||e.issuerCik!==batch[i].cik||
    e.requestedMic!==requestedMic||Date.parse(e.observedAt)<Date.parse(at)||Date.parse(e.observedAt)-Date.parse(at)>300000))throw Error("SEC_DISCOVERY_EVIDENCE_INVALID");
 return {status:"REVIEW_REQUIRED" as const,authority:"NONE" as const,market:venue,requestedMic,marketCandidateCount:rows.length,
  rows:evidence.map(e=>({ticker:e.ticker,cik:e.issuerCik,status:e.reason==="SUPPORTING_MATCH"?"SUPPORTING_IDENTITY_EVIDENCE" as const:"UNRESOLVED" as const,
    evidence:e,canonicalIdentity:null,verifiedTradingCurrency:null,valuationReady:false})),
  nextCursor:remaining.length>batch.length?{snapshotHash,snapshotObservedAt:observed,market:venue,afterTicker:batch.at(-1)!.ticker}:null,
  canonicalPromotions:0};
}
