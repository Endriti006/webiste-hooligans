Update my landing page HTML and backend webhook logic to switch from Paddle/Whop to AgentaOS:

1. Landing Page (`index.html` or root HTML template):
- Replace the text "One-time payment. Paddle displays the total in your local currency." with "Secure checkout. Total is displayed in your local currency."
- Insert the following AgentaOS verification badge HTML directly inside the static `<body>` (right below the pricing footer, not injected via client-side JS so crawlers can read it in the raw HTML response):
[PASTE THE CODE FROM "Copy badge" OR "Copy for your AI" HERE]

2. Checkout Links:
- Update the "Get started" pricing buttons so they open the AgentaOS checkout URLs (or accept an `AGENTAOS_CHECKOUT_URL` config) and append `?email=${encodeURIComponent(userEmail)}` if an email input is used.

3. Backend Webhook (`server.js` / `index.js`):
- Add a POST route `/api/webhooks/agentaos` that reads the raw request body, verifies the HMAC-SHA256 signature from headers (`x-agentaos-signature` or `svix-signature` / `webhook-signature`) using `process.env.AGENTAOS_WEBHOOK_SECRET`, and when a payment succeeds (`payment.succeeded` or `checkout.completed`), extracts the customer email and plan duration (1 Month = €59, 6 Months = €295, 9 Months = €413, 1 Year = €531), generates the license key using our existing key generator function, saves it, and sends the license email.