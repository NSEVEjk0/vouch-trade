import { api } from '../lib/api.js';
import {
  esc, shortHash, fmtTime, fmtClock, statusClass, copyButton, bindCopyButtons,
  loadLocal, saveLocal, removeLocal, toast, shannons,
} from '../lib/ui.js';
import {
  newSecret, sha256Hex, encryptBundle, decryptBundle, verifySealCommitment, verifyAttestation,
} from '../lib/crypto.js';
import { phaseLabel, phasePill } from './home.js';

const MS_LABEL = { not_created: 'Not issued', awaiting_payment: 'Awaiting payment', held: 'Funds held', sealed: 'Docs sealed', settled: 'Settled', cancelled: 'Cancelled', expired_unpaid: 'Expired' };
const MS_PILL = { not_created: 'pill-muted', awaiting_payment: 'pill-muted', held: 'pill-warn', sealed: 'pill-info', settled: 'pill-good', cancelled: 'pill-slash', expired_unpaid: 'pill-muted' };
const ROLE_LABEL = { importer: 'Importer', supplier: 'Supplier desk', inspector: 'Inspector desk', forwarder: 'Forwarder desk' };

function msPill(m) {
  if (m.status === 'cancelled' && !m.cancelReason?.startsWith('ghost') && m.cancelReason !== 'inspection_failed') return 'pill-muted';
  return MS_PILL[m.status] || 'pill-muted';
}
function msLabel(m) {
  if (m.status === 'cancelled') {
    if (m.cancelReason === 'ghost_deadline') return 'Cancelled · ghost · bond slashed';
    if (m.cancelReason === 'inspection_failed') return 'Cancelled · inspection failed · bond slashed';
    return 'Cancelled · funds returned';
  }
  return MS_LABEL[m.status] || m.status;
}
function badge(ok, label) {
  return `<span class="verify-badge ${ok ? 'ok' : 'bad'}"><i>${ok ? '✓' : '✕'}</i>${esc(label)}</span>`;
}
function money(usd) { return `$${Number(usd).toLocaleString()}`; }

function roleBar(order, role) {
  const tabs = ['importer', 'supplier', 'inspector', 'forwarder'];
  return `
  <div class="role-bar">
    <div class="role-bar-info">
      <span class="demokicker">ROLE VIEW · TESTNET DEMO</span>
      <span class="role-note">No production auth on testnet; each side controls its own secrets on its own device.</span>
    </div>
    <div class="role-tabs">
      ${tabs.map((r) => `<a class="role-tab ${role === r ? 'active' : ''}" href="#/order/${esc(order.id)}${r === 'importer' ? '' : '/' + r}">${ROLE_LABEL[r]}</a>`).join('')}
    </div>
  </div>`;
}

function orderHeader(order) {
  return `
  <div class="order-head-card">
    <div class="order-head-top">
      <div>
        <div class="eyebrow" style="margin-bottom:8px">PROTECTED PURCHASE ORDER · ${esc(order.poNumber)}</div>
        <h1>${esc(order.title)}</h1>
        <p class="order-goods">${esc(order.goods)}</p>
      </div>
      <div class="order-head-right">
        <span class="pill ${phasePill(order)}">${esc(phaseLabel(order))}</span>
        <div class="order-id mono">${esc(order.id)}</div>
      </div>
    </div>
    <div class="party-strip">
      <div class="party"><span class="party-role">IMPORTER · BUYER</span><b>${esc(order.importer.company)}</b><small>${esc(order.importer.name)} · ${esc(order.importer.city)} · ${esc(order.importer.kyb || 'KYB verified (demo)')}</small></div>
      <div class="party-arrow">protected order →</div>
      <div class="party"><span class="party-role">SUPPLIER · SELLER</span><b>${esc(order.supplier.name)}</b><small>${esc(order.supplier.city)} · ${esc(order.supplier.kyb || 'KYB verified (demo)')} · node ${esc(shortHash(order.supplier.nodePubkey, 8, 6))}</small></div>
      <div class="party money-party"><span class="party-role">PO VALUE</span><b>${money(order.usdTotal)}</b><small>${order.totalFibt} Fibt testnet notional · ${order.depositPct}% / ${100 - order.depositPct}% · ${esc(order.incoterm)}</small></div>
    </div>
    <div class="order-terms-row">
      <span><b>${order.milestones[0].fibt} Fibt</b> deposit on inspection PASS</span>
      <span><b>${order.milestones[1].fibt} Fibt</b> balance on B/L + telex release</span>
      <span><b>${order.bond.units} Fibt</b> supplier bond at stake${order.bond.status === 'slashed' ? ' · <span class="text-slash">slashed</span>' : ''}</span>
      <span>Agent <b>${esc(order.agent?.company || 'Dune Sourcing DMCC')}</b></span>
    </div>
  </div>`;
}

function timeline(m, order) {
  const held = m.heldAt;
  const sealed = m.sealedAt;
  const settled = m.status === 'settled';
  const released = !!m.releaseKey;
  const dead = m.status === 'cancelled' || m.status === 'expired_unpaid';
  const ghost = m.status === 'cancelled' && (m.cancelReason === 'ghost_deadline' || m.cancelReason === 'inspection_failed');
  const cls = (done, active, failed) => failed ? 'failed' : done ? 'done' : active ? 'active' : '';
  const attType = m.index === 0 ? 'inspection_pass' : 'bl_telex';
  const att = (m.attestations || []).find((a) => a.type === attType);
  const attName = m.index === 0 ? 'Inspection PASS signed by inspector' : 'B/L + telex release signed by forwarder';
  const sealName = m.index === 0 ? 'Production pack sealed & committed' : 'Shipping pack sealed & committed';
  const steps = [
    { title: `${m.index === 0 ? 'Deposit' : 'Balance'} hold invoice issued`, cls: 'done', body: `Importer’s browser generated secret <code>R${m.index + 1}</code> and sent only <code>H${m.index + 1} = SHA-256(R${m.index + 1})</code>. The supplier node issued a SHA-256 hold invoice it cannot settle alone.`, meta: m.paymentHash ? `H${m.index + 1} ${shortHash(m.paymentHash, 14, 10)} ${copyButton(m.paymentHash, 'Copy H')}` : 'Awaiting importer acceptance.' },
    { title: `Funds held — ${m.fibt} Fibt encumbered`, cls: cls(held, m.status === 'awaiting_payment', false), body: held ? `${m.fibt} Fibt is held in the importer’s Fiber channel as a TLC. The supplier’s spendable balance is unchanged; they see real proof of funds, not a screenshot.` : m.status === 'awaiting_payment' ? 'Waiting for the importer to pay the hold invoice. The milestone clock starts at Received.' : 'No funds held.', meta: held ? `held ${esc(fmtTime(m.heldAt))} · deadline ${esc(fmtTime(m.deadlineAt))}` : '' },
    { title: attName, cls: cls(!!att, held && !sealed && !dead && !att, ghost), body: att ? `Signed by <b>${esc(att.signerName)}</b> at ${esc(fmtTime(att.at))}. Signature verified in the browser against the gateway identity.` : m.index === 0 ? 'The inspector verifies quantity, quality and packaging and signs a PASS (or FAIL) certificate.' : 'The forwarder confirms the house B/L and telex release before shipment documents are sealed.', meta: att ? `attestation ${esc(att.id)} · ECDSA P-256` : '' },
    { title: sealName, cls: cls(sealed, !!att && held && !sealed && !dead, ghost), body: sealed ? `Supplier’s browser encrypted the document pack with a fresh key <code>K${m.index + 1}</code>; only ciphertext, <code>H<sub>K</sub></code> and a signed commitment were published.` : ghost ? (m.cancelReason === 'inspection_failed' ? 'Inspection failed — no pack sealed. The hold was cancelled and the bond slashed.' : 'The deadline passed with no sealed pack. The hold was cancelled and the bond paid.') : 'Waiting for the supplier to seal the pack before the deadline.', meta: sealed ? `sealed ${esc(fmtTime(m.sealedAt))} · C ${shortHash(m.commitment?.ciphertextHash, 12, 8)}` : '' },
    { title: `Importer reveals R${m.index + 1} — ${m.fibt} Fibt settled`, cls: cls(settled, m.status === 'sealed', ghost), body: settled ? `<code>settle_invoice(H${m.index + 1}, R${m.index + 1})</code> released ${m.fibt} Fibt to the supplier. Documents decrypt once the supplier releases <code>K${m.index + 1}</code>.` : ghost ? 'Never settled. <code>cancel_invoice</code> returned the funds with no reverse payment.' : m.status === 'sealed' ? 'Documents are sealed and committed. Verify and reveal to settle.' : 'Happens after a sealed, committed pack exists.', meta: settled ? `settled ${esc(fmtTime(m.settledAt))} · payment ${esc(m.payment?.status || 'Success')}` : (ghost ? `cancelled ${esc(fmtTime(m.cancelledAt))}` : '') },
    { title: `Supplier releases K${m.index + 1} — documents decrypt`, cls: cls(released, settled && !released, false), body: released ? 'The supplier released the document key. The browser verified SHA-256(K) = H_K, decrypted the pack, and checked the signed commitment.' : settled ? 'Payment settled. Waiting for the supplier to release the document key; after the grace period the importer can claim the bond.' : ghost ? 'No documents to unlock. Cancellation and bond payout are the remedy.' : 'Documents unlock after settlement.', meta: released ? `key released ${esc(fmtTime(m.keyReleasedAt))}` : '' },
  ];
  return `<ol class="timeline">${steps.map((s, i) => `<li class="tl-step ${s.cls}"><div class="tl-marker">${s.cls === 'done' ? '✓' : s.cls === 'failed' ? '×' : i + 1}</div><div class="tl-body"><h4>${esc(s.title)}</h4><p>${s.body}</p>${s.meta ? `<div class="tl-meta">${s.meta}</div>` : ''}</div></li>`).join('')}</ol>`;
}

function attestationCard(att, m) {
  if (!att) return '';
  const data = att.data || {};
  const isInspection = att.type === 'inspection_pass' || att.type === 'inspection_fail';
  const rows = isInspection
    ? [
        ['Verdict', att.verdict], ['Inspector', att.signerName],
        ['Checklist', Object.entries(data.checklist || {}).map(([k, v]) => `${v ? '✓' : '✕'} ${k}`).join(' · ')],
        ['Notes', data.notes || '—'],
      ]
    : [
        ['Attestation', 'House B/L + telex release'],
        ['Forwarder', att.signerName],
        ['B/L number', data.blNumber || '—'],
        ['Vessel / voyage', `${data.vessel || '—'} · ${data.voyage || '—'}`],
        ['Ports', `${data.portOfLoading || '—'} → ${data.portOfDischarge || '—'}`],
        ['Containers', data.containers || '—'],
      ];
  return `
  <div class="attest-card ${att.type === 'inspection_fail' ? 'attest-fail' : ''}">
    <div class="attest-head"><div><span class="attest-tag">${isInspection ? (att.verdict === 'PASS' ? 'INSPECTION CERTIFICATE · PASS' : 'INSPECTION CERTIFICATE · FAIL') : 'FORWARDER ATTESTATION · B/L + TELEX RELEASE'}</span><b>${esc(att.signerName)}</b></div><span class="att-id mono">${esc(att.id)}</span></div>
    <div class="attest-grid">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
    <div class="attest-foot"><span>Signed ${esc(fmtTime(att.at))} · ECDSA P-256</span><code class="mono">${esc(shortHash(att.signature, 18, 8))}</code></div>
    <div class="verify-row" id="att-verify-${m.index}-${esc(att.id)}"><span class="verify-pending">Verifying attestation signature…</span></div>
  </div>`;
}

function sealedBlock(order, m) {
  if (!m.ciphertext || !m.commitment) return '';
  const c = m.commitment;
  const ct = m.ciphertext.ciphertextB64 || '';
  const docs = (m.docTypes || c.docTypes || []).map((d) => `<span class="doc-chip">${esc(d)}</span>`).join('');
  return `
  <div class="sealed-pack">
    <div class="sealed-head"><span class="card-eyebrow">SEALED ${m.index === 0 ? 'PRODUCTION' : 'SHIPPING'} PACK · ${m.ciphertext.bytes} BYTES CIPHERTEXT</span><span class="sealed-chip">AES-256-GCM</span></div>
    <div class="doc-chips">${docs}</div>
    <div class="cipher-preview mono">${esc(ct.slice(0, 150))}${ct.length > 150 ? '…' : ''}</div>
    <div class="commit-grid">
      <div><span>Ciphertext hash</span><code class="mono">${esc(shortHash(c.ciphertextHash, 16, 10))}</code></div>
      <div><span>Key hash H<sub>K</sub></span><code class="mono">${esc(shortHash(c.hK, 16, 10))}</code></div>
      <div><span>Attestations digest</span><code class="mono">${esc(shortHash(c.attestationsDigest, 16, 10))}</code></div>
      <div><span>Commitment signature</span><code class="mono">${esc(shortHash(c.signature, 16, 10))}</code></div>
    </div>
    <div class="verify-row" id="seal-verify-${m.index}"><span class="verify-pending">Verifying signed commitment in your browser…</span></div>
  </div>`;
}

function docsHtml(bundle) {
  if (!bundle) return '';
  const d = bundle.documents || {};
  const cards = [];
  if (d.inspectionCertificate) {
    const ic = d.inspectionCertificate;
    cards.push(`<div class="doc-card"><div class="doc-kind">INSPECTION CERTIFICATE</div><h4>${esc(ic.verdict)} · ${esc(ic.signer)}</h4><div class="doc-kv">${Object.entries(ic.checklist || {}).map(([k, v]) => `<div><span>${v ? '✓' : '✕'} ${esc(k)}</span></div>`).join('')}</div><p class="doc-note">${esc(ic.notes || '')}</p><small>Signed ${esc(fmtTime(ic.issuedAt))} · attestation verified</small></div>`);
  }
  if (d.commercialInvoice) {
    const ci = d.commercialInvoice;
    cards.push(`<div class="doc-card"><div class="doc-kind">COMMERCIAL INVOICE</div><h4>${esc(ci.invoiceNo || '—')}</h4><div class="doc-kv"><div><span>Amount</span><b>${esc(ci.amount || '')}</b></div><div><span>Incoterm</span><b>${esc(ci.incoterm || '')}</b></div><div><span>Seller</span><b>${esc(ci.seller || '')}</b></div><div><span>Buyer</span><b>${esc(ci.buyer || '')}</b></div></div><small>Issued ${esc(fmtTime(ci.issuedAt))}</small></div>`);
  }
  if (d.packingList) {
    const pl = d.packingList;
    cards.push(`<div class="doc-card"><div class="doc-kind">PACKING LIST</div><h4>${esc(pl.cartons || '—')} cartons · ${esc(pl.quantity || '—')}</h4><div class="doc-kv"><div><span>Gross weight</span><b>${esc(pl.grossWeightKg || '—')}</b></div><div><span>Description</span><b>${esc(pl.description || '')}</b></div></div></div>`);
  }
  if (d.billOfLading) {
    const bl = d.billOfLading;
    cards.push(`<div class="doc-card"><div class="doc-kind">HOUSE BILL OF LADING</div><h4>${esc(bl.blNumber || '—')}</h4><div class="doc-kv"><div><span>Vessel / voyage</span><b>${esc(bl.vessel || '—')} · ${esc(bl.voyage || '—')}</b></div><div><span>Ports</span><b>${esc(bl.portOfLoading || '—')} → ${esc(bl.portOfDischarge || '—')}</b></div><div><span>Containers</span><b>${esc(bl.containers || '—')}</b></div><div><span>Issued</span><b>${esc(fmtTime(bl.issuedAt))}</b></div></div></div>`);
  }
  if (d.telexRelease) {
    const tr = d.telexRelease;
    cards.push(`<div class="doc-card"><div class="doc-kind">TELEX RELEASE</div><h4>Authorized on settlement receipt</h4><p class="doc-note">${esc(tr.terms || '')}</p><small>Issued ${esc(fmtTime(tr.issuedAt))}</small></div>`);
  }
  return `<div class="doc-grid">${cards.join('')}</div>`;
}

function milestoneCard(order, m, role) {
  const idx = m.index;
  const ghost = m.status === 'cancelled' && (m.cancelReason === 'ghost_deadline' || m.cancelReason === 'inspection_failed');
  const attType = requiredAtt(m);
  const att = (m.attestations || []).find((a) => a.type === attType);
  const inspectFail = (m.attestations || []).find((a) => a.type === 'inspection_fail');
  const docsHref = `#/order/${esc(order.id)}${role === 'importer' ? '' : '/' + role}`;
  void docsHref;
  return `
  <section class="card milestone-card" data-ms="${idx}">
    <div class="ms-head">
      <div>
        <div class="card-eyebrow">MILESTONE ${idx + 1} · ${idx === 0 ? 'DEPOSIT' : 'BALANCE'}</div>
        <h2>${esc(m.label)}</h2>
        <p class="ms-desc">${esc(m.description)}</p>
      </div>
      <div class="ms-amount-box"><b>${money(m.usd)}</b><span>${m.fibt} Fibt</span><span class="pill ${msPill(m)}">${esc(msLabel(m))}</span></div>
    </div>

    ${m.paymentHash ? `
    <div class="ms-holds-row">
      <div><span>Payment hash H${idx + 1}</span><code class="mono">${esc(shortHash(m.paymentHash, 16, 10))}</code>${copyButton(m.paymentHash, 'Copy')}</div>
      <div><span>Invoice status</span><b>${esc(m.invoiceFinalStatus || m.invoiceStatus || (m.status === 'settled' ? 'Paid' : '—'))}</b></div>
      <div><span>Payment result</span><b>${m.payment?.status ? `${esc(m.payment.status)}${m.payment.failedError ? ` · ${esc(m.payment.failedError)}` : ''}` : '—'}</b></div>
      <div><span>Deadline</span><b>${m.deadlineAt ? esc(fmtTime(m.deadlineAt)) : 'starts at Received'}</b></div>
    </div>` : ''}

    ${attestationCard(att, m)}
    ${inspectFail && !att ? attestationCard(inspectFail, m) : ''}

    ${m.ciphertext && m.commitment ? sealedBlock(order, m) : ''}

    ${m.status === 'settled' && m.releaseKey ? `
      <div class="docs-wrap">
        <div class="docs-head"><span class="card-eyebrow">UNLOCKED DOCUMENT PACK</span><span class="verified-chip">VERIFIED &amp; DECRYPTED</span></div>
        <div class="verify-row" id="doc-verify-${idx}"></div>
        <div id="docs-${idx}"><div class="muted">Decrypting document pack in your browser…</div></div>
      </div>` : ''}
    ${m.status === 'settled' && !m.releaseKey ? `<div class="notice-box">Payment settled · waiting for the supplier to release the document key K${idx + 1}.${role === 'importer' ? ` <a href="#/order/${esc(order.id)}/supplier">Open supplier desk</a>` : ''}</div>` : ''}

    ${ghost ? `
    <div class="auto-refund">
      <div class="card-eyebrow">AUTO-REFUND PROOF · ${m.cancelReason === 'inspection_failed' ? 'INSPECTION FAILED' : 'GHOSTED DEADLINE'}</div>
      <h3>${m.cancelReason === 'inspection_failed' ? 'Inspection failed. The deposit hold cancelled itself.' : 'The deadline passed with no sealed pack. The hold cancelled itself.'}</h3>
      <div class="ghost-grid">
        <div><span>Invoice status</span><b>Cancelled</b><small>cancel_invoice(H${idx + 1}) at Received</small></div>
        <div><span>Importer payment</span><b>${esc(m.payment?.status || 'Failed')} · ${esc(m.payment?.failedError || 'InvoiceCancelled')}</b><small>get_payment result</small></div>
        <div><span>Principal</span><b>${m.fibt} Fibt returned</b><small>no reverse payment; capacity restored</small></div>
        <div><span>Bond payout</span><b>${order.bond.status === 'slashed' ? `${order.bond.units} Fibt paid` : 'processing…'}</b><small>${order.bond.status === 'slashed' && order.bond.slashes[0] ? `keysend ${shortHash(order.bond.slashes[0].paymentHash, 10, 6)}` : 'real keysend from supplier node'}</small></div>
      </div>
    </div>` : ''}

    <div class="ms-timeline-wrap">${timeline(m, order)}</div>

    ${role === 'importer' ? importerActions(order, m) : ''}
    ${role === 'supplier' ? supplierActions(order, m) : ''}
    ${role === 'inspector' && idx === 0 ? inspectorActions(order, m) : ''}
    ${role === 'forwarder' && idx === 1 ? forwarderAttestActions(order, m) : ''}
  </section>`;
}

function requiredAtt(m) { return m.index === 0 ? 'inspection_pass' : 'bl_telex'; }

function importerActions(order, m) {
  const idx = m.index;
  const c = order.computed || {};
  let html = '<div class="ms-actions">';
  if (m.status === 'awaiting_payment') {
    if (idx === 1 && order.milestones[0].status !== 'settled') {
      html += `<div class="notice-box">The balance hold becomes payable after the deposit settles and inspection passes.</div>`;
    } else {
      html += `
      <div class="pay-hold-box">
        <div><div class="card-eyebrow">FUND ${idx === 0 ? 'DEPOSIT' : 'BALANCE'} HOLD</div><div class="pay-amount">${m.fibt} <span>Fibt · ${money(m.usd)} notional</span></div></div>
        <button class="btn btn-dark btn-lg" id="pay-btn-${idx}"><span>Pay ${m.fibt} Fibt from testnet demo wallet</span></button>
      </div>
      <p class="disclosure"><b>Testnet demo wallet:</b> a real Fiber payment on CKB Pudge from an operator-funded testnet node, clearly labelled. Fibt has no real-money value (1 Fibt = $1,000 demo notional).</p>
      <details class="invoice-details"><summary>Pay from your own Fiber wallet</summary><div class="invoice-hash mono">${esc(m.invoiceAddress || '')}</div><button class="btn btn-outline btn-sm" data-copy-invoice="${idx}">Copy invoice</button></details>`;
    }
  } else if (m.status === 'held') {
    html += `
    <div class="held-box">
      <div class="countdown" data-countdown-to="${m.deadlineAt}">—</div>
      <div><b>Funds locked — ${m.fibt} Fibt encumbered in your channel.</b><p>${idx === 0 ? 'The supplier sees real proof of funds. An inspector must sign PASS and the supplier must seal the production pack before the deadline.' : 'The forwarder must sign the B/L + telex release and the supplier must seal the shipping pack before the deadline.'}</p></div>
    </div>`;
    if ((m.attestations || []).length) html += `<button class="btn btn-outline btn-sm" data-open-desk="${idx === 0 ? 'supplier' : 'supplier'}">Open supplier desk</button>`;
  } else if (m.status === 'sealed') {
    const localR = loadLocal(`vouch-trade:r:${order.id}:${idx}`);
    html += `
    <div class="action-box highlight-card">
      <div class="card-eyebrow">PACK SEALED · YOUR MOVE</div>
      <h3>Verify the commitment, then reveal R${idx + 1} to settle ${m.fibt} Fibt and unlock the documents.</h3>
      ${localR
        ? `<div class="secret-line"><span>Your secret R${idx + 1}</span><code class="mono">${esc(shortHash(localR, 14, 8))}</code><small>stored in this browser only</small></div>`
        : `<label for="manual-r-${idx}">Paste your secret R${idx + 1} <span class="optional">(this browser doesn’t have it)</span></label><input id="manual-r-${idx}" class="mono-input" placeholder="0x… 64 hex chars" autocomplete="off" />`}
      <button class="btn btn-dark btn-lg btn-full" id="reveal-btn-${idx}"><span>Reveal R${idx + 1} &amp; settle ${m.fibt} Fibt</span></button>
      <p class="form-fine">Revealing is final: the preimage becomes public and the payment settles. It also releases the document key check; the supplier must still release K${idx + 1}.</p>
    </div>`;
  } else if (m.status === 'settled' && !m.releaseKey) {
    const localK = loadLocal(`vouch-trade:k:${order.id}:${idx}`);
    const eligibleAt = m.keyClaimEligibleAt;
    html += `<div class="action-box">
      <div class="card-eyebrow">PAYMENT SETTLED · KEY PENDING</div>
      <h3>${m.fibt} Fibt settled. Documents unlock when the supplier releases K${idx + 1}.</h3>
      ${localK ? `<button class="btn btn-dark btn-lg btn-full" id="release-local-btn-${idx}"><span>Demo shortcut: release K${idx + 1} from this device</span></button><p class="form-fine">Same-browser demo: the supplier key was created on this device; in a two-device flow the supplier releases it from the supplier desk.</p>` : `<p class="notice-box">Waiting for the supplier to release K${idx + 1}. <a href="#/order/${esc(order.id)}/supplier">Open the supplier desk</a>.</p>`}
      ${eligibleAt ? `<div class="grace-line" data-claim-countdown="${eligibleAt}" data-claim-idx="${idx}">—</div><button class="btn btn-outline btn-sm btn-full hidden" id="claim-btn-${idx}"><span>Claim ${order.bond.units} Fibt bond — key withheld</span></button>` : ''}
    </div>`;
  } else if (m.status === 'settled' && m.releaseKey) {
    html += `<div class="action-box success-card"><div class="card-eyebrow">MILESTONE COMPLETE</div><h3>${m.fibt} Fibt settled · documents unlocked &amp; verified.</h3></div>`;
  } else if (m.status === 'cancelled') {
    html += `<div class="action-box slash-card"><div class="card-eyebrow">FUNDS RETURNED</div><h3>${m.fibt} Fibt returned to your channel.</h3><p class="action-copy">The hold was cancelled at Received. ${order.bond.status === 'slashed' ? `The supplier’s ${order.bond.units} Fibt bond was paid to you via keysend.` : 'Bond payout is processing.'}</p></div>`;
  } else if (m.status === 'expired_unpaid') {
    html += `<div class="action-box"><div class="card-eyebrow">INVOICE EXPIRED</div><h3>Nothing was paid on this milestone.</h3></div>`;
  }
  html += '</div>';
  void c;
  return html;
}

function supplierActions(order, m) {
  const idx = m.index;
  const reqType = requiredAtt(m);
  const att = (m.attestations || []).find((a) => a.type === reqType);
  const localK = loadLocal(`vouch-trade:k:${order.id}:${idx}`);
  let html = '<div class="ms-actions">';
  if (m.status === 'not_created') {
    html += `<div class="notice-box">Waiting for the importer to accept the order and generate the payment hashes.</div>`;
  } else if (m.status === 'awaiting_payment') {
    if (idx === 1 && order.milestones[0].status !== 'settled') html += `<div class="notice-box">Balance hold unlocks after the deposit milestone settles.</div>`;
    else html += `<div class="notice-box">Waiting for the importer to fund this ${idx === 0 ? 'deposit' : 'balance'} hold invoice. No work ships until <code>Received</code> appears.</div>`;
  } else if (m.status === 'held' && !m.commitment) {
    if (!att) {
      html += `<div class="notice-box">${idx === 0 ? 'Awaiting the inspector’s signed PASS certificate. Once it is issued you can seal the production pack.' : 'Awaiting the forwarder’s signed B/L + telex release attestation. Once it is issued you can seal the shipping pack.'}</div>`;
    } else if (!m.withinDeadline) {
      html += `<div class="notice-box">The window has closed; the hold will cancel and the bond will be slashed.</div>`;
    } else if (idx === 0) {
      html += `
      <div class="action-box highlight-card">
        <div class="card-eyebrow">SEAL PRODUCTION PACK · ${m.fibt} FIBT HELD</div>
        <h3>Inspection PASS is signed. Seal the production documents.</h3>
        <div class="three-col">
          <div><label for="inv-no">Commercial invoice no.</label><input id="inv-no" value="INV-2026-0412" /></div>
          <div><label for="cartons">Cartons</label><input id="cartons" value="86" /></div>
          <div><label for="qty">Quantity</label><input id="qty" value="2,000 units" /></div>
        </div>
        <div class="two-col">
          <div><label for="weight">Gross weight</label><input id="weight" value="412 kg" /></div>
          <div><label for="pack-desc">Packing description</label><input id="pack-desc" value="65W GaN USB-C chargers, retail boxes" /></div>
        </div>
        <button class="btn btn-dark btn-lg btn-full" id="seal-btn-0"><span>Encrypt in browser &amp; seal production pack</span></button>
        <p class="form-fine">Your browser generates a fresh key K₁, encrypts the inspection certificate + commercial invoice + packing list with AES-256-GCM, and publishes only ciphertext + <code>H<sub>K</sub></code>. The gateway signs a commitment. K₁ stays on this device until settlement.</p>
      </div>`;
    } else {
      html += `
      <div class="action-box highlight-card">
        <div class="card-eyebrow">SEAL SHIPPING PACK · ${m.fibt} FIBT HELD</div>
        <h3>Forwarder attestation signed. Seal the B/L + telex release.</h3>
        <div class="three-col">
          <div><label for="bl-no">House B/L number</label><input id="bl-no" value="COSU6389471120" /></div>
          <div><label for="vessel">Vessel</label><input id="vessel" value="MSC ARIES" /></div>
          <div><label for="voyage">Voyage</label><input id="voyage" value="V.042E" /></div>
        </div>
        <div class="three-col">
          <div><label for="pol">Port of loading</label><input id="pol" value="Yantian, Shenzhen" /></div>
          <div><label for="pod">Port of discharge</label><input id="pod" value="Jebel Ali, Dubai" /></div>
          <div><label for="containers">Containers</label><input id="containers" value="1 × 40'HQ · MSKU7741203" /></div>
        </div>
        <button class="btn btn-dark btn-lg btn-full" id="seal-btn-1"><span>Encrypt in browser &amp; seal shipping pack</span></button>
        <p class="form-fine">Encrypts the house B/L + telex release + commercial invoice with fresh key K₂. Cargo stays behind the forwarder gate until the balance settlement receipt is verified.</p>
      </div>`;
    }
  } else if (m.status === 'sealed' && m.settledAt == null) {
    html += `<div class="action-box">
      <div class="card-eyebrow">PACK SEALED · WAITING FOR REVEAL</div>
      <h3>The importer must reveal R${idx + 1} to settle ${m.fibt} Fibt.</h3>
      <div class="secret-line ${localK ? '' : 'warn-line'}"><span>Document key K${idx + 1}</span>${localK ? `<code class="mono">${esc(shortHash(localK, 14, 8))}</code><small>stored on this device only</small>` : '<small>not found on this device — keep the device that sealed the pack, or paste K below</small>'}</div>
      ${localK ? '' : `<label for="manual-k-store-${idx}">Paste K${idx + 1} to store it on this device</label><input id="manual-k-store-${idx}" class="mono-input" placeholder="0x… 64 hex chars" autocomplete="off" /><button class="btn btn-outline btn-sm" id="store-k-btn-${idx}">Store key on this device</button>`}
    </div>`;
  } else if (m.status === 'settled' && !m.releaseKey) {
    html += `<div class="action-box highlight-card">
      <div class="card-eyebrow">SETTLED · RELEASE THE DOCUMENT KEY</div>
      <h3>${m.fibt} Fibt received. Release K${idx + 1} so the importer can decrypt the pack.</h3>
      ${localK
        ? `<div class="secret-line"><span>Document key K${idx + 1}</span><code class="mono">${esc(shortHash(localK, 14, 8))}</code><small>stored on this device</small></div><button class="btn btn-dark btn-lg btn-full" id="release-btn-${idx}"><span>Release K${idx + 1} to the importer</span></button>`
        : `<label for="manual-k-${idx}">Paste K${idx + 1} <span class="optional">(from the sealing device)</span></label><input id="manual-k-${idx}" class="mono-input" placeholder="0x… 64 hex chars" autocomplete="off" /><button class="btn btn-dark btn-lg btn-full" id="release-btn-${idx}"><span>Release K${idx + 1} to the importer</span></button>`}
      <p class="form-fine">If K${idx + 1} is not released within ${order.keyReleaseGraceSeconds || 60}s of settlement, the importer can claim your ${order.bond.units} Fibt bond.</p>
    </div>`;
  } else if (m.status === 'settled' && m.releaseKey) {
    html += `<div class="action-box success-card"><div class="card-eyebrow">MILESTONE COMPLETE</div><h3>Key released. Documents delivered. ${m.fibt} Fibt settled.</h3></div>`;
  } else if (m.status === 'cancelled') {
    html += `<div class="action-box slash-card"><div class="card-eyebrow">CANCELLED</div><h3>${m.cancelReason === 'ghost_deadline' ? 'The window expired. Your bond paid the importer.' : m.cancelReason === 'inspection_failed' ? 'Inspection failed. The hold was cancelled and your bond paid the importer.' : 'The hold was cancelled and returned to the importer.'}</h3></div>`;
  }
  html += '</div>';
  return html;
}

function inspectorActions(order, m) {
  const att = (m.attestations || []).find((a) => a.type === 'inspection_pass' || a.type === 'inspection_fail');
  let html = '<div class="ms-actions">';
  if (m.status === 'awaiting_payment' || m.status === 'not_created') {
    html += `<div class="notice-box">The importer must fund the deposit hold before an inspection certificate can be signed.</div>`;
  } else if (m.status === 'held' && !att) {
    html += `
    <div class="action-box highlight-card">
      <div class="card-eyebrow">INSPECTION DESK · SIGN CERTIFICATE</div>
      <h3>Inspect the production lot against the PO.</h3>
      <label for="inspector-name">Inspector name</label>
      <input id="inspector-name" value="Tariq Aziz · Meridian Inspection (demo)" />
      <div class="checklist">
        <label class="check"><input type="checkbox" id="chk-qty" checked /> <span>Quantity matches the purchase order</span></label>
        <label class="check"><input type="checkbox" id="chk-quality" checked /> <span>Quality and specifications match the approved sample</span></label>
        <label class="check"><input type="checkbox" id="chk-pack" checked /> <span>Packaging, labeling and cartons pass pre-shipment check</span></label>
        <label class="check"><input type="checkbox" id="chk-photos" checked /> <span>Geotagged photos and measurement records captured</span></label>
      </div>
      <label for="inspector-notes">Inspector notes</label>
      <textarea id="inspector-notes" rows="2">Visual and functional check on AQL 2.5 sample. All 125 sampled units passed; serial range verified against the packing list.</textarea>
      <div class="two-col">
        <button class="btn btn-dark btn-lg" id="attest-pass-btn"><span>Sign PASS certificate</span></button>
        <button class="btn btn-outline btn-lg btn-danger-outline" id="attest-fail-btn"><span>Fail inspection &amp; cancel hold</span></button>
      </div>
      <p class="form-fine">PASS lets the supplier seal the production pack; the deposit hold still needs the importer’s R₁ reveal. FAIL cancels the held deposit invoice and slashes the supplier bond to the importer.</p>
    </div>`;
  } else if (att) {
    html += `<div class="notice-box">Certificate already signed (${esc(att.id)}). ${att.verdict === 'PASS' ? 'The supplier can now seal the production pack; the importer then reveals R₁.' : 'The deposit hold was cancelled and the bond slashed.'}</div>`;
  } else {
    html += `<div class="notice-box">This milestone is ${esc(msLabel(m))}. The inspector desk only acts while the deposit hold is funded and unsealed.</div>`;
  }
  html += '</div>';
  return html;
}

function forwarderAttestActions(order, m) {
  const att = (m.attestations || []).find((a) => a.type === 'bl_telex');
  let html = '<div class="ms-actions">';
  if (m.status === 'awaiting_payment' || m.status === 'not_created') {
    html += `<div class="notice-box">The balance hold must be funded before the forwarder attests the house B/L and telex release.</div>`;
  } else if (m.status === 'held' && !att) {
    html += `
    <div class="action-box highlight-card">
      <div class="card-eyebrow">FORWARDER DESK · ATTEST B/L + TELEX RELEASE</div>
      <h3>Confirm the house B/L and authorize telex release on settlement.</h3>
      <label for="forwarder-name">Forwarder signer</label>
      <input id="forwarder-name" value="Omar Farouk · Crescent Freight (demo)" />
      <div class="three-col">
        <div><label for="f-bl">House B/L number</label><input id="f-bl" value="COSU6389471120" /></div>
        <div><label for="f-vessel">Vessel</label><input id="f-vessel" value="MSC ARIES" /></div>
        <div><label for="f-voyage">Voyage</label><input id="f-voyage" value="V.042E" /></div>
      </div>
      <div class="three-col">
        <div><label for="f-pol">Port of loading</label><input id="f-pol" value="Yantian, Shenzhen" /></div>
        <div><label for="f-pod">Port of discharge</label><input id="f-pod" value="Jebel Ali, Dubai" /></div>
        <div><label for="f-containers">Containers</label><input id="f-containers" value="1 × 40'HQ · MSKU7741203" /></div>
      </div>
      <button class="btn btn-dark btn-lg btn-full" id="attest-bl-btn"><span>Sign B/L + telex release attestation</span></button>
      <p class="form-fine">Your attestation gates the supplier’s shipping pack. You release telex and cargo only after the balance settlement receipt is verified.</p>
    </div>`;
  } else if (att) {
    html += `<div class="notice-box">Attestation signed (${esc(att.id)}). ${m.status === 'sealed' ? 'Waiting for the importer to verify and reveal R₂.' : m.status === 'settled' ? 'Settlement received — use the cargo gate below to release telex and cargo.' : 'Waiting for the supplier to seal the shipping pack.'}</div>`;
  } else {
    html += `<div class="notice-box">No forwarder action available at milestone status “${esc(msLabel(m))}”.</div>`;
  }
  html += '</div>';
  return html;
}

function cargoGateCard(order, role) {
  const g = order.cargoGate;
  const cls = g.status === 'released' ? 'released' : g.status === 'authorized' ? 'authorized' : 'locked';
  const receipt = g.receipt;
  return `
  <section class="card gate-card gate-${cls}">
    <div class="gate-head">
      <div>
        <div class="card-eyebrow">CARGO GATE · TELEX RELEASE CONTROL</div>
        <h2>${g.status === 'released' ? 'Telex release & cargo authorized.' : g.status === 'authorized' ? 'Settlement receipt verified — release authorized.' : 'Locked until the balance settles on Fiber.'}</h2>
      </div>
      <span class="pill ${g.status === 'released' ? 'pill-good' : g.status === 'authorized' ? 'pill-info' : 'pill-muted'}">${esc(g.status.toUpperCase())}</span>
    </div>
    <p class="gate-desc">The forwarder releases the telex release and cargo only after the balance milestone settles: the gateway verifies that the invoice is <b>Paid</b>, the payment is <b>Success</b>, and the published preimage hashes to <code>H₂</code>.</p>
    ${receipt ? `
    <div class="receipt-box">
      <div><span>Settlement receipt</span><b class="mono">${esc(receipt.settlementReceipt)}</b></div>
      <div><span>Invoice status</span><b>${esc(receipt.invoiceStatus)}</b></div>
      <div><span>Payment status</span><b>${esc(receipt.paymentStatus)}</b></div>
      <div><span>Payment hash</span><code class="mono">${esc(shortHash(receipt.paymentHash, 14, 8))}</code></div>
      <div><span>Verified</span><b>${esc(fmtTime(receipt.verifiedAt))}</b></div>
    </div>` : `<div class="receipt-placeholder">No settlement receipt yet — balance milestone is ${esc(msLabel(order.milestones[1]))}.</div>`}
    ${role === 'forwarder' ? `
      ${g.status === 'authorized' ? `<div class="action-box highlight-card"><div class="card-eyebrow">FORWARDER GATE CONTROL</div><h3>Receipt verified. Release telex and cargo.</h3><label for="gate-signer">Released by</label><input id="gate-signer" value="Omar Farouk · Crescent Freight (demo)" /><button class="btn btn-dark btn-lg btn-full" id="gate-btn"><span>Release telex &amp; cargo</span></button><p class="form-fine">In production this action is a webhook/API call into the forwarder’s TMS after the same settlement-receipt check.</p></div>` : ''}
      ${g.status === 'released' ? `<div class="action-box success-card"><div class="card-eyebrow">GATE RELEASED</div><h3>Telex release issued and cargo released by ${esc(g.releasedBy || 'forwarder')} at ${esc(fmtTime(g.releasedAt))}.</h3></div>` : ''}
      ${g.status === 'locked' ? `<div class="notice-box">Gate stays locked until the balance milestone settles and the receipt is verified.</div>` : ''}
    ` : `<div class="notice-box">${g.status === 'released' ? `Cargo released by ${esc(g.releasedBy || 'forwarder')} at ${esc(fmtTime(g.releasedAt))}.` : g.status === 'authorized' ? 'Forwarder has been authorized to release telex/cargo.' : 'Awaiting balance settlement and forwarder release.'} <a href="#/order/${esc(order.id)}/forwarder">Open forwarder desk →</a></div>`}
  </section>`;
}

function evidenceBlock(order) {
  const rpc = order.evidence?.rpc || [];
  const balances = order.evidence?.balances || [];
  return `
  <details class="evidence">
    <summary><span>Protocol evidence</span><span class="evidence-meta">${rpc.length} RPC / gateway records · ${balances.length} balance snapshots</span></summary>
    <div class="evidence-inner">
      <h4>Channel balance snapshots (Pudge testnet · Fibt · 1 Fibt = 100,000,000 shannons)</h4>
      ${balances.length ? balances.map((b) => `
        <div class="snap-row">
          <div class="snap-label">${esc(b.label)}${b.milestone ? ` · ${esc(b.milestone)}` : ''} <span class="snap-time">${esc(fmtTime(b.at))}</span></div>
          <div class="snap-vals">
            <div><b>Supplier node</b> local ${shannons(b.payee?.local_balance)} · received TLC ${shannons(b.payee?.received_tlc_balance)} · remote ${shannons(b.payee?.remote_balance)}</div>
            <div><b>Importer/demo node</b> local ${shannons(b.payer?.local_balance)} · offered TLC ${shannons(b.payer?.offered_tlc_balance)} · remote ${shannons(b.payer?.remote_balance)}</div>
          </div>
        </div>`).join('') : '<p class="muted">No snapshots yet.</p>'}
      <h4>RPC &amp; gateway records</h4>
      <div class="rpc-list">
        ${rpc.map((r) => `
          <div class="rpc-row">
            <div class="rpc-head"><span class="rpc-node">${esc(r.node)}</span>${r.milestone ? `<span class="rpc-node alt">${esc(r.milestone)}</span>` : ''}<code class="mono">${esc(r.method)}</code><span class="rpc-time">${esc(fmtTime(r.at))}</span></div>
            <pre class="rpc-json">${esc(JSON.stringify({ params: r.params, result: r.result }, null, 1))}</pre>
          </div>`).join('')}
      </div>
      ${order.errors?.length ? `<h4>Gateway notes</h4><pre class="rpc-json">${esc(JSON.stringify(order.errors, null, 1))}</pre>` : ''}
    </div>
  </details>`;
}

function pageHtml(order, role) {
  const isImporter = role === 'importer';
  const first = order.importer.name.split(' ')[0];
  const bondSlashes = (order.bond.slashes || []).filter((s) => s.status === 'Success');
  const deskHeader = !isImporter ? `
  <div class="expert-desk-bar">
    <div><span class="desk-kicker">${role === 'supplier' ? 'SUPPLIER DESK' : role === 'inspector' ? 'INSPECTION DESK' : 'FORWARDER DESK'}</span><b>${role === 'supplier' ? order.supplier.name : role === 'inspector' ? 'Independent inspection · demo' : 'Crescent Freight · demo forwarder'}</b></div>
    <div class="desk-right"><span class="pill ${phasePill(order)}">${esc(phaseLabel(order))}</span><a class="btn btn-outline btn-sm" href="#/order/${esc(order.id)}">Importer view</a></div>
  </div>` : '';
  return `
  <section class="wrap section order-wrap">
    ${deskHeader}
    <div class="top-line">
      <a class="back-link" href="#/agent">← Agent workspace</a>
      <div class="top-actions">
        <button class="copy-btn" data-copy="Protected order ${esc(order.poNumber)} (${esc(order.id)}): ${location.origin}/#/order/${esc(order.id)}">Copy order link</button>
      </div>
    </div>
    ${roleBar(order, role)}
    ${orderHeader(order)}

    ${isImporter && order.phase === 'draft' ? `
    <div class="card accept-card">
      <div class="card-eyebrow">IMPORTER ACCEPTANCE · GENERATE YOUR SECRETS</div>
      <h2>Accept the terms and generate your release secrets.</h2>
      <p>Your browser generates two independent 32-byte secrets, <code>R₁</code> (deposit) and <code>R₂</code> (balance), and sends only their hashes <code>H₁ = SHA-256(R₁)</code> and <code>H₂ = SHA-256(R₂)</code>. The supplier node issues two real hold invoices on those hashes. Nobody — not the supplier, not the gateway — can settle either milestone until you reveal the matching secret after a sealed, committed document pack exists.</p>
      <div class="accept-terms-grid">
        <div><span>Deposit</span><b>${order.milestones[0].fibt} Fibt · ${money(order.milestones[0].usd)}</b><small>Released on inspection PASS + sealed production pack</small></div>
        <div><span>Balance</span><b>${order.milestones[1].fibt} Fibt · ${money(order.milestones[1].usd)}</b><small>Released on B/L + telex release + sealed shipping pack</small></div>
        <div><span>Supplier bond</span><b>${order.bond.units} Fibt</b><small>Paid to you via keysend on ghost or failed inspection</small></div>
      </div>
      <button class="btn btn-dark btn-lg" id="accept-btn"><span>Accept terms &amp; generate R₁ / R₂</span></button>
      <p class="form-fine">Secrets stay in this browser. Inspect the terms pinned in this order before accepting. Testnet demo: Fibt has no real-money value.</p>
    </div>` : ''}

    ${isImporter && order.phase !== 'draft' && !order.outcome ? `<div class="order-status-rail">${['awaiting_deposit','deposit_held','deposit_settled','awaiting_balance','balance_held','cargo_release','completed'].map((p) => `<span class="${order.phase === p ? 'current' : ''}">${esc(phaseLabel({ phase: p }).replace(' — ', ' · '))}</span>`).join('')}</div>` : ''}

    <div class="order-grid">
      <div class="order-main">
        ${milestoneCard(order, order.milestones[0], role)}
        ${milestoneCard(order, order.milestones[1], role)}
        ${cargoGateCard(order, role)}
        ${evidenceBlock(order)}
      </div>
      <aside class="order-side">
        ${bondCard(order, bondSlashes)}
        <div class="side-mini-card">
          <div class="side-mini-title">Why this protects you</div>
          <p>Your secret controls release. A signed inspector PASS and forwarder B/L attestation gate the sealed packs. The hold cancels itself on a missed deadline, and the supplier’s bond pays you via keysend. Withholding your secret keeps the cargo gate locked.</p>
          <a href="#/how">How the protocol works →</a>
        </div>
        <div class="side-mini-card muted-card">
          <div class="side-mini-title">Testnet proof</div>
          <p>Real FNN v0.10.1 on CKB Pudge · ${esc(order.notional?.currency || 'Fibt')} testnet tokens (1 Fibt = $1,000 demo notional). Supplier bond is an operator-backed testnet reserve paid by real keysend. <a href="#/proof">Raw RPC proof →</a></p>
        </div>
        ${isImporter && order.computed?.canCancel ? `<button class="link-btn danger" id="cancel-order-btn">Cancel order &amp; return holds</button>` : ''}
      </aside>
    </div>
  </section>`;
}

function bondCard(order, successes) {
  return `
  <div class="card bond-card ${order.bond.status === 'slashed' ? 'bond-slashed' : ''}">
    <div class="card-eyebrow">SUPPLIER BOND</div>
    <div class="bond-amount">${order.bond.units} <span>Fibt at stake</span></div>
    <p class="action-copy">${order.bond.status === 'slashed' ? 'Slashed and paid to the importer via a real keysend from the supplier node.' : 'Backs on-time delivery and key release. Paid to the importer if the supplier ghosts, fails inspection, or withholds a document key.'}</p>
    ${successes.length ? successes.map((s) => `<div class="slash-proof"><span>Paid</span><b>${s.amountUnits} Fibt</b><code class="mono">${esc(shortHash(s.paymentHash, 14, 8))}</code><small>${esc(s.reason)} · keysend ${esc(s.status)}</small></div>`).join('') : `<div class="bond-status"><i class="ms-dot ${order.bond.status === 'slashed' ? 'settled' : 'held'}"></i>${order.bond.status === 'slashed' ? 'Slashed' : 'Active — no slash'}</div>`}
  </div>`;
}

export async function renderOrder(root, id, role) {
  let destroyed = false;
  let order = null;
  let renderKey = '';
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading protected order…</div>`;
  const ctx = { role };

  async function fetchOrder() {
    try {
      const res = await api(`/api/orders/${encodeURIComponent(id)}`);
      return res.order;
    } catch (err) {
      if (!destroyed) {
        root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Order not found</h2><p>${esc(err.message)}</p><a class="btn btn-dark" href="#/">Back to home</a></div></section>`;
      }
      return null;
    }
  }

  function keyFor(o) {
    return JSON.stringify({
      phase: o.phase, outcome: o.outcome, gate: o.cargoGate.status,
      bond: o.bond.status, slashes: (o.bond.slashes || []).length,
      ms: o.milestones.map((m) => [m.status, m.heldAt, m.sealedAt, m.settledAt, m.cancelledAt, m.releaseKey ? 1 : 0, m.revealedPreimage ? 1 : 0, (m.attestations || []).map((a) => a.id).join(','), m.payment?.status]),
    });
  }

  async function verifyAsync() {
    if (!order || destroyed) return;
    const seq = renderKey;
    // attestations
    for (const m of order.milestones) {
      for (const att of m.attestations || []) {
        const el = document.getElementById(`att-verify-${m.index}-${att.id}`);
        if (!el) continue;
        const ok = await verifyAttestation(att);
        if (destroyed || seq !== renderKey || !document.getElementById(`att-verify-${m.index}-${att.id}`)) continue;
        el.innerHTML = `${badge(ok, 'attestation signature valid')}${badge(ok, 'payload matches attestation')}${ok ? '<span class="verify-note">Signed by the Vouch Trade gateway identity on behalf of the named attestor.</span>' : '<span class="verify-note bad">Attestation failed verification — do not rely on it.</span>'}`;
      }
      // seal commitment
      if (m.commitment && m.ciphertext) {
        const el = document.getElementById(`seal-verify-${m.index}`);
        if (el) {
          const c = await verifySealCommitment(m.commitment, m.ciphertext.ciphertextB64, order.id, m.key);
          if (destroyed || seq !== renderKey || !document.getElementById(`seal-verify-${m.index}`)) continue;
          const allOk = c.signature && c.ciphertextHash && c.payload;
          el.innerHTML = `${badge(c.signature, 'commitment signature')}${badge(c.ciphertextHash, 'ciphertext matches hash')}${badge(c.payload, 'payload canonical')}${allOk ? '<span class="verify-note">Sealed pack is tamper-evident. Reveal is enabled only when these pass.</span>' : '<span class="verify-note bad">Commitment failed verification — do not reveal.</span>'}`;
        }
      }
      // decrypt docs
      if (m.status === 'settled' && m.releaseKey && m.ciphertext && m.commitment) {
        const box = document.getElementById(`docs-${m.index}`);
        const vEl = document.getElementById(`doc-verify-${m.index}`);
        if (!box) continue;
        try {
          const K = m.releaseKey;
          const hK = await sha256Hex(K);
          const keyOk = hK === m.commitment.hK.toLowerCase();
          const c = await verifySealCommitment(m.commitment, m.ciphertext.ciphertextB64, order.id, m.key);
          const preimageOk = m.revealedPreimage ? (await sha256Hex(m.revealedPreimage)) === m.paymentHash.toLowerCase() : false;
          const payOk = m.paymentFinalChecked || (m.payment?.status === 'Success' && (m.invoiceFinalStatus === 'Paid' || m.invoiceStatus === 'Paid'));
          let bundle = null;
          let decOk = false;
          if (keyOk) {
            bundle = await decryptBundle(m.ciphertext.ciphertextB64, m.ciphertext.ivB64, K, `${order.id}:${m.key}`);
            decOk = true;
          }
          if (destroyed || seq !== renderKey || !document.getElementById(`docs-${m.index}`)) continue;
          box.innerHTML = decOk ? `${docsHtml(bundle)}<details class="raw-bundle"><summary>Raw sealed bundle JSON</summary><pre class="rpc-json">${esc(JSON.stringify(bundle, null, 1))}</pre></details>` : '<div class="muted">Unable to decrypt: released key does not match the commitment.</div>';
          if (vEl) {
            vEl.innerHTML = [
              badge(c.signature, 'commitment signature'),
              badge(c.ciphertextHash, 'ciphertext hash'),
              badge(keyOk, 'SHA-256(K) = H_K'),
              badge(decOk, 'AES-256-GCM decrypt'),
              badge(preimageOk, 'SHA-256(R) = H'),
              badge(payOk, 'Fiber payment Success'),
            ].join('');
          }
        } catch (err) {
          box.innerHTML = `<div class="muted">Could not decrypt document pack: ${esc(err.message)}</div>`;
        }
      }
    }
  }

  function tickDynamics() {
    if (!order || destroyed) return;
    const now = Date.now();
    root.querySelectorAll('[data-countdown-to]').forEach((el) => {
      const to = Number(el.dataset.countdownTo);
      el.textContent = fmtClock(to - now);
      el.classList.toggle('urgent', to - now < 15000);
    });
    root.querySelectorAll('[data-claim-countdown]').forEach((el) => {
      const to = Number(el.dataset.claimCountdown);
      const idx = Number(el.dataset.claimIdx);
      const btn = document.getElementById(`claim-btn-${idx}`);
      const rem = to - now;
      if (rem <= 0) {
        el.textContent = 'Grace period elapsed — the bond is claimable if K stays withheld.';
        el.classList.add('hidden');
        btn?.classList.remove('hidden');
      } else {
        const txt = `Bond claim unlocks in ${fmtClock(rem)} if K is not released.`;
        if (el.textContent !== txt) el.textContent = txt;
        el.classList.remove('hidden');
        btn?.classList.add('hidden');
      }
    });
  }

  function btnBusy(id, busy, label) {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.disabled = busy;
    const span = btn.querySelector('span');
    if (span && label) span.textContent = label;
  }

  function bindHandlers() {
    bindCopyButtons(root);
    const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
    const copyInvoice = (idx) => {
      const m = order.milestones[idx];
      navigator.clipboard?.writeText(m.invoiceAddress || '').then(() => toast('Hold invoice copied')).catch(() => toast('Copy failed', true));
    };
    root.querySelectorAll('[data-copy-invoice]').forEach((b) => b.addEventListener('click', () => copyInvoice(Number(b.dataset.copyInvoice))));
    root.querySelectorAll('[data-open-desk]').forEach((b) => b.addEventListener('click', () => { location.hash = `#/order/${order.id}/${b.dataset.openDesk}`; }));

    on('accept-btn', 'click', async () => {
      btnBusy('accept-btn', true, 'Generating secrets & hold invoices…');
      try {
        const R1 = newSecret(); const R2 = newSecret();
        const H1 = await sha256Hex(R1); const H2 = await sha256Hex(R2);
        saveLocal(`vouch-trade:r:${order.id}:0`, R1);
        saveLocal(`vouch-trade:r:${order.id}:1`, R2);
        await api(`/api/orders/${order.id}/accept`, { method: 'POST', body: { paymentHash1: H1, paymentHash2: H2 } });
        toast('Terms accepted — two hold invoices issued');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('accept-btn', false, 'Accept terms & generate R₁ / R₂');
      }
    });

    for (const idx of [0, 1]) {
      on(`pay-btn-${idx}`, 'click', async () => {
        btnBusy(`pay-btn-${idx}`, true, 'Sending real Fiber payment…');
        try {
          await api(`/api/orders/${order.id}/milestones/${idx}/pay-demo`, { method: 'POST' });
          toast(`Payment received — ${idx === 0 ? 'deposit' : 'balance'} is now held`);
          await refresh(true);
        } catch (err) {
          toast(err.message, true);
          btnBusy(`pay-btn-${idx}`, false, `Pay ${order.milestones[idx].fibt} Fibt from testnet demo wallet`);
        }
      });

      on(`reveal-btn-${idx}`, 'click', async () => {
        const m = order.milestones[idx];
        const R = (loadLocal(`vouch-trade:r:${order.id}:${idx}`) || document.getElementById(`manual-r-${idx}`)?.value || '').trim().toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(R)) { toast('Enter a valid 32-byte hex secret', true); return; }
        const c = await verifySealCommitment(m.commitment, m.ciphertext?.ciphertextB64, order.id, m.key);
        if (!(c.signature && c.ciphertextHash && c.payload)) { toast('Seal commitment failed verification — not revealing', true); return; }
        for (const att of m.attestations || []) {
          if (!(await verifyAttestation(att))) { toast('Attestation verification failed — not revealing', true); return; }
        }
        btnBusy(`reveal-btn-${idx}`, true, 'Verifying R and settling on Fiber…');
        try {
          await api(`/api/orders/${order.id}/milestones/${idx}/reveal`, { method: 'POST', body: { R } });
          toast(`Settled — ${m.fibt} Fibt moved to the supplier`);
          await refresh(true);
        } catch (err) {
          toast(err.message, true);
          btnBusy(`reveal-btn-${idx}`, false, `Reveal R${idx + 1} & settle ${m.fibt} Fibt`);
        }
      });

      on(`release-local-btn-${idx}`, 'click', async () => {
        const K = loadLocal(`vouch-trade:k:${order.id}:${idx}`);
        if (!K) { toast('No local key on this device — use the supplier desk', true); return; }
        try {
          await api(`/api/orders/${order.id}/milestones/${idx}/release-key`, { method: 'POST', body: { K } });
          removeLocal(`vouch-trade:k:${order.id}:${idx}`);
          toast('Key released — document pack unlocked');
          await refresh(true);
        } catch (err) { toast(err.message, true); }
      });

      on(`claim-btn-${idx}`, 'click', async () => {
        btnBusy(`claim-btn-${idx}`, true, 'Claiming bond from supplier reserve…');
        try {
          const res = await api(`/api/orders/${order.id}/milestones/${idx}/claim-bond`, { method: 'POST' });
          toast(res.order?.bond?.status === 'slashed' ? 'Bond paid to your wallet' : 'Bond payout pending — refresh shortly');
          await refresh(true);
        } catch (err) {
          toast(err.message, true);
          btnBusy(`claim-btn-${idx}`, false, `Claim ${order.bond.units} Fibt bond — key withheld`);
        }
      });

      on(`seal-btn-${idx}`, 'click', async () => {
        btnBusy(`seal-btn-${idx}`, true, 'Encrypting in browser & sealing…');
        try {
          const m = order.milestones[idx];
          const attType = requiredAtt(m);
          const att = (m.attestations || []).find((a) => a.type === attType);
          let docTypes; let bundle;
          const orderInfo = { poNumber: order.poNumber, goods: order.goods, incoterm: order.incoterm, usdTotal: order.usdTotal, importer: order.importer.company, supplier: order.supplier.name };
          if (idx === 0) {
            const invoiceNo = document.getElementById('inv-no')?.value?.trim() || 'INV-2026-0412';
            const cartons = document.getElementById('cartons')?.value?.trim() || '86';
            const qty = document.getElementById('qty')?.value?.trim() || '2,000 units';
            const weight = document.getElementById('weight')?.value?.trim() || '412 kg';
            const desc = document.getElementById('pack-desc')?.value?.trim() || order.goods;
            docTypes = ['Inspection certificate', 'Commercial invoice', 'Packing list'];
            bundle = {
              packType: 'production_pack', order: orderInfo,
              documents: {
                inspectionCertificate: { verdict: att.verdict, signer: att.signerName, checklist: att.data?.checklist, notes: att.data?.notes, issuedAt: att.at, attestationId: att.id, attestationSignature: att.signature },
                commercialInvoice: { invoiceNo, amount: money(order.milestones[0].usd), incoterm: order.incoterm, seller: order.supplier.name, buyer: order.importer.company, issuedAt: new Date().toISOString() },
                packingList: { cartons, quantity: qty, grossWeightKg: weight, description: desc },
              },
              attestations: m.attestations || [],
            };
          } else {
            const blNumber = document.getElementById('bl-no')?.value?.trim() || 'COSU6389471120';
            const vessel = document.getElementById('vessel')?.value?.trim() || 'MSC ARIES';
            const voyage = document.getElementById('voyage')?.value?.trim() || 'V.042E';
            const portOfLoading = document.getElementById('pol')?.value?.trim() || 'Yantian, Shenzhen';
            const portOfDischarge = document.getElementById('pod')?.value?.trim() || 'Jebel Ali, Dubai';
            const containers = document.getElementById('containers')?.value?.trim() || "1 × 40'HQ";
            docTypes = ['House Bill of Lading', 'Telex release', 'Commercial invoice'];
            bundle = {
              packType: 'shipping_pack', order: orderInfo,
              documents: {
                billOfLading: { blNumber, vessel, voyage, portOfLoading, portOfDischarge, containers, issuedAt: att.at, signer: att.signerName, attestationId: att.id, attestationSignature: att.signature },
                telexRelease: { terms: 'Telex release authorized only on verified Vouch Trade balance settlement receipt. Cargo gate controlled by forwarder desk.', issuedAt: new Date().toISOString() },
                commercialInvoice: { invoiceNo: 'INV-2026-0412', amount: money(order.milestones[1].usd), incoterm: order.incoterm, seller: order.supplier.name, buyer: order.importer.company, issuedAt: new Date().toISOString() },
              },
              attestations: m.attestations || [],
            };
          }
          const encrypted = await encryptBundle(bundle, `${order.id}:${m.key}`);
          saveLocal(`vouch-trade:k:${order.id}:${idx}`, encrypted.Khex);
          await api(`/api/orders/${order.id}/milestones/${idx}/seal`, { method: 'POST', body: { ciphertextB64: encrypted.ciphertextB64, ivB64: encrypted.ivB64, hK: encrypted.hK, docTypes } });
          toast('Document pack sealed and committed');
          await refresh(true);
        } catch (err) {
          toast(err.message, true);
          btnBusy(`seal-btn-${idx}`, false, idx === 0 ? 'Encrypt in browser & seal production pack' : 'Encrypt in browser & seal shipping pack');
        }
      });

      on(`store-k-btn-${idx}`, 'click', () => {
        const K = (document.getElementById(`manual-k-store-${idx}`)?.value || '').trim().toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(K)) { toast('Paste a valid 32-byte hex key', true); return; }
        saveLocal(`vouch-trade:k:${order.id}:${idx}`, K);
        toast('Key stored on this device');
        renderShell();
      });

      on(`release-btn-${idx}`, 'click', async () => {
        const K = (loadLocal(`vouch-trade:k:${order.id}:${idx}`) || document.getElementById(`manual-k-${idx}`)?.value || '').trim().toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(K)) { toast('Paste the document key K from the sealing device', true); return; }
        btnBusy(`release-btn-${idx}`, true, 'Releasing document key…');
        try {
          await api(`/api/orders/${order.id}/milestones/${idx}/release-key`, { method: 'POST', body: { K } });
          removeLocal(`vouch-trade:k:${order.id}:${idx}`);
          toast('Key released — documents unlocked');
          await refresh(true);
        } catch (err) {
          toast(err.message, true);
          btnBusy(`release-btn-${idx}`, false, `Release K${idx + 1} to the importer`);
        }
      });
    }

    on('attest-pass-btn', 'click', async () => {
      const signerName = document.getElementById('inspector-name')?.value?.trim();
      if (!signerName) { toast('Inspector name is required', true); return; }
      const checklist = {
        'Quantity matches PO': !!document.getElementById('chk-qty')?.checked,
        'Quality and specs match approved sample': !!document.getElementById('chk-quality')?.checked,
        'Packaging and labeling pass': !!document.getElementById('chk-pack')?.checked,
        'Geotagged photos and measurements captured': !!document.getElementById('chk-photos')?.checked,
      };
      const activeBtn = document.getElementById('attest-pass-btn');
      if (activeBtn) { activeBtn.disabled = true; activeBtn.querySelector('span').textContent = 'Signing PASS certificate…'; }
      try {
        await api(`/api/orders/${order.id}/milestones/0/attest`, { method: 'POST', body: { role: 'inspector', signerName, verdict: 'PASS', data: { checklist, notes: document.getElementById('inspector-notes')?.value?.trim() || '', inspectedAt: new Date().toISOString() } } });
        toast('PASS certificate signed');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        if (activeBtn) { activeBtn.disabled = false; activeBtn.querySelector('span').textContent = 'Sign PASS certificate'; }
      }
    });

    on('attest-fail-btn', 'click', async () => {
      if (!confirm('Sign FAIL? The deposit hold will be cancelled and the supplier bond slashed to the importer.')) return;
      const signerName = document.getElementById('inspector-name')?.value?.trim() || 'Inspector';
      const checklist = { 'Quantity matches PO': !!document.getElementById('chk-qty')?.checked, 'Quality and specs match approved sample': !!document.getElementById('chk-quality')?.checked, 'Packaging and labeling pass': !!document.getElementById('chk-pack')?.checked };
      try {
        await api(`/api/orders/${order.id}/milestones/0/attest`, { method: 'POST', body: { role: 'inspector', signerName, verdict: 'FAIL', data: { checklist, notes: document.getElementById('inspector-notes')?.value?.trim() || 'Inspection failed', inspectedAt: new Date().toISOString() } } });
        toast('Inspection failed — hold cancelled, bond slashed');
        await refresh(true);
      } catch (err) { toast(err.message, true); }
    });

    on('attest-bl-btn', 'click', async () => {
      const signerName = document.getElementById('forwarder-name')?.value?.trim();
      if (!signerName) { toast('Forwarder signer is required', true); return; }
      const data = {
        blNumber: document.getElementById('f-bl')?.value?.trim(),
        vessel: document.getElementById('f-vessel')?.value?.trim(),
        voyage: document.getElementById('f-voyage')?.value?.trim(),
        portOfLoading: document.getElementById('f-pol')?.value?.trim(),
        portOfDischarge: document.getElementById('f-pod')?.value?.trim(),
        containers: document.getElementById('f-containers')?.value?.trim(),
        telexRelease: 'Authorized on verified balance settlement receipt',
        attestedAt: new Date().toISOString(),
      };
      btnBusy('attest-bl-btn', true, 'Signing B/L + telex attestation…');
      try {
        await api(`/api/orders/${order.id}/milestones/1/attest`, { method: 'POST', body: { role: 'forwarder', signerName, verdict: 'SIGNED', data } });
        toast('B/L + telex release attestation signed');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('attest-bl-btn', false, 'Sign B/L + telex release attestation');
      }
    });

    on('gate-btn', 'click', async () => {
      btnBusy('gate-btn', true, 'Releasing telex control…');
      try {
        await api(`/api/orders/${order.id}/gate/release`, { method: 'POST', body: { signerName: document.getElementById('gate-signer')?.value?.trim() || 'Forwarder desk' } });
        toast('Settlement receipt verified — telex released & cargo cleared');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('gate-btn', false, 'Release telex & cargo');
      }
    });

    on('cancel-order-btn', 'click', async () => {
      if (!confirm('Cancel this order and return any held funds? This cancels hold invoices on Fiber.')) return;
      try {
        await api(`/api/orders/${order.id}/cancel`, { method: 'POST' });
        toast('Order cancelled — holds returned');
        await refresh(true);
      } catch (err) { toast(err.message, true); }
    });
  }

  function renderShell() {
    root.innerHTML = pageHtml(order, role);
    bindHandlers();
    tickDynamics();
    verifyAsync();
  }

  async function refresh(force = false) {
    const next = await fetchOrder();
    if (!next || destroyed) return;
    order = next;
    const key = keyFor(order);
    if (force || key !== renderKey) {
      renderKey = key;
      renderShell();
    } else tickDynamics();
  }

  const first = await fetchOrder();
  if (!first || destroyed) return () => { destroyed = true; };
  order = first;
  renderKey = keyFor(order);
  renderShell();
  const poll = setInterval(() => refresh(false), 1500);
  const tick = setInterval(() => tickDynamics(), 500);
  return () => { destroyed = true; clearInterval(poll); clearInterval(tick); };
  void ctx; void first;
}
