The success page throws a `429 Too Many Requests` error ("Too many status checks. Please try again shortly.") because the frontend status-polling loop hits `/api/checkout-status` too frequently or doesn't back off properly.

Please fix the polling logic in `website/frontend/src/App.jsx` (and rate-limiting settings in `website/backend/src/server.js` if needed):
1. Frontend Polling Fix (`App.jsx`):
- Implement exponential backoff or a safer interval for status checks (e.g., check every 3 seconds for the first 15 seconds, then every 5 seconds).
- Add a maximum retry cap (e.g., stop automatic polling after 2 minutes and show a polite manual "Refresh Status" button instead of spamming requests indefinitely).
- If a `429` error is received, pause polling for at least 10 seconds before retrying.

2. Backend Rate Limiter Adjustment (`server.js`):
- Ensure the rate limiter protecting `/api/checkout-status` allows legitimate polling (e.g., at least 30–60 requests per minute per IP/session) so it doesn't block a customer waiting for a webhook confirmation.

3. Build & Verify:
- Run `npm run build --workspace frontend` and verify 0 errors.