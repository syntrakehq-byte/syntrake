import { z } from "zod";

// Normalized annual statements supplied by the existing Market data boundary.
// All amounts are signed decimal strings in major reporting-currency units.
// Capex is explicitly a positive cash outflow. Null is not zero.
const signed = z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})(?:[.][0-9]{1,6})?$/);
const nonnegative = signed.refine(x => !x.startsWith("-"));
const annualFields = z.object({
  reportingCurrency: z.enum(["EUR", "USD", "GBP", "CHF", "JPY", "KWD"]),
  accountingBasis: z.enum(["IFRS","US_GAAP"]),
  periodStart: z.iso.date(), periodEnd: z.iso.date(),
  periodKind: z.literal("ANNUAL"), scope: z.literal("CONSOLIDATED"),
  revenue: signed.nullable(), operatingIncome: signed.nullable(),
  netIncome: signed.nullable(), operatingCashFlow: signed.nullable(),
  capexOutflow: nonnegative.nullable(), currentAssets: nonnegative.nullable(),
  currentLiabilities: nonnegative.nullable(), totalDebt: nonnegative.nullable(),
  cashAndEquivalents: nonnegative.nullable(),
}).strict();
function isAnnual(s:{periodStart:string;periodEnd:string}) {
  const days = (Date.parse(s.periodEnd) - Date.parse(s.periodStart))/86400000+1;
  return days >= 350 && days <= 380;
}
export const annualFactsSchema = annualFields.refine(isAnnual,"annual period required");
export const statementSchema = z.object({issuerId:z.uuid(),...annualFields.shape}).strict().refine(isAnnual,"annual period required");
export type AnnualFacts=z.infer<typeof annualFactsSchema>;
export type AnnualStatement = z.infer<typeof statementSchema>;

/** Separate versioned research facts: never mutate V1 statement serialization or revision IDs. */
export const annualSupplementSchema = z.object({
  periodEnd:z.iso.date(),grossProfit:signed.nullable(),totalAssets:nonnegative.nullable(),
  parentEquity:signed.nullable(),consolidatedNetIncome:signed.nullable(),
}).strict();
export type AnnualSupplement = z.infer<typeof annualSupplementSchema>;

/** Extended fact set kept separate from the original annual and supplement revisions. */
export const annualCapitalEfficiencySchema=z.object({
  periodEnd:z.iso.date(),reportedDepreciationAndAmortization:nonnegative.nullable(),
  weightedAverageDilutedShares:nonnegative.nullable(),totalLiabilities:nonnegative.nullable(),
}).strict();
export type AnnualCapitalEfficiency=z.infer<typeof annualCapitalEfficiencySchema>;

/** Historical inputs from the same currently observed original 10-K. These are
 * descriptive facts, not forecasts or point-in-time historical vintages. */
export const annualProjectionDriverSchema=z.object({
  periodStart:z.iso.date(),periodEnd:z.iso.date(),revenue:signed.nullable(),operatingIncome:signed.nullable(),
  pretaxIncome:signed.nullable(),incomeTaxExpense:signed.nullable(),reportedDepreciationAndAmortization:nonnegative.nullable(),
  noteDepreciation:nonnegative.nullable(),noteIntangibleAmortization:nonnegative.nullable(),
  capexOutflow:nonnegative.nullable(),operatingCashFlow:signed.nullable(),
  currentAssets:nonnegative.nullable(),currentLiabilities:nonnegative.nullable(),
}).strict().refine(isAnnual,"annual period required");
export type AnnualProjectionDriver=z.infer<typeof annualProjectionDriverSchema>;
