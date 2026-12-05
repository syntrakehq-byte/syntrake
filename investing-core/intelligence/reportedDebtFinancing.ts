import {validateSecDebtFinancingFacts} from "../../market-data-core/secDebtFinancingFacts";
/** Descriptive historical burden only. Never infer the marginal borrowing
 * yield from old interest expense, cash interest, or a carrying amount. */
export function describeReportedDebtFinancing(raw:unknown,asOf:string,rights:readonly string[]){
 const e=validateSecDebtFinancingFacts(raw,asOf,rights);
 if(!e)return {status:"UNAVAILABLE" as const,authority:"NONE" as const,marginalDebtCostBps:null,marketValueCapitalWeights:null,reviewedTaxShieldBps:null};
 const sum=(p:typeof e.periods[number])=>{const a=p.facts.longTermDebtCurrent.value,b=p.facts.longTermDebtNoncurrent.value;return a===null||b===null?null:BigInt(a)+BigInt(b);};
 const ratio=(n:bigint,d:bigint)=>d>0n?((2n*n*10000n+d)/(2n*d)).toString():null;
 const periods=e.periods.map((p,i)=>{
  const carrying=sum(p),prior=e.periods[i+1]?sum(e.periods[i+1]):null;
  const expense=p.facts.interestExpense.value,other=p.facts.interestAndDebtExpense.value;
  const averageTwice=carrying===null||prior===null?null:carrying+prior;
  // Do not blend different interest measures, or call either an interest rate.
  return {periodEnd:p.periodEnd,reported:p.facts,reportedLongTermDebtSubtotal:carrying?.toString()??null,
   interestExpenseToAverageReportedLongTermDebtBps:averageTwice===null||expense===null?null:ratio(2n*BigInt(expense),averageTwice),
   interestAndDebtExpenseToAverageReportedLongTermDebtBps:averageTwice===null||other===null?null:ratio(2n*BigInt(other),averageTwice)};
 });
 return {status:"PARTIAL" as const,authority:"NONE" as const,scope:"HISTORICAL_REPORTED_FINANCING_BURDEN_ONLY" as const,cik:e.cik,sourceUri:e.sourceUri,revisionId:e.revisionId,periods,
 marginalDebtCostBps:null,marketValueCapitalWeights:null,reviewedTaxShieldBps:null,
 limitations:["NO_COMPLETE_DEBT_SCOPE","INTEREST_NUMERATOR_MAY_INCLUDE_OTHER_BORROWINGS","AVERAGE_ENDPOINT_CARRYING_SUBTOTAL_NOT_TIME_WEIGHTED_BALANCE","REPORTED_FAIR_VALUE_NOT_CURRENT_MARKET_DEBT","NO_YIELD_TO_MATURITY","NO_WACC_AUTHORITY"]};
}
