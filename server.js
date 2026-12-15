// Mesa y Masa demo server
// Plays the role of the merchant's backend: creates Checkout.com payment
// sessions, keeps a simple order record (standing in for Mesa y Masa's
// in-house order management system), and updates each order from the
// payment status Checkout.com reports.

require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');

const {
  CKO_PREFIX,
  CKO_SECRET_KEY,
  CKO_PUBLIC_KEY,
  CKO_PROCESSING_CHANNEL_ID,
  PORT = 3000,
} = process.env;

if (!CKO_PREFIX || !CKO_SECRET_KEY || !CKO_PUBLIC_KEY) {
  console.error('Missing values in .env. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

// Sandbox base URL is unique to each account
const CKO_API = process.env.CKO_API_BASE || `https://${CKO_PREFIX}.api.sandbox.checkout.com`;
const BASE_URL = `http://localhost:${PORT}`;

// Markets Mesa y Masa sells in. All three use the euro.
const MARKETS = {
  ES: { name: 'Spain', currency: 'EUR', locale: 'es-ES' },
  PT: { name: 'Portugal', currency: 'EUR', locale: 'pt-PT' },
  FR: { name: 'France', currency: 'EUR', locale: 'fr-FR' },
};

// ---------------------------------------------------------------------------
// The "order system": a small JSON file so orders survive a server restart.
// In production this is Mesa y Masa's own order management system.
// ---------------------------------------------------------------------------
const ORDERS_FILE = path.join(__dirname, 'orders.json');
let orders = {};
try {
  orders = JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8'));
} catch {
  orders = {};
}
function saveOrders() {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2));
}

// Helper for calls to the Checkout.com API. The secret key stays on the server.
async function cko(method, urlPath, body) {
  const response = await fetch(`${CKO_API}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${CKO_SECRET_KEY}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const err = new Error(`Checkout.com ${method} ${urlPath} failed: ${response.status}`);
    err.status = response.status;
    err.details = data;
    throw err;
  }
  return data;
}

// Map a Checkout.com payment status to the order status Mesa y Masa cares about
function orderStatusFrom(paymentStatus) {
  switch (paymentStatus) {
    case 'Authorized':
    case 'Captured':
    case 'Partially Captured':
      return 'Paid';
    case 'Declined':
      return 'Not paid';
    case 'Refunded':
      return 'Refunded';
    case 'Partially Refunded':
      return 'Partially refunded';
    case 'Voided':
    case 'Canceled':
    case 'Expired':
      return 'Cancelled';
    default:
      return 'Awaiting payment'; // e.g. Pending
  }
}

// Sync one order from Checkout.com: find its payment by our order reference,
// then read the status and, for declines, the bank's response code.
async function syncOrder(order) {
  const list = await cko('GET', `/payments?reference=${encodeURIComponent(order.orderId)}&limit=10`);
  const payments = list.data || [];
  if (payments.length === 0) return order; // customer hasn't paid yet

  // Most recent attempt for this order
  payments.sort((a, b) => new Date(b.requested_on) - new Date(a.requested_on));
  const payment = payments[0];

  order.paymentId = payment.id;
  order.paymentStatus = payment.status;
  const newStatus = orderStatusFrom(payment.status);
  // A refund takes a moment to process: keep "Refund pending" until it's confirmed
  if (!(order.status === 'Refund pending' && newStatus === 'Paid')) order.status = newStatus;
  order.attempts = payments.length;

  // Decline reason comes from the payment's actions
  if (payment.status === 'Declined') {
    const actions = await cko('GET', `/payments/${payment.id}/actions`);
    const auth = actions.find(a => a.type === 'Authorization') || actions[0];
    if (auth) {
      order.responseCode = auth.response_code;
      order.responseSummary = auth.response_summary;
    }
  }
  return order;
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// The browser needs the PUBLIC key only.
app.get('/config', (req, res) => {
  res.json({ publicKey: CKO_PUBLIC_KEY, markets: MARKETS });
});

// 1. Create a payment session for a new order
app.post('/create-payment-session', async (req, res) => {
  const country = MARKETS[req.body.country] ? req.body.country : 'ES';
  const market = MARKETS[country];
  const orderId = `MYM-${country}-${Date.now()}`;
  const amount = 4999; // EUR 49.99, in minor units (cents)

  const body = {
    amount,
    currency: market.currency,
    reference: orderId,
    display_name: 'Mesa y Masa',
    billing: { address: { country } },
    customer: { name: 'Lucia Garcia', email: 'lucia@example.com' },
    '3ds': { enabled: true, attempt_n3d: true }, // Try 3DS (SCA); if the card isn't enrolled, continue without it
    success_url: `${BASE_URL}/result.html?order=${orderId}`,
    failure_url: `${BASE_URL}/result.html?order=${orderId}`,
  };
  if (CKO_PROCESSING_CHANNEL_ID) body.processing_channel_id = CKO_PROCESSING_CHANNEL_ID;

  try {
    const session = await cko('POST', '/payment-sessions', body);
    orders[orderId] = {
      orderId,
      country,
      amount,
      currency: market.currency,
      status: 'Awaiting payment',
      createdAt: new Date().toISOString(),
    };
    saveOrders();
    console.log(`Order ${orderId} created (${market.name}), session ${session.id}`);
    res.json({ orderId, locale: market.locale, paymentSession: session });
  } catch (err) {
    console.error(err.message, err.details || '');
    res.status(err.status || 500).json(err.details || { error: err.message });
  }
});

// 2. Confirm a payment's result on the server (after Flow completes or a 3DS redirect)
app.get('/payments/:id', async (req, res) => {
  try {
    const payment = await cko('GET', `/payments/${req.params.id}`);
    const order = orders[payment.reference];
    if (order) {
      order.paymentId = payment.id;
      order.paymentStatus = payment.status;
      order.status = orderStatusFrom(payment.status);
      saveOrders();
    }
    res.json({ status: payment.status, approved: payment.approved, reference: payment.reference });
  } catch (err) {
    console.error(err.message, err.details || '');
    res.status(err.status || 500).json(err.details || { error: err.message });
  }
});

// 3. The order system's view: sync open orders, then return orders and a summary
app.get('/api/orders', async (req, res) => {
  const finalStatuses = ['Refunded', 'Cancelled'];
  for (const order of Object.values(orders)) {
    if (finalStatuses.includes(order.status)) continue;
    try {
      await syncOrder(order);
    } catch (err) {
      console.error(`Could not sync ${order.orderId}:`, err.message);
    }
  }
  saveOrders();

  const list = Object.values(orders).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const attempted = list.filter(o => o.paymentId);
  const approved = attempted.filter(o => o.status !== 'Not paid').length;
  const declined = attempted.filter(o => o.status === 'Not paid').length;
  const declineReasons = {};
  for (const o of attempted.filter(o => o.status === 'Not paid')) {
    const key = `${o.responseCode || '?'} ${o.responseSummary || 'Unknown'}`;
    declineReasons[key] = (declineReasons[key] || 0) + 1;
  }
  const byCountry = {};
  for (const o of attempted) {
    byCountry[o.country] = byCountry[o.country] || { approved: 0, declined: 0 };
    byCountry[o.country][o.status === 'Not paid' ? 'declined' : 'approved'] += 1;
  }

  res.json({
    orders: list,
    summary: {
      attempted: attempted.length,
      approved,
      declined,
      acceptanceRate: attempted.length ? Math.round((approved / attempted.length) * 1000) / 10 : null,
      declineReasons,
      byCountry,
    },
  });
});

// 4. Refund a paid order
app.post('/api/orders/:orderId/refund', async (req, res) => {
  const order = orders[req.params.orderId];
  if (!order || !order.paymentId) return res.status(404).json({ error: 'Order or payment not found' });
  if (order.status !== 'Paid') return res.status(400).json({ error: `Order is ${order.status}, not Paid` });

  try {
    const refund = await cko('POST', `/payments/${order.paymentId}/refunds`, {
      reference: `${order.orderId}-REFUND`,
    });
    order.status = 'Refund pending'; // confirmed as Refunded on the next sync
    order.refundActionId = refund.action_id;
    saveOrders();
    console.log(`Refund requested for ${order.orderId} (${refund.action_id})`);
    res.json({ ok: true, actionId: refund.action_id });
  } catch (err) {
    console.error(err.message, err.details || '');
    res.status(err.status || 500).json(err.details || { error: err.message });
  }
});

app.listen(PORT, () => console.log(`Mesa y Masa demo running at ${BASE_URL}`));
