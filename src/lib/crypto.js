// Browser-side secrets, document encryption and signature verification (WebCrypto).
// Importer secrets R1/R2 live only in the importer's browser until reveal.
// Supplier document keys K live only in the supplier's browser until release.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toHex(bytes) {
  return '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex) {
  const clean = String(hex).replace(/^0x/, '');
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2) throw new Error('Invalid hex');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomBytes(n = 32) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function newSecret() {
  return toHex(randomBytes(32));
}

export async function sha256Hex(input) {
  const bytes = typeof input === 'string'
    ? (input.startsWith('0x') ? fromHex(input) : enc.encode(input))
    : input;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return toHex(new Uint8Array(digest));
}

function b64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveDocKey(Khex, context) {
  const baseKey = await crypto.subtle.importKey('raw', fromHex(Khex), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('vouch-trade-docs-v1'), info: enc.encode(`docs|${context}`) },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Encrypt a JSON document bundle for a milestone. context = `${orderId}:${msKey}`. */
export async function encryptBundle(bundle, context) {
  const Khex = newSecret();
  const key = await deriveDocKey(Khex, context);
  const iv = randomBytes(12);
  const pt = enc.encode(JSON.stringify(bundle));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt);
  return {
    Khex,
    hK: await sha256Hex(Khex),
    ciphertextB64: b64(new Uint8Array(ct)),
    ivB64: b64(iv),
  };
}

export async function decryptBundle(ciphertextB64, ivB64, Khex, context) {
  const key = await deriveDocKey(Khex, context);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, key, fromB64(ciphertextB64));
  return JSON.parse(dec.decode(pt));
}

async function importGatewayKey(spkiB64) {
  return crypto.subtle.importKey('spki', fromB64(spkiB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

export async function verifySignedPayload(publicKeySpkiB64, payload, signatureB64) {
  try {
    const pub = await importGatewayKey(publicKeySpkiB64);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pub,
      fromB64(signatureB64),
      enc.encode(payload)
    );
  } catch {
    return false;
  }
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** Verify an inspector/forwarder attestation signed by the gateway identity, including its data hash. */
export async function verifyAttestation(att) {
  if (!att) return false;
  const sigOk = await verifySignedPayload(att.publicKeySpkiB64, att.payload, att.signature);
  if (!sigOk) return false;
  const parts = String(att.payload).split('|');
  if (parts.length !== 7 || parts[0] !== 'vouch-trade:attestation:v1') return false;
  const fieldsOk = parts[1] === att.orderId && parts[2] === att.msKey && parts[3] === att.type && parts[4] === att.verdict && parts[5] === att.dataHash && parts[6] === att.at;
  if (!fieldsOk) return false;
  try {
    const dataHash = await sha256Hex(stableStringify(att.data ?? {}));
    return dataHash === att.dataHash;
  } catch { return false; }
}

/** Verify a sealed-document commitment: signature over payload, ciphertext hash matches, canonical fields. */
export async function verifySealCommitment(commitment, ciphertextB64, orderId, msKey) {
  const checks = { signature: false, ciphertextHash: false, payload: false };
  if (!commitment) return checks;
  checks.signature = await verifySignedPayload(commitment.publicKeySpkiB64, commitment.payload, commitment.signature);
  try {
    if (ciphertextB64) {
      const hash = await sha256Hex(fromB64(ciphertextB64));
      checks.ciphertextHash = hash === commitment.ciphertextHash;
    }
  } catch { checks.ciphertextHash = false; }
  try {
    const p = String(commitment.payload).split('|');
    checks.payload = p.length === 8 &&
      p[0] === 'vouch-trade:seal-commitment:v1' &&
      p[1] === orderId &&
      p[2] === msKey &&
      p[3] === commitment.ciphertextHash &&
      p[4] === commitment.hK &&
      p[5] === commitment.attestationsDigest &&
      p[6] === commitment.docsDigest &&
      p[7] === commitment.committedAt;
  } catch { checks.payload = false; }
  return checks;
}
