// Payee words that do not say who: kept apart so that what was learned (knowledge/) can leave them out too, without the rest of suggest.ts.

/** Words in many businesses' names. Alone they do not say who: "TRADERS" is Sharma Traders and Verma Traders alike. */
const BUSINESS = new Set(['traders', 'trader', 'trading', 'enterprises', 'enterprise', 'ent', 'stores', 'store', 'agencies', 'agency', 'services', 'service', 'industries', 'industry',
  'sons', 'son', 'brothers', 'bros', 'associates', 'corporation', 'corp', 'company', 'co', 'and', '&', 'ltd', 'limited', 'pvt', 'private', 'llp', 'inc', 'international', 'india',
  'solutions', 'suppliers', 'supplier', 'supply', 'distributors', 'distributor', 'marketing', 'exports', 'imports', 'impex', 'overseas', 'group', 'mart', 'shop', 'centre', 'center',
  'works', 'motors', 'electricals', 'electronics', 'hardware', 'medical', 'medicals', 'pharma', 'foods', 'textiles', 'garments', 'jewellers', 'hotel', 'restaurant', 'm', 's', 'ms']);
export const isBusinessWord = (w: string) => BUSINESS.has(w.toLowerCase().replace(/\.$/, ''));
/** Words that would catch every business of a kind: only words like TRADERS, ENTERPRISES or & SONS. Such words are never learned from or made a rule. */
export function tooBroad(text: string): boolean {
  const words = text.toUpperCase().split(/[^A-Z0-9&]+/).filter(Boolean);
  return !words.length || words.every(isBusinessWord);
}
