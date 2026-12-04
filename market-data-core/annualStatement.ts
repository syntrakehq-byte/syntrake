import { z } from "zod";

// Normalized annual statements supplied by the existing Market data boundary.
// All amounts are signed decimal strings in major reporting-currency units.
// Capex is explicitly a positive cash outflow. Null is not zero.
const signed = z.string().regex(/^-?(?:0|[1-9][0-9]{0,23})(?:[.][0-9]{1,6})?$/);
const nonnegative = signed.refine(x => !x.startsWith("-"));
export const statementSchema = z.object({
  issuerId: z.uuid(), reportingCurrency: z.enum(["EUR", "USD", "GBP", "CHF", "JPY", "KWD"]),
  accountingBasis: z.enum(["IFRS","US_GAAP"]),
  periodStart: z.iso.date(), periodEnd: z.iso.date(),
  periodKind: z.literal("ANNUAL"), scope: z.literal("CONSOLIDATED"),
  revenue: signed.nullable(), operatingIncome: signed.nullable(),
  netIncome: signed.nullable(), operatingCashFlow: signed.nullable(),
  capexOutflow: nonnegative.nullable(), currentAssets: nonnegative.nullable(),
  currentLiabilities: nonnegative.nullable(), totalDebt: nonnegative.nullable(),
  cashAndEquivalents: nonnegative.nullable(),
}).strict().refine(s => {
  const days = (Date.parse(s.periodEnd) - Date.parse(s.periodStart))/86400000+1;
  return days >= 350 && days <= 380;
}, "annual period required");
export type AnnualStatement = z.infer<typeof statementSchema>;
