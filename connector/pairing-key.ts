// One string to paste into the connector: the site's address and the pairing code together.
//   TCK1-<base64url of "https://site|tcc_code">
// The code is the secret; the address only says where to connect. A key is shown once, in the site's Settings.

const PREFIX = 'TCK1-';
const CODE = /^tcc_[\w-]{43}$/;

export function makeKey(site: string, code: string) {
  return PREFIX + Buffer.from(`${site.replace(/\/+$/, '')}|${code}`, 'utf8').toString('base64url');
}

/** The address and code in a key, or null when it is not a whole, valid key. */
export function readKey(key: string): { site: string; code: string } | null {
  const k = key.trim().replace(/\s+/g, '');
  if (!k.startsWith(PREFIX)) return null;
  const text = Buffer.from(k.slice(PREFIX.length), 'base64url').toString('utf8');
  const [site, code, more] = text.split('|');
  if (more !== undefined || !CODE.test(code ?? '') || !siteOk(site)) return null;
  return { site, code };
}

/** HTTPS, or plain HTTP only to this same computer (for trying it out). */
export function siteOk(site: string) {
  try {
    const u = new URL(site);
    if (u.pathname !== '/' || u.search || u.hash || u.username) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch { return false; }
}
