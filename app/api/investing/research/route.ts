import {auth} from "@clerk/nextjs/server";
import {requestSchema,researchRequest} from "@/investing-core/server/issuerDashboard";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const reply=(status:number,body:unknown)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Vary":"Cookie, Authorization"}});
const cooldown=new Map<string,number>();
export async function POST(request:Request){
 if(request.headers.get("origin")!==new URL(request.url).origin)return reply(403,{error:"ORIGIN"});
 const {userId,sessionId}=await auth();
 if(!userId||!sessionId)return reply(401,{error:"AUTH"});
 if(request.headers.get("content-type")?.split(";")[0]!=="application/json"||Number(request.headers.get("content-length"))>1024)return reply(400,{error:"INPUT"});
 const input=requestSchema.safeParse(await request.json().catch(()=>null));
 if(!input.success)return reply(400,{error:"INPUT"});
 const now=Date.now();
 for(const [id,expires] of cooldown)if(expires<=now)cooldown.delete(id);
 if(cooldown.has(userId)||cooldown.size>=1000)return reply(429,{error:"WAIT"});
 cooldown.set(userId,now+("search" in input.data?600:3000));
 try{return reply(200,await researchRequest(input.data));}
 catch(e){return e instanceof Error&&e.message==="IDENTITY_CHANGED"?reply(409,{error:"IDENTITY_CHANGED"}):reply(503,{error:"UNAVAILABLE"});}
}
