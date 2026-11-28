Refactor my Express backend (payments.js and server.js) to replace Paysera with Whop API v1, keeping the existing frontend API contract (/api/checkout/create-session returning { redirectUrl, orderId }) and automatic license key email delivery unchanged.

Environment variables already set in Railway:
- WHOP_API_KEY
- WHOP_WEBHOOK_SECRET (ws_... string)
- WHOP_ACCOUNT_ID (biz_... string)
- WHOP_PLAN_1M, WHOP_PLAN_6M, WHOP_PLAN_9M, WHOP_PLAN_1Y (plan_... strings)
- FRONTEND_URL

Requirements:
1. Checkout creation in payments.js:
   - Map incoming plan keys ("1m", "6m", "9m", "1y") to process.env.WHOP_PLAN_1M, WHOP_PLAN_6M, WHOP_PLAN_9M, and WHOP_PLAN_1Y. Return 400 if the plan key is invalid or the env var is missing.
   - Create the internal pending order record first with a unique orderId, buyer email, and plan.
   - Call POST https://api.whop.com/api/v1/checkout_configurations with headers:
     - `Authorization: Bearer ${process.env.WHOP_API_KEY}`
     - `Content-Type: application/json`
     - `Idempotency-Key: checkout-${orderId}`
     and JSON body:
     {
       "account_id": process.env.WHOP_ACCOUNT_ID,
       "variant_id": planId,
       "mode": "payment",
       "redirect_url": `${process.env.FRONTEND_URL}/payment/success?orderId=${orderId}`,
       "metadata": {
         "orderId": String(orderId),
         "plan": String(planKey),
         "email": String(buyerEmail)
       }
     }
   - Log and handle non-2xx Whop API responses cleanly.
   - Return `{ redirectUrl: data.purchase_url, orderId }` so the Netlify frontend needs zero changes.

2. Webhook handler in server.js:
   - Add `POST /api/webhooks/whop` mounted with `express.raw({ type: 'application/json' })` BEFORE `express.json()`.
   - Verify the Whop Standard Webhooks signature using Node's built-in `crypto` (do NOT strip `ws_` and do NOT base64-decode WHOP_WEBHOOK_SECRET):
     - Read headers `webhook-id`, `webhook-timestamp`, and `webhook-signature`.
     - Return 401 if any header is missing or if `webhook-timestamp` is more than 5 minutes old.
     - Compute HMAC-SHA256 over `${webhookId}.${webhookTimestamp}.${rawBody}` using `process.env.WHOP_WEBHOOK_SECRET` as the literal UTF-8 key, base64-encode the digest, and compare using `crypto.timingSafeEqual` against the `v1,<sig>` values in `webhook-signature` (split on spaces if multiple signatures exist). Return 401 if invalid.
   - Parse the verified JSON body and only process `event.type === "payment.succeeded"` (return 200 for other event types so Whop does not retry them).
   - Extract `orderId`, `plan`, and `email` from `event.data.metadata` (fallback to `event.data.user?.email` if metadata email is absent).
   - Enforce idempotency using `webhook-id` and `orderId` so retried deliveries never generate or email a duplicate license key.
   - Trigger the existing license generation and email delivery function, and respond with HTTP 200 within 5 seconds.

3. Cleanup:
   - Remove unused Paysera OAuth2 helpers, Paysera signature verification, and the `/api/webhooks/paysera` route.
   - Keep any existing NOWPayments routes and logic untouched if present.
   - Output direct code edits without explanations.