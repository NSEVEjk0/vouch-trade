import crypto from 'node:crypto';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8792';
const EXECUTABLE = process.env.CHROME_PATH || '/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: EXECUTABLE, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
page.on('dialog', (d) => d.accept());
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
let fails = 0;
const check = (label, cond, extra = '') => { if (cond) console.log('PASS', label, extra); else { fails++; console.log('FAIL', label, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (hex) => '0x' + crypto.createHash('sha256').update(Buffer.from(hex.replace(/^0x/, ''), 'hex')).digest('hex');
async function api(path, opts = {}) {
  const r = await fetch(`${BASE}${path}`, { ...opts, headers: { 'content-type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${path} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function getOrder(id) { return (await api(`/api/orders/${id}`)).order; }
async function waitOrder(id, pred, timeoutMs = 20000) {
  const start = Date.now(); let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await getOrder(id);
    if (pred(last)) return last;
    await sleep(350);
  }
  throw new Error(`timeout waiting order ${id}: phase=${last?.phase} ms=${JSON.stringify(last?.milestones?.map((m) => [m.status, m.cancelReason, m.payment?.status]))} bond=${last?.bond?.status}`);
}
async function waitFor(fn, timeoutMs = 12000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await fn()) return true; } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label}`);
}

// ---------- 1. Landing ----------
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
check('home renders', /Protect the money/.test(await page.locator('body').innerText()));
await page.screenshot({ path: 'shots/e2e-00-home.png' });

// ---------- 2. Create $40k order via agent workspace UI ----------
await page.goto(`${BASE}/#/agent`, { waitUntil: 'networkidle' });
await page.waitForSelector('#create-order-form');
await page.fill('#title', '2,000 USB-C GaN chargers — Q1 restock');
await page.fill('#poNumber', 'PO-2026-001');
await page.fill('#goods', '2,000 × 65W GaN USB-C chargers, CE/FCC, retail packaging, per approved sample');
await page.fill('#usdTotal', '40000');
await page.fill('#depositPct', '30');
await page.fill('#bondUnits', '4');
await page.click('[data-preset="demo"]');
await page.click('#create-order-btn');
await page.waitForURL(/#\/order\/ord_[a-f0-9]+/, { timeout: 15000 });
const id1 = page.url().split('/').pop();
await page.waitForSelector('#accept-btn');
await page.screenshot({ path: 'shots/e2e-01-draft.png' });
check('agent creates draft order via UI', id1.startsWith('ord_'));

// ---------- 3. Importer accepts: browser generates R1/R2 ----------
let o = await getOrder(id1);
check('order draft has two milestones', o.milestones.length === 2 && o.milestones[0].fibt === 12 && o.milestones[1].fibt === 28);
await page.click('#accept-btn');
o = await waitOrder(id1, (x) => x.phase === 'awaiting_deposit' && x.milestones[0].status === 'awaiting_payment' && x.milestones[1].status === 'awaiting_payment' && x.milestones[0].paymentHash && x.milestones[1].paymentHash && x.evidence.balances.some((b) => b.label.startsWith('order accepted')));
check('accept creates two hold invoices (Open)', o.milestones[0].paymentHash && o.milestones[1].paymentHash && o.milestones[0].status === 'awaiting_payment' && o.milestones[1].status === 'awaiting_payment', JSON.stringify(o.milestones.map(m=>[m.status, !!m.paymentHash])));
const R1 = await page.evaluate((id) => localStorage.getItem(`vouch-trade:r:${id}:0`), id1);
const R2 = await page.evaluate((id) => localStorage.getItem(`vouch-trade:r:${id}:1`), id1);
check('browser generated R1 and R2 locally', /^0x[0-9a-f]{64}$/.test(R1 || '') && /^0x[0-9a-f]{64}$/.test(R2 || '') && sha256(R1) === o.milestones[0].paymentHash && sha256(R2) === o.milestones[1].paymentHash);

// baseline snapshots
const snapCreate = o.evidence.balances.find((b) => b.label.startsWith('order accepted')) || o.evidence.balances.find((b) => b.label.startsWith('order created'));

// ---------- 4. Pay deposit ----------
await page.waitForSelector('#pay-btn-0');
await page.click('#pay-btn-0');
o = await waitOrder(id1, (x) => x.milestones[0].status === 'held');
const snapHeld1 = o.evidence.balances.find((b) => b.label.startsWith('held') && b.milestone === 'deposit');
check('deposit hold reaches Received; funds encumbered, supplier spendable unchanged', snapHeld1 && snapHeld1.payee.received_tlc_balance === snapCreate.payee.received_tlc_balance + 12 * 1e8 && snapHeld1.payee.local_balance === snapCreate.payee.local_balance && snapHeld1.payer.offered_tlc_balance === snapCreate.payer.offered_tlc_balance + 12 * 1e8, JSON.stringify({ held: snapHeld1?.payee.received_tlc_balance }));
await page.waitForTimeout(400);
await page.screenshot({ path: 'shots/e2e-02-deposit-held.png' });

// ---------- 5. Inspector signs PASS ----------
await page.goto(`${BASE}/#/order/${id1}/inspector`, { waitUntil: 'networkidle' });
await page.waitForSelector('#attest-pass-btn');
await page.screenshot({ path: 'shots/e2e-03-inspector.png' });
await page.click('#attest-pass-btn');
o = await waitOrder(id1, (x) => x.milestones[0].attestations?.some((a) => a.type === 'inspection_pass'));
check('inspector PASS certificate signed', o.milestones[0].attestations[0].signerName.includes('Tariq'));

// ---------- 6. Supplier seals production pack ----------
await page.goto(`${BASE}/#/order/${id1}/supplier`, { waitUntil: 'networkidle' });
await page.waitForSelector('#seal-btn-0');
await page.click('#seal-btn-0');
o = await waitOrder(id1, (x) => x.milestones[0].status === 'sealed');
check('production pack sealed with commitment + ciphertext', !!o.milestones[0].commitment && !!o.milestones[0].ciphertext?.ciphertextB64 && o.milestones[0].docTypes.includes('Packing list'));
check('plaintext documents never sent to gateway', !JSON.stringify(o).includes('INV-2026-0412') && !JSON.stringify(o).includes('412 kg'));
const K1 = await page.evaluate((id) => localStorage.getItem(`vouch-trade:k:${id}:0`), id1);
check('supplier browser holds K1', /^0x[0-9a-f]{64}$/.test(K1 || ''));
await page.screenshot({ path: 'shots/e2e-04-supplier-sealed.png' });

// ---------- 7. Importer verifies, reveals R1, settles, unlocks docs ----------
await page.goto(`${BASE}/#/order/${id1}`, { waitUntil: 'networkidle' });
await page.waitForSelector('#reveal-btn-0');
await waitFor(async () => (await page.locator('#seal-verify-0 .verify-badge.ok').count()) >= 3, 10000, 'seal verify badges');
check('importer browser verified attestation + seal commitment', true);
await page.screenshot({ path: 'shots/e2e-05-sealed-asker.png' });
await page.click('#reveal-btn-0');
o = await waitOrder(id1, (x) => x.milestones[0].status === 'settled' && x.milestones[0].invoiceFinalStatus === 'Paid' && x.milestones[0].payment?.status === 'Success');
const snapSettled1 = o.evidence.balances.find((b) => b.label.includes('settled') && b.milestone === 'deposit');
check('deposit settles via settle_invoice(H1, R1)', snapSettled1 && snapSettled1.payee.local_balance === snapHeld1.payee.local_balance + 12 * 1e8 && snapSettled1.payer.local_balance === snapHeld1.payer.local_balance - 12 * 1e8);
await page.waitForSelector('#release-local-btn-0', { timeout: 8000 });
await page.click('#release-local-btn-0');
o = await waitOrder(id1, (x) => !!x.milestones[0].releaseKey);
await waitFor(async () => (await page.locator('#docs-0').innerText()).includes('INSPECTION CERTIFICATE'), 12000, 'production docs decrypt');
const docs0 = await page.locator('#docs-0').innerText();
check('production pack decrypts with verified commitment', docs0.includes('INSPECTION CERTIFICATE') && docs0.includes('COMMERCIAL INVOICE') && docs0.includes('PACKING LIST') && docs0.includes('INV-2026-0412'));
await waitFor(async () => (await page.locator('#doc-verify-0 .verify-badge.ok').count()) >= 6, 8000, 'doc verify badges');
check('all six document verification checks pass', true);
await page.screenshot({ path: 'shots/e2e-06-deposit-docs.png' });

// ---------- 8. Pay balance ----------
o = await getOrder(id1);
check('phase moves to awaiting_balance after deposit settlement', o.phase === 'awaiting_balance');
await page.waitForSelector('#pay-btn-1');
await page.click('#pay-btn-1');
o = await waitOrder(id1, (x) => x.milestones[1].status === 'held');
const snapHeld2 = o.evidence.balances.find((b) => b.label.startsWith('held') && b.milestone === 'balance');
const snapDepSettled = o.evidence.balances.filter((b) => b.label.startsWith('settled') && b.milestone === 'deposit').at(-1) || snapSettled1;
check('balance hold reaches Received (28 Fibt held)', snapHeld2 && snapHeld2.payee.received_tlc_balance === snapDepSettled.payee.received_tlc_balance + 28 * 1e8 && snapHeld2.payee.local_balance === snapDepSettled.payee.local_balance, JSON.stringify({ rec: snapHeld2?.payee.received_tlc_balance, base: snapDepSettled?.payee.received_tlc_balance }));

// ---------- 9. Forwarder attests B/L + telex ----------
await page.goto(`${BASE}/#/order/${id1}/forwarder`, { waitUntil: 'networkidle' });
await page.waitForSelector('#attest-bl-btn');
await page.screenshot({ path: 'shots/e2e-07-forwarder.png' });
await page.click('#attest-bl-btn');
o = await waitOrder(id1, (x) => x.milestones[1].attestations?.some((a) => a.type === 'bl_telex'));
check('forwarder signs B/L + telex attestation', o.milestones[1].attestations.some((a) => a.type === 'bl_telex' && a.signerName.includes('Omar')));

// ---------- 10. Supplier seals shipping pack ----------
await page.goto(`${BASE}/#/order/${id1}/supplier`, { waitUntil: 'networkidle' });
await page.waitForSelector('#seal-btn-1');
await page.click('#seal-btn-1');
o = await waitOrder(id1, (x) => x.milestones[1].status === 'sealed');
check('shipping pack sealed', !!o.milestones[1].commitment && o.milestones[1].docTypes.includes('House Bill of Lading'));
const K2 = await page.evaluate((id) => localStorage.getItem(`vouch-trade:k:${id}:1`), id1);
check('supplier browser holds K2', /^0x[0-9a-f]{64}$/.test(K2 || ''));

// ---------- 11. Importer reveals R2, settles balance, unlocks shipping docs ----------
await page.goto(`${BASE}/#/order/${id1}`, { waitUntil: 'networkidle' });
await page.waitForSelector('#reveal-btn-1');
await waitFor(async () => (await page.locator('#seal-verify-1 .verify-badge.ok').count()) >= 3, 10000, 'seal2 verify badges');
await page.click('#reveal-btn-1');
o = await waitOrder(id1, (x) => x.milestones[1].status === 'settled' && x.milestones[1].payment?.status === 'Success' && x.cargoGate.status === 'authorized');
check('balance settles and cargo gate authorizes on verified receipt', o.cargoGate.status === 'authorized' && o.cargoGate.receipt?.paymentStatus === 'Success' && o.cargoGate.receipt?.invoiceStatus === 'Paid');
const snapSettled2 = o.evidence.balances.find((b) => b.label.includes('settled') && b.milestone === 'balance');
check('balance moves 28 Fibt to supplier', snapSettled2 && snapSettled2.payee.local_balance === snapHeld2.payee.local_balance + 28 * 1e8 && snapSettled2.payer.local_balance === snapHeld2.payer.local_balance - 28 * 1e8);
await page.waitForSelector('#release-local-btn-1', { timeout: 8000 });
await page.click('#release-local-btn-1');
o = await waitOrder(id1, (x) => !!x.milestones[1].releaseKey);
await waitFor(async () => (await page.locator('#docs-1').innerText()).includes('HOUSE BILL OF LADING'), 12000, 'shipping docs decrypt');
const docs1 = await page.locator('#docs-1').innerText();
check('shipping pack decrypts (B/L + telex release)', docs1.includes('HOUSE BILL OF LADING') && docs1.includes('TELEX RELEASE') && docs1.includes('COSU6389471120'));
await page.screenshot({ path: 'shots/e2e-08-balance-docs.png' });

// ---------- 12. Forwarder releases telex & cargo ----------
await page.goto(`${BASE}/#/order/${id1}/forwarder`, { waitUntil: 'networkidle' });
await page.waitForSelector('#gate-btn');
await page.screenshot({ path: 'shots/e2e-09-gate-authorized.png' });
await page.click('#gate-btn');
o = await waitOrder(id1, (x) => x.cargoGate.status === 'released' && x.phase === 'completed');
check('cargo gate releases telex & completes order', o.phase === 'completed' && o.cargoGate.releasedAt && o.cargoGate.releasedBy.includes('Omar'));
await page.goto(`${BASE}/#/order/${id1}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(700);
await page.screenshot({ path: 'shots/e2e-10-completed.png' });

// ---------- 13. Ghost flow via UI (real expiry -> cancel + bond keysend) ----------
await page.goto(`${BASE}/#/agent`, { waitUntil: 'networkidle' });
await page.waitForSelector('#create-order-form');
await page.fill('#title', 'Ghost demo — missed inspection window');
await page.fill('#poNumber', 'PO-2026-GHOST');
await page.fill('#goods', '1,000 × USB-C cables, inspection ghost demo');
await page.fill('#usdTotal', '5000');
await page.fill('#depositPct', '30');
await page.fill('#bondUnits', '1');
await page.click('[data-preset="ghost"]');
await page.click('#create-order-btn');
await page.waitForURL(/#\/order\/ord_[a-f0-9]+/, { timeout: 15000 });
const id2 = page.url().split('/').pop();
await page.waitForSelector('#accept-btn');
await page.click('#accept-btn');
await waitOrder(id2, (x) => x.phase === 'awaiting_deposit');
await page.waitForSelector('#pay-btn-0');
await page.click('#pay-btn-0');
let o2 = await waitOrder(id2, (x) => x.milestones[0].status === 'held');
const snapGhostBefore = o2.evidence.balances.find((b) => b.label.startsWith('held') && b.milestone === 'deposit');
o2 = await waitOrder(id2, (x) => x.phase === 'failed' && x.milestones[0].status === 'cancelled' && x.bond.status === 'slashed' && x.milestones[0].payment?.status === 'Failed', 50000);
check('ghost order: real expiry cancels deposit hold', o2.milestones[0].cancelReason === 'ghost_deadline' && o2.milestones[0].invoiceFinalStatus === 'Cancelled');
check('ghost payment fails with InvoiceCancelled', o2.milestones[0].payment.failedError === 'InvoiceCancelled');
const slash = o2.bond.slashes.find((s) => s.status === 'Success');
check('ghost bond paid via real keysend', !!slash && slash.reason === 'ghost_deadline' && slash.amountUnits === 1);
const snapGhostAfter = o2.evidence.balances.find((b) => b.label.startsWith('bond slashed'));
check('bond keysend moves 1 Fibt supplier -> importer', snapGhostAfter && snapGhostBefore && snapGhostAfter.payee.local_balance === snapGhostBefore.payee.local_balance - 1e8 && snapGhostAfter.payer.local_balance === snapGhostBefore.payer.local_balance + 1e8, JSON.stringify({ before: snapGhostBefore?.payer.local_balance, after: snapGhostAfter?.payer.local_balance }));
check('balance milestone cancelled too', o2.milestones[1].status === 'cancelled');
await page.waitForTimeout(700);
await page.screenshot({ path: 'shots/e2e-11-ghosted.png' });

// ---------- 14. Inspection FAIL path via API (real cancel + slash) ----------
function randSecret() { return '0x' + crypto.randomBytes(32).toString('hex'); }
async function createOrderApi(params) {
  return (await api('/api/orders', { method: 'POST', body: params })).order;
}
const failOrder = await createOrderApi({ agentHandle: 'dune', title: 'Inspection fail demo', poNumber: 'PO-2026-FAIL', supplierId: 'surat', goods: 'Cotton shirting rolls — inspection fail demo', usdTotal: 5000, depositPct: 30, bondUnits: 1, inspectionWindowSeconds: 120, shippingWindowSeconds: 120, importer: { name: 'Fail Demo Importer', company: 'Harbor Textiles LLC', city: 'Dubai, UAE' } });
const fR1 = randSecret(), fR2 = randSecret();
await api(`/api/orders/${failOrder.id}/accept`, { method: 'POST', body: { paymentHash1: sha256(fR1), paymentHash2: sha256(fR2) } });
await api(`/api/orders/${failOrder.id}/milestones/0/pay-demo`, { method: 'POST' });
await waitOrder(failOrder.id, (x) => x.milestones[0].status === 'held');
const failRes = await api(`/api/orders/${failOrder.id}/milestones/0/attest`, { method: 'POST', body: { role: 'inspector', signerName: 'Fail Demo Inspector', verdict: 'FAIL', data: { checklist: { 'Quality and specs match approved sample': false }, notes: 'Fabric weight below spec' } } });
const fo = await waitOrder(failOrder.id, (x) => x.phase === 'failed' && x.bond.status === 'slashed' && x.milestones[0].status === 'cancelled');
check('inspection FAIL cancels deposit hold and slashes bond', fo.milestones[0].cancelReason === 'inspection_failed' && fo.bond.slashes.some((s) => s.status === 'Success' && s.reason === 'inspection_failed'));

// ---------- 15. Key-withheld bond claim via API ----------
const claimOrder = await createOrderApi({ agentHandle: 'dune', title: 'Key withheld demo', poNumber: 'PO-2026-CLAIM', supplierId: 'shenzhen', goods: 'Key withheld claim path test', usdTotal: 5000, depositPct: 30, bondUnits: 1, inspectionWindowSeconds: 120, shippingWindowSeconds: 120, keyReleaseGraceSeconds: 5, importer: { name: 'Claim Demo Importer', company: 'Apex Imports LLC', city: 'Dubai, UAE' } });
const cR1 = randSecret(), cR2 = randSecret();
await api(`/api/orders/${claimOrder.id}/accept`, { method: 'POST', body: { paymentHash1: sha256(cR1), paymentHash2: sha256(cR2) } });
await api(`/api/orders/${claimOrder.id}/milestones/0/pay-demo`, { method: 'POST' });
await waitOrder(claimOrder.id, (x) => x.milestones[0].status === 'held');
await api(`/api/orders/${claimOrder.id}/milestones/0/attest`, { method: 'POST', body: { role: 'inspector', signerName: 'Claim Demo Inspector', verdict: 'PASS', data: { checklist: { 'Quantity matches PO': true }, notes: 'ok' } } });
const cK = randSecret();
const cHK = sha256(cK);
const dummyCt = crypto.randomBytes(140).toString('base64');
const dummyIv = crypto.randomBytes(12).toString('base64');
await api(`/api/orders/${claimOrder.id}/milestones/0/seal`, { method: 'POST', body: { ciphertextB64: dummyCt, ivB64: dummyIv, hK: cHK, docTypes: ['Packing list'] } });
let wrongOk = false;
try { await api(`/api/orders/${claimOrder.id}/milestones/0/reveal`, { method: 'POST', body: { R: cR2 } }); wrongOk = true; } catch { /* expected hash_mismatch */ }
check('wrong preimage rejected at reveal', !wrongOk);
await api(`/api/orders/${claimOrder.id}/milestones/0/reveal`, { method: 'POST', body: { R: cR1 } });
await waitOrder(claimOrder.id, (x) => x.milestones[0].status === 'settled' && !!x.milestones[0].keyClaimEligibleAt);
let earlyClaim = false;
try { await api(`/api/orders/${claimOrder.id}/milestones/0/claim-bond`, { method: 'POST' }); earlyClaim = true; } catch { /* expected grace_active */ }
check('bond claim rejected during grace', !earlyClaim);
await waitOrder(claimOrder.id, (x) => Date.now() >= x.milestones[0].keyClaimEligibleAt + 300, 10000);
await api(`/api/orders/${claimOrder.id}/milestones/0/claim-bond`, { method: 'POST' });
const co = await waitOrder(claimOrder.id, (x) => x.bond.status === 'slashed');
check('withheld key claim slashes bond via real keysend', co.bond.slashes.some((s) => s.status === 'Success' && s.reason === 'key_withheld'));

// ---------- 16. Invariants: reveal before seal, wrong R ----------
const invOrder = await createOrderApi({ agentHandle: 'dune', title: 'Invariant test order', poNumber: 'PO-2026-INV', supplierId: 'shenzhen', goods: 'Invariant checks', usdTotal: 5000, depositPct: 30, bondUnits: 1, inspectionWindowSeconds: 120, shippingWindowSeconds: 120, importer: { name: 'Invariant Importer', company: 'Test LLC', city: 'Dubai, UAE' } });
const iR1 = randSecret(), iR2 = randSecret();
await api(`/api/orders/${invOrder.id}/accept`, { method: 'POST', body: { paymentHash1: sha256(iR1), paymentHash2: sha256(iR2) } });
await api(`/api/orders/${invOrder.id}/milestones/0/pay-demo`, { method: 'POST' });
await waitOrder(invOrder.id, (x) => x.milestones[0].status === 'held');
let revealEarly = false;
try { await api(`/api/orders/${invOrder.id}/milestones/0/reveal`, { method: 'POST', body: { R: iR1 } }); revealEarly = true; } catch { /* expected */ }
check('reveal rejected before a sealed commitment exists', !revealEarly);
// reveal rejected before seal verified above; now cancel before seal returns the hold with no bond slash
await api(`/api/orders/${invOrder.id}/cancel`, { method: 'POST' });
const io = await waitOrder(invOrder.id, (x) => x.phase === 'cancelled');
check('importer cancel returns hold without bond slash', io.outcome === 'cancelled' && io.bond.status === 'active' && io.milestones[0].status === 'cancelled');

// ---------- 17. Proof page ----------
await page.goto(`${BASE}/#/proof`, { waitUntil: 'networkidle' });
await page.waitForSelector('.proof-card');
const proofText = await page.locator('#view').innerText();
check('proof page renders multi-milestone evidence and truth matrix', /REAL ON PUDGE TODAY/.test(proofText) && /HOUSE BILL OF LADING/.test(proofText) === false && /ghost_deadline/.test(proofText) && /cargo gate/i.test(proofText));
const proofCards = await page.locator('.proof-card').count();
check('proof cards rendered', proofCards >= 5, `cards=${proofCards}`);
await page.waitForTimeout(500);
await page.screenshot({ path: 'shots/e2e-12-proof.png' });
const proof = await api('/api/proof');
fs.mkdirSync('docs/evidence', { recursive: true });
fs.writeFileSync('docs/evidence/live-proof-evidence.json', JSON.stringify({ capturedAt: new Date().toISOString(), network: proof.network, channel: proof.channel, counts: proof.counts, orders: proof.orders.slice(0, 12) }, null, 1));
check('no console/page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
console.log(fails === 0 ? 'ALL VOUCH TRADE E2E CHECKS PASSED' : `${fails} CHECK(S) FAILED`);
await browser.close();
process.exit(fails === 0 ? 0 : 1);
