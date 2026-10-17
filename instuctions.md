Prompt for the AI in Visual Studio - connect Paddle and create the catalog

Context: the paddle-catalog-setup, paddle-checkout-web, paddle-sandbox-testing and paddle-webhooks skills are already installed in this repo. A Paddle sandbox API key has been created in the Paddle dashboard (sandbox-vendors.paddle.com > Developer tools > Authentication) with Products (Read/Write), Prices (Read/Write), Transactions (Read/Write), and Checkout domain (Read) permissions. Do the following end to end - don't just describe the steps, do them.

1. Connect the Paddle sandbox MCP server
If .vscode/mcp.json does not already define a "paddle-sandbox" server pointing at https://sandbox-mcp.paddle.com/mcp, create/update it. Also add a "paddle-docs" server pointing at https://paddlehq.mcp.kapa.ai (no auth needed).
For the API key: do NOT ask me to paste it into chat. Either read it from an environment variable I'll set locally (PADDLE_SANDBOX_API_KEY) and reference that in mcp.json via VS Code's input/env substitution, or prompt me with VS Code's own secure input box if your tooling supports that. Tell me exactly which one you used and what I need to do on my end to supply the key.
Confirm the connection works (e.g. list products via the MCP tool) before moving on, and show me the result.
2. Create the product catalog in Paddle sandbox

Using the paddle-catalog-setup skill and the paddle-sandbox MCP tools (try MCP tools first per that skill's own guidance; fall back to a Node SDK seed script only if the MCP tools don't support it), create ONE product ("HooligansBot Access" or similar) with FOUR one-time prices:

Tier	Price
1 Month	EUR 50
6 Months	EUR 250
9 Months	EUR 350
1 Year	EUR 450

These are one-time purchases, not recurring subscriptions - make sure each price is created as a non-recurring/one-time price, not a subscription price.

After creating them, print the resulting price IDs (pri_...) clearly labeled by tier.

3. Update the website backend to match these tiers

The backend currently maps Stripe/Paddle price IDs to a day count using 3/7/30/365 (from an earlier 3-day/7-day/30-day/365-day tier design). That no longer matches the actual product. Update:

The price-id-to-duration mapping in backend/src (wherever PADDLE_PRICE_* env vars are read) to use these 4 new price IDs, mapped to 30, 180, 270, and 365 days respectively (1/6/9/12 months, approximated in days for the license expiry calculation - confirm this approximation is acceptable or suggest a calendar-month-based alternative if one is easy to implement correctly).
Rename the env vars from PADDLE_PRICE_3D/7D/30D/365D to PADDLE_PRICE_1M/6M/9M/12M (or similar clear names) throughout the codebase - grep for the old names to make sure none are left behind.
Update website/admin.py's ALLOWED_DAYS set (currently {3, 7, 30, 365}) to {30, 180, 270, 365} to match, so admin.py create-key --days stays consistent with what's actually sold.
Update any frontend pricing-tier labels/copy that still say "3-Day"/"7-Day"/"Monthly"/"Yearly" to say "1 Month"/"6 Months"/"9 Months"/"1 Year" instead.
4. Report back

List: the 4 price IDs created, the exact env var names I now need to set in Railway (including these new PADDLE_PRICE_* ones), and confirm npm test --workspace backend and dotnet build-equivalent Python checks (or just python -m py_compile on admin.py/app.py) still pass after the changes.