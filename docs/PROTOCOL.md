# Vouch Trade protocol

## Roles and secrets

| Party | Holds | Never sees before the protocol calls for it |
|---|---|---|
| Importer browser | `R₁`, `R₂` (32 random bytes each) | — |
| Gateway | `H₁ = SHA-256(R₁)`, `H₂ = SHA-256(R₂)`, ciphertext, `H_K`, attestations, commitments | `R` before reveal; `K` before release |
| Supplier browser + payee node | document plaintext, fresh keys `K₁`/`K₂`, `H_K` | `R` until the importer reveals it (preimage becomes public on settlement) |
| Inspector / forwarder | signed attestation statements | `R`, `K` |
| Fiber / CKB Pudge | channel balances, two hold invoices, settlement | — |

## 1. Order terms and acceptance

The sourcing agent creates a draft order with PO value (USD, demo notional 1 Fibt = $1,000), supplier, goods,
incoterm, deposit percentage (20–50%), bond (1–10 Fibt), inspection and shipping-document windows.

On acceptance, the **importer's browser** generates two independent secrets `R₁` and `R₂`, stores them locally,
and posts only:

```json
{ "paymentHash1": "0x…", "paymentHash2": "0x…" }
```

The gateway calls the payee node twice:

```json
{"method":"new_invoice","params":[{
  "amount":"0xbebc200","currency":"Fibt",
  "description":"Vouch Trade · PO PO-2026-001 · deposit · ord_…",
  "expiry":"0x127500","payment_hash":"0x…","hash_algorithm":"sha256"
}]}
```

FNN defaults to `CkbHash`; the explicit `hash_algorithm: "sha256"` is required so a raw SHA-256 preimage settles.
Both hold invoices remain `Open` until paid.

## 2. Deposit milestone

1. **Pay:** the importer pays the deposit hold (own wallet or the labelled testnet demo wallet, which calls
   `send_payment({ invoice })` from the operator-funded payer node).
2. **Received:** `get_invoice(H₁)` transitions `Open → Received`. The payer's `get_payment(H₁)` is `Inflight`;
   channel snapshots show payer `offered_tlc_balance` and payee `received_tlc_balance` each increased by the
   deposit while both `local_balance` values are unchanged. The supplier's portal therefore shows proof of funds
   read from a node, not a screenshot.
3. **Deadline:** `deadlineAt = heldAt + inspectionWindowSeconds`.

## 3. Attestations

Attestations are canonical statements signed by the gateway's ECDSA P-256 identity on behalf of a named role:

- **Inspector (deposit, idx 0):** verdict `PASS` → type `inspection_pass`; verdict `FAIL` → `inspection_fail`.
- **Forwarder (balance, idx 1):** B/L + telex release → type `bl_telex`, verdict `SIGNED`.

Canonical data hash: `dataHash = SHA-256(stableStringify(data))` with sorted object keys.
Payload: `vouch-trade:attestation:v1|orderId|msKey|type|verdict|dataHash|at`, signed with ECDSA P-256 SHA-256
(IEEE P1363). The browser verifies the signature, payload fields **and** recomputes the data hash from the
displayed data, so altered UI data fails verification.

An inspection `FAIL` immediately cancels the held deposit invoice and slashes the supplier bond
(`reason = inspection_failed`); the untouched balance invoice is cancelled too.

## 4. Sealing a document pack

Only the supplier browser holds document plaintext. On seal (`held`, before deadline):

1. Required attestation must exist: `inspection_pass` for deposit; `bl_telex` for balance.
2. Browser generates fresh `K` (32 bytes); derives
   `AES-256-GCM key = HKDF-SHA256(ikm=K, salt="vouch-trade-docs-v1", info="docs|" + orderId + ":" + msKey)`;
   encrypts the bundle JSON with a fresh 12-byte IV → ciphertext `C`.
3. Browser posts `{ ciphertextB64, ivB64, hK, docTypes }`; `K` stays in `localStorage` on the supplier device.
4. Gateway computes `ciphertextHash = SHA-256(C bytes)`, `attestationsDigest` over the sorted attestation
   payloads, `docsDigest` over `docTypes`, and signs:
   `vouch-trade:seal-commitment:v1|orderId|msKey|ciphertextHash|hK|attestationsDigest|docsDigest|committedAt`.
5. Bundle contents:
   - **Production pack:** inspection certificate (verdict, signer, checklist, notes, attestation id/signature),
     commercial invoice (number, amount, incoterm, seller, buyer), packing list (cartons, quantity, weight,
     description), plus the attestation records.
   - **Shipping pack:** house bill of lading (BL number, vessel/voyage, ports, containers), telex release terms,
     commercial invoice, plus the attestation records.

The gateway never sees document plaintext or `K` before release.

## 5. Reveal and settlement

The importer browser verifies every attestation on the milestone and the seal commitment (signature,
ciphertext hash, canonical payload) before enabling reveal.

1. Importer reveals `R`; gateway checks `SHA-256(hexToBytes(R)) === paymentHash`. A wrong preimage fails with
   `hash_mismatch` and the invoice stays `Received`.
2. Gateway calls `settle_invoice({ payment_hash, payment_preimage: R })`. FNN returns success; `get_invoice` →
   `Paid`; payer `get_payment` → `Success` with `payment_preimage = R`, fee recorded. Channel snapshot confirms
   payee `local_balance += fibt`, payer `local_balance -= fibt`, TLC balances back to baseline.
3. On balance settlement (idx 1), `authorizeGate()` checks `invoiceFinalStatus === 'Paid'` and payment status
   `Success` before setting `cargoGate.status = 'authorized'` and recording the settlement receipt.
4. Supplier releases `K` via `release-key`; gateway verifies `SHA-256(K) = H_K` and stores the released key.
   Importer browser then checks `SHA-256(K) = H_K`, decrypts `C`, recomputes ciphertext hash and signature,
   verifies `SHA-256(R) = H`, and confirms Fiber payment `Success`.

## 6. Ghost cancellation and bond slashing

The scheduler reconciles every second.

- When `now > deadlineAt` on a `held` milestone with no commitment (or on inspection FAIL):
  1. `cancel_invoice({ payment_hash })` on the payee node.
  2. Wait for `get_invoice` = `Cancelled`; poll payer `get_payment` until `Failed` (`failed_error:
     "InvoiceCancelled"`). No reverse payment is made; held TLC capacity returns to the payer.
  3. For deposit failure, cancel the untouched balance invoice as well.
  4. `slashBond()` sends a keysend from the payee node to the payer node:
     `send_payment({ target_pubkey: payerPubkey, amount: shannons(bondUnits), keysend: true })`, polls
     `get_payment` to `Success`, and records the payment hash, fee and balance snapshot.
- **Key withheld:** after settlement, if `K` is not released within `keyReleaseGraceSeconds`, the importer calls
  `claim-bond`; the same keysend slash runs with `reason = key_withheld`. Claim before grace returns `grace_active`.

## 7. Cargo gate

`cargoGate` has three states: `locked → authorized → released`.

- `authorized` is set automatically only by `authorizeGate()` after a verified balance settlement receipt.
- `released` is set by the forwarder desk (`POST /api/orders/:id/gate/release`), which is only accepted while
  `authorized`. The log records the signer, timestamp and settlement receipt hash.

## Invariants enforced by the gateway and browser

- `accept` only on `draft`; issues invoices only for distinct valid SHA-256 hashes.
- `pay-demo` for balance requires the deposit milestone settled.
- `attest` only while `held`, before seal, before deadline, with the correct role/verdict and one attestation
  per type; attestation data must be an object under 8 KB.
- `seal` only while `held`, before deadline, with the required attestation present, valid 12-byte IV,
  `0x`-prefixed 32-byte `hK`, ciphertext ≤ 64 KB; only once per milestone.
- `reveal` only when `sealed`; `SHA-256(R)` must equal the milestone payment hash; settlement response recorded.
- `release-key` only after `settled`; `SHA-256(K)` must equal committed `hK`.
- `gate/release` only when `authorized`.
- `cancel` refused once any pack is sealed or any milestone settled; otherwise cancels all open/held invoices
  without a bond slash.
- Idempotent retries: repeated reveal returns `alreadySettled`; repeated release returns `alreadyReleased`; bond
  slash guarded against concurrent execution and retried up to three times on failure.
- Every RPC call and balance snapshot is logged as evidence on the order.

## Trust model and limitations

- **Importer-held secrets** mean neither the supplier nor the gateway can settle unilaterally.
- **Forwarder / inspector attestations** are about document issuance, not guaranteed truth of goods quality.
  Collusion between attestor and supplier is a pilot risk mitigated by attestor selection, signed audit trail
  and reputation.
- **Withholding `R₂`** leaves the cargo gate locked and demurrage running, which is self-defeating at the
  decisive milestone; for the deposit milestone an importer withholding `R₁` after a valid PASS delays the
  supplier (reputation, optional deposit terms and dispute process are roadmap items).
- **Withholding `K`** is penalised by the bond claim after grace.
- **Bond backing** is an operator-backed testnet reserve on the supplier node (real keysend transfer), not yet
  a trustless CKB cell script.
- Testnet only: Fibt has no real-money value; demo notional 1 Fibt = $1,000.
