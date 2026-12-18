import { api } from '../lib/api.js';
import { esc, shortHash, fmtTime, copyButton, bindCopyButtons, shannons } from '../lib/ui.js';
import { phaseLabel, phasePill } from './home.js';

function chanRow(label, c) {
  if (!c) return `<div class="console-row"><span>${esc(label)}</span><b>unavailable</b></div>`;
  return `
    <div class="console-row"><span>${esc(label)} state</span><b>${esc(c.state)} · ${c.enabled ? 'enabled' : 'disabled'}</b></div>
    <div class="console-row"><span>${esc(label)} local balance</span><b>${shannons(c.local_balance)}</b></div>
    <div class="console-row"><span>${esc(label)} remote balance</span><b>${shannons(c.remote_balance)}</b></div>
    <div class="console-row"><span>${esc(label)} offered TLC</span><b>${shannons(c.offered_tlc_balance)}</b></div>
    <div class="console-row"><span>${esc(label)} received TLC</span><b>${shannons(c.received_tlc_balance)}</b></div>`;
}

function orderProofCard(o) {
  const snaps = o.evidence?.balances || [];
  const rpc = o.evidence?.rpc || [];
  return `
  <article class="proof-card">
    <div class="proof-head">
      <div>
        <div class="proof-idline"><code class="mono">${esc(o.poNumber)}</code><span class="mono muted small">${esc(o.id)}</span><span class="pill ${phasePill(o)}">${esc(phaseLabel(o))}</span></div>
        <h3>${esc(o.title)}</h3>
        <p class="proof-brief">${esc(o.importer.company)} ← ${esc(o.supplier.name)} · ${esc(o.goods)}</p>
      </div>
      <div class="proof-price">$${o.usdTotal.toLocaleString()}<small>${o.totalFibt} Fibt · ${o.depositPct}%/${100 - o.depositPct}%</small></div>
    </div>
    <div class="proof-ms-list">
      ${o.milestones.map((m) => `
        <div class="proof-ms">
          <div class="proof-ms-head"><b>${esc(m.key === 'deposit' ? 'Deposit' : 'Balance')} · $${m.usd.toLocaleString()} (${m.fibt} Fibt)</b><span class="pill ${m.status === 'settled' ? 'pill-good' : m.status === 'cancelled' ? 'pill-slash' : 'pill-muted'}">${esc(m.status)}${m.cancelReason ? ` · ${esc(m.cancelReason)}` : ''}</span></div>
          <div class="proof-grid">
            <div><span>Payment hash H</span>${m.paymentHash ? `<code class="mono">${esc(shortHash(m.paymentHash, 16, 10))}</code>` : '<b>—</b>'}</div>
            <div><span>Invoice / payment</span><b>${esc(m.invoiceFinalStatus || m.invoiceStatus || '—')}${m.payment?.status ? ` / ${esc(m.payment.status)}${m.payment.failedError ? ` · ${esc(m.payment.failedError)}` : ''}` : ''}</b></div>
            <div><span>Sealed commitment</span>${m.commitment ? `<code class="mono">${esc(shortHash(m.commitment.ciphertextHash, 16, 10))}</code>` : '<b class="muted">not sealed</b>'}</div>
            <div><span>Attestations</span>${(m.attestations || []).length ? (m.attestations || []).map((a) => `<b>${esc(a.type)} · ${esc(a.signerName)}</b>`).join('') : '<b class="muted">—</b>'}</div>
            <div><span>Revealed preimage R</span>${m.revealedPreimage ? `<code class="mono">${esc(shortHash(m.revealedPreimage, 16, 8))}</code>` : '<b class="muted">—</b>'}</div>
            <div><span>Released key K</span>${m.releaseKey ? `<code class="mono">${esc(shortHash(m.releaseKey, 16, 8))}</code>` : '<b class="muted">—</b>'}</div>
            <div><span>Deadline</span><b>${m.deadlineAt ? esc(fmtTime(m.deadlineAt)) : '—'}</b></div>
            <div><span>Window</span><b>${m.windowSeconds}s${m.cancelReason ? ` · ${esc(m.cancelReason)}` : ''}</b></div>
          </div>
        </div>`).join('')}
    </div>
    <div class="proof-grid proof-gate-grid">
      <div><span>Cargo gate</span><b>${esc(o.cargoGate.status)}</b></div>
      <div><span>Telex released</span><b>${o.cargoGate.releasedAt ? esc(fmtTime(o.cargoGate.releasedAt)) : '—'}</b></div>
      <div><span>Bond</span><b>${o.bond.units} Fibt · ${esc(o.bond.status)}</b></div>
      <div><span>Bond slash</span>${o.bond.slashes?.filter((s) => s.status === 'Success').length ? o.bond.slashes.filter((s) => s.status === 'Success').map((s) => `<code class="mono">${esc(shortHash(s.paymentHash, 16, 8))}</code><small>${esc(s.reason)} · keysend ${esc(s.status)}</small>`).join('') : '<b class="muted">none</b>'}</div>
    </div>
    <details class="proof-details">
      <summary>Raw RPC & balance snapshots <span class="evidence-meta">${rpc.length} records · ${snaps.length} snapshots</span></summary>
      <div class="proof-details-inner">
        ${snaps.map((b) => `
          <div class="snap-row">
            <div class="snap-label">${esc(b.label)}${b.milestone ? ` · ${esc(b.milestone)}` : ''} <span class="snap-time">${esc(fmtTime(b.at))}</span></div>
            <div class="snap-vals">
              <div><b>Supplier node</b> local ${shannons(b.payee?.local_balance)} · received TLC ${shannons(b.payee?.received_tlc_balance)} · remote ${shannons(b.payee?.remote_balance)}</div>
              <div><b>Importer/demo node</b> local ${shannons(b.payer?.local_balance)} · offered TLC ${shannons(b.payer?.offered_tlc_balance)} · remote ${shannons(b.payer?.remote_balance)}</div>
            </div>
          </div>`).join('')}
        ${rpc.map((r) => `
          <div class="rpc-row">
            <div class="rpc-head"><span class="rpc-node">${esc(r.node)}</span>${r.milestone ? `<span class="rpc-node alt">${esc(r.milestone)}</span>` : ''}<code class="mono">${esc(r.method)}</code><span class="rpc-time">${esc(fmtTime(r.at))}</span></div>
            <pre class="rpc-json">${esc(JSON.stringify({ params: r.params, result: r.result }, null, 1))}</pre>
          </div>`).join('')}
      </div>
    </details>
    <div class="proof-links">
      <a class="proof-open" href="#/order/${esc(o.id)}">Open importer view →</a>
      <a class="proof-open" href="#/order/${esc(o.id)}/supplier">Supplier desk</a>
      <a class="proof-open" href="#/order/${esc(o.id)}/inspector">Inspector desk</a>
      <a class="proof-open" href="#/order/${esc(o.id)}/forwarder">Forwarder desk</a>
    </div>
  </article>`;
}

export async function renderProof(root) {
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading live proof…</div>`;
  let proof;
  try { proof = await api('/api/proof'); }
  catch (err) {
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Proof API unreachable</h2><p>${esc(err.message)}</p></div></section>`;
    return;
  }
  const counts = proof.counts || {};
  const ch = proof.channel;
  root.innerHTML = `
  <section class="wrap section">
    <div class="page-head">
      <div class="eyebrow">LIVE PROOF · CKB PUDGE TESTNET</div>
      <h1>Every claim, checkable.</h1>
      <p>This page reads the running Vouch Trade gateway. Each protected order below carries its real Fiber RPC calls, hold invoice states, channel balance snapshots, signed attestations, seal commitments, settlement preimages, cancellation evidence, keysend bond payouts and cargo-gate receipt. No mock rail in the product path.</p>
    </div>

    <div class="proof-console">
      <div class="console-col">
        <div class="console-title">NETWORK</div>
        <div class="console-row"><span>Network</span><b>${esc(proof.network.name)}</b></div>
        <div class="console-row"><span>Currency</span><b>${esc(proof.network.currency)} · testnet CKB</b></div>
        <div class="console-row"><span>Demo notional</span><b>1 Fibt = $${(proof.network.notionalUsdPerFibt || 1000).toLocaleString()}</b></div>
        <div class="console-row"><span>FNN version</span><b>${esc(proof.network.fnnVersion || '—')}</b></div>
        <div class="console-row"><span>Hold hash algorithm</span><b>sha256</b></div>
        <div class="console-row"><span>Gateway time</span><b>${esc(fmtTime(proof.at))}</b></div>
        <div class="console-title spacer">GATEWAY SIGNING KEY (ECDSA P-256)</div>
        <div class="console-key mono">${esc(proof.gateway.publicKeySpkiB64)}</div>
        <div class="console-row"><span>Attestation format</span><code class="mono small">${esc(proof.gateway.attestationPayloadFormat)}</code></div>
        <div class="console-row"><span>Seal format</span><code class="mono small">${esc(proof.gateway.sealPayloadFormat)}</code></div>
      </div>
      <div class="console-col">
        <div class="console-title">CHANNEL · ${esc(shortHash(ch?.payee?.channel_id, 12, 8))}</div>
        ${chanRow('Supplier (payee)', ch?.payee)}
        <div class="console-row"><span>Funding outpoint</span><code class="mono small">${esc(shortHash(ch?.payee?.channel_outpoint, 16, 8))}</code></div>
      </div>
      <div class="console-col">
        <div class="console-title">COUNTERPARTY</div>
        ${chanRow('Importer/demo (payer)', ch?.payer)}
        <div class="console-row"><span>Supplier node pubkey</span><code class="mono small">${esc(shortHash(proof.nodes.payee.pubkey, 16, 8))}</code></div>
        <div class="console-row"><span>Importer node pubkey</span><code class="mono small">${esc(shortHash(proof.nodes.payer.pubkey, 16, 8))}</code></div>
      </div>
    </div>

    <div class="count-strip trade-counts">
      <div><b>${counts.orders ?? 0}</b><span>orders</span></div>
      <div><b>${counts.completed ?? 0}</b><span>completed · cargo released</span></div>
      <div><b>${counts.milestonesSettled ?? 0}</b><span>milestones settled</span></div>
      <div><b>${counts.sealedMilestones ?? 0}</b><span>packs sealed &amp; committed</span></div>
      <div><b>${counts.ghostCancels ?? 0}</b><span>ghost cancels (real expiry)</span></div>
      <div><b>${counts.inspectionFails ?? 0}</b><span>inspection-fail cancels</span></div>
      <div><b>${counts.bondSlashes ?? 0}</b><span>bond slashes (keysend)</span></div>
      <div><b>${counts.cargoGatesReleased ?? 0}</b><span>cargo gates released</span></div>
    </div>

    <div class="truth-grid">
      <div class="truth-col truth-real">
        <div class="truth-head"><i class="dot"></i>REAL ON PUDGE TODAY</div>
        <ul>${(proof.truth?.real || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
      <div class="truth-col truth-aid">
        <div class="truth-head"><i class="dot"></i>LABELLED TESTNET AIDS</div>
        <ul>${(proof.truth?.labelled_testnet_aids || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
      <div class="truth-col truth-not">
        <div class="truth-head"><i class="dot"></i>NOT YET BUILT</div>
        <ul>${(proof.truth?.not_yet || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
    </div>

    <div class="section-head left">
      <div class="eyebrow">ORDER PROOFS</div>
      <h2>Raw evidence, newest first.</h2>
      <p>Expand any order to read every RPC call and channel balance snapshot recorded at each state change. Values are in Fibt (1 Fibt = 100,000,000 shannons; testnet demo notional $1,000/Fibt).</p>
    </div>
    <div class="proof-list">
      ${(proof.orders || []).length ? proof.orders.map(orderProofCard).join('') : '<div class="empty-card">No orders yet. <a href="#/agent">Create the first protected order →</a></div>'}
    </div>

    <div class="verify-box">
      <div class="eyebrow">VERIFY IT YOURSELF</div>
      <h2>Four checks anyone can run.</h2>
      <ol class="verify-steps">
        <li><b>Hold &amp; settlement.</b> For each settled milestone, hash the published preimage <code>R</code> with SHA-256 and compare to <code>paymentHash</code>; the channel snapshots show the payer’s <code>offered_tlc_balance</code> (held) and the payee’s <code>local_balance</code> moving only after <code>settle_invoice</code> returns Paid/Success.</li>
        <li><b>Attestations.</b> Each inspector or forwarder statement is an ECDSA P-256 signature over <code>vouch-trade:attestation:v1|orderId|msKey|type|verdict|dataHash|at</code>, verified against the gateway public key above directly in the browser on every order page.</li>
        <li><b>Seal commitment.</b> Rebuild <code>vouch-trade:seal-commitment:v1|orderId|msKey|ciphertextHash|hK|attestationsDigest|docsDigest|committedAt</code>, hash the base64 ciphertext with SHA-256, and verify the ECDSA signature. After reveal and key release, your browser checks <code>SHA-256(K) = H_K</code>, decrypts the pack with AES-256-GCM, and checks the preimage and Fiber payment.</li>
        <li><b>Refund &amp; bond.</b> The RPC log shows <code>get_invoice → Received</code>, then either <code>settle_invoice → Paid</code> or <code>cancel_invoice → Cancelled</code> with the importer payment <code>Failed / InvoiceCancelled</code> and a real keysend <code>Success</code> for the supplier bond.</li>
      </ol>
      <div class="verify-actions">
        <a class="btn btn-dark" href="#/agent">Run the flow yourself</a>
        <a class="btn btn-outline" href="#/how">Read the protocol</a>
      </div>
    </div>
  </section>`;
  bindCopyButtons(root);
  void copyButton;
}
