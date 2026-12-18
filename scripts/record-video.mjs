import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'https://vouch-trade.vercel.app';
const RAW = '/root/vouch-trade/video/raw';
const STILLS = '/root/vouch-trade/video/stills';
fs.mkdirSync(RAW, { recursive: true });
fs.mkdirSync(STILLS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args: ['--no-sandbox', '--force-device-scale-factor=1'] });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, recordVideo: { dir: RAW, size: { width: 1920, height: 1080 } }, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(() => {
  const style = document.createElement('style');
  style.textContent = `
    #vc-cursor{position:fixed;left:-100px;top:-100px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,255,255,.92);border:2.5px solid #14161c;box-shadow:0 2px 10px rgba(0,0,0,.45),0 0 0 4px rgba(227,161,42,.25);pointer-events:none;z-index:2147483647;transition:transform .08s ease}
    #vc-cursor.down{transform:scale(.78);background:#e3a12a}
    #vc-ripple{position:fixed;left:-100px;top:-100px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid rgba(227,161,42,.9);pointer-events:none;z-index:2147483646;animation:vcRipple .45s ease-out forwards;opacity:0}
    @keyframes vcRipple{0%{transform:scale(1);opacity:.9}100%{transform:scale(3.2);opacity:0}}
  `;
  document.documentElement.appendChild(style);
  let cur = null;
  function ensure() {
    if (!cur) { cur = document.createElement('div'); cur.id = 'vc-cursor'; document.documentElement.appendChild(cur); }
    return cur;
  }
  window.addEventListener('mousemove', (e) => { const c = ensure(); c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
  window.addEventListener('mousedown', (e) => {
    const c = ensure(); c.classList.add('down');
    const r = document.createElement('div'); r.id = 'vc-ripple'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
    document.documentElement.appendChild(r); setTimeout(() => r.remove(), 500);
  }, true);
  window.addEventListener('mouseup', () => { if (cur) cur.classList.remove('down'); }, true);
});

async function moveTo(page, x, y, steps = 22) { await page.mouse.move(x, y, { steps }); await sleep(160); }
async function clickSel(page, sel, wait = 650) {
  const loc = page.locator(sel).first();
  await loc.scrollIntoViewIfNeeded();
  await sleep(260);
  const box = await loc.boundingBox();
  if (!box) throw new Error('no box for ' + sel);
  await moveTo(page, box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await sleep(70); await page.mouse.up();
  await sleep(wait);
}
async function typeSel(page, sel, text, delay = 12) {
  const loc = page.locator(sel).first();
  await loc.scrollIntoViewIfNeeded();
  await sleep(220);
  const box = await loc.boundingBox();
  await moveTo(page, box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await sleep(50); await page.mouse.up();
  await sleep(120);
  await page.keyboard.press('Control+A');
  await page.keyboard.type(text, { delay });
  await sleep(260);
}
async function finishPage(page, name) {
  const v = page.video();
  await page.close();
  const p = await v.path();
  const dest = path.join(RAW, `${name}.webm`);
  fs.renameSync(p, dest);
  console.log('recorded', name, fs.statSync(dest).size);
  return dest;
}

const meta = { base: BASE, scenes: {} };

// ---------- Still: home hero ----------
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(900);
  await p.screenshot({ path: path.join(STILLS, 'hero.png') });
  await p.close();
}
// ---------- Still: closing card (rendered HTML) ----------
{
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1920, height: 1080 });
  await p.setContent(`<!doctype html><html><body style="margin:0;background:#101814;color:#f4efe4;font-family:Georgia,serif;display:flex;align-items:center;justify-content:center;height:100vh">
  <div style="width:1500px;padding:0 40px">
    <div style="font-family:Arial,sans-serif;font-size:20px;letter-spacing:.32em;color:#e3a12a;font-weight:700">VOUCH TRADE</div>
    <div style="font-size:92px;line-height:1.04;margin:26px 0 18px;font-weight:500">Protect the money until<br>the goods are <em style="color:#e3a12a">proven.</em></div>
    <div style="font-family:Arial,sans-serif;font-size:30px;color:#bfd0c6;max-width:1250px;line-height:1.45">Hold-invoice settlement for off-platform purchase orders on CKB Fiber. Deposit locked on inspection · balance locked on B/L + telex release · cargo gate tied to the settlement receipt · missed deadline cancels the hold and pays the supplier bond.</div>
    <div style="display:flex;gap:44px;margin-top:54px;font-family:Arial,sans-serif">
      <div><div style="font-size:18px;color:#8fa39a;letter-spacing:.14em">LIVE APP</div><div style="font-size:34px;color:#f4efe4;margin-top:6px">vouch-trade.vercel.app</div></div>
      <div><div style="font-size:18px;color:#8fa39a;letter-spacing:.14em">LIVE PROOF</div><div style="font-size:34px;color:#f4efe4;margin-top:6px">vouch-trade.vercel.app/#/proof</div></div>
      <div><div style="font-size:18px;color:#8fa39a;letter-spacing:.14em">SOURCE</div><div style="font-size:34px;color:#f4efe4;margin-top:6px">github.com/NSEVEjk0/vouch-trade</div></div>
    </div>
    <div style="font-family:Arial,sans-serif;font-size:19px;color:#8fa39a;margin-top:52px;line-height:1.5">Testnet demo on CKB Pudge · Fibt has no real-money value (1 Fibt = $1,000 demo notional) · demo counterparties · supplier bond paid via real keysend from an operator-backed testnet reserve, not yet a trustless CKB cell script.</div>
  </div></body></html>`);
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(STILLS, 'closing.png') });
  await p.close();
}

// ---------- Scene 1: agent creates protected order ----------
let orderId;
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/agent`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(900);
  await typeSel(p, '#title', '2,000 USB-C GaN chargers — Q1 restock', 9);
  await typeSel(p, '#poNumber', 'PO-2026-001', 14);
  await typeSel(p, '#goods', '2,000 × 65W GaN USB-C chargers, CE/FCC, retail packaging, per approved sample', 5);
  await p.evaluate(() => window.scrollTo({ top: 180, behavior: 'smooth' }));
  await sleep(500);
  await moveTo(p, 1250, 560, 16);
  await sleep(500);
  await clickSel(p, '[data-preset="demo"]', 500);
  await clickSel(p, '#create-order-btn', 1300);
  await p.waitForSelector('#accept-btn', { timeout: 20000 });
  await p.waitForTimeout(1200);
  orderId = p.url().split('/').pop();
  await p.screenshot({ path: path.join(STILLS, 'draft.png') });
  await finishPage(p, 's1-agent-create');
  meta.scenes.s1 = { orderId };
  console.log('order id', orderId);
}

// ---------- Scene 2: importer accepts & funds deposit ----------
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/order/${orderId}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(1000);
  await p.evaluate(() => window.scrollTo({ top: 420, behavior: 'smooth' }));
  await sleep(700);
  await clickSel(p, '#accept-btn', 1400);
  await p.waitForSelector('#pay-btn-0', { timeout: 15000 });
  await p.waitForTimeout(1200);
  await p.evaluate(() => document.querySelector('.milestone-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  await sleep(900);
  await clickSel(p, '#pay-btn-0', 400);
  await p.waitForFunction(() => document.body.innerText.includes('Funds locked — 12 Fibt encumbered'), { timeout: 25000 });
  await p.waitForTimeout(1600);
  await p.evaluate(() => window.scrollTo({ top: 520, behavior: 'smooth' }));
  await sleep(1100);
  await p.screenshot({ path: path.join(STILLS, 'held.png') });
  await finishPage(p, 's2-accept-pay');
}

// ---------- Scene 3: inspector PASS → supplier seals → reveal → docs ----------
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/order/${orderId}/inspector`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#attest-pass-btn', { timeout: 15000 });
  await p.waitForTimeout(1200);
  await p.evaluate(() => document.querySelector('#attest-pass-btn')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(900);
  await clickSel(p, '#attest-pass-btn', 1700);
  await p.waitForFunction(() => document.body.innerText.includes('INSPECTION CERTIFICATE'), { timeout: 15000 });
  await p.waitForTimeout(1400);

  await p.goto(`${BASE}/#/order/${orderId}/supplier`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#seal-btn-0', { timeout: 15000 });
  await p.waitForTimeout(1200);
  await p.evaluate(() => document.querySelector('#seal-btn-0')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(900);
  await p.screenshot({ path: path.join(STILLS, 'supplier-seal.png') });
  await clickSel(p, '#seal-btn-0', 1700);
  await p.waitForFunction(() => document.body.innerText.includes('SEALED PRODUCTION PACK'), { timeout: 20000 });
  await p.waitForTimeout(1600);
  await p.evaluate(() => document.querySelector('.sealed-pack')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(1300);
  await p.screenshot({ path: path.join(STILLS, 'sealed.png') });

  await p.goto(`${BASE}/#/order/${orderId}`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#reveal-btn-0', { timeout: 15000 });
  await p.waitForTimeout(1600);
  await p.evaluate(() => document.querySelector('.sealed-pack')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(1600);
  await clickSel(p, '#reveal-btn-0', 1800);
  await p.waitForSelector('#release-local-btn-0', { timeout: 20000 });
  await p.waitForTimeout(1400);
  await clickSel(p, '#release-local-btn-0', 1200);
  await p.waitForFunction(() => document.getElementById('docs-0')?.innerText.includes('INSPECTION CERTIFICATE'), { timeout: 20000 });
  await p.waitForTimeout(1500);
  await p.evaluate(() => document.querySelector('.docs-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  await sleep(1800);
  await p.screenshot({ path: path.join(STILLS, 'docs.png') });
  await finishPage(p, 's3-inspect-seal');
}

// ---------- Scene 4: balance milestone + forwarder + shipping docs ----------
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/order/${orderId}`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#pay-btn-1', { timeout: 15000 });
  await p.waitForTimeout(1000);
  await p.evaluate(() => { const el = document.querySelectorAll('.milestone-card')[1]; el?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  await sleep(1200);
  await clickSel(p, '#pay-btn-1', 400);
  await p.waitForFunction(() => document.body.innerText.includes('Funds locked — 28 Fibt encumbered'), { timeout: 25000 });
  await p.waitForTimeout(1600);

  await p.goto(`${BASE}/#/order/${orderId}/forwarder`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#attest-bl-btn', { timeout: 15000 });
  await p.waitForTimeout(1300);
  await p.evaluate(() => document.querySelector('#attest-bl-btn')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(900);
  await p.screenshot({ path: path.join(STILLS, 'forwarder-attest.png') });
  await clickSel(p, '#attest-bl-btn', 1600);

  await p.goto(`${BASE}/#/order/${orderId}/supplier`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#seal-btn-1', { timeout: 15000 });
  await p.waitForTimeout(1200);
  await p.evaluate(() => document.querySelector('#seal-btn-1')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  await sleep(900);
  await clickSel(p, '#seal-btn-1', 1600);
  await p.waitForFunction(() => document.body.innerText.includes('SEALED SHIPPING PACK'), { timeout: 20000 });
  await p.waitForTimeout(1200);

  await p.goto(`${BASE}/#/order/${orderId}`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#reveal-btn-1', { timeout: 15000 });
  await p.waitForTimeout(1600);
  await p.evaluate(() => { const el = document.querySelectorAll('.milestone-card')[1]; el?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  await sleep(1400);
  await clickSel(p, '#reveal-btn-1', 1800);
  await p.waitForSelector('#release-local-btn-1', { timeout: 20000 });
  await p.waitForTimeout(1300);
  await clickSel(p, '#release-local-btn-1', 1200);
  await p.waitForFunction(() => document.getElementById('docs-1')?.innerText.includes('HOUSE BILL OF LADING'), { timeout: 20000 });
  await p.waitForTimeout(1500);
  await p.evaluate(() => document.querySelectorAll('.docs-wrap')[1]?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  await sleep(1800);
  await p.screenshot({ path: path.join(STILLS, 'shipping-docs.png') });
  await finishPage(p, 's4-balance-docs');
}

// ---------- Scene 5: forwarder cargo gate ----------
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/order/${orderId}/forwarder`, { waitUntil: 'networkidle' });
  await p.waitForSelector('#gate-btn', { timeout: 15000 });
  await p.waitForTimeout(1500);
  await p.evaluate(() => document.querySelector('.gate-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  await sleep(1600);
  await p.screenshot({ path: path.join(STILLS, 'gate-authorized.png') });
  await clickSel(p, '#gate-btn', 1800);
  await p.waitForFunction(() => document.body.innerText.includes('Telex release & cargo authorized.') || document.body.innerText.includes('GATE RELEASED'), { timeout: 15000 });
  await p.waitForTimeout(1800);

  await p.goto(`${BASE}/#/order/${orderId}`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(1400);
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await sleep(1300);
  await p.screenshot({ path: path.join(STILLS, 'completed.png') });
  await finishPage(p, 's5-cargo-gate');
}

// ---------- Scene 6: ghost flow (real expiry + bond keysend) ----------
let ghostId;
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/agent`, { waitUntil: 'networkidle' });
  await p.waitForTimeout(900);
  await typeSel(p, '#title', 'Ghost demo — missed inspection window', 10);
  await typeSel(p, '#poNumber', 'PO-2026-GHOST', 14);
  await typeSel(p, '#goods', '1,000 × USB-C cables — inspection ghost demo', 6);
  await typeSel(p, '#usdTotal', '5000', 14);
  await typeSel(p, '#bondUnits', '1', 14);
  await p.evaluate(() => window.scrollTo({ top: 200, behavior: 'smooth' }));
  await sleep(500);
  await clickSel(p, '[data-preset="ghost"]', 600);
  await clickSel(p, '#create-order-btn', 1300);
  await p.waitForSelector('#accept-btn', { timeout: 20000 });
  await p.waitForTimeout(800);
  ghostId = p.url().split('/').pop();
  await clickSel(p, '#accept-btn', 1400);
  await p.waitForSelector('#pay-btn-0', { timeout: 15000 });
  await p.waitForTimeout(900);
  await clickSel(p, '#pay-btn-0', 500);
  await p.waitForFunction(() => document.body.innerText.includes('Funds locked — 2 Fibt encumbered'), { timeout: 25000 });
  await p.waitForTimeout(1200);
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await p.waitForTimeout(1600);
  // wait for the real wall-clock inspection window to expire and bond to slash
  await p.waitForFunction(() => document.body.innerText.includes('Cancelled · ghost · bond slashed') && document.body.innerText.includes('bond slashed') || document.body.innerText.includes('1 Fibt paid'), { timeout: 60000 });
  await p.waitForTimeout(1500);
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await sleep(1000);
  await p.screenshot({ path: path.join(STILLS, 'ghost.png') });
  await finishPage(p, 's6-ghost');
  meta.scenes.s6 = { ghostId };
}

// ---------- Scene 7: proof console ----------
{
  const p = await ctx.newPage();
  await p.goto(`${BASE}/#/proof`, { waitUntil: 'networkidle' });
  await p.waitForSelector('.proof-card', { timeout: 20000 });
  await p.waitForTimeout(1500);
  await p.evaluate(() => window.scrollTo({ top: 340, behavior: 'smooth' }));
  await sleep(1400);
  await p.screenshot({ path: path.join(STILLS, 'proof-console.png') });
  await p.evaluate(() => window.scrollTo({ top: 900, behavior: 'smooth' }));
  await sleep(1200);
  await p.evaluate(() => window.scrollTo({ top: 1450, behavior: 'smooth' }));
  await sleep(1400);
  const firstDetails = p.locator('.proof-card .proof-details summary').first();
  const box = await firstDetails.boundingBox();
  if (box) { await moveTo(p, box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await sleep(60); await p.mouse.up(); }
  await p.waitForTimeout(1800);
  await p.evaluate(() => window.scrollBy({ top: 520, behavior: 'smooth' }));
  await sleep(2000);
  await finishPage(p, 's7-proof');
}

meta.orderId = orderId;
meta.ghostId = ghostId;
fs.writeFileSync('/root/vouch-trade/video/meta.json', JSON.stringify(meta, null, 1));
await browser.close();
console.log('DONE', JSON.stringify(meta));
