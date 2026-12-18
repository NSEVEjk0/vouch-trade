# Vouch Trade

**Hold-invoice settlement for off-platform purchase orders — protect the money until the goods are proven.**

Vouch Trade binds real **CKB Fiber** hold invoices to the documents and attestations that already govern
cross-border trade. The importer's deposit stays locked in their own channel until an inspector signs PASS and
the supplier seals a committed production pack; the balance stays locked until the forwarder attests the house
B/L and telex release. The cargo gate clears only on the verified settlement receipt. Miss the deadline — or
fail inspection — and the hold cancels itself while the supplier's bond pays the importer.

- **Live application:** https://vouch-trade.vercel.app
- **Demo film (3 min):** https://vouch-trade.vercel.app/vouch-trade-demo.mp4 · [poster](https://vouch-trade.vercel.app/vouch-trade-demo-poster.jpg)
- **Live proof console:** https://vouch-trade.vercel.app/#/proof
- **Protocol overview:** https://vouch-trade.vercel.app/#/how
- **Source:** https://github.com/NSEVEjk0/vouch-trade (MIT)
- **Network:** CKB Pudge testnet · Fibt (testnet CKB) · FNN v0.10.1

---

## Overview

An SMB importer wiring a 30–50% advance to an off-platform overseas supplier has no bank instrument, no hold
and no recourse. They can wire blind (T/T), trust an agent's commingled account, or buy a letter of credit at
2–5% plus collateral — and 41% of SME trade-finance requests are rejected. The release event already exists:
pre-shipment inspection, commercial invoice, packing list, house B/L and telex release. Vouch Trade binds a
conditional payment to it.

| Stage | What happens | Fiber / protocol mechanism |
|---|---|---|
| **1. Accept & issue** | The agent pins terms. On acceptance the importer's browser generates two independent secrets `R₁`, `R₂` and sends only `H₁ = SHA-256(R₁)`, `H₂ = SHA-256(R₂)`. | Payee node calls `new_invoice({ payment_hash: H, hash_algorithm: "sha256" })` twice — two real hold invoices. |
| **2. Deposit held** | Importer pays the deposit hold. `get_invoice(H₁)` reaches `Received`: funds are encumbered as a held TLC in the importer's own channel; the supplier's spendable balance is unchanged. | Real proof of funds, readable from the node — not a screenshot. |
| **3. Inspect & seal** | The inspector signs a PASS (or FAIL) certificate. The supplier's browser encrypts the inspection certificate, commercial invoice and packing list with a fresh key `K₁` and publishes only ciphertext + `H_K`; the gateway signs an ECDSA commitment binding ciphertext hash, `H_K`, attestation digest and docs digest. | `AES-256-GCM / HKDF` in the supplier browser; `ECDSA P-256` commitment. |
| **4. Reveal & settle** | The importer's browser verifies attestation + commitment, then reveals `R₁`. `settle_invoice(H₁, R₁)` moves 12 Fibt and marks the invoice `Paid` / payment `Success`. The supplier releases `K₁`; the pack decrypts and verifies in the importer's browser. | `settle_invoice(H, R)` — the payee could never settle alone. |
| **5. Balance & B/L** | The importer funds the balance hold on `H₂`. The forwarder signs the house B/L + telex release attestation. The supplier seals the shipping pack with `K₂`. The importer verifies and reveals `R₂`; `settle_invoice(H₂, R₂)` releases the balance and decrypts the B/L + telex release. | Second hold invoice; second attestation + sealed pack. |
| **6. Cargo gate** | The gateway verifies the balance settlement receipt — invoice `Paid`, payment `Success`, preimage matches `H₂` — and only then authorizes the cargo gate. The forwarder releases telex and cargo. | `cargoGate: locked → authorized → released`. |
| **On ghost / fail** | At the real wall-clock deadline with no sealed pack, or on a signed inspection FAIL, `cancel_invoice(H)` is called on the `Received` hold. Invoice `Cancelled`, payment `Failed / InvoiceCancelled`, no reverse payment; the supplier's bond pays the importer via a real keysend from the supplier node. | `cancel_invoice`, `send_payment({ keysend: true })`. |
| **On withheld key** | If settlement happened but `K` is not released after the grace period, the importer claims the bond; the same real keysend payout runs. | `claim-bond`. |

```mermaid
sequenceDiagram
    participant A as Importer browser (R1, R2)
    participant G as Vouch Trade gateway
    participant S as Supplier browser + node (K1, K2)
    participant F as Fiber channel (Pudge)
    A->>G: accept with H1=SHA256(R1), H2=SHA256(R2)
    G->>S: new_invoice(payment_hash=H1, sha256) + (H2)
    A->>F: pay deposit hold H1
    F-->>G: get_invoice(H1) = Received (held TLC; supplier spendable unchanged)
    S-->>G: inspector PASS attestation + ciphertext C1 + H_K1
    G-->>A: signed seal commitment
    A->>G: verify, reveal R1
    G->>F: settle_invoice(H1, R1) → Paid / Success
    S-->>A: release K1 → decrypt production pack
    A->>F: pay balance hold H2
    S-->>G: forwarder B/L + telex attestation + ciphertext C2 + H_K2
    A->>G: verify, reveal R2
    G->>F: settle_invoice(H2, R2) → Paid / Success
    G->>G: verify settlement receipt → authorize cargo gate
    S-->>A: release K2 → decrypt shipping pack; forwarder releases telex & cargo
```

---

## Product surfaces

- **Landing (`/`)** — product overview, live hold docket, stats, flow, failure matrix and agent pitch.
- **Agent workspace (`/#/agent`)** — white-label dashboard to create protected orders, view milestones and share
  importer/desk links + a ready WhatsApp message. Seeded demo agent: Dune Sourcing DMCC (Dubai).
- **Order page (`/#/order/:id`)** — importer view: acceptance with browser-generated `R₁`/`R₂`, hold payments,
  live timeline for both milestones, signed attestations, sealed ciphertext + commitment verification,
  reveal/settle actions, decrypted document packs with six verification checks, cargo-gate receipt and full
  per-order protocol evidence.
- **Role desks (`/#/order/:id/supplier|inspector|forwarder`)** — supplier seals packs and releases `K`;
  inspector signs PASS/FAIL; forwarder attests B/L + telex release and controls the cargo gate.
- **Live proof (`/#/proof`)** — node/channel state, counts, truth matrix, every order with raw RPC calls,
  attestations, commitments, preimages, cancellation evidence and keysend bond payouts.
- **Protocol (`/#/how`)** — lifecycle table, threat model, failure matrix and FAQ.

---

## Architecture

```
┌──────────────────────────────┐        ┌───────────────────────────────────┐
│ Browser (Vite SPA)           │  HTTPS │ Vouch Trade gateway (Node 22)     │
│  · R1/R2 and K1/K2 here      │───────▶│  · order/milestone state machine  │
│  · AES-256-GCM document packs│  JSON  │  · ECDSA P-256 attestation + seal │
│  · WebCrypto verification    │◀───────│    signing identity               │
└──────────────────────────────┘        │  · 1s wall-clock scheduler        │
                                        │  · JSON store + evidence log      │
                                        │  · serves dist/ + proof API       │
                                        └──────────┬────────────────────────┘
                                                   │ JSON-RPC (FNN v0.10.1)
                              ┌────────────────────┴─────────────────────┐
                              ▼                                          ▼
                   ┌─────────────────────┐                    ┌─────────────────────┐
                   │ Payee FNN node      │                    │ Payer FNN node      │
                   │ supplier / issuer   │◀── Fiber channel ──▶│ importer / demo     │
                   │ RPC :8237           │   ChannelReady     │ wallet RPC :8227    │
                   └─────────────────────┘                    └─────────────────────┘
```

| Component | Responsibility |
|---|---|
| `server/gateway.mjs` | Orders, milestones, hold invoices, attestations, seal commitments, settlement, expiry/rejection cancellation, bond slashing, cargo-gate authorization, proof API, static hosting |
| `server/fiber.mjs` | FNN JSON-RPC client: `new_invoice` hold invoices, `get_invoice`, `settle_invoice`, `cancel_invoice`, `send_payment` (invoice + keysend), `get_payment`, peer reconnect |
| `server/signing.mjs` | Gateway ECDSA P-256 identity; canonical attestation and seal-commitment payloads |
| `src/lib/crypto.js` | Browser WebCrypto: secrets, HKDF/AES-256-GCM bundles, ECDSA verification of attestations and commitments |
| `tests/core.test.mjs` | Unit tests: signing, hashing, bundle encryption round trips, server↔browser cross-verification |
| `scripts/e2e.mjs` | Chromium + live-Fiber end-to-end suite (39 checks) |

Detailed design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · Protocol and trust model:
[`docs/PROTOCOL.md`](docs/PROTOCOL.md).

---

## Repository layout

```
.
├── index.html                  Vite entry
├── src/
│   ├── main.js                 hash router and shell
│   ├── style.css               design system
│   ├── lib/                    api.js · crypto.js · ui.js
│   └── views/                  home · agent · order (importer + 3 desks) · proof · how · notfound
├── server/
│   ├── gateway.mjs             API, state machine, scheduler, evidence, static hosting
│   ├── fiber.mjs               FNN JSON-RPC client
│   └── signing.mjs             ECDSA identity + canonical payloads
├── tests/core.test.mjs         unit tests (node --test)
├── scripts/e2e.mjs             browser + real-Fiber end-to-end suite
├── scripts/record-video.mjs    Playwright screen recording of the live flow
├── video/                      narration script, music/video build script, source footage
├── public/                     favicon, demo film, poster
├── docs/
│   ├── ARCHITECTURE.md         components, state machine, persistence, scheduler, crypto
│   ├── PROTOCOL.md             exact FNN calls, attestations, invariants, trust model
│   ├── OPERATIONS.md           topology, environment, restart/tunnel procedures
│   ├── TESTNET-STATUS.md       real vs. labelled testnet aids vs. not yet built
│   ├── VERIFICATION.md         recorded live-run evidence
│   └── evidence/               live-proof-evidence.json (raw RPC + balance snapshots)
├── .env.example                gateway + frontend environment reference
├── .github/workflows/ci.yml    unit tests + production build
└── LICENSE                     MIT
```

---

## Local development

### Prerequisites

- Node.js 22+
- Two FNN v0.10.1 nodes on CKB Pudge testnet, connected as peers, with a `ChannelReady` channel:
  payee (supplier / invoice issuer) default `http://127.0.0.1:8237`, payer (importer / labelled testnet demo
  wallet) default `http://127.0.0.1:8227`. The payer node needs outbound liquidity toward the payee; the payee
  node needs outbound liquidity for bond keysends.

### Setup

```bash
git clone https://github.com/NSEVEjk0/vouch-trade.git
cd vouch-trade
npm install
cp .env.example .env.local   # optional: defaults match the local node topology
npm run build                # builds the SPA into dist/
npm run gateway              # gateway on :8792, serves dist/ and /api
```

Open http://127.0.0.1:8792. For frontend hot reload run `npm run dev` (Vite on `:5291`, proxying `/api` to
`:8792`).

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8792` | Gateway listen port |
| `VOUCH_PAYEE_RPC` | `http://127.0.0.1:8237` | Supplier / invoice-issuer FNN node RPC |
| `VOUCH_PAYER_RPC` | `http://127.0.0.1:8227` | Importer / demo-wallet FNN node RPC |
| `VOUCH_DATA_PATH` | `/root/vouch-trade-data/state.json` | Persisted JSON state |
| `VOUCH_SIGNING_KEY` | `/root/vouch-trade-data/signing-key.json` | Gateway ECDSA P-256 key (created on first start) |
| `VOUCH_CURRENCY` | `Fibt` | Fiber invoice currency |
| `VOUCH_SHANNONS_PER_UNIT` | `100000000` | Shannons per Fibt |
| `VOUCH_NOTIONAL_USD_PER_FIBT` | `1000` | Demo notional for PO values (`1 Fibt = $1,000 test value`) |
| `VOUCH_SCHEDULER_MS` | `1000` | Reconciliation and expiry scheduler interval |
| `VOUCH_DEMO_DAILY_MAX_UNITS` | `300` | Daily cap for the labelled testnet demo wallet |
| `VOUCH_PAY_EXPIRY_SECONDS` | `1209600` | Hold invoice payment expiry (14 days) |
| `VOUCH_KEY_RELEASE_GRACE` | `60` | Default seconds before a withheld document key can be claimed |
| `VOUCH_PEER_N1_TO_N2` / `VOUCH_PEER_N2_TO_N1` | `/ip4/127.0.0.1/tcp/8238` / `:8228` | Multiaddrs used to reconnect peers |
| `VITE_API_URL` | unset | Gateway origin for split deployments (Vercel frontend + tunnel gateway) |

---

## API reference

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Gateway, node and channel health; notional; signing public key |
| `GET` | `/api/workspace` | Agents, suppliers, constants and stats |
| `GET` | `/api/suppliers` | Supplier directory with stats |
| `POST` | `/api/orders` | Create a draft protected order with terms and windows |
| `GET` | `/api/orders` | Recent orders with milestone summaries |
| `GET` | `/api/orders/:id` | Reconciled order, evidence and computed permissions |
| `POST` | `/api/orders/:id/accept` | `{ paymentHash1, paymentHash2 }` → issue two SHA-256 hold invoices |
| `POST` | `/api/orders/:id/milestones/:idx/pay-demo` | Pay a hold invoice from the labelled testnet demo wallet |
| `POST` | `/api/orders/:id/milestones/:idx/attest` | Inspector PASS/FAIL (idx 0) or forwarder B/L + telex (idx 1) attestation |
| `POST` | `/api/orders/:id/milestones/:idx/seal` | Publish encrypted document pack + signed commitment |
| `POST` | `/api/orders/:id/milestones/:idx/reveal` | `{ R }` → verify hash, `settle_invoice`, authorize cargo gate on balance |
| `POST` | `/api/orders/:id/milestones/:idx/release-key` | `{ K }` after settlement to unlock the document pack |
| `POST` | `/api/orders/:id/milestones/:idx/claim-bond` | Claim bond if `K` is withheld past the grace period |
| `POST` | `/api/orders/:id/gate/release` | Forwarder releases telex & cargo after receipt verification |
| `POST` | `/api/orders/:id/cancel` | Importer cancels before any pack is sealed (holds returned, no slash) |
| `GET` | `/api/proof` | Live nodes, channel balances, counts, truth matrix, orders with evidence |

Milestone states: `not_created → awaiting_payment → held → sealed → settled`, with terminal `cancelled`
(`ghost_deadline`, `inspection_failed`, `buyer_cancelled`, `deposit_milestone_cancelled`) and `expired_unpaid`.
Order phases: `draft → awaiting_deposit → deposit_held → deposit_sealed → deposit_settled → awaiting_balance →
balance_held → balance_sealed → cargo_release → completed`, or `failed` / `cancelled`.

---

## Testing

```bash
npm test        # 6 unit tests (node --test)
npm run e2e     # 39 browser + real-Fiber checks against a running gateway and nodes
```

- **Unit tests:** amount helpers, deterministic attestation data hashing, ECDSA signing and tamper rejection,
  browser AES-256-GCM/HKDF bundle encrypt-decrypt round trips (wrong key / wrong context rejected), cross
  verification between Node signing and browser WebCrypto for attestations and seal commitments, preimage hashing.
- **End-to-end tests:** Chromium drives the real UI against the live gateway and nodes: create a $40,000 protected
  order; importer acceptance with locally generated `R₁`/`R₂`; deposit hold reaches `Received` with funds
  encumbered and supplier balance unchanged; inspector PASS; supplier seals production pack (plaintext never
  sent to gateway); commitment + attestation verification; reveal settles and decrypts docs with six checks;
  balance hold, forwarder B/L attestation, shipping pack, reveal, decrypt; cargo gate authorizes only on verified
  receipt and releases to complete the order; real 30-second ghost expiry cancels at `Received` with
  `InvoiceCancelled` and a keysend bond payout (balance deltas verified); inspection FAIL cancels and slashes;
  withheld key claim rejected during grace then slashed; wrong preimage rejected; reveal before seal rejected;
  importer cancel returns holds without a slash; proof console renders settlement, cancellation and slash
  evidence; no console errors.
- Recorded evidence: [`docs/VERIFICATION.md`](docs/VERIFICATION.md) and
  [`docs/evidence/live-proof-evidence.json`](docs/evidence/live-proof-evidence.json).

---

## Deployment

- **Frontend:** Vercel static deployment built with `VITE_API_URL` pointing at the gateway origin.
- **Gateway:** Node 22 on a VPS serving `/api` and `dist/`, backed by two local FNN nodes, exposed via a
  Cloudflare tunnel; the gateway reconnects the FNN peers on boot and every 60 seconds.
- **Demo film:** `public/vouch-trade-demo.mp4` is served by the Vercel deployment; the build pipeline and
  narration live in `video/` (`video/build_video.py`).
- **Secrets:** gateway signing key and state live outside the repository (`/root/vouch-trade-data/`, mode
  `0600`). `.env.production` is local-only and ignored.

Operations and recovery: [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

---

## Security model

- **Importer-held preimages.** `R₁` and `R₂` exist only in the importer's browser until reveal. Neither the
  gateway nor the supplier node can settle a hold without them.
- **Attested, committed documents.** Inspector/forwarder attestations are ECDSA P-256 signed over canonical
  payloads bound to order and milestone; seal commitments bind ciphertext hash, `H_K`, attestation digest and
  docs digest. The browser verifies signatures, hashes, the attestation data hash and the commitment before
  enabling reveal, and again after decryption.
- **Confidentiality.** Document packs are encrypted in the supplier browser (AES-256-GCM under an HKDF-SHA256
  key from fresh `K`); plaintext never reaches the gateway. `K` stays on the supplier device until release.
- **Cargo gate.** Authorization is derived from a verified Fiber receipt (invoice `Paid`, payment `Success`,
  preimage matches `H₂`), never from a UI flag or a supplier claim.
- **Bond scope.** The bond enforces a committed, decryptable pack and on-time delivery; it does not judge
  document/material quality beyond the named attestor. See `docs/TESTNET-STATUS.md` for exact current limits.

Security reports: [`SECURITY.md`](SECURITY.md).

---

## Limitations and roadmap

Current testnet limits (full list in [`docs/TESTNET-STATUS.md`](docs/TESTNET-STATUS.md)):

- CKB Pudge testnet and Fibt only; PO values use a demo notional of `1 Fibt = $1,000`.
- Counterparties, inspector and forwarder are fictional demo profiles with demo KYB labels; role desks are
  reachable by demo links without production auth.
- The labelled testnet demo wallet is an operator-funded node; the raw hold invoice is also available for
  payment from any wallet.
- Supplier bonds are real keysend transfers backed by an operator-funded testnet reserve on the supplier node,
  not yet a trustless CKB cell script.
- The cargo gate is the forwarder attestor portal + gateway API; direct TMS webhook integration is a pilot item.
- Mainnet needs USD-stablecoin pricing and a licensed PSP fiat ramp, production KYB/AML and licensing, a
  trustless CKB bond cell, real inspector/forwarder networks, dispute arbitration and an insurance backstop.

Roadmap: one design-partner forwarder and ten real POs in a single corridor; stablecoin/fiat rails and KYB;
trustless bond cell; TMS integrations for the cargo gate; Vouch Advance (financing the balance against the
encumbered hold, repaid automatically at settlement).

---

## License

MIT — see [`LICENSE`](LICENSE).
