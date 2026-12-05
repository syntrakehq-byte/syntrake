/** Conservative common-stock display-name corroboration. Call only AFTER
 * independent identity evidence and a unique exact ticker/MIC/currency/type
 * match. Never authorizes a provider alias, issuer merge, share class, or order.
 * No fuzzy matching, initials, truncation, brand dictionaries or issuer exceptions.
 */
const legal={CORPORATION:"CORP",CORP:"CORP",INCORPORATED:"INC",INC:"INC",LIMITED:"LTD",LTD:"LTD",PLC:"PLC"} as const;
type Legal=typeof legal[keyof typeof legal];
function parse(raw:unknown){
 if(typeof raw!=="string"||raw.length<1||raw.length>256||!/^[A-Za-z0-9 .,&'()-]+$/.test(raw))return null;
 let s=raw.trim().toUpperCase().replace(/ +/g," "),securityLabel=false;
 // A plain common-stock label is not an issuer name. Never strip Class A/B,
 // ADR, preferred, warrant, trust, fund, or any other security qualifier.
 const labelled=/^(.*?)\s*(?:-\s*COMMON STOCK|\(COMMON STOCK\))$/.exec(s);
 if(labelled){s=labelled[1].trim();securityLabel=true;}
 else if(/(?:CORPORATION|CORP\.?|INCORPORATED|INC\.?|LIMITED|LTD\.?|PLC)\s+COMMON STOCK$/.test(s)){
  s=s.replace(/\s+COMMON STOCK$/,"");securityLabel=true;
 }
 const match=/^(.*?)(?:,?\s+)(CORPORATION|CORP|INCORPORATED|INC|LIMITED|LTD|PLC)\.?$/.exec(s);
 const base=match?match[1].trim():s;
 const form:Legal|null=match?legal[match[2] as keyof typeof legal]:null;
 if(!/[A-Z]/.test(base)||base.length<2)return null;
 return {base,form,securityLabel,normalized:s};
}
export function compareCorroboratedCommonStockNames(reference:unknown,provider:unknown){
 const a=parse(reference),b=parse(provider);
 if(!a||!b||a.base!==b.base||(a.form&&b.form&&a.form!==b.form))return {status:"CONTRADICTION" as const,method:null,authority:"NONE" as const};
 if(a.form!==b.form){
  // Omission of a legal suffix is a display-name variation only, never
  // sufficient on its own. Very short roots remain ambiguous.
  if(a.base.length<4||!/[A-Z]{2}/.test(a.base))return {status:"CONTRADICTION" as const,method:null,authority:"NONE" as const};
  return {status:"SUPPORTING_MATCH" as const,method:"LEGAL_SUFFIX_OMITTED" as const,authority:"NONE" as const};
 }
 return {status:"SUPPORTING_MATCH" as const,method:a.securityLabel||b.securityLabel?"COMMON_STOCK_LABEL_REMOVED" as const:a.normalized===b.normalized?"EXACT_NORMALIZED_NAME" as const:"LEGAL_SUFFIX_ABBREVIATION" as const,authority:"NONE" as const};
}
