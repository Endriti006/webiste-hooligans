# HooligansBot website setup

The website is a React/Vite frontend and Node 20/Express backend alongside the
Python/FastAPI license service. Python remains responsible for signing
activation and check responses. Node reads and writes the shared SQLite
database, and proxies only `/api/activate` and `/api/check` to Python; it never
uses the RSA private key.

## Shared database and deployment

**The Python service (`website/app.py`) and this Node backend must use the same
physical `licenses.db` file on the same host or shared mounted volume.** Run
both as services on one VPS, or mount the same persistent volume into both
services and set `LICENSE_DB_PATH` to that file in each process. They do not
share state correctly when deployed as separate serverless functions on
different platforms with separate or ephemeral filesystems.

The Node backend refuses to create or replace the `licenses` table. Start the
existing Python service at least once to initialize its database, then point
`LICENSE_DB_PATH` at that exact file. On its first successful startup, the
website backend checks the `licenses` schema and adds an `email TEXT` column
only if it is not already present. It enables SQLite WAL mode and uses a
5-second busy timeout. Website-specific login codes, processed payment events,
and hardware-reset timestamps are stored in separate tables in that same
database.
The migration adds the provider metadata columns to `licenses` and replaces
the obsolete payment-event table with `processed_payments`; existing license
rows remain intact, while the old provider-specific event history is not kept.

## Requirements and environment

- Node.js 20.19+ (or 22.12+; required by the frontend build tooling)
- The existing Python license server and its initialized `licenses.db`
- A Paddle account with four one-time prices and a notification destination
- Optional: a PayPal Business account with REST API credentials
- A Resend account and verified sender address

Copy `website/.env.example` to `website/.env` and set:

| Variable | Purpose |
| --- | --- |
| `PORT` | Express listen port (default `3000`) |
| `APP_URL` | Public frontend base URL used for Paddle and PayPal return links |
| `TRUST_PROXY` | Number of trusted reverse proxies; leave `0` for local development and set appropriately behind a proxy |
| `LICENSE_DB_PATH` | Path to the exact database used by `website/app.py`; relative paths resolve from `website/` |
| `PADDLE_API_KEY` | Paddle API key used by the official server SDK |
| `PADDLE_WEBHOOK_SECRET` | Notification destination secret used by SDK signature verification |
| `PADDLE_CLIENT_TOKEN` | Public Paddle.js client-side token, returned by the payment-config endpoint |
| `PADDLE_ENV` | `sandbox` for testing or `production` for live Paddle |
| `PADDLE_PRICE_1M`, `PADDLE_PRICE_6M`, `PADDLE_PRICE_9M`, `PADDLE_PRICE_12M` | Distinct Paddle price IDs mapped to 30, 180, 270, and 365 license days |
| `PAYPAL_CLIENT_ID` | Optional PayPal REST application client ID; required together with the secret to enable PayPal |
| `PAYPAL_CLIENT_SECRET` | Optional PayPal REST application secret; required together with the client ID to enable PayPal |
| `PAYPAL_ENV` | Required when PayPal is enabled: `sandbox` or `live` |
| `PAYPAL_CURRENCY` | PayPal currency when enabled (three-letter code; defaults to `USD`) |
| `PAYPAL_PRICE_1M`, `PAYPAL_PRICE_6M`, `PAYPAL_PRICE_9M`, `PAYPAL_PRICE_12M` | Required when PayPal is enabled: positive one-time amounts matching the Paddle tiers |
| `GMAIL_WEBHOOK_URL` | Optional highest-priority HTTPS Google Apps Script email webhook |
| `SMTP_USER`, `SMTP_PASS` | Optional primary Gmail SMTP sender; use a Google App Password, not your account password |
| `SMTP_PORT` | Gmail SMTP port (`465` for implicit TLS, or `587` for STARTTLS; defaults to `465`) |
| `RESEND_API_KEY` | Resend API key used when Gmail SMTP is not configured |
| `EMAIL_FROM` | Sender address/name authorized by the configured SMTP account, or verified sender for Resend |
| `JWT_SECRET` | At least 32 random characters; keep it private and identical across Node instances |

When `GMAIL_WEBHOOK_URL` is configured, license and sign-in email is sent through
that HTTPS endpoint ahead of SMTP or Resend. The Apps Script should accept a
JSON POST containing `to`, `subject`, `html`, and `text`, and send using Gmail.

Paddle prices are created in Paddle and used by Paddle.js as hosted checkout
items. Each checkout is a one-time purchase; license durations are approximated
as 30, 180, 270, and 365 days. PayPal prices are configured as amounts in
`PAYPAL_PRICE_*`; the backend creates a PayPal Orders API v2 one-time `CAPTURE`
order and verifies its completed capture and exact amount/currency before
issuing a key. Keep amounts and EUR currency synchronized between Paddle and
PayPal.

PayPal is optional. Leave both `PAYPAL_CLIENT_ID` and
`PAYPAL_CLIENT_SECRET` unset to run with Paddle only; if either credential is
set, both credentials plus the PayPal environment and all four PayPal amounts
must be configured. PayPal checkout is hidden in the website and its API
routes return unavailable while disabled.

For local sandbox checkout, create a **client-side token** under Paddle
Sandbox > My account > Settings > Authentication > Client-side tokens, then set
`PADDLE_CLIENT_TOKEN` to that `test_...` token and `PADDLE_ENV=sandbox` in
`website/.env`. The backend returns only this public token to the browser;
`PADDLE_API_KEY` and `PADDLE_WEBHOOK_SECRET` remain server-only. The four
pricing-page buttons open Paddle Checkout directly. When a valid website
session exists, the backend obtains the account email from the signed session,
prefills checkout, and signs the account association in Paddle custom data.

Run locally from the `website` directory with `npm run dev`. The frontend runs
at `http://localhost:5173` and proxies API requests to the backend on port
`3000`. Sandbox checkout requires a complete `website/.env`, a working shared
license database, and a configured default payment link in Paddle Sandbox.

The IP/email rate limiter is in memory and therefore only coordinates limits
within one Node process. Run a single backend instance, or replace it with a
shared store such as Redis before scaling out.

For example, when the repository contains `website/licenses.db`, a local
Windows value can be an absolute path such as
`C:\path\to\project\website\licenses.db`. Relative paths are resolved from the
`website` directory. Never commit real API keys or secrets.

## Configure Paddle and PayPal

In Paddle, create four one-time prices in EUR: 1 month (30 days) for €50,
6 months (180 days) for €250, 9 months (270 days) for €350, and 1 year
(365 days) for €450. Copy their unique `pri_` IDs into `PADDLE_PRICE_1M`,
`PADDLE_PRICE_6M`, `PADDLE_PRICE_9M`, and `PADDLE_PRICE_12M`. Set
`PADDLE_ENV=sandbox` while testing, then
`production` for live checkout. Paddle.js uses the public `PADDLE_CLIENT_TOKEN`
through the backend's `/api/payment-config` endpoint.

Create a Paddle notification destination at
`https://YOUR_DOMAIN/api/paddle-webhook`, subscribe to
`transaction.completed`, and set the destination's secret as
`PADDLE_WEBHOOK_SECRET`. The official Paddle Node SDK verifies the
`paddle-signature` against the raw webhook body before processing it.

In PayPal Developer Dashboard, create a REST app and set its client ID and
secret in `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET`. Use `PAYPAL_ENV=sandbox`
and sandbox credentials during testing; set `PAYPAL_ENV=live` and live
credentials for production. Set `PAYPAL_CURRENCY` and the four
`PAYPAL_PRICE_*` amounts. PayPal checkout uses the official
`@paypal/paypal-server-sdk` with Orders API v2 create, get, and capture calls;
these are one-time payments, not subscriptions.

Payment issuances are stored in the provider-neutral `processed_payments`
table and marked with `payment_provider` and `provider_event_id` on the
associated license. Provider retries do not issue duplicate keys or renewals;
failed email delivery can be retried.

## Run locally

1. For an isolated fresh local database, set `LICENSE_DB_PATH=licenses-dev.db`
   in `website/.env`. This relative path resolves to `website/licenses-dev.db`
   for Python, Node, and the admin CLI. Both services load the same
   `website/.env`; process environment values override it. Railway must keep
   using its separately configured `/data/licenses.db`.
2. From PowerShell in `website`, first confirm the dedicated development file
   does not already exist, then install Python dependencies and initialize the
   schema without starting the web server:

   ```powershell
   Set-Location "C:\path\to\webiste-hooligans\website"
   Remove-Item Env:LICENSE_DB_PATH -ErrorAction SilentlyContinue
   if (Test-Path -LiteralPath ".\licenses-dev.db") {
       throw "Refusing to initialize over an existing licenses-dev.db."
   }
   python -m pip install -r requirements.txt
   python -c "import app; print('Initialized database:', app.DB_PATH)"
   ```

   Importing `app` calls `init_db()`: SQLite creates the selected local file
   and the Python service creates its `licenses` and `request_log` tables.
   This is an intentionally fresh development database with no customer
   records; it neither copies nor modifies Railway data. Node then validates
   the Python schema and applies its website-specific migrations. If the
   target file already exists, do not initialize it blindly; preserve it and
   confirm its contents first.
3. In PowerShell Terminal 1, still from `website`, expose the private signing
   key only if you will test license activation/check signing, then start the
   existing license service:

   ```powershell
   Set-Location "C:\path\to\webiste-hooligans\website"
   Remove-Item Env:LICENSE_DB_PATH -ErrorAction SilentlyContinue
   $env:PRIVATE_KEY_XML = Get-Content "$HOME\hooligans-license-keys\private.xml" -Raw
   python -m uvicorn app:app --host 127.0.0.1 --port 8443
   ```

   A signing key is not needed just to initialize the database or run the
   website. For activation/check responses, the private key must match the
   public key embedded in the client. The Python app loads `website/.env`,
   so it uses the same `LICENSE_DB_PATH` as Node. Keep this terminal running.
4. In PowerShell Terminal 2, from `website`, run:

   ```powershell
   Set-Location "C:\path\to\webiste-hooligans\website"
   Remove-Item Env:LICENSE_DB_PATH -ErrorAction SilentlyContinue
   npm run dev
   ```

   This starts the Node backend and Vite frontend. Vite serves
   `http://localhost:5173` and proxies `/api` requests to Express on port 3000.
5. For Paddle webhook testing, configure the sandbox notification destination
   to reach `http://localhost:3000/api/paddle-webhook`, using the Paddle
   destination secret as `PADDLE_WEBHOOK_SECRET`. For local payment testing,
   use Paddle sandbox prices and PayPal sandbox buyer/business accounts.
6. To make a production frontend bundle, run `npm run build`. Start the Node
   backend with `npm start`; it serves the built frontend when
   `frontend/dist` exists. Keep the Python service and Node process pointed at
   the same persistent database file. For Railway, deploy both processes as
   one service with the root Dockerfile; see [DEPLOY_RAILWAY.md](./DEPLOY_RAILWAY.md).

## License-key format and account policies

New keys use exactly four groups of five characters separated by hyphens:
`XXXXX-XXXXX-XXXXX-XXXXX`. Each character is an uppercase ASCII letter
(`A`–`Z`) or digit (`0`–`9`). Keep this format compatible with the key
generator and validation in the Python admin/license service.

The FAQ defines the customer policies: reinstalling on the same PC needs no
reset; moving to a different PC clears the hardware binding with a one-reset
per-key-per-24-hour limit; a pass does not auto-renew; and a refund may be
requested within 14 days only if the key has not been activated or used,
without limiting non-waivable local consumer rights.
