Railway blocks SMTP ports (465/587) and Brevo SMS verification does not deliver to our carrier. Instead, we deployed a Google Apps Script HTTPS Web App (`GMAIL_WEBHOOK_URL`) that sends emails via `GmailApp.sendEmail` over standard HTTPS (port 443).

Please update the email sender in `website/backend/src/` (`server.js` / `email.js` / `payments.js`):

1. Add `GMAIL_WEBHOOK_URL` as the #1 Priority Email Sender:
- If `process.env.GMAIL_WEBHOOK_URL` is set, send emails by making an HTTPS `POST` request (`fetch(process.env.GMAIL_WEBHOOK_URL.trim(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: recipientEmail, subject, html, text }), redirect: "follow" })`).
- Log `[Mailer] Gmail Webhook email sent to: ${recipientEmail}` on success, or log any error if it fails.

2. Prevent Duplicate Concurrent Sends:
- Ensure that polling `/api/checkout-status` does not trigger multiple concurrent email sends for the same transaction/license while a request is already in flight.

3. Build & Verify:
- Run `npm test --workspace backend` and `npm run build --workspace frontend` with 0 errors.