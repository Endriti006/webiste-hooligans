Please update the website (`website/frontend/src/App.jsx`, `website/backend/src/server.js`, and `website/backend/src/license.js`) with the following updates:

1. Streamline the "Before & After" Installer Download Flow (`website/frontend/src/App.jsx`):
- On the `/success` page (After Buying):
  * Show a numbered 3-step onboarding card once the license key is issued:
    - Step 1: Copy your activation key (`XXXXX-XXXXX-XXXXX-XXXXX`).
    - Step 2: Click "Download HooligansBot-Setup.exe" (clicking this button must ALSO automatically copy `licenseKey` to `navigator.clipboard` and show a badge/message: "License key auto-copied to clipboard for setup!").
    - Step 3: Run the installer, paste your key (`Ctrl+V`), and launch Hooligans.
- On the Homepage ("How It Works" / Installation section) and `/account` page (Before Buying / Existing Users):
  * Provide a clear secondary button linking to `/download/HooligansBot-Setup.exe` with a note: "Already have a key or want to pre-install? Download HooligansBot-Setup.exe here (requires an active license key to activate in-game)."

2. Hidden Admin 1-Day Test Key Generator (`website/backend/src/server.js` & `website/frontend/src/App.jsx`):
- Add `POST /api/admin/create-test-key` protected by `process.env.ADMIN_SECRET` (checked via `x-admin-secret` header using `crypto.timingSafeEqual`). If `ADMIN_SECRET` is unset or does not match, return `401 Unauthorized`.
- Have it accept `{ days: 1, note: "1-day-test" }` (defaulting `days` to `1`) and insert a new valid `XXXXX-XXXXX-XXXXX-XXXXX` key into the SQLite `licenses` table (`LICENSE_DB_PATH`).
- Add a hidden route `/admin-test` in `App.jsx` (do NOT link it in any public navbar or footer) with an `Admin Secret` password input, a `Generate 1-Day Test Key` button, and a `Copy Key` button so I can generate 1-day test keys directly from the browser.
- Document `ADMIN_SECRET=` in `website/.env.example` and add a backend test for `/api/admin/create-test-key`.

3. Build & Verify:
- Run `npm test --workspace backend` and `npm run build --workspace frontend` and confirm 0 errors.