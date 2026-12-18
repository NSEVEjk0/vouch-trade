export async function renderHow(root) {
  root.innerHTML = `
  <section class="wrap section narrow-wide">
    <div class="page-head">
      <div class="eyebrow">PROTOCOL</div>
      <h1>Payment that releases on proven fulfilment.</h1>
      <p>Off-platform trade already produces the proof: pre-shipment inspection, commercial invoice, packing list, house B/L and telex release. Vouch Trade binds a real Fiber hold invoice to those artefacts so the importer’s money moves only when the goods are proven — and returns automatically when they are not.</p>
    </div>

    <div class="proto-diagram">
      <div class="proto-col">
        <div class="proto-kicker">IMPORTER BROWSER</div>
        <div class="proto-box strong"><span class="mono">R₁, R₂</span><small>two independent 32-byte secrets generated at acceptance; never sent until reveal</small></div>
        <div class="proto-arrow">↓ SHA-256</div>
        <div class="proto-box"><span class="mono">H₁, H₂</span><small>sent to gateway; one per milestone</small></div>
        <div class="proto-box"><span class="mono">Reveal R₁ after inspection</span><small>only after signature + commitment verify</small></div>
        <div class="proto-box"><span class="mono">Reveal R₂ after B/L</span><small>withholding keeps cargo gate locked</small></div>
      </div>
      <div class="proto-col">
        <div class="proto-kicker">FIBER / CKB PUDGE</div>
        <div class="proto-box"><span class="mono">new_invoice(payment_hash=H, sha256)</span><small>two real hold invoices issued at acceptance</small></div>
        <div class="proto-arrow">↓ importer pays milestone</div>
        <div class="proto-box warn"><span class="mono">get_invoice → Received</span><small>funds held as TLC in importer channel; supplier spendable unchanged</small></div>
        <div class="proto-arrow">↓ reveal secret</div>
        <div class="proto-box good"><span class="mono">settle_invoice(H, R) → Paid</span><small>funds move atomically with document unlock</small></div>
        <div class="proto-box slash"><span class="mono">cancel_invoice(H) → Cancelled</span><small>real deadline missed or inspection failed · no reverse payment</small></div>
        <div class="proto-box"><span class="mono">keysend bond</span><small>supplier node → importer node on ghost/fail/withheld key</small></div>
      </div>
      <div class="proto-col">
        <div class="proto-kicker">SUPPLIER · ATTESTORS · FORWARDER</div>
        <div class="proto-box"><span class="mono">Inspector PASS / FAIL</span><small>signed attestation bound to order + milestone</small></div>
        <div class="proto-box"><span class="mono">Forwarder B/L + telex</span><small>signed attestation required to seal shipping pack</small></div>
        <div class="proto-box"><span class="mono">K₁ / K₂ + AES-256-GCM</span><small>supplier browser encrypts pack; K stays on device until release</small></div>
        <div class="proto-box"><span class="mono">ECDSA seal commitment</span><small>binds ciphertext hash, H_K, attestation digest, docs digest</small></div>
        <div class="proto-box good"><span class="mono">Cargo gate → released</span><small>flips only after settlement receipt verified (Paid / Success / preimage)</small></div>
      </div>
    </div>

    <div class="section-head left">
      <h2>Lifecycle</h2>
    </div>
    <div class="table-wrap">
      <table class="protocol-table">
        <thead><tr><th>Stage</th><th>What is true on Fiber</th><th>Who can move it forward</th></tr></thead>
        <tbody>
          <tr><td><span class="pill pill-muted">draft</span></td><td>Terms pinned by the agent. No invoice yet.</td><td>Importer reviews and accepts: browser generates R₁, R₂ → gateway issues two SHA-256 hold invoices.</td></tr>
          <tr><td><span class="pill pill-muted">awaiting deposit</span></td><td>Two Open hold invoices on H₁ (deposit) and H₂ (balance).</td><td>Importer pays the deposit hold (own wallet or labelled demo wallet).</td></tr>
          <tr><td><span class="pill pill-warn">deposit held</span></td><td><code>get_invoice(H₁) = Received</code>. Deposit TLC held in importer channel. Inspection window runs on the wall clock.</td><td>Inspector signs PASS certificate (or FAIL, which cancels the hold and slashes the bond). Supplier seals production pack.</td></tr>
          <tr><td><span class="pill pill-info">production pack sealed</span></td><td>Still <code>Received</code>. AES-GCM ciphertext, H_K, attestation digest and docs digest committed under ECDSA signature.</td><td>Importer verifies signature + hashes and reveals R₁ → <code>settle_invoice(H₁, R₁)</code>.</td></tr>
          <tr><td><span class="pill pill-good">deposit settled</span></td><td>Invoice Paid; payment Success with preimage. Supplier releases K₁; pack decrypts in importer browser.</td><td>Importer funds balance hold on H₂; supplier starts shipment.</td></tr>
          <tr><td><span class="pill pill-warn">balance held</span></td><td><code>get_invoice(H₂) = Received</code>. Shipping-docs window runs.</td><td>Forwarder signs house B/L + telex release attestation. Supplier seals shipping pack.</td></tr>
          <tr><td><span class="pill pill-info">shipping pack sealed</span></td><td>Still <code>Received</code>. Shipping pack committed.</td><td>Importer reveals R₂ → <code>settle_invoice(H₂, R₂)</code>.</td></tr>
          <tr><td><span class="pill pill-good">cargo release</span></td><td>Balance Paid / Success verified by gateway; settlement receipt recorded; cargo gate <b>authorized</b>.</td><td>Forwarder releases telex &amp; cargo from the forwarder desk (TMS webhook in production).</td></tr>
          <tr><td><span class="pill pill-good">completed</span></td><td>Cargo gate released; both milestones settled; documents decrypted by importer.</td><td>Reputation and evidence updated.</td></tr>
          <tr><td><span class="pill pill-slash">cancelled / failed</span></td><td>Deadline passed or inspection FAILED → <code>cancel_invoice</code> at Received; invoice Cancelled, payment Failed/InvoiceCancelled, no reverse payment. Bond keysend paid importer.</td><td>Importer can also cancel before any pack is sealed (no bond slash).</td></tr>
        </tbody>
      </table>
    </div>

    <div class="faq-grid">
      <article class="faq-card">
        <h3>Why buyer-held preimages work in trade</h3>
        <p>In consumer escrow the buyer can receive goods and withhold the secret. In trade, the decisive milestone is the house B/L and telex release: the forwarder will not release cargo without the verified settlement receipt, and the importer will not receive cargo without releasing the balance. Withholding R₂ is self-defeating at the gate.</p>
      </article>
      <article class="faq-card">
        <h3>What stops the supplier or gateway from settling early?</h3>
        <p>Neither has the preimage. The hold invoice is created on H = SHA-256(R) with the explicit <code>sha256</code> hash algorithm; the supplier node can only move funds via <code>settle_invoice(H, R)</code>, and R lives only in the importer’s browser until the importer reveals it after a signed commitment exists.</p>
      </article>
      <article class="faq-card">
        <h3>What do the attestor signatures actually cover?</h3>
        <p>The inspector’s PASS/FAIL certificate and the forwarder’s B/L + telex attestation are canonical JSON statements hashed into a signed ECDSA payload bound to the order and milestone. Their payloads are hashed into the supplier’s seal commitment, so the encrypted pack is cryptographically tied to the signed attestations.</p>
      </article>
      <article class="faq-card">
        <h3>What if the supplier never ships or fabricates documents?</h3>
        <p>If no committed pack exists by the deadline, the hold cancels itself and the supplier bond is paid to the importer. If a pack is committed with a forged attestation, signature verification fails and the importer does not reveal; the attestor’s signed statement and timestamp identify who attested what, and the bond claim/reputation records the slash.</p>
      </article>
      <article class="faq-card">
        <h3>Why is money in the importer’s channel safe for the supplier?</h3>
        <p>Once the invoice reaches <code>Received</code>, the TLC is encumbered; the importer cannot spend that capacity elsewhere. The supplier sees a real node state, not a screenshot. If the importer withholds release after a valid pack, cargo stays locked and the signed evidence protects the supplier’s claim.</p>
      </article>
      <article class="faq-card">
        <h3>What is honest about this testnet build?</h3>
        <p>Payments, holds, settles, cancels, keysends, encryption and signatures are real on CKB Pudge testnet in Fibt (no real-money value; 1 Fibt = $1,000 demo notional). Demo counterparties and role desks are labelled. The supplier bond is an operator-backed testnet reserve paid by real keysend — not yet a trustless CKB cell script. Mainnet needs stablecoin/fiat rails, KYB/AML and licensing, which are explicitly not built yet. See the <a href="#/proof">live proof page</a>.</p>
      </article>
    </div>

    <div class="cta-banner">
      <div>
        <div class="eyebrow">SEE IT LIVE</div>
        <h2>Real holds, sealed packs, a cargo gate, and a real slash.</h2>
        <p>The proof console publishes every RPC call, balance snapshot, attestation, commitment, preimage and keysend payout.</p>
      </div>
      <div class="cta-actions">
        <a class="btn btn-dark btn-lg" href="#/proof">Open live proof</a>
        <a class="btn btn-outline btn-lg" href="#/agent">Agent workspace</a>
      </div>
    </div>
  </section>`;
}
