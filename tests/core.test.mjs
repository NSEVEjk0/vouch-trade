import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { unitsToShannonsHex, hexToShannons, hexToInt, invoiceStatus, sha256Hex, newSecretHex } from '../server/fiber.mjs';
import {
  loadOrCreateSigningKey, attestationPayload, sealCommitmentPayload, signPayload, verifyPayload, stableStringify,
} from '../server/signing.mjs';
import { encryptBundle, decryptBundle, verifySealCommitment, verifyAttestation, sha256Hex as browserSha256Hex } from '../src/lib/crypto.js';

test('amount and invoice status helpers', () => {
  assert.equal(unitsToShannonsHex(1), '0x5f5e100');
  assert.equal(unitsToShannonsHex(12), '0x47868c00');
  assert.equal(hexToShannons('0x47868c00'), 1200000000n);
  assert.equal(hexToInt('0xff'), 255);
  assert.equal(invoiceStatus({ status: 'Received' }), 'Received');
  assert.equal(invoiceStatus({ invoice: { status: 'Paid' } }), 'Paid');
  assert.equal(invoiceStatus(null), 'Unknown');
  assert.throws(() => unitsToShannonsHex(0));
});

test('stableStringify produces deterministic hashes for attestation data', () => {
  const a = { notes: 'ok', checklist: { b: true, a: false }, nested: [{ z: 1, y: 2 }] };
  const b = { checklist: { a: false, b: true }, nested: [{ y: 2, z: 1 }], notes: 'ok' };
  assert.equal(stableStringify(a), stableStringify(b));
  assert.equal(sha256Hex(stableStringify(a)), sha256Hex(stableStringify(b)));
  assert.notEqual(stableStringify(a), stableStringify({ ...a, notes: 'no' }));
});

test('ECDSA signatures verify and reject tampering', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-key-'));
  const key = loadOrCreateSigningKey(path.join(tmp, 'key.json'));
  const payload = sealCommitmentPayload({
    orderId: 'ord_abc123', msKey: 'deposit',
    ciphertextHash: '0x' + '1'.repeat(64), hK: '0x' + '2'.repeat(64),
    attestationsDigest: '0x' + '3'.repeat(64), docsDigest: '0x' + '4'.repeat(64),
    committedAt: '2026-12-18T00:00:00.000Z',
  });
  const sig = signPayload(key.privateKey, payload);
  assert.equal(verifyPayload(key.publicKeySpkiB64, payload, sig), true);
  assert.equal(verifyPayload(key.publicKeySpkiB64, payload + '|x', sig), false);
  assert.equal(verifyPayload(key.publicKeySpkiB64, payload, Buffer.alloc(64).toString('base64')), false);
  const reloaded = loadOrCreateSigningKey(path.join(tmp, 'key.json'));
  assert.equal(reloaded.publicKeySpkiB64, key.publicKeySpkiB64);
});

test('browser crypto: bundle encrypt/decrypt round trip, wrong key/context fails', async () => {
  const orderId = 'ord_roundtrip';
  const context = `${orderId}:deposit`;
  const bundle = {
    packType: 'production_pack',
    documents: { inspectionCertificate: { verdict: 'PASS', signer: 'Tariq Aziz', checklist: { 'Quantity matches PO': true } }, commercialInvoice: { invoiceNo: 'INV-1' } },
  };
  const { Khex, hK, ciphertextB64, ivB64 } = await encryptBundle(bundle, context);
  assert.match(Khex, /^0x[0-9a-f]{64}$/);
  assert.equal(await browserSha256Hex(Khex), hK);
  assert.equal(await decryptBundle(ciphertextB64, ivB64, Khex, context).then((b) => b.documents.commercialInvoice.invoiceNo), 'INV-1');
  await assert.rejects(() => decryptBundle(ciphertextB64, ivB64, newSecretHex(), context));
  await assert.rejects(() => decryptBundle(ciphertextB64, ivB64, Khex, `${orderId}:balance`));
});

test('server signing <-> browser WebCrypto: attestations and seal commitments verify', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-key-'));
  const key = loadOrCreateSigningKey(path.join(tmp, 'key.json'));
  const orderId = 'ord_xcheck';
  const msKey = 'deposit';
  const data = { checklist: { 'Quantity matches PO': true, 'Quality and specs match approved sample': true }, notes: 'AQL 2.5 passed', inspectedAt: '2026-12-18T00:00:00.000Z' };
  const dataHash = sha256Hex(stableStringify(data));
  const at = '2026-12-18T00:00:01.000Z';
  const payload = attestationPayload({ orderId, msKey, type: 'inspection_pass', verdict: 'PASS', dataHash, at });
  const att = {
    id: 'att_test', type: 'inspection_pass', role: 'inspector', signerName: 'Inspector', verdict: 'PASS', data, dataHash,
    payload, signature: signPayload(key.privateKey, payload), publicKeySpkiB64: key.publicKeySpkiB64, alg: 'ECDSA-P256-SHA256', at,
    orderId, msKey,
  };
  assert.equal(await verifyAttestation(att), true);
  assert.equal(await verifyAttestation({ ...att, data: { ...data, notes: 'tampered' } }), false);
  assert.equal(await verifyAttestation({ ...att, payload: payload.replace('PASS', 'FAIL') }), false);
  assert.equal(await verifyAttestation({ ...att, signature: Buffer.alloc(64).toString('base64') }), false);

  const { Khex, hK, ciphertextB64, ivB64 } = await encryptBundle({ type: 'production_pack', n: 1 }, `${orderId}:${msKey}`);
  const ciphertextHash = await browserSha256Hex(Buffer.from(ciphertextB64, 'base64'));
  const attestationsDigest = sha256Hex(payload);
  const docsDigest = sha256Hex(JSON.stringify(['Inspection certificate']));
  const committedAt = '2026-12-18T00:00:02.000Z';
  const sealPayload = sealCommitmentPayload({ orderId, msKey, ciphertextHash, hK, attestationsDigest, docsDigest, committedAt });
  const commitment = {
    alg: 'ECDSA-P256-SHA256', payload: sealPayload, signature: signPayload(key.privateKey, sealPayload),
    publicKeySpkiB64: key.publicKeySpkiB64, ciphertextHash, hK, attestationsDigest, docsDigest, committedAt,
  };
  const ok = await verifySealCommitment(commitment, ciphertextB64, orderId, msKey);
  assert.deepEqual(ok, { signature: true, ciphertextHash: true, payload: true });
  const tampered = Buffer.from(ciphertextB64, 'base64'); tampered[0] ^= 0xff;
  const bad = await verifySealCommitment(commitment, tampered.toString('base64'), orderId, msKey);
  assert.equal(bad.ciphertextHash, false);
  const badPayload = { ...commitment, payload: sealPayload.replace(orderId, 'ord_other') };
  assert.equal((await verifySealCommitment(badPayload, ciphertextB64, orderId, msKey)).signature, false);
  // wrong key released
  await assert.rejects(() => decryptBundle(ciphertextB64, ivB64, newSecretHex(), `${orderId}:${msKey}`));
});

test('preimage/hash relation matches FNN sha256 hold invoices', () => {
  const R = newSecretHex();
  const H = sha256Hex(Buffer.from(R.slice(2), 'hex'));
  assert.match(R, /^0x[0-9a-f]{64}$/);
  assert.equal(H, '0x' + crypto.createHash('sha256').update(Buffer.from(R.slice(2), 'hex')).digest('hex'));
});
