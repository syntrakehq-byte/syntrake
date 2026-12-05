import {z} from "zod";
import {createHash} from "node:crypto";
export const OPERATING_FACT_TAGS={
 pretaxIncome:"IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
 incomeTaxExpense:"IncomeTaxExpenseBenefit",
 depreciationDepletionAmortization:"DepreciationDepletionAndAmortization",
 accountsReceivable:"AccountsReceivableNetCurrent",inventory:"InventoryNet",accountsPayable:"AccountsPayableCurrent"
} as const;
const value=z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})$/);
const fact=z.discriminatedUnion("status",[
 z.object({status:z.literal("AVAILABLE"),value}).strict(),
 z.object({status:z.enum(["MISSING","CONFLICT"]),value:z.null()}).strict()
]);
export const operatingFactsSchema=z.object({
 periodStart:z.iso.date(),periodEnd:z.iso.date(),
 annualRevisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/),
 pretaxIncome:fact,incomeTaxExpense:fact,depreciationDepletionAmortization:fact,
 // Optional for compatibility with the earlier revision format.
 workingCapital:z.object({accountsReceivable:fact,inventory:fact,accountsPayable:fact}).strict().optional()
}).strict();
export type OperatingFacts=z.infer<typeof operatingFactsSchema>;
export const operatingHistoryRowSchema=z.object({facts:operatingFactsSchema,revisionId:z.string().regex(/^sha256:[a-f0-9]{64}$/)}).strict();
export function operatingFactsRevision(cik:string,accession:string,facts:OperatingFacts){
 return "sha256:"+createHash("sha256").update(JSON.stringify([cik,accession,facts.workingCapital?"SEC_OPERATING_FACTS_V2":"SEC_OPERATING_FACTS_V1",facts])).digest("hex");
}
