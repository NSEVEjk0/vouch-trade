import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args: ['--no-sandbox'] });
const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await p.setContent(`<!doctype html><html><body style="margin:0;background:radial-gradient(ellipse at 80% 10%, rgba(227,161,42,.16), transparent 45%), linear-gradient(155deg,#0d1512,#101814 50%,#0b1310);color:#f4efe4;font-family:Georgia,serif;display:flex;align-items:center;justify-content:center;height:100vh">
  <div style="width:1660px">
    <div style="font-family:Arial,sans-serif;font-size:21px;letter-spacing:.34em;color:#e3a12a;font-weight:700">VOUCH TRADE</div>
    <div style="font-size:96px;line-height:1.03;margin:26px 0 20px;font-weight:500">Protect the money until<br>the goods are <em style="color:#e3a12a">proven.</em></div>
    <div style="font-family:Arial,sans-serif;font-size:31px;color:#bfd0c6;max-width:1480px;line-height:1.45">Hold-invoice settlement for off-platform purchase orders on CKB Fiber. Deposit locked on inspection · balance locked on B/L + telex release · cargo gate tied to the settlement receipt · missed deadline cancels the hold and pays the supplier bond.</div>
    <div style="display:flex;gap:58px;margin-top:58px;font-family:Arial,sans-serif">
      <div style="flex:1"><div style="font-size:18px;color:#8fa39a;letter-spacing:.14em">LIVE APP</div><div style="font-size:30px;color:#f4efe4;margin-top:8px;white-space:nowrap">vouch-trade.vercel.app</div></div>
      <div style="flex:1.25"><div style="font-size:18px;color:#8fa39a;letter-spacing:.14em">LIVE PROOF</div><div style="font-size:30px;color:#f4efe4;margin-top:8px;white-space:nowrap">vouch-trade.vercel.app/#/proof</div></div>
      <div style="flex:1.3"><div style="font-size:18px;color:#8fa39a;letter-spacing:.14em">SOURCE</div><div style="font-size:30px;color:#f4efe4;margin-top:8px;white-space:nowrap">github.com/NSEVEjk0/vouch-trade</div></div>
    </div>
    <div style="font-family:Arial,sans-serif;font-size:20px;color:#8fa39a;margin-top:56px;line-height:1.55;max-width:1500px">Testnet demo on CKB Pudge · Fibt has no real-money value (1 Fibt = $1,000 demo notional) · demo counterparties · supplier bond paid via real keysend from an operator-backed testnet reserve, not yet a trustless CKB cell script.</div>
  </div></body></html>`);
await p.waitForTimeout(400);
await p.screenshot({ path: 'video/stills/closing.png' });
await browser.close();
