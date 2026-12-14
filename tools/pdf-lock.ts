// Locks a made-up PDF with a password, for the test samples (tools/bank-samples.ts). pdf-lib cannot do it and no PDF tool is needed:
// this follows the PDF standard's own password scheme ("Standard security handler", ISO 32000), in the two forms banks use:
//   'aes-256'  revision 6, AES-256: what current PDF software writes.
//   'rc4-128'  revision 3, RC4 with a 128-bit key: older, still common in statements.
// An empty user password with an owner password gives a PDF that opens without asking, but limits printing or copying.
// Every salt, key and IV comes from a fixed seed, so writing the samples again gives the same bytes. Never use this for real security.
import { createCipheriv, createHash } from 'node:crypto';
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, type PDFObject } from 'pdf-lib';

export type Lock = { scheme: 'aes-256' | 'rc4-128'; user: string; owner: string; seed: string };

/** Printing allowed, copying and changing not: a typical statement. Bits 1 and 2 are 0, 7 and 8 and 13 to 32 are 1 (ISO 32000, Table 22). */
const PERMISSIONS = -3904 | 4;

export async function lockPdf(bytes: Uint8Array, lock: Lock): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const random = seeded(lock.seed);
  const id = random('id', 16);
  const { encrypt, object } = lock.scheme === 'aes-256' ? aes256(lock, random, ctx) : rc4128(lock, id);

  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      const type = obj.dict.get(PDFName.of('Type'));
      if (type === PDFName.of('ObjStm') || type === PDFName.of('XRef')) { ctx.delete(ref); continue; } // written out again as plain objects
      const dict = strings(obj.dict, (s) => object(ref, s)) as PDFDict;
      ctx.assign(ref, PDFRawStream.of(dict, object(ref, obj.contents)));
    } else {
      ctx.assign(ref, strings(obj, (s) => object(ref, s)));
    }
  }
  const dict = ctx.obj({}) as PDFDict;
  for (const [k, v] of Object.entries(encrypt)) dict.set(PDFName.of(k), v);
  ctx.trailerInfo.Encrypt = ctx.register(dict);
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex(id)), PDFHexString.of(hex(id))]);
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}

/** Every string inside an object, replaced by its encrypted bytes. */
function strings(obj: PDFObject, enc: (b: Uint8Array) => Uint8Array): PDFObject {
  if (obj instanceof PDFString || obj instanceof PDFHexString) return PDFHexString.of(hex(enc(obj.asBytes())));
  if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) obj.set(i, strings(obj.get(i), enc)); return obj; }
  if (obj instanceof PDFDict) { for (const [k, v] of obj.entries()) obj.set(k, strings(v, enc)); return obj; }
  return obj;
}

// Revision 6 (ISO 32000-2, 7.6.4.3.4 and Algorithms 2.B, 8, 9, 10).
function aes256(lock: Lock, random: (label: string, n: number) => Uint8Array, ctx: PDFContext) {
  const key = random('file key', 32);
  const pw = (p: string) => Buffer.from(p.normalize('NFKC'), 'utf8').subarray(0, 127);
  const [uv, uk, ov, ok] = ['user check', 'user key', 'owner check', 'owner key'].map((l) => random(l, 8));
  const U = cat(hash2B(pw(lock.user), uv, new Uint8Array(0)), uv, uk);
  const UE = aesNoPad(hash2B(pw(lock.user), uk, new Uint8Array(0)), key);
  const O = cat(hash2B(pw(lock.owner), ov, U), ov, ok);
  const OE = aesNoPad(hash2B(pw(lock.owner), ok, U), key);
  const perms = new Uint8Array(16);
  new DataView(perms.buffer).setInt32(0, PERMISSIONS, true);
  perms.set([0xff, 0xff, 0xff, 0xff, 0x54 /* T: metadata encrypted */, 0x61, 0x64, 0x62], 4);
  perms.set(random('perms', 4), 12);
  const Perms = createCipheriv('aes-256-ecb', key, null).setAutoPadding(false).update(perms);
  return {
    encrypt: {
      Filter: PDFName.of('Standard'), V: PDFNumber.of(5), R: PDFNumber.of(6), Length: PDFNumber.of(256), P: PDFNumber.of(PERMISSIONS),
      O: PDFHexString.of(hex(O)), U: PDFHexString.of(hex(U)), OE: PDFHexString.of(hex(OE)), UE: PDFHexString.of(hex(UE)), Perms: PDFHexString.of(hex(Perms)),
      StmF: PDFName.of('StdCF'), StrF: PDFName.of('StdCF'), CF: ctx.obj({ StdCF: { Type: 'CryptFilter', AuthEvent: 'DocOpen', CFM: 'AESV3', Length: 32 } }),
    } as Record<string, PDFObject>,
    // Every string and stream: a fresh IV, then AES-256-CBC with padding, under the file key itself.
    object: (ref: PDFRef, data: Uint8Array) => {
      const iv = random(`iv ${ref.objectNumber} ${hex(createHash('sha256').update(data).digest()).slice(0, 16)}`, 16);
      const c = createCipheriv('aes-256-cbc', key, iv);
      return cat(iv, c.update(data), c.final());
    },
  };
}

/** Algorithm 2.B: the revision 6 hash of a password. */
function hash2B(password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Uint8Array {
  let k: Uint8Array = createHash('sha256').update(cat(password, salt, udata)).digest();
  for (let round = 0; ; round++) {
    const k1 = cat(...Array(64).fill(cat(password, k, udata)));
    const e = createCipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32)).setAutoPadding(false).update(k1);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    k = createHash(['sha256', 'sha384', 'sha512'][sum % 3]).update(e).digest();
    if (round >= 63 && e[e.length - 1] <= round - 31) break;
  }
  return k.subarray(0, 32);
}
const aesNoPad = (key: Uint8Array, data: Uint8Array) => createCipheriv('aes-256-cbc', key, new Uint8Array(16)).setAutoPadding(false).update(data);

// Revision 3 (ISO 32000-1, Algorithms 2, 3, 5): RC4 with a 128-bit key, keys from MD5.
const PAD = Uint8Array.from([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]);
function rc4128(lock: Lock, id: Uint8Array) {
  const padded = (p: string) => cat(Buffer.from(p, 'latin1').subarray(0, 32), PAD).subarray(0, 32);
  const md5 = (b: Uint8Array) => new Uint8Array(createHash('md5').update(b).digest());
  // Algorithm 3: the owner value.
  let ok = md5(padded(lock.owner || lock.user));
  for (let i = 0; i < 50; i++) ok = md5(ok);
  let O = rc4(ok, padded(lock.user));
  for (let i = 1; i <= 19; i++) O = rc4(ok.map((b) => b ^ i), O);
  // Algorithm 2: the file key.
  const p = new Uint8Array(4);
  new DataView(p.buffer).setInt32(0, PERMISSIONS, true);
  let key = md5(cat(padded(lock.user), O, p, id));
  for (let i = 0; i < 50; i++) key = md5(key);
  // Algorithm 5: the user value.
  let U = rc4(key, md5(cat(PAD, id)));
  for (let i = 1; i <= 19; i++) U = rc4(key.map((b) => b ^ i), U);
  U = cat(U, new Uint8Array(16));
  return {
    encrypt: {
      Filter: PDFName.of('Standard'), V: PDFNumber.of(2), R: PDFNumber.of(3), Length: PDFNumber.of(128), P: PDFNumber.of(PERMISSIONS),
      O: PDFHexString.of(hex(O)), U: PDFHexString.of(hex(U)),
    } as Record<string, PDFObject>,
    // Algorithm 1: each object's own key from the file key and its number.
    object: (ref: PDFRef, data: Uint8Array) => {
      const n = ref.objectNumber, g = ref.generationNumber;
      return rc4(md5(cat(key, Uint8Array.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, g & 0xff, (g >> 8) & 0xff]))).subarray(0, 16), data);
    },
  };
}

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

function seeded(seed: string) {
  return (label: string, n: number) => {
    const out = new Uint8Array(n);
    for (let at = 0, i = 0; at < n; i++) {
      const block = createHash('sha256').update(`${seed}\n${label}\n${i}`).digest();
      out.set(block.subarray(0, n - at), at); at += block.length;
    }
    return out;
  };
}
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
