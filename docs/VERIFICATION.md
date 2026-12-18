# Verification record — CKB Pudge testnet

Captured from the running gateway and the two live FNN v0.10.1 nodes on CKB Pudge testnet (Fibt). Machine-readable
evidence with raw RPC calls and channel balance snapshots: [`evidence/live-proof-evidence.json`](evidence/live-proof-evidence.json).
The same data is served live at `GET /api/proof` and rendered at `/#/proof`.

## Network and channel

| Field | Value |
|---|---|
| Network | CKB Pudge testnet |
| Currency | Fibt · demo notional 1 Fibt = $1,000 (no real-money value) |
| FNN version | 0.10.1 |
| Hold hash algorithm | sha256 (explicit; FNN default is CkbHash) |
| Channel | `0x430f748e477bc5ce3f00d634ada15201007d37ebfdfd8ef942253543e6eef12f` |
| Funding outpoint | `0xb04f39a843bbc7eb8f9917ce9f0cb669d459cea1ac7e6314c83bc0f4468b28c800000000` |
| Supplier node (payee) | `03ffecf86b900d6e2f04a43321d3d993463e0c18bc8d7f5be6ade7d079a4a98d53` |
| Importer node (payer / demo) | `0371a8e875ccb1e37fe3f0d038e4bb2480aa199ad5ba03246fca4a0181b9634392` |

## Recorded flows

### Completed $40,000 PO — `ord_7f405fe51f26` (also recorded in the demo film)

| Milestone | Result | Payment hash H | Preimage R | Commitment ciphertext hash |
|---|---|---|---|---|
| Deposit (12 Fibt / $12,000) | settled · Paid / Success · production pack decrypted | `0xcefdc43a7d30cca37a265381f9f583da827fdd1f9119e538dfe6c1984da93b28` | `0x22ef917d7aadc6692b55c69993519382f8e739abbfb6bfe851f56b6497f01a81` | `0xfb50321150cb7cca46cab18e047b50a5dfdbaf3ccfc602fac275300c58f20263` |
| Balance (28 Fibt / $28,000) | settled · Paid / Success · shipping pack decrypted · cargo gate released | `0xc0acab5ffac2d0011059ba65e0081327c94ab88842c6952ce716cbbd94aa1700` | `0x1c84f92a276b03dd30da767bbf868c5fa3318488c934a097db76d1352f502d95` | `0x5fb01377e765a342ece626363f0be4a3e236819d17ff12c9a46289dbc20fb154` |

A second completed order `ord_5639103fd8de` (`PO-2026-001`) confirms repeatability (deposit `0x9688a1df…a70c30d5`,
balance `0x2a964d65…888de122`).

### Ghost expiry + bond keysend — `ord_c37bdf689376` (`PO-2026-GHOST`, inspection window 30s)

- Deposit hold `H = 0xde4e912ad998192f8af0ddcfd9370fbe00e282e1a5ae00a0d1d5dddc04f4b205`: `Received` → deadline
  passed with no sealed pack → `cancel_invoice` → invoice `Cancelled`, payment `Failed / InvoiceCancelled`.
- Balance invoice `0x4eb3f9c756ef58789b89a04744eff4a51bf296fe932090228186996ea5df3d6b` cancelled in cleanup.
- Bond slash: **1 Fibt keysend `Success`** `0x4441f9bfc8be91206fcbf529d3ca9c70b40d2715a4625acab821cef6be54139c`;
  channel snapshot shows supplier local −1 Fibt, importer/demo local +1 Fibt.
- Second ghost order `ord_9ec23bf26cee` repeats the flow (`0xe0ffa122…4d529a5`).

### Inspection FAIL + bond slash — `ord_9a70f0bd18f9` (`PO-2026-FAIL`)

- Inspector signed `inspection_fail` attestation; deposit hold `0x0d1c9169…801c959e` cancelled (`Cancelled` /
  `Failed / InvoiceCancelled`); balance invoice cancelled; bond **1 Fibt** slashed via keysend
  `0x146cd357e349b1c0151c94de14534abe2ef0608c970b5454737e31223dc62227`.

### Withheld key claim + bond slash — `ord_2a5a7b1507e2` (`PO-2026-CLAIM`)

- Deposit hold `0xc71df85f…c3b08076` settled with preimage `0x74105c1d…e02af71`; document key withheld past the
  5-second test grace; claim rejected during grace (`grace_active`), then bond **1 Fibt** slashed via keysend
  `0xfbe465f115bb3f2815f286579182cb8c27e926a9b8604124f0a69222f0179666` (`reason = key_withheld`).

### Importer cancel — `ord_6b1413bad2a5` (`PO-2026-INV`)

- Deposit hold `0x6fb2c544…72be1f5` returned via `buyer_cancelled`; balance invoice cancelled; no bond slash.

## Automated test results

- `npm test` — 6 unit tests passing: amount/status helpers; deterministic attestation data hashing; ECDSA
  sign/verify with tamper rejection; browser AES-256-GCM/HKDF bundle round trip with wrong-key/context rejection;
  server-sign ↔ browser-WebCrypto cross-verification for attestations (including data-hash tamper rejection) and
  seal commitments; preimage hashing.
- `npm run e2e` — 39 checks passing in Chromium against the live gateway and nodes:
  - agent creates $40k draft order → importer accepts with browser-generated `R₁`/`R₂`; two hold invoices Open;
  - deposit payment reaches `Received`; held TLC recorded, supplier balance unchanged;
  - inspector PASS; supplier seals production pack; plaintext absent from gateway; `K₁` held in browser;
  - importer verifies attestation + commitment; reveal settles (`Paid` / `Success`, channel balances move by 12
    Fibt; `SHA-256(R₁)=H₁`); key release decrypts production pack with 6 verification badges;
  - balance hold Received (28 Fibt); forwarder B/L + telex attestation; shipping pack sealed; reveal settles 28
    Fibt; cargo gate authorizes only with verified receipt; key release decrypts B/L + telex; forwarder releases
    gate and order completes;
  - ghost order 30s window: real expiry cancels hold, payment `InvoiceCancelled`, bond keysend moves 1 Fibt, both
    milestones cancelled;
  - inspection FAIL cancels + slashes; bond claim rejected during grace then slashed (`key_withheld`); wrong
    preimage rejected; reveal before seal rejected; importer cancel returns holds without slash;
  - proof console renders settlement, cancellation, inspection-fail and slash evidence; zero console/page errors.

## How to reproduce

See [`OPERATIONS.md`](OPERATIONS.md). With the two FNN nodes and channel running:

```bash
cd /root/vouch-trade
npm install && npm test
npm run build && npm run gateway
npm run e2e
```
