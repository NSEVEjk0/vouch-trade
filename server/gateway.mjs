/**
 * Vouch Trade gateway — multi-milestone protected purchase orders on CKB Fiber.
 *
 * Each milestone is a real SHA-256 hold invoice. The importer's browser holds the
 * preimage; settled release decrypts a sealed document pack. Inspector and
 * forwarder attestations gate each seal, and the balance settlement receipt is
 * what authorizes the forwarder to release telex/cargo. Missed deadlines cancel
 * the hold on-chain and pay the supplier bond to the importer via keysend.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  FiberNode, FiberRpcError, unitsToShannonsHex, invoiceStatus,
  channelSummary, sha256Hex, hexToInt,
} from './fiber.mjs';
import {
  loadOrCreateSigningKey, attestationPayload, sealCommitmentPayload,
  signPayload, stableStringify,
} from './signing.mjs';
import { newSecretHex } from './fiber.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT || 8792);
const PAYEE_URL = process.env.VOUCH_PAYEE_RPC || 'http://127.0.0.1:8237';
const PAYER_URL = process.env.VOUCH_PAYER_RPC || 'http://127.0.0.1:8227';
const CURRENCY = process.env.VOUCH_CURRENCY || 'Fibt';
const SHANNONS_PER_UNIT = Number(process.env.VOUCH_SHANNONS_PER_UNIT || 100_000_000);
const DATA_PATH = process.env.VOUCH_DATA_PATH || '/root/vouch-trade-data/state.json';
const SIGN_KEY_PATH = process.env.VOUCH_SIGNING_KEY || '/root/vouch-trade-data/signing-key.json';
const SCHEDULER_MS = Number(process.env.VOUCH_SCHEDULER_MS || 1000);
const DEMO_DAILY_MAX_UNITS = Number(process.env.VOUCH_DEMO_DAILY_MAX_UNITS || 300);
const PAY_EXPIRY_SECONDS = Number(process.env.VOUCH_PAY_EXPIRY_SECONDS || 14 * 24 * 3600);
const NOTIONAL_USD_PER_FIBT = Number(process.env.VOUCH_NOTIONAL_USD_PER_FIBT || 1000);
const DEFAULT_KEY_RELEASE_GRACE = Number(process.env.VOUCH_KEY_RELEASE_GRACE || 60);
const PEER_N1_TO_N2 = process.env.VOUCH_PEER_N1_TO_N2 || '/ip4/127.0.0.1/tcp/8238';
const PEER_N2_TO_N1 = process.env.VOUCH_PEER_N2_TO_N1 || '/ip4/127.0.0.1/tcp/8228';
const MAX_BUNDLE_BYTES = 64 * 1024;

const payee = new FiberNode('payee', PAYEE_URL);
const payer = new FiberNode('payer', PAYER_URL);
const signing = loadOrCreateSigningKey(SIGN_KEY_PATH);

let payeeInfo = null;
let payerInfo = null;
let schedulerBusy = false;
const locks = new Set();

// ---------------- state ----------------

function defaultState() {
  const now = new Date().toISOString();
  return {
    version: 1,
    seq: 0,
    createdAt: now,
    agents: {
      dune: {
        handle: 'dune',
        name: 'Layla Haddad',
        company: 'Dune Sourcing DMCC',
        city: 'Dubai, UAE',
        kyb: 'KYB verified (demo)',
        feeSharePct: 35,
        initials: 'LH',
        color: '#1f5b4f',
        createdAt: now,
      },
    },
    suppliers: {
      shenzhen: {
        id: 'shenzhen',
        name: 'Shenzhen Lumen Electronics Co.',
        city: 'Shenzhen, China',
        specialties: 'Consumer electronics, chargers, accessories',
        kyb: 'KYB verified (demo)',
        initials: 'SL',
        color: '#7a3b1d',
        createdAt: now,
      },
      surat: {
        id: 'surat',
        name: 'Surat Weave Exports',
        city: 'Surat, India',
        specialties: 'Textiles, apparel, home fabrics',
        kyb: 'KYB verified (demo)',
        initials: 'SW',
        color: '#394f8a',
        createdAt: now,
      },
    },
    orders: {},
    demoSpend: { day: '', units: 0 },
  };
}

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
    if (raw && raw.orders && raw.agents) return raw;
  } catch { /* fresh */ }
  return defaultState();
}

let state = loadState();

function persist() {
  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  const tmp = `${DATA_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, DATA_PATH);
}

function newOrderId() {
  return `ord_${crypto.randomBytes(6).toString('hex')}`;
}

// ---------------- evidence helpers ----------------

function logRpc(order, nodeName, method, params, resultSummary, milestoneKey = null) {
  if (!order) return;
  order.evidence ??= { rpc: [], balances: [] };
  order.evidence.rpc.push({
    at: new Date().toISOString(),
    node: nodeName,
    milestone: milestoneKey,
    method,
    params,
    result: resultSummary,
  });
  if (order.evidence.rpc.length > 140) order.evidence.rpc.splice(0, order.evidence.rpc.length - 140);
}

async function balanceSnapshot(label, order = null, milestoneKey = null) {
  try {
    const [pc, qc] = await Promise.all([payee.listChannels(), payer.listChannels()]);
    const snap = {
      label,
      milestone: milestoneKey,
      at: new Date().toISOString(),
      payee: channelSummary(pc[0]),
      payer: channelSummary(qc[0]),
    };
    if (order) {
      order.evidence ??= { rpc: [], balances: [] };
      order.evidence.balances.push(snap);
      if (order.evidence.balances.length > 30) order.evidence.balances.splice(0, order.evidence.balances.length - 30);
    }
    return snap;
  } catch (err) {
    return { label, milestone: milestoneKey, at: new Date().toISOString(), error: err.message };
  }
}

async function refreshNodeInfo() {
  try { payeeInfo = await payee.nodeInfo(); } catch { /* keep */ }
  try { payerInfo = await payer.nodeInfo(); } catch { /* keep */ }
  return { payeeInfo, payerInfo };
}

async function ensurePeers() {
  try {
    const [p1, p2] = await Promise.all([payer.listPeers(), payee.listPeers()]);
    const p1has = payeeInfo && p1.some((p) => p.pubkey === payeeInfo.pubkey);
    const p2has = payerInfo && p2.some((p) => p.pubkey === payerInfo.pubkey);
    if (!p1has && payeeInfo) await payer.connectPeer({ pubkey: payeeInfo.pubkey, address: PEER_N1_TO_N2 }).catch(() => null);
    if (!p2has && payerInfo) await payee.connectPeer({ pubkey: payerInfo.pubkey, address: PEER_N2_TO_N1 }).catch(() => null);
  } catch { /* ignore */ }
}

// ---------------- order helpers ----------------

function addError(target, where, err) {
  target.errors ??= [];
  target.errors.push({ at: new Date().toISOString(), where, message: err?.message || String(err) });
  if (target.errors.length > 25) target.errors.splice(0, target.errors.length - 25);
}

function validHex32(v) {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v);
}

function hexToBytes(hex) {
  return Buffer.from(String(hex).replace(/^0x/, ''), 'hex');
}

function updatePhase(order) {
  if (order.outcome === 'failed') { order.phase = 'failed'; return; }
  if (order.outcome === 'cancelled') { order.phase = 'cancelled'; return; }
  const [m1, m2] = order.milestones;
  if (m1.status === 'settled' && m2.status === 'settled' && order.cargoGate.status === 'released') order.phase = 'completed';
  else if (m1.status === 'settled' && m2.status === 'settled') order.phase = 'cargo_release';
  else if (m2.status === 'sealed') order.phase = 'balance_sealed';
  else if (m2.status === 'held') order.phase = 'balance_held';
  else if (m1.status === 'settled' && m2.status === 'awaiting_payment') order.phase = 'awaiting_balance';
  else if (m1.status === 'settled') order.phase = 'deposit_settled';
  else if (m1.status === 'sealed') order.phase = 'deposit_sealed';
  else if (m1.status === 'held') order.phase = 'deposit_held';
  else if (m1.status === 'awaiting_payment') order.phase = 'awaiting_deposit';
  else order.phase = 'draft';
}

function findAttestation(m, type) {
  return (m.attestations || []).find((a) => a.type === type) || null;
}

function requiredAttestationType(m) {
  return m.index === 0 ? 'inspection_pass' : 'bl_telex';
}

async function slashBond(order, reason, milestoneKey = null) {
  if (!order || order.bond.status === 'slashed' || order._slashing) return;
  if (!payerInfo?.pubkey) await refreshNodeInfo();
  if (!payerInfo?.pubkey) { addError(order, 'slashBond', 'payer pubkey unavailable'); return; }
  order._slashing = true;
  try {
    order.bond.attempts = (order.bond.attempts || 0) + 1;
    const amountUnits = order.bond.units;
    const payment = await payee.keysend({ targetPubkey: payerInfo.pubkey, amountUnits, shannonsPerUnit: SHANNONS_PER_UNIT });
    const paymentHash = payment?.payment_hash;
    logRpc(order, 'payee', 'send_payment(keysend bond)', {
      target_pubkey: payerInfo.pubkey, amount: unitsToShannonsHex(amountUnits, SHANNONS_PER_UNIT), keysend: true, reason,
    }, { payment_hash: paymentHash, status: payment?.status ?? null }, milestoneKey);
    if (!paymentHash) throw new Error('keysend returned no payment_hash');
    const final = await payee.waitPaymentStatus(paymentHash, ['Success'], 10000);
    logRpc(order, 'payee', 'get_payment(bond)', { payment_hash: paymentHash }, {
      status: final?.status ?? 'unknown', fee: final?.fee ?? null, failed_error: final?.failed_error ?? null,
    }, milestoneKey);
    if (final?.status === 'Success') {
      order.bond.status = 'slashed';
      order.bond.slashes.push({
        reason,
        milestoneKey,
        amountUnits,
        paymentHash,
        status: 'Success',
        feeShannons: final?.fee ? Number(BigInt(final.fee)) : 0,
        fromPubkey: payeeInfo?.pubkey ?? null,
        toPubkey: payerInfo.pubkey,
        at: new Date().toISOString(),
        node: 'payee (supplier node keysend)',
      });
      await balanceSnapshot(`bond slashed (${reason})`, order, milestoneKey);
      persist();
    } else {
      order.bond.slashes.push({
        reason, milestoneKey, amountUnits, paymentHash, status: final?.status ?? 'unknown',
        failedError: final?.failed_error ?? null, at: new Date().toISOString(),
      });
    }
  } catch (err) {
    addError(order, 'slashBond', err);
  } finally {
    order._slashing = false;
  }
}

function receiptFromReveal(v) {
  return `${String(v).slice(0, 14)}…${String(v).slice(-10)}`;
}

async function authorizeGate(order) {
  const m2 = order.milestones[1];
  if (m2.status !== 'settled') return;
  if (order.cargoGate.status !== 'locked') return;
  const invoicePaid = (m2.invoiceFinalStatus || m2.invoiceStatus) === 'Paid';
  const paymentSuccess = m2.paymentFinalChecked || m2.payment?.status === 'Success';
  if (!invoicePaid || !paymentSuccess) return;
  order.cargoGate.status = 'authorized';
  order.cargoGate.authorizedAt = Date.now();
  order.cargoGate.receipt = {
    paymentHash: m2.paymentHash,
    preimage: m2.revealedPreimage,
    invoiceStatus: m2.invoiceFinalStatus || m2.invoiceStatus || 'Paid',
    paymentStatus: m2.payment?.status || 'Success',
    settledAt: m2.settledAt,
    verifiedAt: Date.now(),
    settlementReceipt: receiptFromReveal(m2.revealedPreimage),
  };
  logRpc(order, 'gateway', 'cargo_gate_authorized', {
    orderId: order.id, paymentHash: m2.paymentHash, invoiceStatus: order.cargoGate.receipt.invoiceStatus,
    paymentStatus: order.cargoGate.receipt.paymentStatus, preimageHashCheck: 'passed',
  }, { authorizedAt: new Date(order.cargoGate.authorizedAt).toISOString() }, 'balance');
  persist();
}

async function ghostCancelMilestone(order, m, reason) {
  if (m._cancelling) return;
  m._cancelling = true;
  try {
    const cancelRes = await payee.cancelInvoice(m.paymentHash);
    logRpc(order, 'payee', 'cancel_invoice', { payment_hash: m.paymentHash, reason }, { ok: true, result: cancelRes ?? {} }, m.key);
    const inv = await payee.waitInvoiceStatus(m.paymentHash, ['Cancelled', 'Paid'], 5000);
    const st = invoiceStatus(inv);
    if (st === 'Cancelled') {
      m.status = 'cancelled';
      m.cancelReason = reason;
      m.cancelledAt = Date.now();
      m.invoiceStatus = 'Cancelled';
      m.invoiceFinalStatus = 'Cancelled';
      logRpc(order, 'payee', 'get_invoice(after cancel)', { payment_hash: m.paymentHash }, { status: st }, m.key);
      try {
        const gp = await payer.waitPaymentStatus(m.paymentHash, ['Failed'], 6000);
        logRpc(order, 'payer', 'get_payment(after cancel)', { payment_hash: m.paymentHash }, {
          status: gp?.status ?? null, failed_error: gp?.failed_error ?? null,
        }, m.key);
        m.payment ??= {};
        m.payment.status = gp?.status ?? m.payment.status;
        m.payment.failedError = gp?.failed_error ?? m.payment.failedError ?? null;
      } catch { /* best effort */ }
      await balanceSnapshot(`cancelled by expiry (${reason})`, order, m.key);
      if (m.index === 0) {
        // Deposit failed: cancel the untouched balance invoice too.
        const m2 = order.milestones[1];
        if (m2.status === 'awaiting_payment' && m2.paymentHash) {
          try {
            await payee.cancelInvoice(m2.paymentHash);
            const inv2 = await payee.waitInvoiceStatus(m2.paymentHash, ['Cancelled'], 4000);
            if (invoiceStatus(inv2) === 'Cancelled') {
              m2.status = 'cancelled';
              m2.cancelReason = 'deposit_milestone_cancelled';
              m2.cancelledAt = Date.now();
              m2.invoiceStatus = 'Cancelled';
              m2.invoiceFinalStatus = 'Cancelled';
              logRpc(order, 'payee', 'cancel_invoice(balance cleanup)', { payment_hash: m2.paymentHash }, { status: 'Cancelled' }, m2.key);
            }
          } catch (err) { addError(order, 'ghostCancelM2', err); }
        }
      }
      order.outcome = 'failed';
      order.failedAt = Date.now();
      order.failReason = reason;
      updatePhase(order);
      persist();
      await slashBond(order, reason, m.key);
    } else if (st === 'Paid') {
      addError(order, 'ghostCancel', 'invoice unexpectedly Paid');
    } else {
      addError(order, 'ghostCancel', `cancel returned ${st}`);
    }
  } catch (err) {
    addError(order, 'ghostCancel', err);
  } finally {
    m._cancelling = false;
  }
}

async function reconcileMilestone(order, m) {
  const lockKey = `${order.id}:${m.key}`;
  if (locks.has(lockKey)) return;
  locks.add(lockKey);
  try {
    const st = m.status;
    if (st === 'awaiting_payment') {
      let inv;
      try { inv = await payee.getInvoice(m.paymentHash); }
      catch {
        if (Date.now() > order.createdAt + PAY_EXPIRY_SECONDS * 1000) {
          m.status = 'expired_unpaid'; m.invoiceFinalStatus = 'Expired'; updatePhase(order); persist();
        }
        return;
      }
      const s = invoiceStatus(inv);
      m.invoiceStatus = s;
      if (s === 'Received') {
        logRpc(order, 'payee', 'get_invoice(Received)', { payment_hash: m.paymentHash }, { status: s }, m.key);
        m.status = 'held';
        m.heldAt = Date.now();
        m.deadlineAt = m.heldAt + m.windowSeconds * 1000;
        await balanceSnapshot('held (Received — funds encumbered in TLC)', order, m.key);
        updatePhase(order);
        persist();
      } else if (s === 'Open') {
        if (Date.now() > order.createdAt + PAY_EXPIRY_SECONDS * 1000) {
          await payee.cancelInvoice(m.paymentHash).catch(() => null);
          m.status = 'expired_unpaid'; m.invoiceFinalStatus = 'Cancelled'; updatePhase(order); persist();
        }
      } else if (s === 'Cancelled' || s === 'Expired') {
        m.status = 'expired_unpaid';
        m.invoiceFinalStatus = s;
        updatePhase(order);
        persist();
      }
      return;
    }

    if (st === 'held') {
      let inv;
      try { inv = await payee.getInvoice(m.paymentHash); } catch { return; }
      const s = invoiceStatus(inv);
      m.invoiceStatus = s;
      if (s === 'Received') {
        if (Date.now() > m.deadlineAt && !m.commitment) {
          await ghostCancelMilestone(order, m, 'ghost_deadline');
        }
      } else if (s === 'Paid') {
        addError(order, 'reconcile', 'invoice Paid unexpectedly while held');
      } else if (s === 'Cancelled') {
        m.status = 'cancelled';
        m.cancelReason = m.cancelReason || 'cancelled_on_node';
        m.cancelledAt = m.cancelledAt || Date.now();
        updatePhase(order);
        persist();
      }
      return;
    }

    if (st === 'sealed') {
      try {
        const inv = await payee.getInvoice(m.paymentHash);
        m.invoiceStatus = invoiceStatus(inv);
        if (invoiceStatus(inv) === 'Received' && Date.now() > m.deadlineAt + 60000) {
          addError(order, 'reconcile', 'sealed milestone past deadline awaiting buyer reveal');
        }
      } catch { /* ignore */ }
      return;
    }

    if (st === 'settled') {
      if (!m.paymentFinalChecked) {
        try {
          const [inv, gp] = await Promise.all([
            payee.getInvoice(m.paymentHash),
            payer.getPayment(m.paymentHash),
          ]);
          m.invoiceFinalStatus = invoiceStatus(inv);
          m.payment ??= {};
          m.payment.status = gp?.status ?? null;
          m.payment.preimage = gp?.payment_preimage ?? null;
          m.payment.feeShannons = gp?.fee ? Number(BigInt(gp.fee)) : 0;
          if (gp?.status === 'Success' && m.invoiceFinalStatus === 'Paid') m.paymentFinalChecked = true;
          logRpc(order, 'payee', 'get_invoice(settled)', { payment_hash: m.paymentHash }, { status: m.invoiceFinalStatus }, m.key);
          logRpc(order, 'payer', 'get_payment(settled)', { payment_hash: m.paymentHash }, {
            status: gp?.status ?? null, preimage: gp?.payment_preimage ?? null,
          }, m.key);
          persist();
        } catch { /* ignore */ }
      }
      if (m.index === 1) await authorizeGate(order);
      return;
    }
  } finally {
    locks.delete(lockKey);
  }
}

async function reconcileOrder(order) {
  updatePhase(order);
  for (const m of order.milestones) {
    if (['awaiting_payment', 'held', 'sealed', 'settled'].includes(m.status)) {
      await reconcileMilestone(order, m);
    }
  }
  // Retry bond slash after failed attempts for failed orders
  if (order.outcome === 'failed' && order.bond.status !== 'slashed' && !order._slashing && (order.bond.attempts || 0) < 3) {
    const last = order.bond.slashes?.[order.bond.slashes.length - 1];
    if (!last || last.status !== 'Success') {
      if (Date.now() > (order.failedAt || 0) + 800) await slashBond(order, order.failReason || 'ghost_deadline', null);
    }
  }
  updatePhase(order);
}

async function reconcileAll() {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    for (const order of Object.values(state.orders)) {
      if (order.phase === 'completed' || order.phase === 'cancelled') continue;
      await reconcileOrder(order);
    }
  } finally {
    schedulerBusy = false;
  }
}

// ---------------- views & stats ----------------

function expertStats(order) { return order; }

function supplierStats(supplierId) {
  const orders = Object.values(state.orders).filter((o) => o.supplier.id === supplierId);
  const completed = orders.filter((o) => o.phase === 'completed').length;
  const failed = orders.filter((o) => o.phase === 'failed').length;
  const slashed = orders.filter((o) => o.bond.status === 'slashed').reduce((n, o) => n + (o.bond.slashes.filter((s) => s.status === 'Success').length), 0);
  const sealedOnTime = orders.flatMap((o) => o.milestones).filter((m) => m.sealedAt && m.deadlineAt && m.sealedAt <= m.deadlineAt).length;
  const sealedTotal = orders.flatMap((o) => o.milestones).filter((m) => m.sealedAt).length;
  return { orders: orders.length, completed, failed, slashed, sealedTotal, sealedOnTime };
}

function agentStats(handle) {
  const orders = Object.values(state.orders).filter((o) => o.agent === handle);
  const completed = orders.filter((o) => o.phase === 'completed').length;
  const active = orders.filter((o) => !['completed', 'failed', 'cancelled'].includes(o.phase)).length;
  const protectedUsd = orders.filter((o) => !['draft', 'cancelled'].includes(o.phase)).reduce((s, o) => s + o.usdTotal, 0);
  const failed = orders.filter((o) => o.phase === 'failed').length;
  return { orders: orders.length, active, completed, failed, protectedUsd };
}

function publicAttestation(a) {
  return { ...a };
}

function publicMilestone(m, order) {
  const now = Date.now();
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  out.attestations = (m.attestations || []).map(publicAttestation);
  out.requiredAttestation = requiredAttestationType(m);
  out.canReveal = m.status === 'sealed';
  out.canReleaseKey = m.status === 'settled' && !m.releaseKey;
  out.keyClaimEligibleAt = m.status === 'settled' && !m.releaseKey ? m.settledAt + (order.keyReleaseGraceSeconds || DEFAULT_KEY_RELEASE_GRACE) * 1000 : null;
  out.remainingMs = m.status === 'held' && m.deadlineAt ? Math.max(0, m.deadlineAt - now) : null;
  out.withinDeadline = m.status === 'held' && m.deadlineAt ? now <= m.deadlineAt : false;
  return out;
}

function publicOrder(order) {
  const out = {};
  for (const [k, v] of Object.entries(order)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  out.milestones = order.milestones.map((m) => publicMilestone(m, order));
  const supplier = state.suppliers[order.supplier.id] || order.supplier;
  out.supplier = { ...supplier, stats: supplierStats(order.supplier.id), nodePubkey: payeeInfo?.pubkey ?? null };
  out.agent = state.agents[order.agent] || null;
  out.notional = { usdPerFibt: NOTIONAL_USD_PER_FIBT, currency: CURRENCY };
  out.links = {
    importer: `#/order/${order.id}`,
    supplierDesk: `#/order/${order.id}/supplier`,
    inspectorDesk: `#/order/${order.id}/inspector`,
    forwarderDesk: `#/order/${order.id}/forwarder`,
    proof: `#/proof`,
  };
  out.computed = {
    canAccept: order.phase === 'draft',
    canPayDeposit: order.milestones[0].status === 'awaiting_payment',
    canPayBalance: order.milestones[0].status === 'settled' && order.milestones[1].status === 'awaiting_payment',
    canCancel: order.phase !== 'completed' && !order.outcome && order.milestones.every((m) => ['awaiting_payment', 'held'].includes(m.status) && !m.commitment),
    bondSlashed: order.bond.status === 'slashed',
  };
  return out;
}

function summarizeOrder(order) {
  const p = publicOrder(order);
  return {
    id: p.id, seq: p.seq, title: p.title, poNumber: p.poNumber, goods: p.goods,
    importer: p.importer, supplier: { id: p.supplier.id, name: p.supplier.name, city: p.supplier.city },
    usdTotal: p.usdTotal, totalFibt: p.totalFibt, depositPct: p.depositPct,
    phase: p.phase, outcome: p.outcome, createdAt: p.createdAt,
    bond: { units: p.bond.units, status: p.bond.status },
    cargoGate: p.cargoGate,
    milestones: p.milestones.map((m) => ({
      key: m.key, status: m.status, usd: m.usd, fibt: m.fibt, paymentHash: m.paymentHash,
      deadlineAt: m.deadlineAt, heldAt: m.heldAt, sealedAt: m.sealedAt, settledAt: m.settledAt,
      cancelledAt: m.cancelledAt, cancelReason: m.cancelReason,
      payment: m.payment, commitment: m.commitment ? {
        ciphertextHash: m.commitment.ciphertextHash, hK: m.commitment.hK, committedAt: m.commitment.committedAt,
        attestationsDigest: m.commitment.attestationsDigest, docTypes: m.commitment.docTypes || m.docTypes,
      } : null,
      releaseKey: m.releaseKey, revealedPreimage: m.revealedPreimage,
      attestations: (m.attestations || []).map((a) => ({ type: a.type, role: a.role, signerName: a.signerName, verdict: a.verdict, at: a.at, signature: a.signature })),
    })),
  };
}

// ---------------- validation helpers ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.mp4': 'video/mp4',
};

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 300 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

const rate = new Map();
function rateOk(ip) {
  const now = Date.now();
  const e = rate.get(ip) || { t: now, n: 0 };
  if (now - e.t > 60_000) { e.t = now; e.n = 0; }
  e.n++;
  rate.set(ip, e);
  if (rate.size > 5000) rate.clear();
  return e.n <= 400;
}

function mkMilestone(order, key, index, label, description, fibt, windowSeconds) {
  return {
    key, index, label, description,
    usd: fibt * NOTIONAL_USD_PER_FIBT, fibt,
    status: 'not_created',
    paymentHash: null, invoiceAddress: null, invoiceStatus: null,
    windowSeconds, deadlineAt: null, heldAt: null,
    attestations: [],
    commitment: null, ciphertext: null, docTypes: [],
    sealedAt: null, settledAt: null, cancelledAt: null, cancelReason: null,
    releaseKey: null, keyReleasedAt: null, revealedPreimage: null,
    invoiceFinalStatus: null,
    paymentFinalChecked: false,
    payment: { demoWallet: false, paymentHash: null, status: null },
    errors: [],
    _cancelling: false,
  };
}

// ---------------- HTTP API ----------------

async function handleApi(req, res, url) {
  const httpReq = req;
  const method = req.method;
  const pathname = url.pathname.replace(/\/+$/, '') || '/api';
  if (method === 'OPTIONS') return send(res, 204, {});
  if (!rateOk(req.socket.remoteAddress || 'unknown')) return send(res, 429, { error: 'rate_limited' });

  if (method === 'GET' && pathname === '/api/health') {
    await refreshNodeInfo().catch(() => null);
    let channel = null;
    try { channel = await balanceSnapshot('health'); } catch { /* ignore */ }
    return send(res, 200, {
      ok: true,
      name: 'Vouch Trade gateway',
      rail: 'FiberRpcRail',
      network: 'CKB Pudge testnet',
      fnnVersion: payeeInfo?.version ?? null,
      currency: CURRENCY,
      shannonsPerUnit: SHANNONS_PER_UNIT,
      notionalUsdPerFibt: NOTIONAL_USD_PER_FIBT,
      payeePubkey: payeeInfo?.pubkey ?? null,
      payerPubkey: payerInfo?.pubkey ?? null,
      channel,
      signingPublicKeySpkiB64: signing.publicKeySpkiB64,
      time: new Date().toISOString(),
    });
  }

  if (method === 'GET' && pathname === '/api/workspace') {
    return send(res, 200, {
      agents: Object.values(state.agents).map((a) => ({ ...a, stats: agentStats(a.handle) })),
      suppliers: Object.values(state.suppliers).map((s) => ({ ...s, stats: supplierStats(s.id) })),
      constants: {
        notionalUsdPerFibt: NOTIONAL_USD_PER_FIBT,
        currency: CURRENCY,
        defaultKeyReleaseGraceSeconds: DEFAULT_KEY_RELEASE_GRACE,
        minUsd: 5 * NOTIONAL_USD_PER_FIBT,
        maxUsd: 60 * NOTIONAL_USD_PER_FIBT,
      },
    });
  }

  if (method === 'GET' && pathname === '/api/suppliers') {
    return send(res, 200, { suppliers: Object.values(state.suppliers).map((s) => ({ ...s, stats: supplierStats(s.id) })) });
  }

  if (method === 'POST' && pathname === '/api/orders') {
    const body = await readBody(httpReq);
    const agentHandle = String(body.agentHandle || 'dune');
    const agent = state.agents[agentHandle];
    if (!agent) return send(res, 404, { error: 'agent_not_found', message: 'Unknown sourcing agent.' });
    const supplier = state.suppliers[body.supplierId];
    if (!supplier) return send(res, 400, { error: 'supplier_required', message: 'Choose a KYB-verified supplier.' });
    const usdTotal = Number(body.usdTotal);
    if (!Number.isFinite(usdTotal) || usdTotal % NOTIONAL_USD_PER_FIBT !== 0 || usdTotal < 5 * NOTIONAL_USD_PER_FIBT || usdTotal > 60 * NOTIONAL_USD_PER_FIBT) {
      return send(res, 400, { error: 'bad_amount', message: `PO value must be between $${5 * NOTIONAL_USD_PER_FIBT} and $${60 * NOTIONAL_USD_PER_FIBT} in $${NOTIONAL_USD_PER_FIBT} steps (testnet demo notional).` });
    }
    const totalFibt = Math.round(usdTotal / NOTIONAL_USD_PER_FIBT);
    const depositPct = Math.round(Number(body.depositPct));
    if (!(depositPct >= 20 && depositPct <= 50)) return send(res, 400, { error: 'bad_deposit', message: 'Deposit must be between 20% and 50%.' });
    const depositFibt = Math.round((totalFibt * depositPct) / 100);
    const balanceFibt = totalFibt - depositFibt;
    if (depositFibt < 1 || balanceFibt < 1) return send(res, 400, { error: 'bad_split', message: 'Deposit and balance must each be at least 1 Fibt.' });
    const bondUnits = Math.round(Number(body.bondUnits ?? 4));
    if (!(bondUnits >= 1 && bondUnits <= 10)) return send(res, 400, { error: 'bad_bond', message: 'Supplier bond must be 1–10 Fibt.' });
    const inspectionWindowSeconds = Math.round(Number(body.inspectionWindowSeconds ?? 72 * 3600));
    const shippingWindowSeconds = Math.round(Number(body.shippingWindowSeconds ?? 7 * 24 * 3600));
    if (!(inspectionWindowSeconds >= 10 && inspectionWindowSeconds <= 30 * 24 * 3600)) return send(res, 400, { error: 'bad_window', message: 'Inspection window must be 10 seconds to 30 days.' });
    if (!(shippingWindowSeconds >= 10 && shippingWindowSeconds <= 30 * 24 * 3600)) return send(res, 400, { error: 'bad_window', message: 'Shipping document window must be 10 seconds to 30 days.' });
    const keyReleaseGraceSeconds = Math.round(Number(body.keyReleaseGraceSeconds ?? DEFAULT_KEY_RELEASE_GRACE));
    if (!(keyReleaseGraceSeconds >= 5 && keyReleaseGraceSeconds <= 3600)) return send(res, 400, { error: 'bad_grace', message: 'Key release grace must be 5–3600 seconds.' });
    const imp = body.importer || {};
    const importerName = String(imp.name || body.importerName || '').trim().slice(0, 80);
    const importerCompany = String(imp.company || body.importerCompany || '').trim().slice(0, 100);
    const importerCity = String(imp.city || body.importerCity || 'Dubai, UAE').trim().slice(0, 60);
    if (!importerName || !importerCompany) return send(res, 400, { error: 'importer_required', message: 'Importer name and company are required.' });
    const title = String(body.title || '').trim().slice(0, 120) || `Protected PO — ${supplier.name}`;
    const poNumber = String(body.poNumber || '').trim().slice(0, 40) || `PO-${new Date().getFullYear()}-${String((state.seq + 1)).padStart(3, '0')}`;
    const goods = String(body.goods || '').trim().slice(0, 400) || 'Goods as per purchase order specification';
    const incoterm = String(body.incoterm || 'FOB').trim().slice(0, 12);
    const id = newOrderId();
    if (state.orders[id]) return send(res, 500, { error: 'id_collision' });
    const seq = ++state.seq;
    const initials = importerName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    const order = {
      id, seq, agent: agentHandle,
      title, poNumber, incoterm, goods,
      importer: { name: importerName, company: importerCompany, city: importerCity, initials, kyb: 'KYB verified (demo)' },
      supplier: { id: supplier.id, name: supplier.name, city: supplier.city, initials: supplier.initials, color: supplier.color },
      usdTotal, totalFibt, depositPct, notionalUsdPerFibt: NOTIONAL_USD_PER_FIBT,
      bond: { units: bondUnits, status: 'active', slashes: [], attempts: 0 },
      cargoGate: { status: 'locked', authorizedAt: null, releasedAt: null, releasedBy: null, receipt: null },
      milestones: [
        mkMilestone({}, 'deposit', 0, 'Deposit — inspected production', `${depositPct}% deposit. Released when an inspector signs PASS and the supplier seals the production document pack (inspection certificate, commercial invoice, packing list).`, depositFibt, inspectionWindowSeconds),
        mkMilestone({}, 'balance', 1, 'Balance — shipping documents & cargo gate', `${100 - depositPct}% balance. Released when the forwarder signs the house B/L + telex release attestation and the supplier seals the shipping pack. The cargo gate clears only on the settlement receipt.`, balanceFibt, shippingWindowSeconds),
      ],
      releasePolicy: `${depositPct}% on signed inspection PASS · ${100 - depositPct}% on attested house B/L + telex release · cargo gate tied to Fiber settlement receipt · missed deadline cancels the hold and pays the supplier bond`,
      keyReleaseGraceSeconds,
      phase: 'draft', outcome: null, failReason: null, failedAt: null,
      createdAt: Date.now(),
      evidence: { rpc: [], balances: [] },
      errors: [],
    };
    updatePhase(order);
    state.orders[id] = order;
    logRpc(order, 'gateway', 'order_created', {
      orderId: id, poNumber, supplierId: supplier.id, usdTotal, totalFibt, depositPct, bondUnits,
      inspectionWindowSeconds, shippingWindowSeconds,
    }, { phase: 'draft' });
    await balanceSnapshot('order created (draft)', order);
    persist();
    return send(res, 201, { order: publicOrder(order) });
  }

  if (method === 'GET' && pathname === '/api/orders') {
    const list = Object.values(state.orders).sort((a, b) => b.createdAt - a.createdAt).map(summarizeOrder);
    return send(res, 200, { orders: list });
  }

  // /api/orders/:id[/action...]
  let m = pathname.match(/^\/api\/orders\/(ord_[a-f0-9]+)(?:\/(.*))?$/);
  if (m) {
    const order = state.orders[m[1]];
    if (!order) return send(res, 404, { error: 'order_not_found' });
    const rest = m[2] || '';
    const msMatch = rest.match(/^milestones\/(\d+)(?:\/([a-z-]+))?$/);

    if (method === 'GET' && !rest) {
      await reconcileOrder(order);
      return send(res, 200, { order: publicOrder(order) });
    }

    if (method === 'POST' && rest === 'accept') {
      if (order.phase !== 'draft') return send(res, 409, { error: 'already_accepted', message: 'Order terms were already accepted.', order: publicOrder(order) });
      const body = await readBody(httpReq);
      if (!validHex32(body.paymentHash1) || !validHex32(body.paymentHash2)) {
        return send(res, 400, { error: 'bad_payment_hash', message: 'Both payment hashes must be 0x-prefixed SHA-256 hex strings generated in your browser.' });
      }
      if (body.paymentHash1.toLowerCase() === body.paymentHash2.toLowerCase()) {
        return send(res, 400, { error: 'duplicate_hash', message: 'Milestones need distinct payment hashes.' });
      }
      const hashes = [body.paymentHash1.toLowerCase(), body.paymentHash2.toLowerCase()];
      for (let i = 0; i < 2; i++) {
        const ms = order.milestones[i];
        try {
          const inv = await payee.newHoldInvoice({
            amountUnits: ms.fibt,
            description: `Vouch Trade · PO ${order.poNumber} · ${ms.key} · ${order.id}`,
            paymentHash: hashes[i],
            expirySeconds: PAY_EXPIRY_SECONDS,
            currency: CURRENCY,
            shannonsPerUnit: SHANNONS_PER_UNIT,
          });
          ms.paymentHash = inv.paymentHash.toLowerCase();
          ms.invoiceAddress = inv.invoiceAddress;
          ms.invoiceStatus = 'Open';
          ms.status = 'awaiting_payment';
          logRpc(order, 'payee', 'new_invoice(hold)', {
            amount: unitsToShannonsHex(ms.fibt, SHANNONS_PER_UNIT), currency: CURRENCY,
            description: `Vouch Trade · PO ${order.poNumber} · ${ms.key} · ${order.id}`,
            expiry: `0x${Math.floor(PAY_EXPIRY_SECONDS).toString(16)}`,
            payment_hash: ms.paymentHash, hash_algorithm: 'sha256',
          }, {
            payment_hash: ms.paymentHash, invoice_address_prefix: ms.invoiceAddress.slice(0, 36) + '…',
            attrs: inv.invoice?.data?.attrs ?? null,
          }, ms.key);
        } catch (err) {
          return send(res, 502, { error: 'fiber_new_invoice_failed', message: err.message, order: publicOrder(order) });
        }
      }
      updatePhase(order);
      await balanceSnapshot('order accepted — hold invoices Open', order);
      persist();
      return send(res, 200, { ok: true, order: publicOrder(order) });
    }

    if (msMatch) {
      const idx = Number(msMatch[1]);
      const action = msMatch[2];
      const ms = order.milestones[idx];
      if (!ms) return send(res, 404, { error: 'milestone_not_found' });

      if (method === 'GET' && !action) {
        await reconcileOrder(order);
        return send(res, 200, { order: publicOrder(order), milestone: publicMilestone(ms, order) });
      }

      if (method === 'POST' && action === 'pay-demo') {
        if (ms.status !== 'awaiting_payment') return send(res, 409, { error: 'not_payable', message: `${ms.label} is ${ms.status}.`, order: publicOrder(order) });
        if (idx === 1 && order.milestones[0].status !== 'settled') {
          return send(res, 409, { error: 'deposit_unsettled', message: 'Settle the deposit milestone first — the balance hold becomes payable after inspection.', order: publicOrder(order) });
        }
        const today = new Date().toISOString().slice(0, 10);
        if (state.demoSpend.day !== today) state.demoSpend = { day: today, units: 0 };
        if (state.demoSpend.units + ms.fibt > DEMO_DAILY_MAX_UNITS) {
          return send(res, 429, { error: 'demo_limit_reached', message: 'Testnet demo wallet daily cap reached. Pay the hold invoice from your own Fiber wallet.', order: publicOrder(order) });
        }
        try {
          const payment = await payer.sendPayment({ invoice: ms.invoiceAddress });
          const paymentHash = payment?.payment_hash ?? ms.paymentHash;
          logRpc(order, 'payer', 'send_payment(invoice)', { invoice_prefix: ms.invoiceAddress.slice(0, 36) + '…' }, {
            payment_hash: paymentHash, status: payment?.status ?? null,
          }, ms.key);
          ms.payment = { demoWallet: true, paymentHash, status: payment?.status ?? null, startedAt: new Date().toISOString(), label: 'testnet demo wallet (operator-funded node)' };
          const inv = await payee.waitInvoiceStatus(ms.paymentHash, ['Received', 'Paid'], 10000);
          const st = invoiceStatus(inv);
          ms.invoiceStatus = st;
          logRpc(order, 'payee', 'get_invoice(polled)', { payment_hash: ms.paymentHash }, { status: st }, ms.key);
          if (st === 'Received') {
            ms.status = 'held';
            ms.heldAt = Date.now();
            ms.deadlineAt = ms.heldAt + ms.windowSeconds * 1000;
            await balanceSnapshot('held (Received — funds encumbered in TLC)', order, ms.key);
            state.demoSpend.units += ms.fibt;
            updatePhase(order);
            persist();
            return send(res, 200, { ok: true, payment: { paymentHash, status: payment?.status ?? null, invoiceStatus: st }, order: publicOrder(order) });
          }
          persist();
          return send(res, 502, { error: 'invoice_not_received', message: `Invoice status is ${st}`, order: publicOrder(order) });
        } catch (err) {
          return send(res, 502, { error: 'fiber_pay_failed', message: err.message, order: publicOrder(order) });
        }
      }

      if (method === 'POST' && action === 'attest') {
        await reconcileOrder(order);
        const body = await readBody(httpReq);
        const signerName = String(body.signerName || '').trim().slice(0, 80);
        const role = String(body.role || '');
        let verdict = String(body.verdict || '').toUpperCase();
        if (!signerName) return send(res, 400, { error: 'signer_required', message: 'Signer name is required.' });
        if (ms.status !== 'held' || ms.commitment) return send(res, 409, { error: 'not_attestable', message: 'Attestations can be signed only while the milestone hold is funded and before the supplier seals documents.', order: publicOrder(order) });
        if (!ms.deadlineAt || Date.now() > ms.deadlineAt) return send(res, 409, { error: 'deadline_passed', message: 'The deadline for this milestone has passed.', order: publicOrder(order) });
        if (body.data && (typeof body.data !== 'object' || JSON.stringify(body.data).length > 8000)) return send(res, 400, { error: 'bad_data', message: 'Attestation data must be a JSON object under 8 KB.' });
        let type;
        if (idx === 0) {
          if (role !== 'inspector') return send(res, 400, { error: 'wrong_role', message: 'Milestone 1 requires the inspector role.' });
          if (!['PASS', 'FAIL'].includes(verdict)) return send(res, 400, { error: 'bad_verdict', message: 'Inspector verdict must be PASS or FAIL.' });
          if (findAttestation(ms, 'inspection_pass') || findAttestation(ms, 'inspection_fail')) return send(res, 409, { error: 'already_attested', message: 'An inspection certificate was already signed for this milestone.' });
          type = verdict === 'PASS' ? 'inspection_pass' : 'inspection_fail';
        } else {
          if (role !== 'forwarder') return send(res, 400, { error: 'wrong_role', message: 'Milestone 2 requires the forwarder role.' });
          if (verdict !== 'SIGNED' && verdict !== 'RELEASED') return send(res, 400, { error: 'bad_verdict', message: 'Forwarder verdict must be SIGNED.' });
          if (findAttestation(ms, 'bl_telex')) return send(res, 409, { error: 'already_attested', message: 'A B/L + telex attestation was already signed for this milestone.' });
          type = 'bl_telex';
          verdict = 'SIGNED';
        }
        const data = body.data || {};
        const dataHash = sha256Hex(stableStringify(data));
        const at = new Date().toISOString();
        const payload = attestationPayload({ orderId: order.id, msKey: ms.key, type, verdict, dataHash, at });
        const signature = signPayload(signing.privateKey, payload);
        const att = {
          id: `att_${crypto.randomBytes(4).toString('hex')}`,
          type, role, signerName, verdict, data, dataHash,
          payload, signature, publicKeySpkiB64: signing.publicKeySpkiB64, alg: signing.alg, at,
          orderId: order.id, msKey: ms.key,
        };
        ms.attestations.push(att);
        logRpc(order, 'gateway', `sign_attestation(${type})`, { orderId: order.id, msKey: ms.key, type, verdict, dataHash, signerName }, {
          attestationId: att.id, signature_prefix: signature.slice(0, 24) + '…',
        }, ms.key);
        persist();
        if (type === 'inspection_fail') {
          await ghostCancelMilestone(order, ms, 'inspection_failed');
          updatePhase(order);
          persist();
          return send(res, 200, { ok: true, attestation: att, order: publicOrder(order), failedInspection: true });
        }
        return send(res, 200, { ok: true, attestation: att, order: publicOrder(order) });
      }

      if (method === 'POST' && action === 'seal') {
        await reconcileOrder(order);
        const body = await readBody(httpReq);
        if (ms.status !== 'held') return send(res, 409, { error: 'not_held', message: `Documents can only be sealed while funds are held (milestone is ${ms.status}).`, order: publicOrder(order) });
        if (ms.commitment) return send(res, 409, { error: 'already_sealed', message: 'This milestone is already sealed.', order: publicOrder(order) });
        if (!ms.deadlineAt || Date.now() > ms.deadlineAt) return send(res, 409, { error: 'deadline_passed', message: 'The milestone deadline has passed.', order: publicOrder(order) });
        const reqType = requiredAttestationType(ms);
        if (!findAttestation(ms, reqType)) {
          return send(res, 409, { error: 'attestation_required', message: ms.index === 0 ? 'The inspector must sign a PASS certificate before the production pack can be sealed.' : 'The forwarder must sign the B/L + telex attestation before the shipping pack can be sealed.', order: publicOrder(order) });
        }
        const { ciphertextB64, ivB64, hK } = body;
        if (typeof ciphertextB64 !== 'string' || !ciphertextB64 || ciphertextB64.length > Math.ceil(MAX_BUNDLE_BYTES * 4 / 3) + 8) {
          return send(res, 400, { error: 'bad_ciphertext', message: 'ciphertextB64 is missing or too large (max 64 KB).' });
        }
        let cbytes;
        try { cbytes = Buffer.from(ciphertextB64, 'base64'); } catch { return send(res, 400, { error: 'bad_ciphertext', message: 'Invalid base64 ciphertext.' }); }
        if (!cbytes.length || cbytes.length > MAX_BUNDLE_BYTES) return send(res, 400, { error: 'bad_ciphertext', message: 'Invalid ciphertext length.' });
        let iv;
        try { iv = Buffer.from(String(ivB64 || ''), 'base64'); } catch { iv = null; }
        if (!iv || iv.length !== 12) return send(res, 400, { error: 'bad_iv', message: 'ivB64 must decode to 12 bytes.' });
        if (!validHex32(hK)) return send(res, 400, { error: 'bad_hK', message: 'hK must be a 0x-prefixed SHA-256 hash.' });
        const docTypes = Array.isArray(body.docTypes) ? body.docTypes.map((d) => String(d).slice(0, 80)).slice(0, 12) : [];
        const committedAt = new Date().toISOString();
        const ciphertextHash = sha256Hex(cbytes);
        const atts = [...ms.attestations].sort((a, b) => a.payload.localeCompare(b.payload));
        const attestationsDigest = sha256Hex(atts.map((a) => a.payload).join('\n'));
        const docsDigest = sha256Hex(JSON.stringify(docTypes));
        const payload = sealCommitmentPayload({ orderId: order.id, msKey: ms.key, ciphertextHash, hK: hK.toLowerCase(), attestationsDigest, docsDigest, committedAt });
        const signature = signPayload(signing.privateKey, payload);
        ms.ciphertext = { ciphertextB64, ivB64, bytes: cbytes.length };
        ms.docTypes = docTypes;
        ms.commitment = {
          alg: signing.alg, payload, signature, publicKeySpkiB64: signing.publicKeySpkiB64,
          ciphertextHash, hK: hK.toLowerCase(), attestationsDigest, docsDigest, docTypes, committedAt,
        };
        ms.status = 'sealed';
        ms.sealedAt = Date.now();
        logRpc(order, 'gateway', `seal_commitment(${ms.key})`, {
          orderId: order.id, msKey: ms.key, ciphertextHash, hK: hK.toLowerCase(),
          attestationsDigest, docsDigest, docTypes, committedAt,
        }, { signature_prefix: signature.slice(0, 24) + '…', alg: signing.alg }, ms.key);
        updatePhase(order);
        persist();
        return send(res, 200, { ok: true, order: publicOrder(order) });
      }

      if (method === 'POST' && action === 'reveal') {
        if (ms.status === 'settled' && ms.revealedPreimage) return send(res, 200, { ok: true, alreadySettled: true, order: publicOrder(order) });
        if (ms.status !== 'sealed') return send(res, 409, { error: 'not_sealed', message: 'Documents must be sealed and committed before you reveal your secret.', order: publicOrder(order) });
        const body = await readBody(httpReq);
        const R = String(body.R || '').toLowerCase();
        if (!validHex32(R)) return send(res, 400, { error: 'bad_preimage', message: 'R must be a 0x-prefixed 32-byte hex secret.' });
        const computed = sha256Hex(hexToBytes(R));
        if (computed !== ms.paymentHash.toLowerCase()) {
          logRpc(order, 'gateway', 'verify_secret', { computed, expected: ms.paymentHash }, { ok: false, error: 'hash_mismatch' }, ms.key);
          return send(res, 400, { error: 'hash_mismatch', message: 'sha256(R) does not match the payment hash H.' });
        }
        let settleResult;
        try { settleResult = await payee.settleInvoice(ms.paymentHash, R); }
        catch (err) {
          logRpc(order, 'payee', 'settle_invoice', { payment_hash: ms.paymentHash, payment_preimage: R }, { ok: false, error: err.message }, ms.key);
          return send(res, 502, { error: 'fiber_settle_failed', message: err.message, order: publicOrder(order) });
        }
        logRpc(order, 'payee', 'settle_invoice', { payment_hash: ms.paymentHash, payment_preimage: R }, { ok: true, result: settleResult ?? {} }, ms.key);
        ms.status = 'settled';
        ms.settledAt = Date.now();
        ms.revealedPreimage = R;
        ms.invoiceStatus = 'Paid';
        try {
          const [inv, gp] = await Promise.all([
            payee.waitInvoiceStatus(ms.paymentHash, ['Paid'], 6000),
            payer.waitPaymentStatus(ms.paymentHash, ['Success'], 6000),
          ]);
          ms.invoiceFinalStatus = invoiceStatus(inv);
          ms.payment ??= {};
          ms.payment.status = gp?.status ?? null;
          ms.payment.preimage = gp?.payment_preimage ?? null;
          ms.payment.feeShannons = gp?.fee ? Number(BigInt(gp.fee)) : 0;
          if (ms.payment.status === 'Success' && ms.invoiceFinalStatus === 'Paid') ms.paymentFinalChecked = true;
          logRpc(order, 'payee', 'get_invoice(settled)', { payment_hash: ms.paymentHash }, { status: ms.invoiceFinalStatus }, ms.key);
          logRpc(order, 'payer', 'get_payment(settled)', { payment_hash: ms.paymentHash }, { status: ms.payment.status, preimage: ms.payment.preimage }, ms.key);
        } catch { /* reconciliation will catch up */ }
        await balanceSnapshot(`settled (Paid — ${ms.key} released)`, order, ms.key);
        if (idx === 1) await authorizeGate(order);
        updatePhase(order);
        persist();
        return send(res, 200, { ok: true, order: publicOrder(order) });
      }

      if (method === 'POST' && action === 'release-key') {
        if (ms.status !== 'settled') return send(res, 409, { error: 'not_settled', message: 'The document key is released only after settlement.', order: publicOrder(order) });
        if (ms.releaseKey) return send(res, 200, { ok: true, alreadyReleased: true, order: publicOrder(order) });
        const body = await readBody(httpReq);
        const K = String(body.K || '').toLowerCase();
        if (!validHex32(K)) return send(res, 400, { error: 'bad_key', message: 'K must be a 0x-prefixed 32-byte hex key.' });
        const hK = sha256Hex(hexToBytes(K));
        if (hK !== ms.commitment?.hK?.toLowerCase()) return send(res, 400, { error: 'key_mismatch', message: 'sha256(K) does not match the committed key hash hK.' });
        ms.releaseKey = K;
        ms.keyReleasedAt = Date.now();
        logRpc(order, 'gateway', `release_key(${ms.key})`, { orderId: order.id, msKey: ms.key, hK }, { ok: true, releasedAt: new Date(ms.keyReleasedAt).toISOString() }, ms.key);
        persist();
        return send(res, 200, { ok: true, order: publicOrder(order) });
      }

      if (method === 'POST' && action === 'claim-bond') {
        if (ms.status !== 'settled') return send(res, 409, { error: 'not_settled', message: 'Bond claim applies only after settlement.', order: publicOrder(order) });
        if (ms.releaseKey) return send(res, 409, { error: 'key_released', message: 'The supplier released the document key; bond not claimable.', order: publicOrder(order) });
        const eligibleAt = ms.settledAt + (order.keyReleaseGraceSeconds || DEFAULT_KEY_RELEASE_GRACE) * 1000;
        if (Date.now() < eligibleAt) return send(res, 409, { error: 'grace_active', message: 'The supplier key-release grace period has not elapsed yet.', eligibleAt, order: publicOrder(order) });
        if (order.bond.status === 'slashed') return send(res, 200, { ok: true, alreadySlashed: true, order: publicOrder(order) });
        await slashBond(order, 'key_withheld', ms.key);
        persist();
        if (order.bond.status !== 'slashed') return send(res, 502, { error: 'slash_failed', message: 'Bond payment did not succeed yet; retry.', order: publicOrder(order) });
        return send(res, 200, { ok: true, order: publicOrder(order) });
      }
    }

    if (method === 'POST' && rest === 'gate/release') {
      if (order.cargoGate.status !== 'authorized') {
        return send(res, 409, { error: 'gate_not_authorized', message: 'The cargo gate is authorized only after the balance milestone settles on Fiber.', order: publicOrder(order) });
      }
      await reconcileOrder(order);
      if (order.cargoGate.status !== 'authorized') return send(res, 409, { error: 'gate_not_authorized', message: 'Settlement receipt not verified yet.', order: publicOrder(order) });
      const body = await readBody(httpReq);
      const signer = String(body.signerName || 'Forwarder desk').trim().slice(0, 80);
      order.cargoGate.status = 'released';
      order.cargoGate.releasedAt = Date.now();
      order.cargoGate.releasedBy = signer;
      logRpc(order, 'gateway', 'telex_and_cargo_released', {
        orderId: order.id, paymentHash: order.milestones[1].paymentHash, signer,
        settlementReceipt: order.cargoGate.receipt?.settlementReceipt,
      }, { releasedAt: new Date(order.cargoGate.releasedAt).toISOString() });
      updatePhase(order);
      persist();
      return send(res, 200, { ok: true, order: publicOrder(order) });
    }

    if (method === 'POST' && rest === 'cancel') {
      await reconcileOrder(order);
      if (order.outcome) return send(res, 409, { error: 'already_finished', message: `Order is ${order.phase}.`, order: publicOrder(order) });
      for (const ms of order.milestones) {
        if (ms.commitment || ms.status === 'settled') return send(res, 409, { error: 'cannot_cancel', message: 'An order with sealed documents or settled milestones cannot be cancelled.', order: publicOrder(order) });
      }
      for (const ms of order.milestones) {
        if (!['awaiting_payment', 'held'].includes(ms.status)) continue;
        try {
          await payee.cancelInvoice(ms.paymentHash);
          const inv = await payee.waitInvoiceStatus(ms.paymentHash, ['Cancelled', 'Paid'], 5000);
          if (invoiceStatus(inv) !== 'Cancelled') return send(res, 409, { error: 'cancel_failed', message: `Invoice status is ${invoiceStatus(inv)}.`, order: publicOrder(order) });
          ms.status = 'cancelled';
          ms.cancelReason = 'buyer_cancelled';
          ms.cancelledAt = Date.now();
          ms.invoiceStatus = 'Cancelled';
          ms.invoiceFinalStatus = 'Cancelled';
          logRpc(order, 'payee', 'cancel_invoice(buyer)', { payment_hash: ms.paymentHash }, { ok: true, status: 'Cancelled' }, ms.key);
        } catch (err) {
          return send(res, 502, { error: 'fiber_cancel_failed', message: err.message, order: publicOrder(order) });
        }
      }
      await balanceSnapshot('order cancelled by importer', order);
      order.outcome = 'cancelled';
      updatePhase(order);
      persist();
      return send(res, 200, { ok: true, order: publicOrder(order) });
    }

    return send(res, 404, { error: 'unknown_action' });
  }

  if (method === 'GET' && pathname === '/api/proof') {
    await refreshNodeInfo().catch(() => null);
    let channel = null;
    try {
      const [pc, qc] = await Promise.all([payee.listChannels(), payer.listChannels()]);
      channel = { at: new Date().toISOString(), payee: channelSummary(pc[0]), payer: channelSummary(qc[0]) };
    } catch { /* ignore */ }
    const orders = Object.values(state.orders).sort((a, b) => b.createdAt - a.createdAt).slice(0, 40).map(publicOrder);
    const allMilestones = orders.flatMap((o) => o.milestones);
    const counts = {
      orders: orders.length,
      completed: orders.filter((o) => o.phase === 'completed').length,
      active: orders.filter((o) => !['completed', 'failed', 'cancelled', 'draft'].includes(o.phase)).length,
      milestonesSettled: allMilestones.filter((m) => m.status === 'settled').length,
      milestonesHeld: allMilestones.filter((m) => m.status === 'held').length,
      ghostCancels: allMilestones.filter((m) => m.status === 'cancelled' && m.cancelReason === 'ghost_deadline').length,
      inspectionFails: allMilestones.filter((m) => m.status === 'cancelled' && m.cancelReason === 'inspection_failed').length,
      bondSlashes: orders.filter((o) => o.bond.status === 'slashed').length,
      cargoGatesReleased: orders.filter((o) => o.cargoGate.status === 'released').length,
      sealedMilestones: allMilestones.filter((m) => m.sealedAt).length,
    };
    return send(res, 200, {
      at: new Date().toISOString(),
      network: { name: 'CKB Pudge testnet', currency: CURRENCY, fnnVersion: payeeInfo?.version ?? null, shannonsPerUnit: SHANNONS_PER_UNIT, notionalUsdPerFibt: NOTIONAL_USD_PER_FIBT },
      nodes: {
        payee: { role: 'supplier / invoice issuer', pubkey: payeeInfo?.pubkey ?? null, rpc: PAYEE_URL },
        payer: { role: 'importer / testnet demo wallet', pubkey: payerInfo?.pubkey ?? null, rpc: PAYER_URL },
      },
      channel,
      gateway: {
        name: 'Vouch Trade gateway',
        signingAlg: signing.alg,
        publicKeySpkiB64: signing.publicKeySpkiB64,
        attestationPayloadFormat: 'vouch-trade:attestation:v1|orderId|msKey|type|verdict|dataHash|at',
        sealPayloadFormat: 'vouch-trade:seal-commitment:v1|orderId|msKey|ciphertextHash|hK|attestationsDigest|docsDigest|committedAt',
      },
      counts,
      agents: Object.values(state.agents).map((a) => ({ ...a, stats: agentStats(a.handle) })),
      suppliers: Object.values(state.suppliers).map((s) => ({ ...s, stats: supplierStats(s.id) })),
      orders,
      truth: {
        real: [
          'Hold invoices created with new_invoice({payment_hash, hash_algorithm: "sha256"}) on a live FNN v0.10.1 node',
          'Real payments over a live Fiber channel on CKB Pudge testnet; Received state encumbers funds in the importer channel as a held TLC while supplier spendable balance is unchanged',
          'Settlement only via settle_invoice(payment_hash, preimage) after the importer reveals R; wrong preimage rejected with Hash mismatch',
          'Missed inspection or shipping deadline cancels the held invoice via cancel_invoice at Received (Cancelled / InvoiceCancelled) with no reverse payment',
          'Supplier bond penalties and withheld-key claims are paid by real keysend from the supplier node to the importer node',
          'Document packs are encrypted in the supplier browser (AES-256-GCM, HKDF from fresh K); inspector/forwarder attestations and seal commitments are signed with ECDSA P-256 and verified in the importer browser',
          'Cargo gate authorization flips only when the gateway verifies the balance settlement receipt (invoice Paid, payment Success, preimage matches H)',
        ],
        labelled_testnet_aids: [
          'Fibt is testnet CKB with no real-money value; PO values use a demo notional of 1 Fibt = $1,000 test value',
          'The "testnet demo wallet" is an operator-funded Fiber node used so any visitor can try the flow; the raw hold invoice is also shown for payment from any wallet',
          'Supplier/importer/inspector/forwarder profiles are fictional demo counterparties with demo KYB labels',
          'Role desks (supplier, inspector, forwarder) are reachable by demo links without production authentication',
          'The supplier bond is an operator-backed testnet reserve on the supplier node paid via real keysend, not yet a trustless CKB cell script',
          'The cargo gate is represented by the forwarder attestor portal and gateway API (settlement receipt verified before release); direct TMS integration is a pilot item',
        ],
        not_yet: [
          'Mainnet stablecoin pricing (RUSD/USD) and licensed fiat on/off-ramp via a PSP',
          'Production KYB/AML/sanctions screening and money-transmission/escrow licensing',
          'A trustless on-chain CKB bond cell with hash-locked release and timelock slash',
          'Real inspector/forwarder network and forwarder TMS webhook integration',
          'Dispute arbitration, insurance backstop, production auth and multi-tenant billing',
        ],
      },
    });
  }

  return send(res, 404, { error: 'not_found' });
}

function serveStatic(req, res, url) {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(dist)) return send(res, 404, { error: 'frontend_not_built', message: 'Run npm run build, or use the Vite dev server.' });
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(dist, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(dist)) return send(res, 403, { error: 'forbidden' });
  let target = filePath;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) target = path.join(dist, 'index.html');
  try {
    const data = fs.readFileSync(target);
    const ext = path.extname(target);
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=3600' });
    res.end(data);
  } catch {
    send(res, 404, { error: 'not_found' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  try {
    if (url.pathname.startsWith('/api')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url);
      return;
    }
    send(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    console.error('[vouch-trade] error', err);
    send(res, 500, { error: 'internal_error', message: err?.message || String(err) });
  }
});

async function boot() {
  try { await refreshNodeInfo(); await ensurePeers(); } catch (err) { console.error('[vouch-trade] boot failed:', err.message); }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[vouch-trade] gateway on http://0.0.0.0:${PORT} · payee ${PAYEE_URL} · payer ${PAYER_URL} · data ${DATA_PATH}`);
  });
  setInterval(() => { reconcileAll().catch((e) => console.error('[vouch-trade] reconcile error', e.message)); }, SCHEDULER_MS);
  setInterval(() => { ensurePeers().catch(() => null); }, 60_000);
}

boot();
