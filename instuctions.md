# Prompt for the AI in Visual Studio - make this repo deployable as ONE Railway service

Repo layout (confirmed): repo root has only a `website/` folder. Inside it:
  website/package.json          (npm workspaces: backend, frontend)
  website/backend/package.json, website/backend/src/*.js (Express API)
  website/frontend/package.json, website/frontend/src/*.jsx (Vite/React, builds to website/frontend/dist)
  website/app.py, website/admin.py, website/requirements.txt  (the Python license-activation server
    the game plugin talks to - this is the FastAPI app with /api/activate and /api/check)

Problem: Railway's build system (Railpack) looks at the repo root and finds nothing it
recognizes (no package.json, Dockerfile, or start script at the top level), so the build fails
with "Railpack could not determine how to build the app." Separately, Railway volumes cannot be
attached to more than one service, so the Python process and the Node process MUST run inside
the SAME Railway service so they can share one SQLite file (website/licenses.db, created
automatically by both app.py's init_db() and the Node backend's migration).

GOAL: make this one Railway service, with ONE Dockerfile at the repo root, that:
1. Builds the React frontend (npm --workspace frontend run build, producing
   website/frontend/dist).
2. Installs the Node backend's dependencies and the Python requirements (requirements.txt).
3. Runs BOTH processes in one container:
   - the Python FastAPI app (app.py, uvicorn) bound to an INTERNAL-only port (e.g. 8443) -
     it does not need to be reachable from outside the container, because:
   - the Express backend (backend/src/server.js) is the only PUBLIC process, bound to
     process.env.PORT (Railway sets this). Add a reverse-proxy route in server.js (use the
     `http-proxy-middleware` package, or Node's built-in http module if you prefer no new
     dependency) that forwards any request to `/api/activate` and `/api/check` to
     `http://127.0.0.1:8443` and returns the Python service's response unchanged - this is what
     the game plugin's LicenseCheck.cs calls, so those two paths and their request/response
     bodies must pass through byte-for-byte.
   - Express also serves the built frontend: static files from website/frontend/dist for every
     route that isn't an API route (SPA fallback: unmatched routes serve dist/index.html).
   - Use a tiny process supervisor in the container's entrypoint (a shell script is fine: start
     uvicorn in the background with `&`, then `exec node backend/src/server.js` so Node is PID 1
     and Railway's restarts/healthchecks work against it).
4. Reads a LICENSE_DB_PATH env var in BOTH the Python app (already does, confirm) and the Node
   backend's database.js (confirm it does too, add it if not) so both point at the same file
   inside a Railway Volume mount (e.g. LICENSE_DB_PATH=/data/licenses.db, volume mounted at
   /data) - do not hardcode the path.
5. Reads PRIVATE_KEY_XML, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, the Stripe price-id-to-days
   mapping, the email API key, and JWT_SECRET from env vars exactly as already implemented -
   do not change those names/behaviors, only wire the Dockerfile/entrypoint around them.

Also add/update:
- A root-level `.dockerignore` (node_modules, frontend/dist already-built artifacts that will be
  rebuilt, __pycache__, .env, licenses.db).
- A short `DEPLOY_RAILWAY.md` at the repo root: exactly which env vars to set in the Railway
  dashboard, how to attach the Volume and at what mount path, and that this is deployed as ONE
  Railway service (not two) using this Dockerfile.

Verify at the end: `docker build` succeeds locally if Docker is available in this environment;
otherwise at minimum confirm there are no syntax errors in the Dockerfile/entrypoint script, and
that server.js's new proxy route and static-file serving don't conflict with its existing routes
(list the existing route paths you found and confirm no collision with /api/activate, /api/check,
or the SPA fallback).