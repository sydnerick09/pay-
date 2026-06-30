import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const {
  PAYSTACK_SECRET_KEY = '',
  PAYSTACK_PUBLIC_KEY = '',
  PAYMENT_CURRENCY = 'KES',
  PORT = 3000,
  ALLOWED_ORIGIN = '*',
  DEMO_FEED = 'true',
} = process.env;

const PAYSTACK_BASE = 'https://api.paystack.co';

// --- Business rules (single source of truth, shared with the frontend) -------
const RULES = {
  currency: PAYMENT_CURRENCY,
  // Payments: 15–50 USD worth. Amounts are sent to Paystack in the smallest unit.
  payment: { min: 15, max: 50, currency: 'USD', presets: [15, 25, 35, 50] },
  // Withdrawals (Kenyan numbers): KES 3,000–15,000.
  withdrawal: { min: 3000, max: 15000, currency: 'KES' },
};

// --- Tiny JSON store for the activity feed -----------------------------------
const DATA_DIR = path.join(__dirname, 'data');
const ACTIVITY_FILE = path.join(DATA_DIR, 'activity.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

function readActivity() {
  try {
    return JSON.parse(fs.readFileSync(ACTIVITY_FILE, 'utf8'));
  } catch {
    return [];
  }
}
function writeActivity(list) {
  fs.writeFileSync(ACTIVITY_FILE, JSON.stringify(list.slice(0, 200), null, 2));
}
function pushActivity(entry) {
  const list = readActivity();
  list.unshift({ id: crypto.randomUUID(), at: Date.now(), ...entry });
  writeActivity(list);
  return entry;
}

// --- Phone masking (done server-side; raw numbers never leave the server) -----
// Keeps the country/dial code + last 3 digits, masks the middle. e.g.
//   +254712345678 -> +254 7•• ••• 678
//   +14155550123  -> +1 ••• •• 123
function maskPhone(raw) {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (digits.length < 6) return '•••••';
  const plus = digits.startsWith('+') ? '+' : '';
  const d = digits.replace('+', '');
  // crude dial-code split: 1 for NANP, otherwise first 3 (covers 254, 234, 233, 27...)
  const ccLen = d.startsWith('1') ? 1 : 3;
  const cc = d.slice(0, ccLen);
  const last3 = d.slice(-3);
  const middle = d.slice(ccLen, -3).replace(/\d/g, '•');
  const pretty = middle.replace(/(.{3})/g, '$1 ').trim();
  return `${plus}${cc} ${pretty || '•••'} ${last3}`.replace(/\s+/g, ' ').trim();
}

// --- Demo feed (clearly flagged; swap for real data in production) ------------
// IMPORTANT: demo entries are marked { demo: true } so the UI can label them.
// Do NOT present fabricated transactions as real activity to users.
const DEMO_COUNTRIES = [
  '+2547', '+2541', '+234', '+233', '+27', '+44', '+1', '+91', '+256', '+255',
];
function randomDigits(n) {
  let s = '';
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 10);
  return s;
}
function makeDemoEntry() {
  const cc = DEMO_COUNTRIES[Math.floor(Math.random() * DEMO_COUNTRIES.length)];
  const phone = cc + randomDigits(12 - cc.replace('+', '').length);
  const isWithdrawal = Math.random() > 0.45;
  if (isWithdrawal) {
    const amt = Math.round((RULES.withdrawal.min + Math.random() * (RULES.withdrawal.max - RULES.withdrawal.min)) / 100) * 100;
    return { type: 'withdrawal', phoneMasked: maskPhone(phone), amount: amt, currency: 'KES', demo: true };
  }
  const amt = RULES.payment.presets[Math.floor(Math.random() * RULES.payment.presets.length)];
  return { type: 'payment', phoneMasked: maskPhone(phone), amount: amt, currency: 'USD', demo: true };
}

// --- Paystack helper ---------------------------------------------------------
async function paystack(endpoint, { method = 'GET', body } = {}) {
  if (!PAYSTACK_SECRET_KEY) {
    throw Object.assign(new Error('PAYSTACK_SECRET_KEY is not set'), { status: 500 });
  }
  const res = await fetch(`${PAYSTACK_BASE}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === false) {
    throw Object.assign(new Error(data.message || 'Paystack request failed'), { status: res.status, data });
  }
  return data;
}

// --- App ---------------------------------------------------------------------
const app = express();

// Capture raw body for webhook signature verification.
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// Public config so the frontend has no hardcoded keys/rules.
app.get('/api/config', (_req, res) => {
  res.json({ publicKey: PAYSTACK_PUBLIC_KEY, rules: RULES, demoFeed: DEMO_FEED === 'true' });
});

// Initialize a payment (redirect flow). Returns Paystack's authorization_url.
app.post('/api/pay/initialize', async (req, res) => {
  try {
    const { email, amount, callbackUrl } = req.body || {};
    const usd = Number(amount);
    if (!email) return res.status(400).json({ error: 'email is required' });
    if (!(usd >= RULES.payment.min && usd <= RULES.payment.max)) {
      return res.status(400).json({ error: `amount must be ${RULES.payment.min}–${RULES.payment.max} USD` });
    }
    // Paystack expects the amount in the smallest unit of PAYMENT_CURRENCY.
    // For a real charge in KES you would convert USD->KES first; here we send the
    // numeric amount * 100 in PAYMENT_CURRENCY. Adjust to your pricing/FX needs.
    const data = await paystack('/transaction/initialize', {
      method: 'POST',
      body: {
        email,
        amount: Math.round(usd * 100),
        currency: PAYMENT_CURRENCY,
        callback_url: callbackUrl,
        metadata: { usd_amount: usd },
      },
    });
    res.json({ authorizationUrl: data.data.authorization_url, reference: data.data.reference });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Verify a payment by reference. On success, record REAL activity.
app.get('/api/pay/verify/:reference', async (req, res) => {
  try {
    const data = await paystack(`/transaction/verify/${encodeURIComponent(req.params.reference)}`);
    const ok = data.data.status === 'success';
    if (ok) {
      pushActivity({
        type: 'payment',
        phoneMasked: maskPhone(data.data.customer?.phone || ''),
        amount: data.data.metadata?.usd_amount ?? data.data.amount / 100,
        currency: data.data.metadata?.usd_amount ? 'USD' : data.data.currency,
        demo: false,
      });
    }
    res.json({ status: data.data.status, amount: data.data.amount / 100, currency: data.data.currency });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Withdrawal via Paystack Transfers (create recipient -> initiate transfer).
// NOTE: Transfers must be enabled on your Paystack account, and your balance
// must cover the amount. Mobile-money/bank fields depend on your country.
app.post('/api/withdraw', async (req, res) => {
  try {
    const { name, account_number, bank_code, amount, type = 'mobile_money', currency = 'KES' } = req.body || {};
    const amt = Number(amount);
    if (!name || !account_number || !bank_code) {
      return res.status(400).json({ error: 'name, account_number and bank_code are required' });
    }
    if (!(amt >= RULES.withdrawal.min && amt <= RULES.withdrawal.max)) {
      return res.status(400).json({ error: `amount must be KES ${RULES.withdrawal.min}–${RULES.withdrawal.max}` });
    }
    const recipient = await paystack('/transferrecipient', {
      method: 'POST',
      body: { type, name, account_number, bank_code, currency },
    });
    const transfer = await paystack('/transfer', {
      method: 'POST',
      body: {
        source: 'balance',
        amount: Math.round(amt * 100),
        recipient: recipient.data.recipient_code,
        reason: 'Withdrawal',
        currency,
      },
    });
    // Recording happens for real on the transfer.success webhook below.
    res.json({ status: transfer.data.status, reference: transfer.data.reference });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Paystack webhook -> the source of truth for REAL activity.
app.post('/api/webhook', (req, res) => {
  const signature = req.headers['x-paystack-signature'];
  const expected = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(req.rawBody).digest('hex');
  if (signature !== expected) return res.sendStatus(401);

  const { event, data } = req.body || {};
  if (event === 'charge.success') {
    pushActivity({
      type: 'payment',
      phoneMasked: maskPhone(data.customer?.phone || ''),
      amount: data.amount / 100,
      currency: data.currency,
      demo: false,
    });
  } else if (event === 'transfer.success') {
    pushActivity({
      type: 'withdrawal',
      phoneMasked: maskPhone(data.recipient?.details?.account_number || ''),
      amount: data.amount / 100,
      currency: data.currency,
      demo: false,
    });
  }
  res.sendStatus(200);
});

// Activity feed (masked). Falls back to a flagged demo stream if empty + enabled.
app.get('/api/activity', (_req, res) => {
  let list = readActivity();
  if (DEMO_FEED === 'true') {
    // top up with a few flagged demo entries so the animation has content
    const demo = Array.from({ length: 6 }, makeDemoEntry).map((e) => ({ id: crypto.randomUUID(), at: Date.now(), ...e }));
    list = [...demo, ...list].slice(0, 30);
  }
  res.json(list.map(({ id, at, type, phoneMasked, amount, currency, demo }) => ({ id, at, type, phoneMasked, amount, currency, demo: !!demo })));
});

app.listen(PORT, () => {
  console.log(`▶ Pay page running at http://localhost:${PORT}`);
  if (!PAYSTACK_SECRET_KEY || !PAYSTACK_PUBLIC_KEY) {
    console.warn('⚠ Paystack keys missing — copy .env.example to .env and add your keys.');
  }
});
