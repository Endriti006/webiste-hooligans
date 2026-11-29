# NordicUI Studio storefront and license server

## What this is
A tiny FastAPI server with a SQLite database. It activates and re-checks license keys,
and signs its responses with the same RSA private key `installer\generate-keys.ps1`
generated (keys\private.xml on your dev machine). The desktop application verifies
those signatures with its embedded PUBLIC key - it never talks to the
database directly, only to this server.

## Deployment
The website, Express API, and Python license service share one SQLite file. For
Railway, deploy this repository as **one service** from its root Dockerfile and
attach one persistent volume; do not deploy the Python and Node processes as
separate services. See [`../DEPLOY_RAILWAY.md`](../DEPLOY_RAILWAY.md) for the
exact Railway configuration.

The Python service needs `pycryptodome` to read the .NET-format private key;
`pycryptodome==3.20.0` is already in `requirements.txt`.

## Running locally for testing
```
pip install -r requirements.txt
set PRIVATE_KEY_XML=<paste contents of keys\private.xml>      (Windows)
export PRIVATE_KEY_XML="$(cat keys/private.xml)"               (macOS/Linux)
uvicorn app:app --reload --port 8443
```
Then point LicenseCheck.cs's SERVER_URL at `http://localhost:8443` for local testing only -
real customers must use HTTPS.

## Selling a license
```
python admin.py create-key --days 30 --note "order #123, John on Discord"
```
prints a key like `AB12C-DE34F-GH56I-JK78L`. Send that to the customer. It locks itself to
their PC the first time the application activates with it.

License durations: `--days 30`, `--days 180`, `--days 270`, or `--days 365`.
These correspond to the one-month, six-month, nine-month, and one-year passes.

## Managing licenses
- `python admin.py list` - see every key, its status, hwid, expiry, and blocked activation details. A key marked `suspicious` remains active for its original PC; review it before deciding whether to revoke it.
- `python admin.py revoke KEY` - cut off access immediately (refund, chargeback, abuse).
- `python admin.py reset-hwid KEY` - let a paid-license customer move the key to a new PC. Trial devices cannot be reset.
- `python admin.py extend KEY --days 30` - add time to an existing key (renewal).

An activation attempt from another PC is refused and recorded. After more than five
refusals from at least three different hardware IDs, the license is marked `suspicious`
for admin review, but continues working on its original PC. Ten unknown-key attempts
from one IP within 15 minutes trigger a 15-minute lockout; the API keeps unknown-key
responses generic.

New accounts receive a three-day trial after email verification if their canonical
email has not claimed a trial and has no existing license. Gmail/Googlemail dots
and plus aliases are normalized for eligibility; verification still uses the
address supplied by the customer. Each trial and device can be paired only once.
The authenticated account download serves `downloads/setup.exe` only while the
account has an active, unexpired license. Trial clients must use the current
installer, which supports the precise trial expiry timestamp.

## Backups
`licenses.db` is a single SQLite file. Back it up regularly (it is the only record of who
owns which key) - e.g. a daily copy to cloud storage.

## Security notes
- `keys\private.xml` must NEVER be committed to the repo, emailed, or put in the plugin/
  installer. It only ever lives in this server's environment variable.
- The admin.py commands are not exposed over HTTP; run them only on a machine with access
  to the same licenses.db (SSH into the server, or run against a local copy for testing).
- This design does not use HTTPS certificates directly - Render/Railway/Fly terminate TLS
  for you. If you later self-host on a bare VPS, put nginx or Caddy in front for free
  Let's Encrypt HTTPS.
