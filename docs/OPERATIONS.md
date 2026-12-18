# Operations

## Live topology

| Component | Location | Notes |
|---|---|---|
| Frontend | Vercel project `vouch-trade` → https://vouch-trade.vercel.app | Built with `VITE_API_URL` = gateway tunnel origin |
| Gateway | VPS port `8792` (`/root/vouch-trade-data/start-gateway.sh`) | Serves `/api` and `dist/` (including demo film) |
| Public ingress | Cloudflare quick tunnel → `http://127.0.0.1:8792` | URL in `/root/vouch-trade-data/tunnel-url.txt` |
| Supplier FNN | `/root/fiber-test/node2` — RPC `:8237`, P2P `:8238` | Payee / invoice issuer |
| Importer FNN | `/root/fiber-test/node1` — RPC `:8227`, P2P `:8228` | Payer / labelled testnet demo wallet |
| Channel | `0x430f748e477bc5ce3f00d634ada15201007d37ebfdfd8ef942253543e6eef12f` | Public `ChannelReady` on Pudge testnet |

Runtime paths (outside the repository):

- `/root/vouch-trade-data/state.json` — orders, milestones, evidence (mode `0600`)
- `/root/vouch-trade-data/signing-key.json` — gateway ECDSA P-256 key (mode `0600`, created on first start)
- `/root/vouch-trade-data/gateway.log`, `cloudflared.log`, `tunnel-url.txt`
- `/root/vouch-trade-data/start-gateway.sh` — launcher with environment variables
- `/root/vouch-trade/.env.production` — local-only `VITE_API_URL` for builds

The older Vouch project (`/root/vouch`, gateway :8790, separate tunnel) can run independently on the same nodes.

## Start and health checks

```bash
# FNN nodes (if not running)
cd /root/fiber-test/node1 && nohup ./fnn -c config.yml -d >> node.log 2>&1 &
cd /root/fiber-test/node2 && nohup ./fnn -c config.yml -d >> node.log 2>&1 &

# Gateway
nohup /root/vouch-trade-data/start-gateway.sh > /root/vouch-trade-data/gateway.log 2>&1 &

# Tunnel
nohup /root/held-data/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8792 \
  > /root/vouch-trade-data/cloudflared.log 2>&1 &
grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /root/vouch-trade-data/cloudflared.log | head -1 \
  > /root/vouch-trade-data/tunnel-url.txt
```

Health checks:

```bash
curl -s http://127.0.0.1:8792/api/health | jq '{ok, network, fnnVersion, channel: .channel.payee.state}'
curl -s "$(cat /root/vouch-trade-data/tunnel-url.txt)/api/proof" | jq '.counts'
curl -s -o /dev/null -w '%{http_code}\n' https://vouch-trade.vercel.app/
```

## Tunnel URL rotation

If the quick tunnel restarts with a new URL:

1. Update `/root/vouch-trade-data/tunnel-url.txt`.
2. Update `/root/vouch-trade/.env.production` (`VITE_API_URL=<new-url>`) and rebuild:
   `cd /root/vouch-trade && VITE_API_URL=<new-url> npm run build`.
3. Redeploy Vercel: `vercel --prod --yes`, then `vercel alias set <deployment> vouch-trade.vercel.app` if needed.
4. The gateway serves the rebuilt `dist/` (with the demo film) at the new tunnel origin too.

## State, backups and manual cleanup

- Back up `state.json` and `signing-key.json`. Keep the signing key — rotating it invalidates verification of
  older attestations/seal commitments.
- FNN has no `list_invoices`. If state is lost while a hold is `Received` (or a milestone is `sealed`), cancel the
  orphan invoice directly on the payee node to free the payer's capacity:

```bash
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"id":1,"jsonrpc":"2.0","method":"cancel_invoice","params":[{"payment_hash":"0x…"}]}' \
  http://127.0.0.1:8237
```

## Channel liquidity

- The proof console shows both nodes' local/remote balances and offered/received TLC balances.
- The payer node needs outbound liquidity to pay holds; the payee node needs outbound liquidity above the sum of
  active bonds to pay keysend penalties.
- If peers drop, `send_payment` fails with `max outbound liquidity 0`; the gateway reconnects peers via
  `connect_peer` at boot and every 60 s. Manual reconnect:

```bash
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"id":1,"jsonrpc":"2.0","method":"connect_peer","params":[{"pubkey":"<peer pubkey>","address":"/ip4/127.0.0.1/tcp/8238"}]}' \
  http://127.0.0.1:8227
```

## Verification and media rebuild

```bash
cd /root/vouch-trade
npm test          # unit tests
npm run e2e       # live browser + Fiber suite; writes docs/evidence/live-proof-evidence.json
python3 video/build_video.py   # rebuilds public/vouch-trade-demo.mp4 from video/raw + narration
```

The demo film assets live in `public/vouch-trade-demo.mp4` and `public/vouch-trade-demo-poster.jpg`; redeploy the
frontend after rebuilding them.

## Logs

- Gateway: `/root/vouch-trade-data/gateway.log`
- FNN: `/root/fiber-test/node1/node.log`, `/root/fiber-test/node2/node.log`
- Tunnel: `/root/vouch-trade-data/cloudflared.log`
- Per-order RPC evidence: `state.json` and `/#/proof`.
