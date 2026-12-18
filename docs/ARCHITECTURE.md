# Architecture

## Components

1. **Browser application** (Vite, vanilla JS, WebCrypto) — holds the importer secrets `R₁`/`R₂` and supplier
   document keys `K₁`/`K₂`; encrypts/decrypts packs; verifies attestations and seal commitments.
2. **Vouch Trade gateway** (Node 22, ESM, no runtime dependencies) — order and milestone state machine, FNN
   JSON-RPC calls, ECDSA signing identity, one-second scheduler, evidence log, proof API, static hosting.
3. **Fiber nodes** — two FNN v0.10.1 nodes on CKB Pudge testnet joined by a `ChannelReady` channel. Payee
   (supplier/issuer) issues hold invoices and pays bond keysends; payer (importer/demo wallet) pays holds.

```
Browser ── HTTPS/JSON ──▶ Gateway ── JSON-RPC ──▶ Payee FNN (hold invoices, settle, cancel, keysend bond)
   ▲                        │                        ▲
   └──── WebCrypto ─────────┘                        │ Fiber channel (Fibt, Pudge)
                                                     ▼
                                  Payer FNN (pays invoices, receives bond)
```

## Order model (`state.json`)

```
order {
  id, seq, agent, title, poNumber, incoterm, goods,
  importer { name, company, city, initials, kyb },
  supplier { id, name, city, initials, color },
  usdTotal, totalFibt, depositPct, notionalUsdPerFibt,
  bond { units, status: active|slashed, slashes[], attempts },
  cargoGate { status: locked|authorized|released, authorizedAt, releasedAt, releasedBy, receipt },
  milestones[2] {
    key: deposit|balance, index, label, description, usd, fibt,
    status: not_created|awaiting_payment|held|sealed|settled|cancelled|expired_unpaid,
    paymentHash, invoiceAddress, invoiceStatus, invoiceFinalStatus,
    windowSeconds, deadlineAt, heldAt, sealedAt, settledAt, cancelledAt, cancelReason,
    attestations[{ id, type, role, signerName, verdict, data, dataHash, payload, signature, publicKeySpkiB64, alg, at }],
    commitment { alg, payload, signature, publicKeySpkiB64, ciphertextHash, hK, attestationsDigest, docsDigest, docTypes, committedAt },
    ciphertext { ciphertextB64, ivB64, bytes }, docTypes,
    releaseKey, keyReleasedAt, revealedPreimage,
    payment { demoWallet, paymentHash, status, startedAt, label, preimage, failedError },
    paymentFinalChecked
  },
  phase, outcome, failReason, failedAt,
  keyReleaseGraceSeconds, releasePolicy,
  evidence { rpc[], balances[] }, errors[]
}
```

`phase` is derived: `draft → awaiting_deposit → deposit_held → deposit_sealed → deposit_settled →
awaiting_balance → balance_held → balance_sealed → cargo_release → completed`, or `failed` / `cancelled`.

## Gateway behaviour (`server/gateway.mjs`)

### Milestones and reconciliation

- One-second scheduler `reconcileAll()` with an in-memory re-entrancy guard; `GET /api/orders/:id` also
  reconciles inline. Per-milestone locks prevent double transitions.
- `awaiting_payment`: `get_invoice` → `Received` sets `held`, `heldAt`, `deadlineAt`, snapshot; `Open` past pay
  expiry cancels → `expired_unpaid`; `Cancelled`/`Expired` → `expired_unpaid`.
- `held`: past `deadlineAt` with no commitment → `ghostCancelMilestone(reason)`. If invoice is unexpectedly
  `Paid` without a gateway settle, an anomaly is logged.
- `sealed`: refresh invoice status.
- `settled`: confirm `Paid` / `Success` once, store preimage/fee; on balance milestone call `authorizeGate()`.
- Failed orders retry `slashBond()` up to three attempts (`bond.attempts`).

### Cancellation and bond slash

`ghostCancelMilestone(order, m, reason)`:

1. `cancel_invoice(H)` on payee; wait for `Cancelled`.
2. Poll payer `get_payment` to `Failed` (`InvoiceCancelled`); snapshot balances.
3. If deposit failed, cancel the untouched balance invoice too.
4. Mark order `outcome = 'failed'`, persist, then `slashBond(order, reason, milestoneKey)`.
5. `slashBond` guards `bond.status`, `_slashing`; keysend from payee to payer for `bond.units`; polls
   `get_payment` to `Success`; records `{ reason, milestoneKey, amountUnits, paymentHash, status, feeShannons,
   fromPubkey, toPubkey, at }` and a balance snapshot.

Used for `ghost_deadline` and `inspection_failed`; `claim-bond` uses the same path with `key_withheld`.

### Attestations

`POST /milestones/:idx/attest` validates role, verdict, milestone state (`held`, no commitment, within deadline),
one attestation per type, data size ≤ 8 KB. Computes `dataHash = SHA-256(stableStringify(data))`, canonical
payload, ECDSA signature. An inspector `FAIL` triggers cancellation + slash in the same request.

### Sealing

`POST /milestones/:idx/seal` requires required attestation, `held`, before deadline, valid base64 ciphertext
(≤ 64 KB), 12-byte IV, 32-byte `hK`. Computes ciphertext hash, attestations digest (sorted payloads), docs digest,
signs the seal commitment, stores robot metadata and transitions to `sealed`.

### Settlement and cargo gate

`POST /milestones/:idx/reveal`: checks `sealed`, verifies `SHA-256(R) = paymentHash`, calls `settle_invoice`,
waits for invoice `Paid` + payment `Success` (6 s), stores preimage/status, snapshot, and on balance milestone
calls `authorizeGate()`. `authorizeGate()` refuses unless invoice `Paid` and payment `Success`; it writes the
receipt `{ paymentHash, preimage, invoiceStatus, paymentStatus, settledAt, verifiedAt, settlementReceipt }` and
sets `cargoGate.status = 'authorized'`. `POST /gate/release` requires `authorized`, records signer/time and sets
`released`; `updatePhase` then marks the order `completed`.

### Persistence, evidence, HTTP

- Atomic JSON writes (`tmp` + rename, mode `0600`) to `VOUCH_DATA_PATH`.
- ECDSA key generated on first boot at `VOUCH_SIGNING_KEY` (mode `0600`).
- Evidence: `evidence.rpc` (timestamp, node, milestone, method, params, result summary; capped at 140) and
  `evidence.balances` (channel snapshots at created, accepted, held, settled, cancelled, bond slashed; capped 30).
- HTTP: `node:http`, CORS `*`, JSON body limit 300 KiB, rate limit 400 req/min/IP, static serving of `dist/` with
  SPA fallback. Peer reconnect at boot and every 60 s via `connect_peer`.

## Cryptography

| Item | Specification |
|---|---|
| Importer secrets | `R₁`, `R₂`: 32 random bytes via WebCrypto `getRandomValues`, hex `0x…`, stored in importer localStorage |
| Payment hashes | `Hᵢ = SHA-256(hexToBytes(Rᵢ))`; sent only at acceptance |
| Attestation data hash | `SHA-256(stableStringify(data))` — object keys sorted recursively |
| Attestation payload | `vouch-trade:attestation:v1|orderId|msKey|type|verdict|dataHash|at` |
| Supplier document key | fresh 32-byte `K` per sealed pack; kept in supplier localStorage |
| Document encryption | AES-256-GCM; key = HKDF-SHA256(ikm=K, salt=`"vouch-trade-docs-v1"`, info=`"docs|"+orderId+":"+msKey`); 12-byte IV |
| Seal payload | `vouch-trade:seal-commitment:v1|orderId|msKey|ciphertextHash|hK|attestationsDigest|docsDigest|committedAt` |
| Attestations digest | `SHA-256` over sorted attestation payloads joined by newline |
| Signatures | ECDSA P-256 / SHA-256, IEEE P1363 64-byte signature (base64); public key SPKI DER (base64) published |
| Browser verification | WebCrypto verifies attestation signature + payload fields + recomputed data hash; verifies seal signature, ciphertext hash and canonical payload; after release checks `SHA-256(K)=H_K`, decrypts, checks `SHA-256(R)=H` and Fiber payment status |

## Frontend

- Vanilla JS views with hash routing: `/`, `/#/agent`, `/#/order/:id` plus `/#/order/:id/{supplier,inspector,forwarder}`,
  `/#/proof`, `/#/how`.
- Order view polls every 1.5 s and re-renders only when the state fingerprint changes (preserving typed inputs);
  countdowns tick every 500 ms.
- Verification/decryption run asynchronously after render and update dedicated badge rows; reveal is blocked if
  verification fails.
- Styling single design system `src/style.css`; fonts bundled via `@fontsource`.

## Failure handling

| Failure | Behavior |
|---|---|
| FNN unreachable at accept | `502 fiber_new_invoice_failed`; order stays `draft` |
| Demo payment fails / invoice not Received | `502` with status; milestone remains payable |
| Attest/seal after deadline | `409 deadline_passed` |
| Seal without required attestation | `409 attestation_required` |
| Reveal before seal | `409 not_sealed` |
| Wrong preimage | `400 hash_mismatch`; invoice stays Received |
| Cancel after seal/settle | `409 cannot_cancel` |
| Bond keysend fails | retried up to 3 attempts; failures stored in `bond.slashes` and `errors` |
| Gateway restart | state reloads; scheduler reconciles via persisted payment hashes; peers reconnected |
| Peer disconnected | `send_payment` fails with `max outbound liquidity 0`; `connect_peer` loop restores the link |

## Scaling notes

For production: redundant gateways behind a shared database with scheduler ownership, multiple payee nodes with
liquidity sized per concurrent hold exposure, monitoring on held TLC balances and deadlines, forwarder TMS
webhooks for the cargo gate, attestor onboarding/KYB, and a trustless CKB bond cell plus insurance capacity.
