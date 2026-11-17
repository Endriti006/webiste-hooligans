# Project Refactoring & Rebranding Specification: SkinPreview Studio

We are pivoting and rebranding this web application to focus exclusively on our standalone 3D asset utility, **SkinPreview Studio**. Please refactor the frontend and backend codebase to replace all legacy product names and copy with the new brand identity.

## 1. Global String & Copy Replacement
Search the `website/` directory (including `index.html`, `package.json`, all `.jsx`/`.js`/`.ts` files, alt tags, and legal policy modals) and update all legacy product names ("HooligansBot", "Hooligans", "bot", "automation", "macro") to reflect the new **SkinPreview Studio** product line.

- **HTML Title & Meta Tags (`index.html`)**:
  - Title: `SkinPreview Studio — 3D Asset & Texture Preview Utility`
  - Description: `Real-time 3D skin, texture, and workspace layout customization utility for digital creators.`

## 2. Updated Landing Page Copy & Features
Update the Hero section, Feature cards, and FAQ to describe **SkinPreview Studio**:
- **Hero Headline**: `Real-Time 3D Skin & Asset Previewing`
- **Hero Subheadline**: `Inspect textures, test outfit combinations, and customize your workspace layout with zero rendering lag.`
- **Feature Cards**:
  1. **3D Asset & Skin Inspector**: Preview character models, skins, and textures in real time before applying them to your project.
  2. **Workspace HUD Customization**: Organize custom UI overlays, hotkeys, and layout presets tailored to your display.
  3. **Performance Telemetry**: Monitor frame times, rendering metrics, and resource usage with lightweight desktop overlays.
  4. **Cloud Preset Sync**: Save and load your favorite visual configurations across sessions with single-device license management.

## 3. Pricing Tiers & Checkout Labels
Keep the existing 4 pricing tiers, durations, and prices, and update their display titles and backend checkout metadata (`payments.js` / `server.js`) to:
- `SkinPreview Studio — 1 Month License`
- `SkinPreview Studio — 6 Months License`
- `SkinPreview Studio — 9 Months License`
- `SkinPreview Studio — 1 Year License`

Ensure the existing database schema, license key generation, and hardware ID (`HWID`) activation endpoints remain intact so license delivery continues to function properly.

## 4. Legal Policies & Support Contact
Update the Terms of Service, Privacy Policy, and Refund Policy text so all references point to **SkinPreview Studio** digital software licenses.

## 5. Verification
Run `npm run build` in the frontend workspace to verify there are no syntax or build errors.