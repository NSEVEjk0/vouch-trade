import { api } from '../lib/api.js';
import { esc, toast, fmtTime, copyText, bindCopyButtons } from '../lib/ui.js';
import { phaseLabel, phasePill } from './home.js';

export async function renderAgent(root) {
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading agent workspace…</div>`;
  let ws;
  let orders;
  try {
    const [w, o] = await Promise.all([api('/api/workspace'), api('/api/orders')]);
    ws = w;
    orders = o.orders || [];
  } catch (err) {
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Workspace unavailable</h2><p>${esc(err.message)}</p></div></section>`;
    return;
  }
  const agent = (ws.agents || [])[0];
  const suppliers = ws.suppliers || [];
  const stats = agent?.stats || { orders: 0, active: 0, completed: 0, protectedUsd: 0 };
  const active = orders.filter((o) => !['completed', 'failed', 'cancelled'].includes(o.phase));
  const echo = [];

  root.innerHTML = `
  <section class="wrap section agent-workspace">
    <div class="agent-head">
      <div class="agent-head-left">
        <div class="eyebrow">AGENT WORKSPACE · DEMO</div>
        <div class="expert-top big">
          <div class="avatar lg" style="background:${esc(agent?.color || '#1f5b4f')}">${esc(agent?.initials || 'LH')}</div>
          <div>
            <h1>${esc(agent?.company || 'Dune Sourcing DMCC')}</h1>
            <p class="expert-role">${esc(agent?.name || 'Layla Haddad')} · ${esc(agent?.city || 'Dubai, UAE')} · ${esc(agent?.kyb || 'KYB verified (demo)')} · ${agent?.feeSharePct ?? 35}% fee share</p>
          </div>
        </div>
      </div>
      <div class="agent-head-stats">
        <div><b>${stats.active}</b><span>active orders</span></div>
        <div><b>${stats.completed}</b><span>completed</span></div>
        <div><b>$${(stats.protectedUsd || 0).toLocaleString()}</b><span>protected volume</span></div>
        <div><b>${orders.length}</b><span>total orders</span></div>
      </div>
    </div>

    <div class="agent-grid">
      <div class="agent-main">
        <div class="section-head left tight">
          <h2>Protected orders</h2>
          <p>Each order is a multi-milestone hold-invoice contract. Share the importer link; use the role desks to act as supplier, inspector or forwarder in this testnet demo.</p>
        </div>
        ${orders.length ? `<div class="workspace-orders">
          ${orders.map((o) => `
          <article class="workspace-order">
            <div class="wo-head">
              <div>
                <div class="wo-id"><span class="mono">${esc(o.poNumber)}</span><span class="pill ${phasePill(o)}">${esc(phaseLabel(o))}</span></div>
                <h3>${esc(o.title)}</h3>
                <p class="wo-parties">${esc(o.importer.company)}, ${esc(o.importer.city)} <span>←</span> ${esc(o.supplier.name)}, ${esc(o.supplier.city)}</p>
              </div>
              <div class="wo-amount">$${o.usdTotal.toLocaleString()}<small>${o.totalFibt} Fibt · ${o.depositPct}% deposit</small></div>
            </div>
            <div class="wo-milestones">
              ${o.milestones.map((m) => `<span class="wo-ms"><i class="ms-dot ${esc(m.status)}"></i>${esc(m.key === 'deposit' ? 'Deposit' : 'Balance')} · ${esc(m.status)} ${m.fibt ? `· ${m.fibt} Fibt` : ''}</span>`).join('')}
              <span class="wo-ms"><i class="ms-dot ${o.cargoGate.status === 'released' ? 'settled' : ''}"></i>Cargo gate · ${esc(o.cargoGate.status)}</span>
            </div>
            <div class="wo-links">
              <a class="btn btn-dark btn-sm" href="#/order/${esc(o.id)}">Importer view →</a>
              <a class="btn btn-outline btn-sm" href="#/order/${esc(o.id)}/supplier">Supplier desk</a>
              <a class="btn btn-outline btn-sm" href="#/order/${esc(o.id)}/inspector">Inspector</a>
              <a class="btn btn-outline btn-sm" href="#/order/${esc(o.id)}/forwarder">Forwarder</a>
              <button class="copy-btn" data-copy="Protected order ${esc(o.poNumber)} for $${o.usdTotal.toLocaleString()}. Your deposit stays locked in your own Fiber channel until inspection passes and the B/L + telex release are attested. Open: ${location.origin}/#/order/${esc(o.id)}">Copy WhatsApp message</button>
            </div>
          </article>`).join('')}
        </div>` : `<div class="empty-card">No protected orders yet — create the first one on the right. <a href="#/proof">See live proof →</a></div>`}
      </div>

      <aside class="agent-side">
        <div class="card create-order-card">
          <div class="card-eyebrow">NEW PROTECTED ORDER</div>
          <h2>Create an order</h2>
          <p class="form-sub">Terms are pinned when the importer accepts; both payment secrets are generated in the importer’s browser.</p>
          <form id="create-order-form" class="form">
            <label for="title">Order title</label>
            <input id="title" maxlength="120" placeholder="e.g. 2,000 USB-C GaN chargers — Q1 restock" />
            <div class="two-col">
              <div><label for="poNumber">PO number</label><input id="poNumber" maxlength="40" placeholder="Auto" /></div>
              <div><label for="supplierId">Supplier</label><select id="supplierId">${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} — ${esc(s.city)}</option>`).join('')}</select></div>
            </div>
            <label for="goods">Goods description</label>
            <textarea id="goods" rows="2" maxlength="400" placeholder="e.g. 2,000 × 65W GaN USB-C chargers, CE/FCC, retail packaging, per approved sample"></textarea>
            <div class="three-col">
              <div><label for="usdTotal">PO value (USD)</label><input id="usdTotal" type="number" min="5000" max="60000" step="1000" value="40000" required /></div>
              <div><label for="depositPct">Deposit %</label><input id="depositPct" type="number" min="20" max="50" step="5" value="30" required /></div>
              <div><label for="bondUnits">Supplier bond (Fibt)</label><input id="bondUnits" type="number" min="1" max="10" step="1" value="4" required /></div>
            </div>
            <p class="form-fine" id="order-math">$40,000 = 40 Fibt testnet notional (1 Fibt = $1,000) · deposit 12 Fibt · balance 28 Fibt</p>
            <div class="three-col">
              <div><label for="incoterm">Incoterm</label><select id="incoterm"><option>FOB</option><option>CIF</option><option>EXW</option><option>DDP</option></select></div>
              <div><label for="importerName">Importer name</label><input id="importerName" value="Ahmed Al-Mansoori" maxlength="80" required /></div>
              <div><label for="importerCompany">Importer company</label><input id="importerCompany" value="Gulf Gadget Retail LLC" maxlength="100" required /></div>
            </div>
            <div class="two-col">
              <div><label for="inspectionWindowSeconds">Inspection window (seconds)</label><input id="inspectionWindowSeconds" type="number" min="10" max="2592000" value="259200" required /></div>
              <div><label for="shippingWindowSeconds">Shipping docs window (seconds)</label><input id="shippingWindowSeconds" type="number" min="10" max="2592000" value="604800" required /></div>
            </div>
            <div class="preset-row">
              <button type="button" class="link-btn" data-preset="standard">Standard · 72h / 7d</button>
              <button type="button" class="link-btn" data-preset="demo">Testnet demo clock · 10 min / 15 min</button>
              <button type="button" class="link-btn" data-preset="ghost">Ghost demo · 30s / 60s</button>
            </div>
            <button type="submit" class="btn btn-dark btn-lg btn-full" id="create-order-btn"><span>Create protected order →</span></button>
            <p class="form-fine">Testnet demo: 1 Fibt = $1,000 demo notional; Fibt has no real-money value. Mainnet settlement uses USD-stablecoin via a licensed PSP. Agents and forwarders are fictional demo counterparties.</p>
          </form>
          <div id="create-order-error" class="inline-error hidden"></div>
        </div>
        <div class="side-mini-card">
          <div class="side-mini-title">Counterparties (demo)</div>
          ${suppliers.map((s) => `<p class="supplier-line"><b>${esc(s.name)}</b><br><small>${esc(s.city)} · ${esc(s.kyb)} · ${s.stats.orders} order${s.stats.orders === 1 ? '' : 's'}${s.stats.slashed ? ` · ${s.stats.slashed} slash${s.stats.slashed === 1 ? '' : 'es'}` : ''}</small></p>`).join('')}
        </div>
      </aside>
    </div>
  </section>`;

  bindCopyButtons(root);

  // live math + presets
  const usdEl = document.getElementById('usdTotal');
  const depEl = document.getElementById('depositPct');
  const mathEl = document.getElementById('order-math');
  function updateMath() {
    const usd = Number(usdEl.value) || 0;
    const pct = Number(depEl.value) || 0;
    const fibt = Math.round(usd / 1000);
    const dep = Math.round((fibt * pct) / 100);
    mathEl.textContent = `$${usd.toLocaleString()} = ${fibt} Fibt testnet notional (1 Fibt = $1,000) · deposit ${dep} Fibt · balance ${fibt - dep} Fibt`;
  }
  usdEl.addEventListener('input', updateMath);
  depEl.addEventListener('input', updateMath);
  root.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    const p = b.dataset.preset;
    if (p === 'standard') { document.getElementById('inspectionWindowSeconds').value = 259200; document.getElementById('shippingWindowSeconds').value = 604800; }
    if (p === 'demo') { document.getElementById('inspectionWindowSeconds').value = 600; document.getElementById('shippingWindowSeconds').value = 900; }
    if (p === 'ghost') { document.getElementById('inspectionWindowSeconds').value = 30; document.getElementById('shippingWindowSeconds').value = 60; }
    toast(p === 'ghost' ? 'Ghost demo clock: inspection window 30s — do not seal to watch auto-cancel + bond' : 'Window presets applied');
  }));

  const form = document.getElementById('create-order-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('create-order-error');
    errEl.classList.add('hidden');
    const btn = document.getElementById('create-order-btn');
    btn.disabled = true;
    btn.querySelector('span').textContent = 'Creating order terms…';
    try {
      const res = await api('/api/orders', {
        method: 'POST',
        body: {
          agentHandle: agent?.handle || 'dune',
          title: document.getElementById('title').value.trim() || undefined,
          poNumber: document.getElementById('poNumber').value.trim() || undefined,
          supplierId: document.getElementById('supplierId').value,
          goods: document.getElementById('goods').value.trim() || undefined,
          incoterm: document.getElementById('incoterm').value,
          usdTotal: Number(usdEl.value),
          depositPct: Number(depEl.value),
          bondUnits: Number(document.getElementById('bondUnits').value),
          inspectionWindowSeconds: Number(document.getElementById('inspectionWindowSeconds').value),
          shippingWindowSeconds: Number(document.getElementById('shippingWindowSeconds').value),
          importer: {
            name: document.getElementById('importerName').value.trim(),
            company: document.getElementById('importerCompany').value.trim(),
            city: 'Dubai, UAE',
          },
        },
      });
      toast('Order created — share the importer link');
      location.hash = `#/order/${res.order.id}`;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      btn.disabled = false;
      btn.querySelector('span').textContent = 'Create protected order →';
    }
  });
  void fmtTime;
  void active;
  void echo;
}
