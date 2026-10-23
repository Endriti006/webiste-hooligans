Add a private, password-protected admin test-key generator to the website (`website/backend/` and `website/frontend/`) so I can generate 1-day test license keys directly from the browser without using the CLI. Regular users must not see or access this feature.

1. Backend Endpoint (`website/backend/src/server.js` & `website/backend/src/license.js` / `database.js`):
- Add `POST /api/admin/create-test-key` (protected by rate-limiting).
- Require an `x-admin-secret` header (or `secret` body field) that is compared using `crypto.timingSafeEqual` against `process.env.ADMIN_SECRET`.
  * If `process.env.ADMIN_SECRET` is not set or the secret does not match, return `401 Unauthorized`.
- Accept `{ days: 1, note: "admin-1day-test" }` (defaulting `days` to `1` and capping at a reasonable max, or allowing custom days).
- Generate and insert the license key into the shared SQLite `licenses` table (`LICENSE_DB_PATH`) using the exact same `XXXXX-XXXXX-XXXXX-XXXXX` format and schema as `website/admin.py` / `license.js`.
- Return `{ licenseKey, expiresAt, days, note }`.

2. Hidden Frontend Admin Page (`website/frontend/src/App.jsx`):
- Add a hidden route at `/admin-test` (do NOT link this route anywhere in the navbar, hero, pricing cards, or footer so regular customers never see it).
- On `/admin-test`, display a clean card with:
  * A password input for `Admin Secret`
  * A duration selector/input defaulting to `1 Day (Test)`
  * An optional `Note` input (defaulting to `"1-day-test"`)
  * A `"Generate 1-Day Test Key"` button that calls `POST /api/admin/create-test-key`
  * When generated, display the `XXXXX-XXXXX-XXXXX-XXXXX` key on screen with a `"Copy Key"` button and expiration timestamp.

3. Documentation & Build:
- Add `ADMIN_SECRET=` to `website/.env.example`.
- Add a backend unit test verifying `POST /api/admin/create-test-key` rejects invalid secrets (`401`) and creates a 1-day key when given the valid `ADMIN_SECRET`.
- Run `npm test --workspace backend` and `npm run build --workspace frontend` to verify 0 errors.