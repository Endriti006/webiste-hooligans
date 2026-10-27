# Deploying on Railway

Deploy this repository as **one Railway service** using the root
[`Dockerfile`](./Dockerfile). Do not create separate Node and Python services:
Railway volumes attach to one service, and both processes must read and write
the same SQLite file.

## Service and volume

1. Create one Railway service from this repository and use the repository root
   as its build context. Railway will build the root `Dockerfile`.
2. Attach one Railway Volume to that service at **`/data`**.
3. Set `LICENSE_DB_PATH` to **`/data/licenses.db`**. Both `website/app.py` and
   `website/backend/src/database.js` read this variable. The Python app
   initializes the `licenses` table at startup; the Node backend adds the
   guarded `email` migration and its own supporting tables in the same file.
4. Deploy the service. The entrypoint starts Uvicorn on
   `127.0.0.1:8443`, waits for it to accept connections, then runs Express as
   PID 1 on Railway's injected `PORT`. Only Express is publicly reachable.

The SQLite database must remain on the mounted volume. Do not use a second
service, a container-local path, or separate ephemeral filesystems for the
Python and Node processes.

## Railway variables

Set these variables in the service's **Variables** panel:

| Variable | Value |
| --- | --- |
| `LICENSE_DB_PATH` | `/data/licenses.db` |
| `PRIVATE_KEY_XML` | The complete RSA private-key XML expected by `website/app.py`; store it as a secret and never commit it |
| `PADDLE_API_KEY` | Paddle API key |
| `PADDLE_WEBHOOK_SECRET` | Paddle notification destination signature secret |
| `PADDLE_CLIENT_TOKEN` | Public Paddle.js client token; use a `test_` token for sandbox |
| `PADDLE_ENV` | Required: `sandbox` for testing or `production` for live Paddle |
| `PADDLE_PRICE_1M` | Paddle Price ID for the 1-month pass (30 days) |
| `PADDLE_PRICE_6M` | Paddle Price ID for the 6-month pass (180 days) |
| `PADDLE_PRICE_9M` | Paddle Price ID for the 9-month pass (270 days) |
| `PADDLE_PRICE_12M` | Paddle Price ID for the 1-year pass (365 days) |
| `PAYPAL_CLIENT_ID` | Optional; set together with `PAYPAL_CLIENT_SECRET` to enable PayPal |
| `PAYPAL_CLIENT_SECRET` | Optional; set together with `PAYPAL_CLIENT_ID` to enable PayPal |
| `PAYPAL_ENV` | Required when PayPal is enabled: `live` or `sandbox` |
| `PAYPAL_CURRENCY` | PayPal currency when enabled, e.g. `USD` |
| `PAYPAL_PRICE_1M` | PayPal fixed amount for the 1-month pass; required when enabled |
| `PAYPAL_PRICE_6M` | PayPal fixed amount for the 6-month pass; required when enabled |
| `PAYPAL_PRICE_9M` | PayPal fixed amount for the 9-month pass; required when enabled |
| `PAYPAL_PRICE_12M` | PayPal fixed amount for the 1-year pass; required when enabled |
| `GMAIL_WEBHOOK_URL` | Optional Google Apps Script HTTPS email endpoint; takes priority over SMTP and Resend |
| `SMTP_USER` | Optional Gmail address used as the primary transactional-email sender |
| `SMTP_PASS` | Google App Password for `SMTP_USER` (requires Google 2-Step Verification) |
| `SMTP_PORT` | Optional Gmail SMTP port: `465` (default) or `587` |
| `RESEND_API_KEY` | Resend API key used when SMTP is not configured |
| `EMAIL_FROM` | Sender address authorized for Gmail SMTP, or a verified Resend sender |
| `JWT_SECRET` | A private random secret of at least 32 characters |
| `APP_URL` | The public HTTPS URL of this Railway service, without a trailing slash |
| `TRUST_PROXY` | `1` to trust Railway's single reverse-proxy hop |

Railway supplies `PORT`; do not override it. The image sets
`NODE_ENV=production`. The four `PADDLE_PRICE_*` IDs map to 30, 180, 270, and
365 days. PayPal `PAYPAL_PRICE_*` values are one-time amount strings in the
configured currency. Keep provider amounts synchronized; the current catalog
uses EUR 50, 250, 350, and 450.

PayPal is optional while setting up Paddle. Leave both PayPal client
credentials unset to run Paddle-only; if either is set, provide both along
with `PAYPAL_ENV` and all four PayPal prices. With PayPal disabled, its checkout
button is hidden and its API endpoints return unavailable; Paddle checkout and
webhook processing continue normally.

After deployment, configure a Paddle notification destination at
`https://YOUR_PUBLIC_DOMAIN/api/paddle-webhook` and subscribe to
`transaction.completed`.

In Paddle, open **Checkout > Checkout configuration** and set the **Default
payment link** to your sandbox checkout page while testing. Use a real,
approved domain for live checkout; `localhost` is acceptable only in sandbox.
The pricing page previews the four configured one-time prices in the visitor's
local currency and opens the matching price in a one-page Paddle overlay.

## Request routing

The Express API's existing routes are:

- `POST /api/paddle-webhook`
- `GET /api/payment-config`
- `POST /api/checkout/paddle`
- `POST /api/paypal/create-order`
- `POST /api/paypal/capture-order`
- `POST /api/account/request-login`
- `POST /api/account/login`
- `POST /api/account/logout`
- `GET /api/account/licenses`
- `POST /api/account/reset-hwid`

Before JSON body parsing or static-file handling, Express streams exact
`/api/activate` and `/api/check` requests to the internal Python service.
Their request and response bodies are piped without parsing or serialization.
The existing website API paths do not overlap those two paths. Built assets
are served from `website/frontend/dist`; unmatched non-API GET routes receive
the SPA `index.html`, while unmatched `/api` paths remain API 404s.
