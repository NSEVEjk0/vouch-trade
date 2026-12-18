import { api } from '../lib/api.js';
import { esc, shortHash } from '../lib/ui.js';

const PHASE_LABEL = {
  draft: 'Draft — awaiting importer acceptance',
  awaiting_deposit: 'Awaiting deposit',
  deposit_held: 'Deposit held — inspection window',
  deposit_sealed: 'Deposit sealed — awaiting reveal',
  deposit_settled: 'Deposit released — pay balance',
  awaiting_balance: 'Awaiting balance hold',
  balance_held: 'Balance held — shipping docs',
  balance_sealed: 'Balance sealed — awaiting reveal',
  cargo_release: 'Settled — telex & cargo gate authorized',
  completed: 'Completed — cargo released',
  failed: 'Failed — hold cancelled + bond paid',
  cancelled: 'Cancelled — hold returned',
};

const PHASE_PILL = {
  completed: 'pill-good', cargo_release: 'pill-info', balance_held: 'pill-warn', balance_sealed: 'pill-info',
  deposit_held: 'pill-warn', deposit_sealed: 'pill-info', deposit_settled: 'pill-info', awaiting_deposit: 'pill-muted',
  awaiting_balance: 'pill-muted', draft: 'pill-muted', failed: 'pill-slash', cancelled: 'pill-muted',
};

export function phaseLabel(o) { return PHASE_LABEL[o.phase] || o.phase; }
export function phasePill(o) { return PHASE_PILL[o.phase] || 'pill-muted'; }

export async function renderHome(root) {
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading Vouch Trade…</div>`;
  let proof = null;
  let orders = [];
  try {
    const [pr, or] = await Promise.all([api('/api/proof'), api('/api/orders')]);
    proof = pr;
    orders = or.orders || [];
  } catch (err) {
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Gateway unreachable</h2><p>${esc(err.message)}</p><p>Start the gateway with <code>npm run gateway</code> and reload.</p></div></section>`;
    return;
  }
  const counts = proof.counts || {};
  const featured = orders.find((o) => o.phase === 'completed') || orders.find((o) => o.phase === 'cargo_release') || orders.find((o) => o.phase === 'deposit_held' || o.phase === 'balance_held') || orders[0] || null;
  const activeCount = orders.filter((o) => !['completed', 'failed', 'cancelled', 'draft'].includes(o.phase));
  const demoOrder = orders.find((o) => o.phase !== 'draft') || null;
  const ctaHref = featured ? `#/order/${featured.id}` : '#/agent';

  root.innerHTML = `
  <section class="hero-trade">
    <div class="hero-trade-inner">
      <div class="hero-copy">
        <div class="eyebrow light-eyebrow"><span class="eyebrow-line"></span>OFF-PLATFORM TRADE · SETTLED ON FIBER</div>
        <h1>Protect the money<br>until the goods<br>are <em>proven.</em></h1>
        <p class="hero-lede light">Vouch Trade is hold-invoice settlement for off-platform purchase orders. The importer’s deposit stays locked in their own Fiber channel until an inspector signs PASS and the forwarder attests the B/L + telex release. Cargo clears only on the settlement receipt. Miss the window, and the hold cancels itself while the supplier’s bond pays the importer.</p>
        <div class="hero-ctas">
          ${featured ? `<a class="btn btn-gold btn-lg" href="#/order/${esc(featured.id)}">Open the live protected order <span aria-hidden="true">→</span></a>` : ''}
          <a class="btn btn-outline-light btn-lg" href="#/proof">See the live proof</a>
          <a class="btn btn-outline-light btn-lg" href="/vouch-trade-demo.mp4" target="_blank" rel="noopener">Watch the 3-min film <span aria-hidden="true">▶</span></a>
        </div>
        <ul class="hero-proof-list light">
          <li><i class="tick light"></i>Real hold invoices on <b>CKB Pudge</b></li>
          <li><i class="tick light"></i>Funds encumbered, not wired blind</li>
          <li><i class="tick light"></i>Missed deadline → auto-cancel + bond keysend</li>
        </ul>
      </div>
      <div class="hero-visual">
        <div class="phone-mock">
          <div class="phone-bar"><span class="wa-dot"></span><div><b>Dune Sourcing DMCC</b><small>WhatsApp · sourcing agent</small></div><span class="phone-time">now</span></div>
          <div class="wa-bubble in">
            Ahmed — your <b>$40,000 Shenzhen PO</b> is protected. The <b>30% deposit ($12,000)</b> stays locked in your Fiber channel until inspection passes. Your supplier can see real proof of funds — no screenshot can fake it.
            <div class="wa-link">
              <div><b>vouch-trade.vercel.app</b><small>Protected order · PO-2026-001 · 30% / 70%</small></div>
              <span>Open</span>
            </div>
            <div class="wa-meta">10:42 ✓✓</div>
          </div>
        </div>
        <div class="live-lock-card">
          <div class="lock-head"><span class="live-dot"></span><span>FIBER HOLD · <b>RECEIVED</b></span><span class="lock-tag">STATE FROM NODE, NOT A SCREENSHOT</span></div>
          <div class="lock-amount">$12,000 <small>deposit · 12 Fibt locked</small></div>
          <div class="lock-rows">
            <div><span>Importer channel</span><b>12 Fibt encumbered (held TLC)</b></div>
            <div><span>Supplier spendable</span><b>unchanged — cannot settle without R</b></div>
            <div><span>Payment hash H</span><code class="mono">${esc(shortHash('0x8f2c1a7d4e9b3c6a5d0e8f1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d', 14, 8))}</code></div>
          </div>
          <div class="lock-foot">Releases on <b>signed inspection PASS</b> + sealed production pack</div>
        </div>
        <div class="fake-alert-card"><span class="x">✕</span><div><b>“Payment sent” screenshot</b><small>editable in any image app · no funds moved · no recourse</small></div></div>
      </div>
    </div>
  </section>

  <section class="strip">
    <div class="wrap strip-inner">
      <div class="strip-item"><strong>${counts.milestonesSettled ?? 0}</strong><span>milestones settled with real preimages</span></div>
      <div class="strip-item"><strong>${counts.ghostCancels ?? 0}</strong><span>ghost holds cancelled on real expiry</span></div>
      <div class="strip-item"><strong>${counts.bondSlashes ?? 0}</strong><span>supplier bonds paid via keysend</span></div>
      <div class="strip-item"><strong>${counts.cargoGatesReleased ?? 0}</strong><span>cargo gates cleared on settlement receipts</span></div>
    </div>
  </section>

  <section class="wrap section">
    <div class="section-head">
      <div class="eyebrow">THE PAYMENT PROBLEM</div>
      <h2>Off-platform trade still runs on blind trust.</h2>
      <p>An SMB importer sending a 30–50% advance to an overseas supplier has no bank instrument, no hold and no recourse. They can wire blind (T/T), trust an agent’s commingled account, or buy a letter of credit at 2–5% plus collateral — and 41% of SME trade-finance requests are rejected. The release event already exists: pre-shipment inspection, commercial invoice, house B/L, telex release. Vouch binds payment to it.</p>
    </div>
    <div class="stat-grid">
      <div class="stat-card"><b>$34.8T</b><span>cross-border B2B flows — the largest payment pool in the world</span></div>
      <div class="stat-card"><b>41%</b><span>of SME trade-finance requests rejected; $2.5T trade-finance gap</span></div>
      <div class="stat-card"><b>2–5%</b><span>cost of a letter of credit, plus collateral and weeks of delay</span></div>
      <div class="stat-card"><b>$3.0B</b><span>BEC / payment-diversion losses reported in 2025; only 22% recover most of it</span></div>
    </div>
    <p class="source-note">Public research figures: cross-border B2B flow estimates (FXC 2025); ADB 2025 trade finance gaps survey; AFP 2025 payments fraud survey; IC3 2025. Full citations in the proof console and docs.</p>
  </section>

  <section class="section section-dark">
    <div class="wrap">
      <div class="section-head light">
        <div class="eyebrow">ONE ORDER · TWO MILESTONES · ONE RELEASE GATE</div>
        <h2>The trade document workflow is the release condition.</h2>
        <p>Every milestone is a real SHA-256 hold invoice on Fiber. The importer holds the secret. The supplier seals documents under a key that is released only on settlement. Inspector and forwarder attestations gate the release.</p>
      </div>
      <div class="flow-grid">
        <article class="flow-card">
          <div class="flow-step">01 · DEPOSIT</div>
          <h3>Importer funds 30%.</h3>
          <p>A hold invoice is created on <code>H₁ = SHA-256(R₁)</code>. When paid, <code>get_invoice → Received</code>: the deposit is encumbered in the importer’s channel, not sent to the factory. The supplier portal shows real proof of funds.</p>
          <div class="card-mono">new_invoice(payment_hash=H₁, sha256) → Received</div>
        </article>
        <article class="flow-card">
          <div class="flow-step">02 · INSPECTION</div>
          <h3>Inspector PASS → pack sealed → R₁ reveal.</h3>
          <p>An inspector signs a PASS certificate. The supplier seals the inspection certificate, invoice and packing list with a fresh key <code>K₁</code> and a signed commitment. The importer verifies, reveals <code>R₁</code>, and <code>settle_invoice</code> moves the deposit as the documents decrypt.</p>
          <div class="card-mono">AES-256-GCM(K₁) + ECDSA commitment → settle_invoice(H₁, R₁)</div>
        </article>
        <article class="flow-card">
          <div class="flow-step">03 · BALANCE + B/L</div>
          <h3>70% held until B/L &amp; telex release.</h3>
          <p>The importer funds the balance hold on <code>H₂</code>. The forwarder signs the house B/L + telex release attestation. The supplier seals the shipping pack with <code>K₂</code>; the importer reveals <code>R₂</code> and <code>settle_invoice</code> releases the balance and the documents.</p>
          <div class="card-mono">settle_invoice(H₂, R₂) → Paid / Success</div>
        </article>
        <article class="flow-card">
          <div class="flow-step">04 · CARGO GATE</div>
          <h3>Telex releases only on the receipt.</h3>
          <p>The forwarder portal stays <b>LOCKED</b> until the gateway verifies the balance settlement receipt: invoice <code>Paid</code>, payment <code>Success</code>, preimage matches <code>H₂</code>. Withholding <code>R₂</code> leaves the cargo gate closed — self-defeating at the decisive milestone.</p>
          <div class="card-mono">cargoGate: locked → authorized → telex &amp; cargo released</div>
        </article>
      </div>
    </div>
  </section>

  <section class="wrap section">
    <div class="section-head">
      <div class="eyebrow">WHEN IT GOES WRONG</div>
      <h2>The hold cancels itself. The bond actually pays.</h2>
    </div>
    <div class="three-grid">
      <article class="feature-card">
        <div class="card-num">Ghost</div>
        <h3>Missed inspection deadline</h3>
        <p>At the real wall-clock deadline with no sealed production pack, <code>cancel_invoice(H₁)</code> returns the deposit to the importer’s channel — no reverse payment, no refund ticket. The supplier’s bond pays the importer via a real Fiber keysend.</p>
      </article>
      <article class="feature-card">
        <div class="card-num">Fail</div>
        <h3>Inspection fails</h3>
        <p>The inspector signs a FAIL certificate instead of PASS. The deposit hold cancels itself, the balance invoice is closed, and the supplier’s bond is slashed to the importer. The signed failure certificate is public evidence for the dispute.</p>
      </article>
      <article class="feature-card">
        <div class="card-num">Withheld</div>
        <h3>Supplier withholds the key</h3>
        <p>Settlement proves the importer paid; the commitment and <code>H<sub>K</sub></code> prove what was sealed. If the supplier does not release <code>K</code> after the grace period, the importer claims the bond in one click — a real keysend payout.</p>
      </article>
    </div>
  </section>

  <section class="wrap section">
    <div class="section-head split-head">
      <div>
        <div class="eyebrow">LIVE ORDERS</div>
        <h2>Real protected orders on Pudge testnet.</h2>
      </div>
      <a class="btn btn-outline" href="#/agent">Open agent workspace</a>
    </div>
    ${activeCount.length || orders.length ? `
    <div class="order-cards">
      ${orders.slice(0, 3).map((o) => {
        const amount = o.milestones?.[0]?.status !== 'not_created' ? o.totalFibt : o.totalFibt;
        return `
        <a class="order-card" href="#/order/${esc(o.id)}">
          <div class="order-card-top"><span class="mono">${esc(o.poNumber)}</span><span class="pill ${phasePill(o)}">${esc(phaseLabel(o))}</span></div>
          <h3>${esc(o.title)}</h3>
          <p class="order-card-parties">${esc(o.importer.company)} <span>←</span> ${esc(o.supplier.name)}</p>
          <div class="order-card-meta"><b>$${o.usdTotal.toLocaleString()}</b><span>${o.depositPct}% / ${100 - o.depositPct}% · ${o.totalFibt} Fibt</span><span>bond ${o.bond.units} Fibt</span></div>
        </a>`;
      }).join('')}
    </div>` : `
    <div class="empty-card">No orders yet. <a href="#/agent">Create the first protected order →</a></div>`}
  </section>

  <section class="section section-dark">
    <div class="wrap agent-band">
      <div>
        <div class="eyebrow">FOR SOURCING AGENTS &amp; FREIGHT FORWARDERS</div>
        <h2>You already own the relationship and control the documents. Vouch makes you the trust layer.</h2>
        <p>Drop a protected-order link in WhatsApp or email. Your buyer funds the deposit in their own channel; your supplier sees real proof of funds; your inspector and forwarder desks sign the release documents; the cargo gate clears only on settlement. White-label the workspace, keep 35% of the fee, and hand your SMB clients protection no bank or payment link gives them.</p>
        <div class="agent-stats-row">
          <div><b>0.5–1%</b><span>+ flat fee per milestone · $99–149 minimum per PO</span></div>
          <div><b>$250–$600</b><span>revenue on a $40k order — vs cents on a paid DM</span></div>
          <div><b>35%</b><span>agent fee share on every protected order</span></div>
        </div>
      </div>
      <div class="agent-cta-box">
        <div class="agent-cta-eyebrow">DUNE SOURCING DMCC · DEMO AGENT</div>
        <h3>Create and share a protected order in under a minute.</h3>
        <a class="btn btn-gold btn-lg" href="#/agent">Open the agent desk <span aria-hidden="true">→</span></a>
        <p class="form-fine light">Testnet demo: Fibt has no real-money value; 1 Fibt = $1,000 demo notional. Mainnet settlement uses USD stablecoin via a licensed PSP.</p>
      </div>
    </div>
  </section>

  <section class="wrap section">
    <div class="cta-banner">
      <div>
        <div class="eyebrow">VERIFY, DON’T TRUST</div>
        <h2>Every state is an RPC fact.</h2>
        <p>Hold invoices, sealed commitments, attestor signatures, settlement preimages, cancel evidence, keysend bond payouts and cargo-gate receipts — all published with raw RPC logs and channel balance snapshots.</p>
      </div>
      <div class="cta-actions">
        <a class="btn btn-dark btn-lg" href="#/proof">Open live proof</a>
        <a class="btn btn-outline btn-lg" href="/vouch-trade-demo.mp4" target="_blank" rel="noopener">Watch the demo film</a>
      </div>
    </div>
  </section>`;
}
