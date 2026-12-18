/**
 * Gateway signing identity (ECDSA P-256 / SHA-256) and canonical payloads for
 * Vouch Trade attestations and sealed-document commitments.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadOrCreateSigningKey(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (raw.privateKeyPem && raw.publicKeySpkiB64) {
      return {
        privateKey: crypto.createPrivateKey(raw.privateKeyPem),
        privateKeyPem: raw.privateKeyPem,
        publicKeySpkiB64: raw.publicKeySpkiB64,
        alg: 'ECDSA-P256-SHA256',
        createdAt: raw.createdAt,
      };
    }
  } catch { /* generate below */ }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeySpkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const doc = { alg: 'ECDSA-P256-SHA256', privateKeyPem, publicKeySpkiB64, createdAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(doc, null, 2), { mode: 0o600 });
  return {
    privateKey: crypto.createPrivateKey(privateKeyPem),
    privateKeyPem,
    publicKeySpkiB64,
    alg: 'ECDSA-P256-SHA256',
    createdAt: doc.createdAt,
  };
}

/** Attestation statement signed by the gateway identity on behalf of a named attestor role. */
export function attestationPayload({ orderId, msKey, type, verdict, dataHash, at }) {
  return `vouch-trade:attestation:v1|${orderId}|${msKey}|${type}|${verdict}|${dataHash}|${at}`;
}

/** Commitment binding a sealed encrypted document pack to the order, milestone, key hash and attestations. */
export function sealCommitmentPayload({ orderId, msKey, ciphertextHash, hK, attestationsDigest, docsDigest, committedAt }) {
  return `vouch-trade:seal-commitment:v1|${orderId}|${msKey}|${ciphertextHash}|${hK}|${attestationsDigest}|${docsDigest}|${committedAt}`;
}

export function signPayload(privateKey, payload) {
  return crypto.sign('sha256', Buffer.from(payload, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
}

export function verifyPayload(publicKeySpkiB64, payload, signatureB64) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKeySpkiB64, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

/** Deterministic JSON stringify with sorted object keys, used for attestation data hashes. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
