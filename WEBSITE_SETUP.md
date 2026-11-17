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
- An AgentaOS checkout URL and webhook signing secret
- A Resend account and verified sender address

Copy `website/.env.example` to `website/.env` and set:

| Variable | Purpose |
| --- | --- |
| `PORT` | Express listen port (default `3000`) |
| `APP_URL` | Public website origin allowed to call the backend |
| `TRUST_PROXY` | Number of trusted reverse proxies; leave `0` for local development and set appropriately behind a proxy |
| `LICENSE_DB_PATH` | Path to the exact database used by `website/app.py`; relative paths resolve from `website/` |
| `AGENTAOS_CHECKOUT_URL` | AgentaOS checkout URL; the website adds the selected `tier` query parameter |
| `AGENTAOS_WEBHOOK_SECRET` | Secret used to verify AgentaOS webhook signatures |
| `GMAIL_WEBHOOK_URL` | Optional highest-priority HTTPS Google Apps Script email webhook |
| `SMTP_USER`, `SMTP_PASS` | Optional primary Gmail SMTP sender; use a Google App Password, not your account password |
| `SMTP_PORT` | Gmail SMTP port (`465` for implicit TLS, or `587` for STARTTLS; defaults to `465`) |
| `RESEND_API_KEY` | Resend API key used when Gmail SMTP is not configured |
| `EMAIL_FROM` | Sender address/name authorized by the configured SMTP account, or verified sender for Resend |
| `JWT_SECRET` | At least 32 random characters; keep it private and identical across Node instances |

When `GMAIL_WEBHOOK_URL` is configured, license and sign-in email is sent through
that HTTPS endpoint ahead of SMTP or Resend. The Apps Script should accept a
JSON POST containing `to`, `subject`, `html`, and `text`, and send using Gmail.

The four pricing tiers are one-time AgentaOS checkouts: €59 for 1 month,
€295 for 6 months, €413 for 9 months, and €531 for 1 year. The webhook maps
the confirmed EUR amount (or an explicit plan label) to a 30-, 180-, 270-, or
365-day license. Keep the configured AgentaOS products and amounts in sync with
these tiers.

Run locally from the `website` directory with `npm run dev`. The frontend runs
at `http://localhost:5173` and proxies API requests to the backend on port
`3000`. Checkout requires `AGENTAOS_CHECKOUT_URL`; webhook fulfillment also
requires `AGENTAOS_WEBHOOK_SECRET` and a working shared license database.

The IP/email rate limiter is in memory and therefore only coordinates limits
within one Node process. Run a single backend instance, or replace it with a
shared store such as Redis before scaling out.

For example, when the repository contains `website/licenses.db`, a local
Windows value can be an absolute path such as
`C:\path\to\project\website\licenses.db`. Relative paths are resolved from the
`website` directory. Never commit real API keys or secrets.

## Configure AgentaOS

Set `AGENTAOS_CHECKOUT_URL` to the checkout URL configured for the product.
The pricing page adds a `tier` parameter (`1m`, `6m`, `9m`, or `12m`) when
opening checkout.

Configure AgentaOS to send `payment.succeeded` or `checkout.completed` webhooks
to `https://YOUR_DOMAIN/api/webhooks/agentaos`, and set the webhook signing
secret as `AGENTAOS_WEBHOOK_SECRET`. The backend verifies the raw request body
using HMAC-SHA256; it accepts the `x-agentaos-signature`,
`webhook-signature`, and standard Svix signature headers.

Payment issuances are stored in `processed_payments` with the provider and
event ID. Duplicate webhook deliveries do not issue additional keys, and
failed license-email delivery can be retried through checkout status polling.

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
5. For webhook testing, configure the AgentaOS destination to reach
   `http://localhost:3000/api/webhooks/agentaos` and set its signing secret in
   `AGENTAOS_WEBHOOK_SECRET`.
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
