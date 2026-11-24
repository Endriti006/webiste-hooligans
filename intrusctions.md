Refactor our Express backend payment integration (website/backend/src/payments.js and any related checkout/webhook routes in server.js or routes/) from legacy Paysera Classic (WebToPay v1.6) to the Paysera Checkout Modern REST API using OAuth2.

Use these exact environment variables already configured on Railway:
- PAYSERA_CLIENT_ID
- PAYSERA_CLIENT_SECRET
- BACKEND_URL (no trailing slash)
- FRONTEND_URL (no trailing slash)

Remove any references to PAYSERA_PROJECT_ID, PAYSERA_SIGN_PASSWORD, PAYSERA_TEST_MODE, or legacy bank.paysera.com/pay/ WebToPay form signing.

Implement the following 4 parts cleanly:

1. OAuth2 Access Token Helper (with in-memory caching):
- POST https://api.paysera.com/auth/realms/Paysera/protocol/openid-connect/token
- Header: Content-Type: application/x-www-form-urlencoded
- Body: grant_type=client_credentials&client_id=<PAYSERA_CLIENT_ID>&client_secret=<PAYSERA_CLIENT_SECRET>
- Cache access_token in memory and refresh it automatically 60 seconds before expires_in elapses.

2. Create Checkout Session (two-step API call):
- Step A — Create Order:
  POST https://api.paysera.com/merchant-order/integration/v1/orders
  Headers: Authorization: Bearer <access_token>, Content-Type: application/json
  Body:
  {
    "redirect_urls": {
      "success_url": "${FRONTEND_URL}/payment/success?order_id=${merchantOrderId}",
      "failure_url": "${FRONTEND_URL}/payment/cancel?order_id=${merchantOrderId}",
      "callback_url": "${BACKEND_URL}/api/webhooks/paysera"
    },
    "purchase": {
      "reference": merchantOrderId,
      "amount": amountInCentsInteger,
      "currency": "EUR"
    }
  }
  (Ensure purchase.amount is an integer in minor currency units, e.g., 1900 for €19.00.)
  Extract order_id from the JSON response.

- Step B — Create Payment Link:
  POST https://api.paysera.com/checkout-payment-link/integration/v1/payment-links
  Headers: Authorization: Bearer <access_token>, Content-Type: application/json
  Body:
  {
    "order_id": payseraOrderId,
    "name": productOrPlanName,
    "lifetime": 3600,
    "experience": { "language": "en" },
    "purchase": { "amount": amountInCentsInteger }
  }
  Extract payment_URL from the response and return it to the frontend in the exact JSON field our frontend checkout button already expects. Save the pending order (merchantOrderId, payseraOrderId, email, plan, amount) to our database before returning.

3. Webhook Handler (POST /api/webhooks/paysera):
- Capture the raw request body Buffer (mount express.raw({ type: 'application/json' }) on /api/webhooks/paysera BEFORE express.json(), or store req.rawBody via express.json's verify hook).
- Read the header x-paysera-signature.
- Compute expectedSignature = crypto.createHmac('sha256', process.env.PAYSERA_CLIENT_SECRET).update(rawBody).digest('hex').
- Compare signatures using crypto.timingSafeEqual (checking Buffer lengths match first). If missing or invalid, return HTTP 401 with 'Invalid signature'.
- Parse the JSON payload. Look up the order by data.order?.merchant_order_id (fallback to data.order?.paysera_order_id).
- Only fulfill the order when data.order?.status === 'paid' and the order has not already been fulfilled (make fulfillment idempotent so duplicate callbacks or retries with the same X-Paysera-Callback-Id never issue a second license key).
- Trigger our existing license key generation and NordicUI Studio delivery email logic, then respond with HTTP 200 and plain text 'OK'.

4. Verification & Cleanup:
- Keep existing route paths and frontend response shapes unchanged so the Netlify frontend works without edits.
- Log clear, non-secret error details if Paysera returns a 4xx/5xx error (status code + response body) so debugging in Railway logs is easy.
- Check if any other files reference PAYSERA_PROJECT_ID or PAYSERA_SIGN_PASSWORD and update them.