const $ = (id) => document.getElementById(id);

let CONFIG = null;

async function loadConfig() {
  const res = await fetch('/api/config');
  CONFIG = await res.json();

  const p = CONFIG.rules.payment;
  const w = CONFIG.rules.withdrawal;

  // Wire payment range dynamically from the server rules.
  $('payRangeMin').textContent = p.min;
  $('payRangeMax').textContent = p.max;
  const amt = $('amount');
  amt.min = p.min; amt.max = p.max; amt.value = p.min;
  setPayAmount(p.min);

  // Presets
  const wrap = $('presets');
  wrap.innerHTML = '';
  p.presets.forEach((v) => {
    const b = document.createElement('button');
    b.className = 'preset';
    b.textContent = `$${v}`;
    b.onclick = () => { amt.value = v; setPayAmount(v); markPreset(v); };
    b.dataset.v = v;
    wrap.appendChild(b);
  });

  // Withdrawal range
  $('wRangeMin').textContent = w.min.toLocaleString();
  $('wRangeMax').textContent = w.max.toLocaleString();
  const wa = $('wAmount');
  wa.min = w.min; wa.max = w.max; wa.value = w.min;
  setWithdrawAmount(w.min);

  if (CONFIG.demoFeed) $('demoNote').hidden = false;
}

function setPayAmount(v) {
  $('amountLabel').textContent = `$${v}`;
  $('payBtnAmount').textContent = `$${v}`;
  markPreset(Number(v));
}
function markPreset(v) {
  document.querySelectorAll('.preset').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.v) === Number(v)));
}
function setWithdrawAmount(v) {
  $('wAmountLabel').textContent = `KES ${Number(v).toLocaleString()}`;
}

$('amount').addEventListener('input', (e) => setPayAmount(e.target.value));
$('wAmount').addEventListener('input', (e) => setWithdrawAmount(e.target.value));

// --- Payment via Paystack inline popup --------------------------------------
$('payBtn').addEventListener('click', () => {
  const email = $('email').value.trim();
  const amount = Number($('amount').value);
  const status = $('payStatus');
  status.className = 'status';
  status.textContent = '';

  if (!email || !/.+@.+\..+/.test(email)) {
    status.className = 'status err';
    status.textContent = 'Enter a valid email.';
    return;
  }
  if (!CONFIG?.publicKey) {
    status.className = 'status err';
    status.textContent = 'Payment not configured (missing public key).';
    return;
  }

  const handler = window.PaystackPop.setup({
    key: CONFIG.publicKey,
    email,
    // Paystack charges in the configured currency's smallest unit.
    amount: Math.round(amount * 100),
    currency: CONFIG.rules.currency,
    metadata: { custom_fields: [{ display_name: 'USD amount', variable_name: 'usd_amount', value: amount }] },
    callback: (response) => {
      status.className = 'status';
      status.textContent = 'Verifying…';
      fetch(`/api/pay/verify/${response.reference}`)
        .then((r) => r.json())
        .then((d) => {
          if (d.status === 'success') {
            status.className = 'status ok';
            status.textContent = '✓ Payment successful!';
          } else {
            status.className = 'status err';
            status.textContent = `Payment ${d.status || 'failed'}.`;
          }
        })
        .catch(() => { status.className = 'status err'; status.textContent = 'Verification error.'; });
    },
    onClose: () => {
      if (!status.textContent) { status.className = 'status'; status.textContent = 'Payment window closed.'; }
    },
  });
  handler.openIframe();
});

// --- Withdrawal --------------------------------------------------------------
$('withdrawBtn').addEventListener('click', async () => {
  const status = $('withdrawStatus');
  status.className = 'status';
  status.textContent = '';
  const body = {
    name: $('wName').value.trim(),
    account_number: $('wAccount').value.trim(),
    bank_code: $('wBank').value.trim(),
    amount: Number($('wAmount').value),
    currency: 'KES',
  };
  if (!body.name || !body.account_number || !body.bank_code) {
    status.className = 'status err';
    status.textContent = 'Fill in name, number and provider.';
    return;
  }
  $('withdrawBtn').disabled = true;
  status.textContent = 'Submitting…';
  try {
    const res = await fetch('/api/withdraw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await res.json();
    if (res.ok) {
      status.className = 'status ok';
      status.textContent = `✓ Withdrawal ${d.status} (ref ${d.reference || 'n/a'}).`;
    } else {
      status.className = 'status err';
      status.textContent = d.error || 'Withdrawal failed.';
    }
  } catch {
    status.className = 'status err';
    status.textContent = 'Network error.';
  } finally {
    $('withdrawBtn').disabled = false;
  }
});

// --- Live activity feed (animated) ------------------------------------------
const feed = $('feed');
const seen = new Set();
const MAX_TOASTS = 4;

function timeAgo(ts) {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

function renderToast(item) {
  const el = document.createElement('div');
  el.className = `toast ${item.type}`;
  const verb = item.type === 'withdrawal' ? 'withdrew' : 'paid';
  const icon = item.type === 'withdrawal' ? '↑' : '↓';
  const amount = item.currency === 'USD'
    ? `$${Number(item.amount).toLocaleString()}`
    : `KES ${Number(item.amount).toLocaleString()}`;
  el.innerHTML = `
    <div class="ic">${icon}</div>
    <div class="body">
      <span class="num">${escapeHtml(item.phoneMasked)}</span>
      ${item.demo ? '<span class="demo-tag">demo</span>' : ''}
      <br>${verb} <span class="amt">${amount}</span>
      <span class="muted"> · ${timeAgo(item.at)}</span>
    </div>`;
  feed.appendChild(el);
  while (feed.children.length > MAX_TOASTS) {
    const first = feed.firstChild;
    first.classList.add('out');
    setTimeout(() => first.remove(), 400);
    break;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let queue = [];
async function pollActivity() {
  try {
    const res = await fetch('/api/activity');
    const list = await res.json();
    // newest last so they animate in order
    list.reverse().forEach((item) => {
      if (!seen.has(item.id)) { seen.add(item.id); queue.push(item); }
    });
  } catch { /* ignore network blips */ }
}

// Drip the queue out one-by-one so toasts feel "live".
function drip() {
  if (queue.length) renderToast(queue.shift());
  setTimeout(drip, 2200 + Math.random() * 2000);
}

(async function init() {
  await loadConfig();
  await pollActivity();
  drip();
  setInterval(pollActivity, 12000);
})();
