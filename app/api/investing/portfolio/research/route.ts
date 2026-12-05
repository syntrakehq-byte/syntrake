import type {Pool} from "pg";
import {auth} from "@clerk/nextjs/server";
import {getDynamicMarketCore} from "@/market-data-core/dynamicMarketServer";
import {isPersonalMarketReady} from "@/market-data-core/personalMarketGate";
import {z} from "zod";
import {isPortfolioObservationReady,makeImportPool} from "@/investing-core/server/importPreviewRuntime";
import {assertPreviewImportCatalogReady} from "@/investing-core/server/verifyPreviewImportCatalog";
import {readOwnPortfolioImport,PortfolioImportReadBlocked} from "@/investing-core/server/readOwnPortfolioImport";
import {observationReceipt} from "@/investing-core/server/observationReceipt";
import {bindObservationForResearch,readIntegratedPublicResearch,composeIntegratedResearchReview,publicResearchSelectionSchema} from "@/investing-core/server/integratedResearchPreview";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
function reply(status:number,body:unknown){return Response.json(body,{status,headers:{"Cache-Control":"private, no-store, max-age=0","Vary":"Cookie, Authorization","X-Robots-Tag":"noindex, nofollow, noarchive","Referrer-Policy":"no-referrer"}});}
/** Explicit operator-triggered read-only research review, no new financial writes. */
export async function POST(request:Request){
 const env=process.env;
 if(!isPortfolioObservationReady(env)||env.VERCEL_GIT_COMMIT_REF!=="candidate/investing-r2-ic1-observation")return reply(404,{error:"NOT_FOUND"});
 const url=new URL(request.url);
 if(request.headers.get("origin")!==url.origin)return reply(403,{error:"ORIGIN_INVALID"});
 const fields=Object.fromEntries(url.searchParams);
 if([...url.searchParams].length!==Object.keys(fields).length)return reply(400,{error:"INVALID_INPUT"});
 const {mode,afterTicker,secHash,nasdaqHash,...identity}=fields;
 const ids=z.object({portfolioId:z.uuid(),snapshotId:z.uuid(),observationId:z.uuid()}).strict().safeParse(identity);
 const hasCursor=[afterTicker,secHash,nasdaqHash].some(v=>v!==undefined);
 const selection=publicResearchSelectionSchema.safeParse({mode:mode??"SAMPLE",...(hasCursor?{cursor:{afterTicker,secHash,nasdaqHash}}:{})});
 if(!ids.success||!selection.success)return reply(400,{error:"INVALID_INPUT"});
 let pool:Pool|undefined;
 try{
  const actor=await auth();
  if(!actor.userId||!actor.sessionId)return reply(401,{error:"UNAUTHENTICATED"});
  pool=makeImportPool(env);await assertPreviewImportCatalogReady(pool);
  const snapshot=await readOwnPortfolioImport(pool,actor,ids.data);
  const {receipt}=await observationReceipt(pool,{actor:actor.userId,snapshotId:ids.data.snapshotId,observationId:ids.data.observationId});
  if(!receipt)return reply(409,{error:"FRESH_OBSERVATION_REQUIRED"});
  const bound=bindObservationForResearch(snapshot,receipt,ids.data.observationId,env.VERCEL_GIT_COMMIT_SHA!,new Date().toISOString());
  if(!bound)return reply(409,{error:"FRESH_OBSERVATION_REQUIRED"});
  await pool.end();pool=undefined;
  const research=await readIntegratedPublicResearch(selection.data.mode==="SAMPLE"&&isPersonalMarketReady(env)?getDynamicMarketCore():undefined,undefined,selection.data);
  return reply(200,composeIntegratedResearchReview(bound,research));
 }catch(e){
  if(e instanceof PortfolioImportReadBlocked&&["NOT_AUTHORIZED","NOT_FOUND"].includes(e.code))return reply(404,{error:"NOT_FOUND"});
  return reply(503,{error:"RESEARCH_REVIEW_UNAVAILABLE"});
 }finally{await pool?.end().catch(()=>undefined);}
}
