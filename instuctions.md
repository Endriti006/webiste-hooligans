Prompt for the AI building the website - HooligansBot sales site (React + Node)

Context: there is already a Python/FastAPI license server (server\app.py, server\admin.py, SQLite db licenses.db) that the game plugin talks to directly for activation - it signs responses with an RSA key and must NOT be rewritten or replaced. Build a SEPARATE Node/Express backend for the website that reads/writes the SAME licenses.db file (do not create a second database or duplicate the schema), plus a React frontend. The two backends only ever share the one SQLite file; they do not call each other over HTTP.

Stack: React (Vite) frontend. Node 20 + Express backend, better-sqlite3 to read/write licenses.db (synchronous, avoids the concurrency issues node's async sqlite drivers have with a file also being written by the Python process - better-sqlite3 opens the file in WAL mode, which is safe for this low-volume use case). Stripe for payment. Any transactional email API (Postmark/Resend/SMTP) for delivering keys and login codes.

Shared code with server\admin.py
Move gen_key() (the random KEY-KEY-KEY-KEY generator) and the day-tier validation (3/7/30/365) out of admin.py into a tiny shared reference (reimplement in JS to match the exact same format, since Node and Python can't literally share a function) - document the format clearly (uppercase letters+digits, 4 groups of 5, dash-separated) so both sides stay compatible.
The Node backend inserts rows directly into the licenses table with the same columns server\app.py already defines (key, hwid NULL, status, expires_at, created_at, activated_at, last_seen_at, activation_count, note). Add an email column via a guarded migration (ALTER TABLE licenses ADD COLUMN email TEXT run once, check pragma table_info first).
Node NEVER touches the RSA private key and never calls sign() - it only creates/reads rows. Signing only happens in server\app.py when the plugin calls /api/activate or /api/check.
React pages
Landing page - product description, the 4 tiers with prices (placeholders to fill in), Buy buttons, an install walkthrough, and a visible notice that this is third-party automation software used at the owner's own risk regarding the target game's rules, not affiliated with or endorsed by the game's developer.
Checkout - redirect to Stripe Checkout (hosted page; the site never handles card numbers).
Success page - "check your email for your key."
Account page - email-based login (a short-lived code emailed on request, no passwords), shows the customer's own keys (masked to last 4 chars), status, expiry, a "move to a new PC" button, and a renew button back to Checkout.
FAQ - reinstall/PC-change policy, expiry behavior, refund policy (define explicitly).
Node/Express endpoints
POST /api/stripe-webhook - verify the Stripe signature (STRIPE_WEBHOOK_SECRET) before doing anything. Map the Stripe Price ID to a day count via a small config object. Check the Stripe event ID against a processed_events table before creating a key, so a Stripe retry never issues a second key for the same payment (idempotency). Generate the key, insert the row (status active, hwid NULL, expires_at = now + days, email = customer's email), email it.
POST /api/account/request-login {email} - generate a random 6-digit code, store it with a short expiry (e.g. 10 minutes) in a login_codes table, email it.
POST /api/account/login {email, code} - verify, issue a short-lived signed session cookie (JWT with a server-only secret, e.g. 1 hour) scoped to that email.
GET /api/account/licenses (reads the session cookie) - only rows where email matches.
POST /api/account/reset-hwid (reads the session cookie) - only on a key belonging to that email; rate-limit to once per 24h per key, since this is the "move to a new PC" escape hatch and must not become a way around the one-PC-per-key rule.
Rate-limit request-login and reset-hwid per IP and per email (reuse a small in-memory or Redis limiter; note in comments that in-memory only works for a single Node instance).
Deployment note to call out explicitly in your output
server\app.py (Python) and this Node backend must read/write the SAME licenses.db file, so they need to run on the same host/volume (e.g. both as services on one small VPS, or both pointed at a shared mounted volume). They will NOT share state correctly if deployed as two separate serverless functions on different platforms with ephemeral/separate filesystems - say this plainly rather than silently producing a config that would break.
Deliverables
React app source.
Node/Express backend source, including the licenses.db migration and better-sqlite3 setup.
A WEBSITE_SETUP.md: env vars needed (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_3D/7D/30D/365D, email API key, JWT_SECRET, LICENSE_DB_PATH pointing at the same file server\app.py uses), how to create the 4 Stripe Prices, and how to run both backends side by side locally for testing.
Confirm /api/activate and /api/check in the existing server\app.py are untouched by this work.