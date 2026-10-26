I tested buying in an Incognito window with a completely different email address, and the license key email STILL went to `endrit.kryeziu006@gmail.com`!

There are two bugs causing this in `website/backend/src/`:
1. Somewhere in the backend (`server.js`, `payments.js`, or `email.js`), there is either a fallback/override redirecting emails to `endrit.kryeziu006@gmail.com`, OR Resend is failing on non-owner emails and falling back to `endrit.kryeziu006@gmail.com`.
2. In Paddle Billing v2, the `transaction.completed` webhook payload and `/transactions/{id}` response only contain `customer_id` (`ctm_...`) and do NOT always contain the customer's email string directly unless fetched from Paddle's `/customers/{customer_id}` endpoint (or `?include=customer`).

Please fix both issues now:

1. Fetch the Real Buyer Email from Paddle (`payments.js` / `server.js`):
- Whenever resolving a Paddle transaction (in the webhook handler AND in `/api/checkout-status` / transaction lookup):
  * Check `transaction.customer?.email || transaction.billing_details?.email || transaction.custom_data?.email`.
  * If `transaction.customer_id` is present and we don't have the customer's email from Paddle yet, call Paddle's API `GET /customers/${transaction.customer_id}` (or request `GET /transactions/${transactionId}?include=customer`) using `PADDLE_API_KEY` to get the exact email address the user typed into the Paddle checkout form!
  * Always prioritize the email typed into Paddle checkout over any default/fallback email.

2. Remove Any Fallback to `endrit.kryeziu006@gmail.com`:
- Search the entire codebase for `endrit.kryeziu006@gmail.com` (and any `RESEND` fallback that re-sends failed emails to the owner's address) and remove it.
- Ensure that when `SMTP_USER` and `SMTP_PASS` are set in Railway, `nodemailer` (`smtp.gmail.com`) is the primary email sender so emails can be delivered to ANY customer email address worldwide (`gmail.com`, `hotmail.com`, `yahoo.com`, etc.) without Resend's domain restriction.

3. Build & Verify:
- Run `npm test --workspace backend` and `npm run build --workspace frontend` and confirm 0 errors.