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
5-second busy timeout. Website-specific login codes, processed Stripe events,
and hardware-reset timestamps are stored in separate tables in that same
database.

## Requirements and environment

- Node.js 20.19+ (or 22.12+; required by the frontend build tooling)
- The existing Python license server and its initialized `licenses.db`
- A Stripe account with one-time prices and a webhook endpoint
- A Resend account and verified sender address

Copy `website/.env.example` to `website/.env` and set:

| Variable | Purpose |
| --- | --- |
| `PORT` | Express listen port (default `3000`) |
| `APP_URL` | Public frontend base URL used for Stripe return links |
| `TRUST_PROXY` | Number of trusted reverse proxies; leave `0` for local development and set appropriately behind a proxy |
| `LICENSE_DB_PATH` | Absolute path to the exact `licenses.db` used by `website/app.py` |
| `STRIPE_SECRET_KEY` | Stripe secret API key; use a test key locally |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the Stripe webhook endpoint |
| `STRIPE_PRICE_3D`, `STRIPE_PRICE_7D`, `STRIPE_PRICE_30D`, `STRIPE_PRICE_365D` | The unique Stripe Price IDs for the four access durations |
| `RESEND_API_KEY` | Resend API key used to send license keys and sign-in codes |
| `EMAIL_FROM` | Verified sender, for example `HooligansBot <licenses@example.com>` |
| `JWT_SECRET` | At least 32 random characters; keep it private and identical across Node instances |

The IP/email rate limiter is in memory and therefore only coordinates limits
within one Node process. Run a single backend instance, or replace it with a
shared store such as Redis before scaling out.

For example, when the repository contains `website/licenses.db`, a local
Windows value can be an absolute path such as
`C:\path\to\project\website\licenses.db`. Relative paths are resolved from the
`website` directory. Never commit real API keys or secrets.

## Create the four Stripe Prices

In Stripe Dashboard, create four **one-time** prices for the product. Choose
the currency and actual amounts you intend to charge. Copy each Price ID
(starting with `price_`) into its matching `STRIPE_PRICE_*` variable. Keep all
four IDs distinct. The website shows `$__.__` as an intentional price
placeholder; update the plan display in `website/frontend/src/App.jsx` to
match your published amounts.

Configure a Stripe webhook destination at
`https://YOUR_DOMAIN/api/stripe-webhook` and subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`

Put the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET`. The backend
validates the signature against the raw request body before processing the
event. It maps the session's Stripe Price ID to 3, 7, 30, or 365 days and
records processed event/session IDs transactionally so Stripe retries cannot
issue a duplicate key or renewal. A payment email that fails to send remains
eligible for retry.

## Run locally

1. In one terminal, from `website`, run the Python/FastAPI service with
   `uvicorn app:app --host 127.0.0.1 --port 8443`. Its startup initializes
   `licenses.db`; keep it running so the Express proxy can reach it. Set
   `LICENSE_DB_PATH` and `PRIVATE_KEY_XML` in this terminal session first;
   Python does not load `website/.env` automatically.
2. In `website`, copy `.env.example` to `.env`, set `LICENSE_DB_PATH` to the
   same database file, and fill in Stripe test keys/prices plus Resend test
   credentials.
3. From the `website` directory run `npm install`, then `npm run dev`.
   Vite serves the frontend at `http://localhost:5173` and proxies `/api`
   requests to Express on port `3000`.
4. For local Stripe webhook testing, forward the two events above to
   `http://localhost:3000/api/stripe-webhook` with the Stripe CLI and use the
   CLI-provided signing secret as `STRIPE_WEBHOOK_SECRET`.
5. To make a production frontend bundle, run `npm run build`. Start the Node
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
