# Paystack Pay Page

A dynamic payment page with **payments ($15–$50)**, **withdrawals (KES 3,000–15,000)**,
and an **animated live activity feed** that shows masked phone numbers from Kenya and
other countries.

## What's honest about it
The activity feed renders from a real transactions store (`data/activity.json`),
which is filled by Paystack **webhooks** (`charge.success`, `transfer.success`) and by
payment verification. When there are no real transactions yet, it tops up with **demo**
entries that are clearly tagged `demo` in the UI. Don't present fabricated transactions
to users as real — set `DEMO_FEED=false` in production once real activity exists.

## Setup
1. Install Node 18+.
2. `npm install`
3. Copy env file and add your keys:
   ```
   cp .env.example .env       # then edit .env
   ```
   - `PAYSTACK_SECRET_KEY` (sk_...) — server only, never sent to the browser.
   - `PAYSTACK_PUBLIC_KEY` (pk_...) — used by the Paystack popup.
   - `PAYMENT_CURRENCY` — `KES` for Kenya.
4. `npm start` → open http://localhost:3000

## How it works
- **Payments**: Paystack inline popup (frontend) → `/api/pay/verify/:reference` confirms
  with your secret key. A redirect flow is also available at `/api/pay/initialize`.
- **Withdrawals**: `/api/withdraw` creates a Paystack transfer recipient and initiates a
  transfer. Requires Transfers to be enabled on your account and a funded balance.
- **Activity feed**: `/api/activity` returns masked, recent entries. Numbers are masked
  **server-side** (e.g. `+254 7•• ••• 678`) so raw numbers never reach the browser.

## Webhooks
Point your Paystack webhook URL at `https://YOUR_DOMAIN/api/webhook`. The signature is
verified with your secret key.

## Currency note
Paystack charges in `PAYMENT_CURRENCY`'s smallest unit. The payment amount is entered in
USD ($15–$50); if you charge in KES you should convert USD→KES before charging. Adjust
the amount logic in `server.js` (`/api/pay/initialize` and the popup `amount`) to match
your pricing/FX.

## Security
- Never commit `.env`. The secret key stays on the server.
- Verify every payment server-side (done) and trust webhooks for final state.
- Restrict `ALLOWED_ORIGIN` in production.
