Implement the NOWPayments migration for SkinPreview Studio (crypto invoice creation + HMAC-SHA512 IPN webhook fulfillment) while preserving existing database records and enforcing consistent state transitions, actual-paid verification, and concurrent email locking:

1. Database Schema & Unguessable Order IDs (`backend/src/database.js` & `backend/src/payments.js`):
- Generate unguessable order IDs via `"ord_" + crypto.randomBytes(24).toString("hex")` (never embed customer emails or sequential IDs).
- Create/migrate `checkout_orders` in SQLite with columns:
  - `order_id TEXT PRIMARY KEY`
  - `email TEXT NOT NULL`
  - `tier TEXT NOT NULL`
  - `expected_amount_eur REAL NOT NULL`
  - `currency TEXT NOT NULL DEFAULT 'eur'`
  - `status TEXT NOT NULL DEFAULT 'pending'` (`'pending' | 'finished' | 'amount_mismatch'`)
  - `provider_status TEXT NOT NULL DEFAULT 'created'` (latest NOWPayments `payment_status`)
  - `payment_id TEXT UNIQUE`
  - `license_key TEXT`
  - `email_status TEXT NOT NULL DEFAULT 'unsent'` (`'unsent' | 'sending' | 'sent' | 'failed'`)
  - `email_locked_until INTEGER`
  - `email_sent_at TEXT`
  - `created_at TEXT NOT NULL`
  - `updated_at TEXT NOT NULL`
- Allow `"nowpayments"` as a valid payment provider in `payments` while preserving legacy rows via migration.

2. Checkout Creation & Status Polling (`backend/src/server.js` & `backend/src/payments.js`):
- `POST /api/checkout/nowpayments`: Validate `{ tier, email }`, insert the `"pending"` row in `checkout_orders`, call `POST ${NOWPAYMENTS_API_BASE}/invoice` (`price_amount`, `price_currency: "eur"`, `order_id`, `ipn_callback_url`, `success_url`, `cancel_url`), and return `{ invoiceUrl, orderId }`.
- `GET /api/checkout/status?order_id=...`: Look up the exact `order_id` (return 404 if not found). Always return HTTP 200 with `{ status: order.status, providerStatus: order.provider_status, licenseKey: order.status === "finished" ? order.license_key : null }` so the frontend can show live status updates while `status === "pending"` and reveal `licenseKey` once `status === "finished"`.

3. IPN Signature, Status Separation & Actual-Paid Verification (`POST /api/webhooks/nowpayments`):
- Verify `x-nowpayments-sig` using `crypto.timingSafeEqual` over the lowercase hex HMAC-SHA512 digest (`process.env.NOWPAYMENTS_IPN_SECRET`) of the recursively key-sorted JSON payload. Return HTTP 401 if missing or invalid.
- Look up `checkout_orders` by `payload.order_id` (return 200 if unknown to stop retries, logging a warning).
- For any `payload.payment_status !== "finished"` (`"waiting"`, `"confirming"`, `"confirmed"`, `"sending"`, `"partially_paid"`, `"failed"`, `"expired"`, `"refunded"`): update `provider_status = payload.payment_status` and `updated_at` ONLY while `status = 'pending'`, leaving `status` as `'pending'`, and return HTTP 200 without issuing a license.
- When `payload.payment_status === "finished"`:
  - Verify `String(payload.price_currency).toLowerCase() === "eur"` and `Number(payload.price_amount) >= order.expected_amount_eur - 0.01`.
  - Also verify actual crypto paid: `Number(payload.pay_amount) > 0` and `Number(payload.actually_paid) >= Number(payload.pay_amount) * 0.995`.
  - If either amount check fails, atomically transition `status` from `'pending'` to `'amount_mismatch'` (`provider_status = 'finished'`), log an alert, and return HTTP 200 without issuing a license.

4. Atomic Fulfillment & Concurrency-Safe Email Delivery (`backend/src/database.js` & `backend/src/payments.js`):
- Inside a single SQLite `db.transaction(...)`:
  - Atomically update `checkout_orders` setting `status = 'finished'`, `provider_status = 'finished'`, `payment_id = String(payload.payment_id)` WHERE `order_id = ? AND status = 'pending'`.
  - If `changes === 0` (already `'finished'` or `'amount_mismatch'`), commit and exit cleanly without creating a duplicate license.
  - Otherwise, generate the license key, insert the payment record (`provider: "nowpayments"`, `payment_id`, `order_id`, `amount`, `currency`), and update `license_key` on `checkout_orders` within that same transaction.
- Concurrency-safe email dispatch (`dispatchLicenseEmailWithLock(orderId)`):
  - Before sending, run an atomic SQLite `UPDATE checkout_orders SET email_status = 'sending', email_locked_until = ? WHERE order_id = ? AND status = 'finished' AND email_status IN ('unsent', 'failed') AND (email_locked_until IS NULL OR email_locked_until < ?)`.
  - If `changes === 0` (another worker is actively sending or `email_status === 'sent'`), exit immediately so duplicate emails are never sent concurrently.
  - Attempt email delivery with exponential backoff (3 attempts: immediate, 2s, 5s), refreshing `email_locked_until` before each attempt. On success, set `email_status = 'sent'`, `email_sent_at = now`, `email_locked_until = NULL`. On final failure, set `email_status = 'failed'`, `email_locked_until = NULL` so an admin retry endpoint can safely re-run `dispatchLicenseEmailWithLock(orderId)`.

5. Frontend & Tests:
- Update `frontend/src/App.jsx` and `frontend/index.html` to remove AgentaOS markup, collect the customer's email before calling `POST /api/checkout/nowpayments`, redirect to `invoiceUrl`, and poll `/api/checkout/status?order_id=...` displaying `providerStatus` while `status === "pending"` and rendering `licenseKey` once `status === "finished"`.
- Update `backend/test/payments.test.js` and `backend/test/database.test.js` to cover:
  1. Unguessable `order_id` generation without PII.
  2. Recursive sorted-key HMAC-SHA512 signature validation.
  3. Intermediate statuses (`confirming`, `confirmed`, `partially_paid`) updating `providerStatus` while keeping `status === "pending"` and returning polling responses before fulfillment.
  4. Rejection when `actually_paid < pay_amount * 0.995` or `price_amount < expected_amount_eur`.
  5. Concurrent/duplicate `finished` webhooks issuing only ONE license key.
  6. Concurrent `dispatchLicenseEmailWithLock` calls sending only ONE email, plus recovery when a transient failure transitions `'failed'` -> `'sent'`.
- Run `npm test` and the frontend build to verify everything passes.