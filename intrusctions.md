# Codebase Migration & White-Label Cleanup: SkinPreview Studio

We cloned this repository from an older project to build the web portal for our standalone 3D desktop application, **SkinPreview Studio**. Many files still contain leftover brand names, copy, and strings from the old project. 

Please perform an exhaustive, repository-wide migration so that 100% of the frontend and backend reflect **SkinPreview Studio**.

## Step 1: Exhaustive Terminal Search (Find Every Leftover String)
Before and after making edits, use your terminal / workspace search tool to scan the entire `website/` directory (excluding `node_modules`, `dist`, and `.git`) case-insensitively for any of these legacy terms:
- `hooligan` / `hooligans` / `hooligansbot` / `hooligansgamebot`
- `bot` (excluding standard CSS/HTML words like `bottom`, `button`, `border`, `roboto`)
- `macro` / `automation` / `auto-click` / `script` / `cheat` / `bypass`

## Step 2: Files & Locations You Must Check and Update
Do not just edit the main landing page. You must inspect and clean every single one of these locations:
1. **HTML & Metadata (`website/frontend/index.html`, `package.json`, manifest files)**:
   - Update `<title>` to `SkinPreview Studio — 3D Asset & Texture Preview Utility`.
   - Update all `<meta name="description">`, OpenGraph (`og:title`, `og:description`, `og:site_name`), and package names.
2. **All Frontend Components, Pages, Modals & Assets (`website/frontend/src/**`)**:
   - **Hero & Navigation**: Rebrand logo text, headers, and badges to **SkinPreview Studio**.
   - **Features & How It Works**: Describe real-time 3D character skin/texture inspection, custom workspace HUD overlays, frame-time telemetry, and cloud preset syncing.
   - **Pricing Cards**: Keep the 4 existing billing durations (1 Month, 6 Months, 9 Months, 1 Year) and prices, and name them `SkinPreview Studio Pro — [Duration]`.
   - **FAQ & Testimonials**: Rewrite every question and answer so they strictly discuss 3D asset rendering, texture previews, workspace overlays, and single-device license activation.
   - **Legal Modals / Pages (Terms of Service, Privacy Policy, Refund Policy)**: Replace every product reference with `SkinPreview Studio` and change all support email strings to `support@skinpreviewstudio.com`.
3. **All Backend Files, Email Templates & Payment Metadata (`website/backend/**`)**:
   - Check `server.js`, `payments.js`, `db.js`, email senders (`nodemailer` / HTML email templates), and `.env.example`.
   - Update all checkout session product names, descriptions, and email subject/body templates to `SkinPreview Studio Pro License`.
   - Change any default fallback sender/support emails from `hooligansgamebot@gmail.com` to `support@skinpreviewstudio.com`.
   - **Architecture Preservation**: SkinPreview Studio uses the exact same desktop client licensing model, so keep all database schemas, license key generation logic, API route paths, and hardware ID (`HWID`) binding functionality completely intact.

## Step 3: Mandatory Zero-Match Verification
1. Run a final case-insensitive search across all source files in `website/frontend/src`, `website/frontend/index.html`, and `website/backend` for `hooligan` and standalone `bot`.
2. Fix any remaining occurrences in comments, UI labels, email strings, or JSON files until the search returns **0 matches**.
3. Run `npm run build` in the frontend workspace to confirm a clean production build with zero errors.
