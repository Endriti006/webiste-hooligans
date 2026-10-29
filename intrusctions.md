To pass Paddle's Live Domain Review on the first try, please check `website/frontend/src/App.jsx` and ensure our homepage footer has clearly visible, working links/modals or routes (`/terms`, `/privacy`, `/refund-policy`) for:
1. Terms & Conditions (for HooligansBot & SkinPreview Unity plugin utility software)
2. Privacy Policy (explaining we only collect checkout email and hardware ID for license activation)
3. Refund Policy (compliant with Paddle's Merchant of Record 14-day consumer right-to-cancel terms)
4. Visible support email (`hooligansgamebot@gmail.com`) in the footer and FAQ.

Also verify whether the displayed prices on the 4 pricing cards match our Paddle catalog or dynamically load localized prices via `Paddle.PricePreview()`. Run `npm run build --workspace frontend` and `npm test --workspace backend` with 0 errors.