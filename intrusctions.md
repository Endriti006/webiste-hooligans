# White-Label Storefront Refactor & Paysera Checkout Integration

We are refactoring this web application into a configurable, white-label digital storefront for **NordicUI Studio** (a digital store selling UI component kits, Figma/React dashboard templates, and developer design systems) and migrating our payment gateway to **Paysera Checkout**.

Please complete the following changes across `website/frontend` and `website/backend`:

## 1. Config-Driven Branding & Content (`storeConfig.js`)
- Create a centralized configuration file `website/frontend/src/config/storeConfig.js` (and a matching `website/backend/src/productConfig.js`) that controls all visible brand text, product names, feature cards, FAQs, pricing labels, metadata, and email copy.
- Support switching content profiles cleanly via an environment variable (`VITE_STORE_PROFILE` / `STORE_PROFILE`) so the storefront copy and product labels can be updated from one place without modifying payment or licensing logic.
- Set the default profile (`ui_studio`) to **NordicUI Studio**:
  - **HTML `<title>` & Meta Tags**: `NordicUI Studio — Production React & Figma UI Kits`
  - **Hero Section**: Pitch production-ready React, Tailwind, and Figma dashboard templates and design systems for web developers.
  - **Feature Cards**: Focus on responsive React/TypeScript components, dark/light theme tokens, Figma auto-layout files, and instant license key access to the private component registry.
  - **Pricing Cards**: Keep our exact 4 existing tiers, durations, and prices, labeled as:
    - `NordicUI Pro Access — 1 Month`
    - `NordicUI Pro Access — 6 Months`
    - `NordicUI Pro Access — 9 Months`
    - `NordicUI Pro Access — 1 Year`
  - **Global Scrub**: Remove all remaining references to legacy projects (`hooligan`, `bot`, `skin`, `skinpreview`, `game`, `macro`, `script`, `blender`, `3d`) across all frontend files, HTML metadata, comments, and backend email templates.

## 2. Paysera Compliance Footer & Legal Pages
Paysera requires specific merchant and policy details visible before activating card payments. Add/update:
- **Footer Merchant Info Block**: Display clean placeholders (loaded from `storeConfig.js`) for Company/Individual Business Name, Registration Number (ARBK), Registered Address, Support Email (`support@nordicui-studio.com`), and Support Phone, plus Visa/Mastercard/Paysera payment badges.
- **Dedicated Legal Routes or Modals**:
  - **Terms of Service**: Covers digital software/template license access, usage terms, and account rules.
  - **Privacy Policy**: Explains collection of email and activation metadata strictly for digital license delivery and Paysera payment processing.
  - **Refund & Delivery Policy**: Clearly states instant digital delivery via email upon payment confirmation and a clear 14-day refund request procedure via support email.

## 3. Paysera Checkout Backend Integration (`website/backend/src/payments.js`)
Replace the previous payment provider logic with **Paysera Checkout (WebToPay v1.6)** while keeping our existing database schema, order creation, and HWID license key generation intact:
- **Env Variables**: `PAYSERA_PROJECT_ID`, `PAYSERA_SIGN_PASSWORD`, `PAYSERA_TEST_MODE` (`1` or `0`), `FRONTEND_URL`, and `BACKEND_URL`.
- **Checkout Endpoint (`POST /api/checkout/create-session`)**:
  - Save a pending order in the database first with our internal `orderid`.
  - Build the Paysera query payload: `projectid`, `orderid`, `amount` (integer in cents, e.g., `5900` for €59.00), `currency: "EUR"`, `p_email`, `accepturl`, `cancelurl`, `callbackurl`, `version: "1.6"`, and `test`.
  - Base64-encode the URL-encoded query string (replacing `/` with `_` and `+` with `-`) into `data`.
  - Generate `sign = md5(data + PAYSERA_SIGN_PASSWORD)`.
  - Return the redirect URL: `https://bank.paysera.com/pay/?data=${data}&sign=${sign}`.
- **Callback Endpoint (`GET` and `POST /api/webhooks/paysera`)**:
  - Read `data` and `ss1` from query/body.
  - Verify `md5(data + PAYSERA_SIGN_PASSWORD) === ss1`.
  - Decode `data`, confirm `status === "1"` and that the amount/currency match our pending order idempotently.
  - Trigger our existing license key generator and send the license key email using the brand name from `productConfig.js`.
  - Respond strictly with HTTP `200` and plain text body `OK` (required by Paysera).

## 4. Frontend Checkout Flow & Verification
- Wire the 4 pricing buttons to call `POST /api/checkout/create-session` and redirect the browser to the returned Paysera checkout URL.
- Add clean `/payment/success` and `/payment/cancel` routes/views.
- Search the codebase to verify zero leftover legacy strings remain and run `npm run build` to confirm a clean build.