# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately through GitHub's **Report a vulnerability** advisory form on this
repository (Security → Advisories → Report a vulnerability). Include reproduction steps, affected component and
impact. Do not open a public issue for security reports.

## Scope

In scope: the Vouch Trade gateway (`server/`), the browser cryptographic implementation and verification logic
(`src/lib/crypto.js`), and protocol logic (holds, attestations, seal commitments, reveal/settlement gating, key
release, cancellation, bond claims and cargo-gate authorization). Out of scope: FNN node software, CKB Pudge
testnet, and operator-held testnet keys.

## Properties reviewers should verify

- `settle_invoice` requires a sealed commitment and a preimage `R` whose SHA-256 equals the milestone payment
  hash; `R` is generated and held only in the importer's browser until reveal.
- `seal` requires the milestone to be `held`, before its deadline, with the required role attestation present;
  ciphertext, key hash and attestations are bound in an ECDSA P-256 commitment signed by the gateway identity.
- The importer browser verifies attestation signatures, payload fields **and** the attestation data hash, and the
  seal commitment signature, ciphertext hash and canonical payload, before enabling reveal.
- `release-key` requires settlement and `SHA-256(K) = H_K`; `claim-bond` requires settlement, no released key and
  an elapsed grace period.
- `gate/release` is accepted only when the cargo gate is `authorized`, which itself requires a verified balance
  settlement receipt (invoice `Paid`, payment `Success`).
- Simpleguards: rate limiting, body size limits, one attestation per type, immutable settled/cancelled terminal
  states, idempotent settlement and key-release endpoints.

## Known limitations (testnet)

- CKB Pudge testnet only; Fibt has no real-money value; demo notional only.
- The supplier bond is an operator-backed testnet reserve paid via real keysend, not yet a trustless CKB cell.
- Demo role desks are unauthenticated links; production requires accounts, permissions and audit logging.
