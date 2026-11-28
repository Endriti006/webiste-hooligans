Update my NordicUI Studio web frontend to replace all Paysera references with Whop, refresh the feature copy, and add clear free-month bonus badges and support perks to the pricing tiers, keeping the existing POST /api/checkout/create-session flow intact.

Requirements:
1. Replace Paysera with Whop:
   - Search the codebase for any "Paysera" text, logos, badges, or comments (checkout modals, pricing cards, footer, FAQ, Terms/Privacy/Refund pages) and update them to reflect card/wallet checkout powered by Whop (Visa, Mastercard, Apple Pay, Google Pay).
   - Keep redirecting the browser to `response.redirectUrl` returned by /api/checkout/create-session. Remove any Paysera-specific form posting or client-side signature logic if present.
   - On `/payment/success`, read `orderId` (and optionally `payment_id` / `status`) from URL query parameters, remove any Paysera query parameter parsing, and display a clear confirmation telling the buyer their license key is being delivered by email.
   - Keep any NOWPayments crypto option untouched if present.

2. Update the feature card copy where `title: 'Responsive React & TypeScript'` appears:
   - Replace:
     title: 'Responsive React & TypeScript'
     description: 'Accessible, production-ready components and responsive layouts ready to adapt to your product.'
   - With:
     title: 'Full Access & Dedicated Support'
     description: 'Unlock every production-ready React, TypeScript, and Figma kit with direct setup help and ongoing updates.'

3. Update the 4 pricing tiers (exact EUR prices, plan keys, badges, and feature bullets):
   - 1 Month — €59 (plan: "1m"):
     - Subtitle/Highlight: "Full access for 1 month"
     - Bullets: "Full access to all features & UI kits", "Direct support & setup help", "Instant license key delivery"
   - 6 Months — €295 (plan: "6m"):
     - Badge: "Pay for 5 months + 1 month free" (Save €59)
     - Bullets: "Full access to all features & UI kits", "Priority support & setup help", "1 month free included"
   - 9 Months — €413 (plan: "9m"):
     - Badge: "Pay for 7 months + 2 months free" (Save €118)
     - Bullets: "Full access to all features & UI kits", "Priority support & setup help", "2 months free included"
   - 1 Year — €531 (plan: "1y"):
     - Badge: "Pay for 9 months + 3 months free" (Save €177) — mark as Best Value
     - Bullets: "Full access to all features & UI kits", "Priority support & setup help", "3 months free included"

4. Output direct code edits without explanations.