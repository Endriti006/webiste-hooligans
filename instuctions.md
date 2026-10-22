Inspect the `webiste-hooligans` repository (`website/backend/`, `website/frontend/`, `website/app.py`, `Dockerfile`, and `docker/entrypoint.sh`). Note that in Railway production, email is configured via `RESEND_API_KEY` and `EMAIL_FROM`.

Please implement the following missing features and production safeguards without breaking the existing `/api/activate` and `/api/check` Python proxy contract or existing backend tests:

1. Resilient Server Startup & Resend Error Handling (`website/backend/src/server.js`, `email.js`, & `payments.js`):
- Ensure `email.js` uses `process.env.RESEND_API_KEY` and `process.env.EMAIL_FROM`. If Resend returns an error when emailing a license key (for example, if `EMAIL_FROM` is an unverified domain or Resend rate-limits), catch and log the error cleanly (`email_sent = 0` in `processed_payments`) WITHOUT failing the webhook or losing the generated license key in the `licenses` table.
- Do NOT crash the entire Express process at startup if optional storefront environment variables (such as PayPal credentials or `PADDLE_WEBHOOK_SECRET` during initial setup) are missing. Always allow the server to boot so `/api/activate`, `/api/check`, and `/api/health` stay online for game clients.
- Expose active payment provider availability through `/api/payment-config` (e.g., `{ paddleEnabled, paypalEnabled, paddleClientToken, paddleEnvironment, prices }`).

2. Instant On-Screen License Key Fulfilment on Checkout Success (`website/backend/src/server.js` & `website/frontend/src/App.jsx`):
- Add `GET /api/checkout-status?transactionId=...` (rate-limited by IP) that looks up `processed_payments` / `licenses` by the completed Paddle transaction ID (or PayPal order ID) and returns `{ status, licenseKey, expiresAt, emailMasked, emailSent }`.
- Update the frontend `/success` page (and Paddle Checkout `successCallback` / URL query handling) so that right after payment completes, it polls `/api/checkout-status` and displays the customer's `XXXXX-XXXXX-XXXXX-XXXXX` activation key directly on the screen with a "Copy Key" button and a "Download HooligansBot-Setup.exe" button, alongside a note that a copy was also sent via `EMAIL_FROM`.

3. Installer Download Route (`website/backend/src/server.js` & `website/frontend/src/App.jsx`):
- Support serving the installer at `GET /download/HooligansBot-Setup.exe`:
  * If `INSTALLER_DOWNLOAD_URL` is set in environment variables, redirect (`302`) to that URL.
  * Otherwise, serve `website/download/HooligansBot-Setup.exe` if present on disk, or return a clear 404 JSON/page if not uploaded yet.
- Wire the "Download Installer" buttons on the `/success` page, `/account` page, and installation guide to `/download/HooligansBot-Setup.exe`.

4. Update Storefront Copy for the HooligansBot + SkinPreview Bundle (`website/frontend/src/App.jsx`):
- Update the hero, feature checklist on the 4 pricing cards (1 Month €50, 6 Months €250, 9 Months €350, 1 Year €450), and FAQ/Install guide to highlight that a single license key unlocks:
  * HooligansBot (F2–F5 focus modes, smart bus recovery, curb climbing, global anti-stuck watchdog).
  * SkinPreview (F6 in-game skin & class preview UI).
  * 1-Click Windows Installer (`HooligansBot-Setup.exe`) that automatically installs BepInEx, both plugins, and the standalone License Activator tool.
  * Self-service HWID reset from the Account page (1 reset per 24 hours).

5. Paddle Verification Legal Pages (`website/frontend/src/App.jsx` & `styles.css`):
- Add clean, accessible routes or views for `/terms` (Terms of Service), `/privacy` (Privacy Policy), and `/refund` (Refund & Cancellation Policy) and link them in the footer so the site passes Paddle's domain review.

6. Git & Security Cleanup (`website/.gitignore` & `.env.example`):
- Ensure `.env`, `*.db`, `*.db-shm`, `*.db-wal`, `__pycache__/`, and `*.pyc` are in `.gitignore`, and untrack `website/licenses-dev.db` (`git rm --cached`) if tracked.
- Ensure `.env.example` documents `RESEND_API_KEY`, `EMAIL_FROM`, `LICENSE_DB_PATH`, `PRIVATE_KEY_XML`, `TRUST_PROXY`, `JWT_SECRET`, `INSTALLER_DOWNLOAD_URL`, and the Paddle/PayPal variables.

7. Verification:
- Run `npm test --workspace backend`, `py -3.12 -m pytest website/test -q`, and `npm run build --workspace frontend`, and confirm all tests and the production build pass with 0 errors.