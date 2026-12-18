# Contributing

## Development setup

Requirements: Node.js 22+, npm, and for end-to-end tests two connected FNN v0.10.1 nodes on CKB Pudge testnet with
a `ChannelReady` channel (see `docs/OPERATIONS.md`).

```bash
npm install
npm test          # unit tests
npm run build
npm run gateway   # serves the app and API on :8792
npm run e2e       # browser + live-Fiber checks
```

For UI work run `npm run dev` (Vite on :5291 proxies `/api` to :8792).

## Guidelines

- Keep the protocol explicit and reviewable; avoid runtime dependencies in the gateway and frontend without good
  reason.
- Never send `R` before reveal, `K` before release, or document plaintext to the gateway. Changes touching these
  paths must add or update tests in `tests/` and `scripts/e2e.mjs`.
- Keep `docs/TESTNET-STATUS.md`, the proof console and the README accurate when behaviour changes.
- Do not commit state files, signing keys, `.env.production`, tunnel URLs or recorded footage outside `video/`.

## Pull request checklist

- [ ] `npm test` passes
- [ ] `npm run build` succeeds
- [ ] `npm run e2e` passes against a local gateway/nodes (or explain why not run)
- [ ] No secrets or private state committed
- [ ] Docs updated for behaviour, API or configuration changes
