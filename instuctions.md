Please apply the following updates to `website/backend/src/server.js`, `website/frontend/src/App.jsx`, and the `website/download/` directory:

1. Copy Installer & Create `.zip` Bundle in `website/download/`:
- Ensure `website/download/` is a directory.
- Copy `C:\Users\endri\Desktop\New folder (6)\Ats-test\dist\HooligansBot-Setup.exe` into `website/download/HooligansBot-Setup.exe`.
- Create a compressed zip archive of it at `website/download/HooligansBot-Setup.zip` so browsers like Chrome and Edge don't block the download.

2. Proper Download Headers & `.zip` Route (`website/backend/src/server.js`):
- Ensure `/download/HooligansBot-Setup.exe` serves with `Content-Type: application/octet-stream`, `Content-Disposition: attachment; filename="HooligansBot-Setup.exe"`, and `X-Content-Type-Options: nosniff`.
- Also support serving `/download/HooligansBot-Setup.zip` with `Content-Type: application/zip` and `Content-Disposition: attachment; filename="HooligansBot-Setup.zip"`.

3. Download Options & SmartScreen Bypass Callout (`website/frontend/src/App.jsx`):
- On the `/success` page and in the "How It Works" install section, make the primary download button download `/download/HooligansBot-Setup.zip` (or offer both `.zip (Recommended - No Browser Block)` and direct `.exe`).
- Right below the download button, add a clean callout box:
  * **Windows SmartScreen / Browser Note:** Because HooligansBot is an independent Unity mod, your browser or Windows Defender may show an *"Unrecognized app"* prompt.
  * **1.** If downloading the `.zip`, extract `HooligansBot-Setup.exe` and open it (or if downloading `.exe` directly, click **Keep** -> **Keep anyway** in your browser).
  * **2.** When Windows SmartScreen appears, click **More info** -> **Run anyway** to launch setup.

4. Build & Verify:
- Run `npm test --workspace backend` and `npm run build --workspace frontend` with 0 errors.