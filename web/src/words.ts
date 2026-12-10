const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES: [number, string][] = [[1e7, 'crore'], [1e5, 'lakh'], [1e3, 'thousand'], [100, 'hundred']];

function say(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  const [size, name] = SCALES.find(([s]) => n >= s)!;
  const rest = n % size;
  return `${say(Math.floor(n / size))} ${name}${rest ? ` ${say(rest)}` : ''}`;
}

/** As on a cheque, in lakh and crore, so a missing or extra zero is easy to notice. */
export function inWords(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise <= 0) return '';
  const [rupees, rest] = [Math.floor(paise / 100), paise % 100];
  const parts = [rupees && `${say(rupees)} ${rupees === 1 ? 'rupee' : 'rupees'}`, rest && `${say(rest)} paise`].filter(Boolean);
  const text = `${parts.join(' and ')} only`;
  return text[0].toUpperCase() + text.slice(1);
}

/** Adds Indian commas to a typed amount. Anything that is not a plain amount is left as typed. */
export function grouped(typed: string): string {
  const m = /^(\d+)(\.\d{0,2})?$/.exec(typed.trim().replace(/,/g, ''));
  return m ? m[1].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d\d)*\d{3}$)/g, ',') + (m[2] ?? '') : typed;
}
