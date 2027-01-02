import {z} from "zod";
import {readSecIssuerCatalog} from "../../market-data-core/secIssuerCatalog";
import {readNasdaqDirectory,screenNasdaqResearchUniverse} from "../../market-data-core/nasdaqResearchUniverse";
import {readOtherListedDirectory,screenNyseCommonStock} from "../../market-data-core/filteredCommonStockDiscovery";
import {OPENFIGI_POLICY} from "../../market-data-core/openFigiEvidence";
import {SEC_ANNUAL_POLICY} from "../../market-data-core/secAnnualStatements";
import {planIssuerPage} from "../intelligence/issuerQueue";
import {inspectMarket,reviewedPosition,previewReviewReader} from "./marketComparison";
import {reviewListedPage,type ListedReviewReader} from "../intelligence/opportunityReview";
import {researchListedIssuerPage,researchNasdaqIssuerBatch,researchNyseIssuerBatch} from "../intelligence/issuerResearch";

const selection=z.object({ticker:z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),cik:z.string().regex(/^\d{10}$/),mic:z.enum(["XNGS","XNYS"])}).strict();
export const requestSchema=z.union([z.object({discover:z.literal(true)}).strict(),z.object({search:z.string().trim().min(1).max(64)}).strict(),selection]);
type Selector=z.infer<typeof selection>;
export type Company=Selector&{issuerName:string};
type Listed=Awaited<ReturnType<typeof researchListedIssuerPage>>;
type Batch=Listed|Awaited<ReturnType<typeof researchNasdaqIssuerBatch>>|Awaited<ReturnType<typeof researchNyseIssuerBatch>>;
export function findCompanies(rows:readonly Company[],search:string){
 const key=search.trim().toUpperCase();
 if(!key)return [];
 const score=(r:Company)=>r.ticker===key?0:r.ticker.startsWith(key)?1:r.issuerName.toUpperCase().startsWith(key)?2:3;
 return rows.filter(r=>r.ticker.includes(key)||r.issuerName.toUpperCase().includes(key))
  .sort((a,b)=>score(a)-score(b)||a.ticker.localeCompare(b.ticker)||a.mic.localeCompare(b.mic))
  .slice(0,12).map(({ticker,cik,mic,issuerName})=>({ticker,cik,mic,issuerName}));
}
export function lookup(rows:readonly Company[],key:Selector){
 const matches=rows.filter(x=>x.ticker===key.ticker&&x.mic===key.mic);
 if(matches.length!==1||matches[0].cik!==key.cik)throw Error("IDENTITY_CHANGED");
 const {ticker,cik,mic,issuerName}=matches[0];
 return {ticker,cik,mic,issuerName};
}
// Whitelist SEC-derived data. Keep vendor payloads, private portfolios and
// hypothetical prices out of the web response.
export function report(company:Company,batch:Batch,at:string){
 const rows=batch.rows.filter(r=>r.cik===company.cik&&r.mic===company.mic&&r.ticker===company.ticker);
 if(rows.length!==1)throw Error("IDENTITY_CHANGED");
 const row=rows[0],f=row.financials,queue=batch.researchQueue;
 const task=queue.queue?.find(t=>t.cik===company.cik&&t.ticker===company.ticker);
 const base={company,at,authority:"NONE" as const,decision:"ABSTAIN" as const};
 if(!f)return {...base,reason:row.status,annual:null};
 const age=Date.parse(at)-Date.parse(f.apiObservedAt);
 const uri="https://www.sec.gov/Archives/edgar/data/"+String(Number(company.cik))+"/"+f.accession.replaceAll("-","")+"/"+f.accession+"-index.htm";
 if(!Number.isFinite(age)||age<0||age>300000||f.observedAt>at||!/^\d{10}-\d{2}-\d{6}$/.test(f.accession)||uri!==f.sourceUri||
  !task||f.thesis.status!=="RESEARCH_THESIS"||task.thesisRevisionId!==f.thesis.revisionId)
  return {...base,reason:"EVIDENCE_UNAVAILABLE",annual:null};
 const m=f.metrics;
 const reason=task.stage!=="VALUATION_RESEARCH"?task.reason:
  row.status!=="RESEARCH_METRICS_AVAILABLE"?"INCOMPLETE_FUNDAMENTALS":
  f.industryApplicability.status==="UNAVAILABLE"||f.industryApplicability.dcfApplicability==="SPECIALIZED_MODEL_REQUIRED"?
   "SECTOR_MODEL_REVIEW_REQUIRED":"REVIEWED_INPUTS_REQUIRED";
 return {...base,reason,annual:{period:f.periodEnd,observedAt:f.observedAt,currency:f.reportingCurrency,
  source:uri,accession:f.accession,revision:task.thesisRevisionId,
  metrics:{operatingMargin:m.operatingMargin.value,netMargin:m.netMargin.value,revenueGrowth:m.revenueGrowth.value,
   cashFlowMargin:m.freeCashFlowMargin.value,freeCashFlow:m.freeCashFlow.value,currentRatio:m.currentRatio.value,netDebt:m.netDebt.value},
  observations:f.thesis.observations.map(o=>({metric:o.metric,direction:o.direction,evidence:o.evidence,previous:o.previousValue})),
  partial:row.status!=="RESEARCH_METRICS_AVAILABLE"}};
}
export type ResearchReport=ReturnType<typeof report>;
const userAgent="SYNTRAKE Registry Research security@syntrake.com";
async function directory(){
 const [sec,nasdaq,nyse]=await Promise.all([readSecIssuerCatalog({userAgent}),readNasdaqDirectory(),readOtherListedDirectory()]);
 const asOf=new Date().toISOString();
 const rows=[...screenNasdaqResearchUniverse(sec,nasdaq,asOf).candidates,...screenNyseCommonStock(sec,nyse,asOf).candidates];
 return {sec,nasdaq,nyse,rows};
}
// Only shared public directories, no search terms or customer data.
let snapshot:ReturnType<typeof directory>|undefined,until=0;
export async function researchRequest(command:z.infer<typeof requestSchema>){
 if(!snapshot||Date.now()>=until){
  until=Date.now()+60000;
  snapshot=directory().catch(e=>{snapshot=undefined;throw e;});
 }
 const {sec,nasdaq,nyse,rows}=await snapshot;
 if("discover" in command)return discover({sec,nasdaq,nyse,rows});
 if("search" in command)return {matches:findCompanies(rows,command.search),total:rows.length};
 const company=lookup(rows,command);
 const options={asOf:new Date().toISOString(),userAgent,tickers:[company.ticker],
   approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY]};
 const batch=company.mic==="XNGS"?await researchNasdaqIssuerBatch(sec,nasdaq,options):await researchNyseIssuerBatch(sec,nyse,options);
 return {report:report(company,batch,new Date().toISOString())};
}

type Directory=Awaited<ReturnType<typeof directory>>;
// Rotate over the deduplicated interleaved queue, never a fixed ticker list.
// This is an on-demand sample, not a claim that every page has been visited.
export function sampleOffset(total:number,time:number){
 if(!Number.isSafeInteger(total)||total<1||!Number.isSafeInteger(time)||time<0)throw Error("EMPTY_OR_INVALID_SAMPLE");
 return (Math.floor(time/300000)%Math.ceil(total/4))*4;
}
export async function screenAllocationPage(page:Listed,rows:readonly Company[],at:string,read?:ListedReviewReader,clock:()=>Date=()=>new Date()){
 if(!page.rows.length||page.rows.length>4||page.rows.length!==page.coverage.processed||
    new Set(page.rows.map(r=>r.cik)).size!==page.rows.length)throw Error("INVALID_PAGE");
 const decisions=await reviewListedPage(page,read,clock);
 const market=await inspectMarket(page,decisions,process.env);
 const end=clock().toISOString();
 if(!Number.isFinite(Date.parse(at))||end<at)throw Error("INVALID_SCREEN_TIME");
 const cards=page.rows.map((row,i)=>{
  const d=decisions[i];
  if(!d||d.cik!==row.cik||d.ticker!==row.ticker||d.decision!=="ABSTAIN"||
   d.orders!==null||d.allocation!==null||d.authority!=="NONE")throw Error("REVIEW_REQUIRED");
  const card=report(lookup(rows,row),page,end);
  const eligible=card.annual&&card.reason==="REVIEWED_INPUTS_REQUIRED";
  const comparison=eligible?reviewedPosition(d,Date.parse(end)):null;
  const stage=comparison?"COMPARED" as const:
   eligible&&d.status==="BLOCKED"&&d.reason==="REVIEWED_INPUTS_REQUIRED"?"PRICE" as const:
   card.annual&&(card.reason==="CONTRARY_FUNDAMENTAL_EVIDENCE"||card.reason==="DETERIORATION_OR_LIQUIDITY_REVIEW")?"CHECK" as const:
   "INCOMPLETE" as const;
  return {company:card.company,stage,comparison,market:stage==="PRICE"?market.get(row.cik)??null:null,
   reason:comparison?"CROSSCHECKED_RESEARCH":eligible&&d.status==="BLOCKED"?d.reason:card.reason,period:card.annual?.period??null,
   source:card.annual?.source??null,growth:card.annual?.metrics.revenueGrowth??null,
   margin:card.annual?.metrics.netMargin??null};
 });
 return {cards,total:page.totalIssuers,at:end,authority:"NONE" as const,decision:"ABSTAIN" as const,orders:null,allocation:null};
}
async function scan({sec,nasdaq,nyse,rows}:Directory,now:number){
 const first=planIssuerPage(rows.filter(x=>x.mic==="XNGS"),rows.filter(x=>x.mic==="XNYS"),
   [sec.contentHash,nasdaq.contentHash,nyse.contentHash]);
 const offset=sampleOffset(first.total,now);
 const page=await researchListedIssuerPage(sec,nasdaq,nyse,{asOf:new Date(now).toISOString(),userAgent,
  approvedRightsPolicyIds:[SEC_ANNUAL_POLICY,OPENFIGI_POLICY],
  ...(offset?{cursor:{snapshot:first.snapshot,offset}}:{})});
 if(page.snapshot!==first.snapshot||page.rows.length!==Math.min(first.total-offset,4))throw Error("DIRECTORY_CHANGED");
 return screenAllocationPage(page,rows,new Date().toISOString(),previewReviewReader(process.env));
}
export type AllocationSample=Awaited<ReturnType<typeof scan>>;
// Share only public research within this instance. Never cache a user's inputs.
let shared:{key:string;expires:number;work:ReturnType<typeof scan>}|undefined;
function discover(dir:Directory){
 const now=Date.now();
 // Never serve a prior decision after a review has been withdrawn.
 if(previewReviewReader(process.env))return scan(dir,now);
 const key=[dir.sec.contentHash,dir.nasdaq.contentHash,dir.nyse.contentHash,Math.floor(now/300000)].join(":");
 if(shared?.key===key&&shared.expires>now)return shared.work;
 const work=scan(dir,now);
 shared={key,expires:now+120000,work};
 void work.catch(()=>{if(shared?.work===work)shared=undefined;});
 return work;
}
