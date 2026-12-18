# Testnet status and limitations

Vouch Trade runs on **CKB Pudge testnet** with testnet **Fibt**. Nothing is on mainnet and no real money moves.
PO values use a demo notional of **1 Fibt = $1,000 test value**. This document states what is real, what is a
labelled testnet aid, and what is not built yet.

## Real on Pudge testnet

- Two FNN v0.10.1 nodes connected as peers over a public `ChannelReady` channel
  (`0x430f748e477bc5ce3f00d634ada15201007d37ebfdfd8ef942253543e6eef12f`, funding outpoint
  `0xb04f39a843bbc7eb8f9917ce9f0cb669d459cea1ac7e6314c83bc0f4468b28c800000000`).
- **Two real SHA-256 hold invoices per order** via `new_invoice({ payment_hash, hash_algorithm: "sha256" })`.
  Payee node never receives a preimage.
- **Payments and holds:** `get_invoice → Received`; payer `get_payment = Inflight`; channel snapshots show payer
  `offered_tlc_balance` and payee `received_tlc_balance` increased by the milestone amount while both
  `local_balance` values are unchanged.
- **Settlement:** `settle_invoice(H, R)` only after the importer reveals `R`; invoice `Paid`, payment `Success` with
  preimage, payee `local_balance` +amount, payer `local_balance` −amount. Wrong preimage rejected (`Hash mismatch`).
- **Expiry cancellation:** real wall-clock deadline with no sealed pack → `cancel_invoice(H)` at `Received`;
  invoice `Cancelled`, payment `Failed / InvoiceCancelled`, capacity restored with no reverse payment.
- **Inspection FAIL cancellation:** signed FAIL attestation triggers the same cancellation and bond slash.
- **Bond payouts:** real keysend `send_payment({ target_pubkey, amount, keysend: true })` from supplier node to
  importer node, polled to `Success`, for `ghost_deadline`, `inspection_failed` and `key_withheld`.
- **Cargo gate:** `authorized` is set only after the gateway verifies the balance settlement receipt (invoice
  `Paid`, payment `Success`, preimage matches `H₂`); `released` only by the forwarder desk after authorization.
- **Browser cryptography:** `R₁`/`R₂` and `K₁`/`K₂` generated with WebCrypto; document packs encrypted with
  AES-256-GCM under HKDF-SHA256 keys; attestations and seal commitments signed ECDSA P-256 and verified in the
  importer browser (including recomputing the attestation data hash). Plaintext never reaches the gateway;
  `R` never before reveal; `K` never before release.
- **Automated verification:** 6 unit tests and 39 Chromium + live-Fiber end-to-end checks pass against the live
  gateway and nodes.

## Labelled testnet aids

These are disclosed in the interface, film and proof console:

- **Fibt testnet token.** No real-money value; PO values use demo notional 1 Fibt = $1,000. Mainnet settlement
  would use USD-stablecoin via a licensed PSP and fiat on/off-ramp — not built.
- **Testnet demo wallet.** The "Pay from testnet demo wallet" button pays from an operator-funded testnet FNN
  node so any visitor can try the flow. It is labelled everywhere; the raw hold invoice is also shown for
  payment from any wallet or `fnn-cli`.
- **Fictional demo counterparties.** Agent (Dune Sourcing DMCC), suppliers (Shenzhen Lumen Electronics Co.,
  Surat Weave Exports), importers, inspector and forwarder are demo profiles with "KYB verified (demo)" labels.
- **Demo role desks.** Supplier, inspector and forwarder desks are reachable via links without production
  authentication. Production requires authenticated accounts and role permissions.
- **Operator-backed bond.** Supplier bond penalties are real keysend transfers from the supplier node backed by
  an operator-funded testnet reserve — not yet a trustless CKB cell script with hash-locked release and timelock.
- **Cargo gate.** The gate is implemented as the forwarder attestor portal + gateway API gated on the verified
  settlement receipt; direct integration into a forwarder's TMS is a pilot item (webhook/API).
- **Hosting.** Vercel frontend; gateway + both FNN nodes on one VPS behind a Cloudflare quick tunnel; the tunnel
  origin also serves the built app as a fallback.

## Not yet built

- Mainnet stablecoin pricing (RUSD/USD), licensed fiat on/off-ramp, money-transmission/escrow licensing.
- Production KYB/AML and sanctions screening for importers/suppliers.
- A trustless CKB bond cell script with hash-locked release (`H_K`/commitment) and timelock slash.
- Real inspector and freight-forwarder network; forwarder TMS webhook integration; attestor insurance.
- Dispute arbitration and a forfeitable importer deposit for deposit-milestone withholding.
- Production auth, multi-tenant billing, monitoring, redundant cloud infrastructure and security audit.

## What the bond enforces

It enforces a committed, decryptable document pack released on time, and release of the document key after
settlement. It does not judge whether the goods match the attestor's certificate beyond the signed attestation
itself; attestor collusion is mitigated by attestor selection, signed audit trails and reputation.
