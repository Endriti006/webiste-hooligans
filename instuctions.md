The license key IS showing up on the `/success` page after payment, which proves the transaction and license generation work, but the license email is NEVER arriving in the buyer's inbox (`endriti006@gmail.com`).

Please fix the SMTP email sender in `website/backend/src/` (`server.js`, `payments.js`, `email.js` / mailer logic):

1. Fix `nodemailer` Gmail Configuration:
- When `SMTP_USER` and `SMTP_PASS` are set, strip all whitespace from `SMTP_PASS` (`process.env.SMTP_PASS.replace(/\s+/g, "")`) in case the 16-char Google App Password was pasted with spaces.
- Configure the `nodemailer` transport with `service: "gmail"` (or explicit `host: "smtp.gmail.com"`, `port: Number(process.env.SMTP_PORT || 465)`, `secure: Number(process.env.SMTP_PORT || 465) === 465`, `family: 4` to force IPv4 so Railway doesn't hang on IPv6).
- Always force the `from` address when using SMTP to `"HooligansBot <" + process.env.SMTP_USER.trim() + ">"` regardless of what `EMAIL_FROM` is set to (because Gmail rejects sending if `EMAIL_FROM` is still set to `@resend.dev` or an unverified address!).

2. Guarantee Email Delivery on Both Webhook AND `/api/checkout-status`:
- If the `/success` page (`GET /api/checkout-status`) resolves a completed Paddle transaction and creates/finds the license key before the webhook arrives (or if the webhook failed to send the email), ensure the license email is triggered right then if `email_sent` is not yet marked true for that transaction/license!
- Log the exact `to:` email address before sending (`console.log("[Mailer] Sending license email to:", recipientEmail)`) and log the full error object if `transporter.sendMail` fails (`console.error("[Mailer] SMTP Error:", err)`).

3. Add a Test Endpoint `/api/debug-email` (Protected or Temporary):
- Add a simple `GET /api/health` or `POST /api/test-email` log check on server startup (`transporter.verify()`) that prints `[Mailer] SMTP connection verified ready` or the exact error message in the Railway logs on startup.

4. Run `npm test --workspace backend` and `npm run build --workspace frontend` and confirm 0 errors.