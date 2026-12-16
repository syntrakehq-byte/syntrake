import {execFile} from "node:child_process";
import {promisify} from "node:util";

const exec=promisify(execFile);
/** Worker adapter only. Pass the original XML reader a vetted issuer ID,
 * never a URL, shell expression, or document from a browser. */
export async function readOriginalAnnual(cik:string):Promise<unknown>{
  if(!/^[0-9]{10}$/.test(cik)||cik==="0000000000")throw Error("SEC_CIK_INVALID");
  const result=await exec("python3",["scripts/sec_original_annual_evidence.py",cik],
    {timeout:45_000,maxBuffer:2_000_000});
  const prefix="SEC_ORIGINAL_ANNUAL_EVIDENCE ";
  const lines=result.stdout.trim().split("\n");
  if(lines.length!==1||!lines[0].startsWith(prefix))throw Error("SEC_ORIGINAL_RESPONSE_INVALID");
  return JSON.parse(lines[0].slice(prefix.length));
}
