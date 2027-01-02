import {createHash} from "node:crypto";

type Candidate=Readonly<{ticker:string;cik:string;mic:"XNYS"|"XNGS"}>;
type Cursor=Readonly<{snapshot:string;offset:number}>;

/** Internal research only. Choose one representative per issuer, never infer
 * that share classes are interchangeable for prices or execution. */
export function planIssuerPage(nasdaq:readonly Candidate[],nyse:readonly Candidate[],
 sourceHashes:readonly string[],cursor?:Cursor){
 const seen=new Set<string>(),queue:Candidate[]=[];
 for(let i=0;i<Math.max(nasdaq.length,nyse.length);i++){
  for(const item of [nasdaq[i],nyse[i]]){
   if(!item||seen.has(item.cik))continue;
   seen.add(item.cik);
   queue.push({ticker:item.ticker,cik:item.cik,mic:item.mic});
  }
 }
 const snapshot=createHash("sha256").update(JSON.stringify([sourceHashes,queue])).digest("hex");
 const offset=cursor===undefined?0:cursor?.offset;
 if(cursor!==undefined&&(!cursor||cursor.snapshot!==snapshot||!Number.isSafeInteger(offset)||
   offset<=0||offset%4!==0||offset>=queue.length))throw Error("ISSUER_PAGE_INVALID_OR_STALE");
 return {snapshot,total:queue.length,items:queue.slice(offset,offset+4),
   next:offset+4<queue.length?{snapshot,offset:offset+4}:null};
}
