On `/admin`, clicking "Test €1.00 Live Payment" returns `{"error":"Paddle could not create the €1.00 test transaction."}` from `POST /api/admin/test-checkout`.

Please inspect `website/backend/src/payments.js`, `website/backend/src/admin.js`, and `website/frontend/src/App.jsx` and fix the €1.00 test checkout flow:

1. Fix the Paddle `POST /transactions` Payload in `payments.js`:
- In Paddle Billing v2, creating a transaction with a non-catalog custom price & inline product requires exact schema fields (`tax_category: "standard"` on `price.product`, or a valid `product_id` fetched from `GET /prices/${PADDLE_PRICE_ID}`).
- Update the custom €1.00 transaction creation so it:
  a) First checks if `process.env.PADDLE_TEST_PRICE_ID` is set. If set, returns `{ priceId: process.env.PADDLE_TEST_PRICE_ID.trim(), customData: { plan: "test_1day", email, isAdminTest: "true" } }` so the frontend can open `Paddle.Checkout.open({ items: [{ priceId, quantity: 1 }], customer: email ? { email } : undefined, customData })` directly without needing `transaction.write` API permissions!
  b) Otherwise, if creating a transaction via `POST /transactions` using `PADDLE_API_KEY`:
     - First try fetching `GET /prices/${defaultPriceId}` to get `data.product_id`.
     - If `product_id` is found, pass:
       ```json
       {
         "items": [
           {
             "quantity": 1,
             "price": {
               "description": "HooligansBot 1-Day Admin Test",
               "name": "1-Day Test Access",
               "product_id": "<fetched_product_id>",
               "unit_price": { "amount": "100", "currency_code": "EUR" },
               "tax_mode": "account_setting"
             }
           }
         ],
         "custom_data": { "plan": "test_1day", "days": 1, "email": "<checkout_email>", "isAdminTest": "true" }
       }
       ```
     - If `product_id` cannot be fetched (or if that fails), pass a complete inline non-catalog item including `product: { name: "HooligansBot 1-Day Test", tax_category: "standard" }` inside `price`:
       ```json
       {
         "items": [
           {
             "quantity": 1,
             "price": {
               "description": "HooligansBot 1-Day Admin Test",
               "name": "1-Day Test Access",
               "unit_price": { "amount": "100", "currency_code": "EUR" },
               "tax_mode": "account_setting",
               "product": {
                 "name": "HooligansBot 1-Day Test",
                 "tax_category": "standard"
               }
             }
           }
         ],
         "custom_data": { "plan": "test_1day", "days": 1, "email": "<checkout_email>", "isAdminTest": "true" }
       }
       ```
     - Note: Do NOT pass an invalid `customer_id` or raw `customer_email` field at the root of `POST /transactions` (Paddle v2 `POST /transactions` does NOT accept `customer_email` at the top level—passing an unknown field like `customer_email` causes Paddle to return a `400 Bad Request`!). Instead, return the `checkoutEmail` to the frontend and let `Paddle.Checkout.open({ transactionId, customer: email ? { email } : undefined })` prefill the email!

2. Surface Exact Paddle API Error Details in Admin Response:
- Since `/api/admin/test-checkout` is already authenticated with `ADMIN_SECRET`, if Paddle returns a non-2xx response, include Paddle's `error.detail` / `error.code` / `error.errors` in the JSON error message (`Paddle error: ${paddleErrorDetail}`) and log it with `console.error` so we never get a blind generic error message in `/admin`.

3. Verify & Build:
- Run `npm test --workspace backend` and `npm run build --workspace frontend` and confirm all tests pass.