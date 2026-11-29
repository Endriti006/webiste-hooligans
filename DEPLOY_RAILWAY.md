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
| `AGENTAOS_CHECKOUT_URL` | AgentaOS checkout URL used by all pricing buttons |
| `AGENTAOS_WEBHOOK_SECRET` | AgentaOS webhook signing secret |
| `GMAIL_WEBHOOK_URL` | Optional Google Apps Script HTTPS email endpoint; takes priority over SMTP and Resend |
| `SMTP_USER` | Optional Gmail address used as the primary transactional-email sender |
| `SMTP_PASS` | Google App Password for `SMTP_USER` (requires Google 2-Step Verification) |
| `SMTP_PORT` | Optional Gmail SMTP port: `465` (default) or `587` |
| `RESEND_API_KEY` | Resend API key used when SMTP is not configured |
| `EMAIL_FROM` | Sender address authorized for Gmail SMTP, or a verified Resend sender |
| `JWT_SECRET` | A private random secret of at least 32 characters |
| `APP_URL` | The public HTTPS URL of the frontend, `https://nordicui.netlify.app` (no trailing slash). The Netlify site proxies `/api/*` to the Railway API at `https://nordicui-api.up.railway.app` via `netlify.toml` |
| `TRUST_PROXY` | `1` to trust Railway's single reverse-proxy hop |

Railway supplies `PORT`; do not override it. The image sets
`NODE_ENV=production`. AgentaOS checkout tiers are one-time purchases: €59 for
1 month (30 days), €295 for 6 months (180 days), €413 for 9 months (270 days),
and €531 for 1 year (365 days). Keep the AgentaOS product amounts synchronized
with the webhook's tier mapping.

After deployment, configure AgentaOS to send `payment.succeeded` and/or
`checkout.completed` webhooks to
`https://YOUR_PUBLIC_DOMAIN/api/webhooks/agentaos`, and set the destination's
signing secret in `AGENTAOS_WEBHOOK_SECRET`.

## Request routing

The Express API's existing routes are:

- `POST /api/webhooks/agentaos`
- `GET /api/payment-config`
- `GET /api/checkout-status`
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
