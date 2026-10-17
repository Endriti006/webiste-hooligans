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
| `STRIPE_SECRET_KEY` | Stripe secret API key |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the Stripe webhook |
| `STRIPE_PRICE_3D` | Stripe Price ID for the 3-day pass |
| `STRIPE_PRICE_7D` | Stripe Price ID for the 7-day pass |
| `STRIPE_PRICE_30D` | Stripe Price ID for the 30-day pass |
| `STRIPE_PRICE_365D` | Stripe Price ID for the 365-day pass |
| `RESEND_API_KEY` | Resend transactional-email API key |
| `EMAIL_FROM` | Verified sender, such as `HooligansBot <licenses@example.com>` |
| `JWT_SECRET` | A private random secret of at least 32 characters |
| `APP_URL` | The public HTTPS URL of this Railway service, without a trailing slash |
| `TRUST_PROXY` | `1` to trust Railway's single reverse-proxy hop |

Railway supplies `PORT`; do not override it. The image sets
`NODE_ENV=production`. The four `STRIPE_PRICE_*` values are the existing
price-ID-to-day mapping used by the Node backend: 3, 7, 30, and 365 days.

After deployment, configure the Stripe webhook destination as
`https://YOUR_PUBLIC_DOMAIN/api/stripe-webhook`, with events
`checkout.session.completed` and
`checkout.session.async_payment_succeeded`.

## Request routing

The Express API's existing routes are:

- `POST /api/stripe-webhook`
- `POST /api/checkout`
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
