# College Demo Deployment Guide

This guide walks through a low-cost demo deployment of Orvix/IntelliStock on
Render. It assumes the source code is in a GitHub repository connected to
Render and that the deployment will use synthetic demo data only.

The application has three runtime services plus a database:

| Resource | Repository directory | Render resource | Needed for |
|---|---|---|---|
| PostgreSQL | N/A | PostgreSQL | Users, products, sales, invoices, and forecasts |
| Express API | `server/` | Node web service | Authentication, business logic, and database access |
| React client | `client/` | Static site | The browser application |
| FastAPI ML service | `ml-service/` | Python web/private service | Forecast and analytics routes |

You can skip the ML service if you will not demonstrate forecasting. Keep the
API and database; the other product and sales workflows do not require the ML
service.

> **Demo-only warning:** Render services may be publicly reachable. Use only
> fake/sample information; do not enter real customer, payment, or business
> data. The application has demo accounts and some development-mode behavior.
> This guide explains how to minimize exposure, but it does not turn the
> project into a production-hardened service.
>
> The current public registration endpoint accepts the `staff` role. Anyone
> who can reach the API may be able to create a staff account. Keep the demo
> limited to the intended audience and do not treat role-based screens as
> protection for real business information.

## What you need before starting

- A GitHub account and this repository pushed to GitHub.
- A Render account.
- Access to configure environment variables and deploy services in Render.
- `psql` installed locally if you will initialize the hosted database from
  your computer. Alternatively, use an SQL console if your database dashboard
  provides one.
- A terminal capable of generating random secrets. On macOS/Linux, use
  `openssl`; on Windows, PowerShell can generate secrets as described below.

### Prepare the GitHub repository

Render deploys committed code, not uncommitted changes on your computer.

1. In VS Code, review Source Control and decide which current changes belong in
   the demo. This repository may contain edits or untracked files from ongoing
   work.
2. Do not commit `.env` files, API keys, passwords, database dumps, personal
   data, or session cookies.
3. Check that the deployment guide, application source, package lockfiles, and
   needed SQL files are committed.
4. Push the intended branch to GitHub.

If GitHub already contains the exact version you want to show, continue with
that branch. Otherwise, make and push a commit first. Deploying a branch with
incomplete or unintended files is a common cause of build failures.

Do not run `SETUP.sh` as a hosted deployment step. It is an older local setup
helper and writes local development defaults; Render environment variables
must be configured in the Render dashboard.

## Part 1: Create the PostgreSQL database

1. In Render, choose **New → PostgreSQL**.
2. Give the database a recognizable name, such as `orvix-demo-db`.
3. Select a region close to the other services. Keep the API, ML service, and
   database in the same region where possible.
4. Choose the plan suitable for a temporary demo.
5. Create the database and wait until its status is available.
6. Open its **Connections** area and note the internal host, port, database
   name, username, and password. Use the **internal/private** host for
   Render-hosted services. Do not put these values in GitHub or in frontend
   settings.

### Initialize the database schema

The API expects the base tables before it starts. Run both SQL files, in this
order, exactly once against the new, empty database:

1. `server/db/schema.sql`
2. `server/db/add-shop-and-customers.sql`

From your computer, use the external database URL shown by Render (if
available). Download or clone the same repository version you are deploying,
then run these commands from its root:

```bash
export DATABASE_URL='paste-the-Render-external-PostgreSQL-URL-here'
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/db/schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/db/add-shop-and-customers.sql
unset DATABASE_URL
```

Do not commit the URL. Avoid sharing terminal output that contains it. If
using PowerShell instead:

```powershell
$env:DATABASE_URL = 'paste-the-Render-external-PostgreSQL-URL-here'
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f server/db/schema.sql
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f server/db/add-shop-and-customers.sql
Remove-Item Env:DATABASE_URL
```

If your Render plan does not allow external connections, use the database's
SQL console if available, or temporarily run `psql` from an authorized
environment that can access the database. Do not expose PostgreSQL publicly
just to make the application work.

**Important:** The API creates additional tables and runs migrations during
startup. Its database user therefore needs permission to create tables and
alter the schema. Wait for the API startup logs in Part 3 and confirm these
initializers complete before loading demo data. Do not continue if a
migration/SQL error is present.

The base schema includes ordinary `CREATE INDEX` statements, so do not simply
rerun both files after a partial failure. Check the SQL output and database
state first. For a brand-new demo database with a failed/partial base schema,
the simplest recovery is usually to recreate that empty database and run both
files again, before adding any demo data.

## Part 2: Deploy the ML service (optional)

Skip this part if you do not need forecasts. If skipped, the frontend and API
can still support the other demo workflows, but ML-backed forecast views will
not return results.

### Create the service

1. In Render, choose **New → Web Service** and connect the GitHub repository.
2. Select the branch you pushed.
3. Set **Root Directory** to `ml-service`.
4. Select Python as the runtime.
5. Select Python 3.11 if Render asks for a Python version. This is a safe
   version choice for the project's scientific Python dependencies.
6. Set:
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn main:app --host 0.0.0.0 --port $PORT`
7. Prefer a private/internal service if the Render plan and service settings
   support private networking. The browser does not need to call ML directly.
8. Create the service.

### Configure ML environment variables

In the service's **Environment** settings, add:

| Variable | Value |
|---|---|
| `DB_HOST` | Internal PostgreSQL hostname from Render |
| `DB_PORT` | PostgreSQL port shown by Render, usually `5432` |
| `DB_NAME` | PostgreSQL database name shown by Render |
| `DB_USER` | PostgreSQL username shown by Render |
| `DB_PASSWORD` | PostgreSQL password shown by Render |
| `ML_API_KEY` | A new, long random secret; the API must use exactly this value |
| `FORECAST_FULL_RETRAIN_CHANGED_FRACTION` | `0.35` |

Generate a secret locally, then paste it into both Render services' secret
environment-variable fields. For macOS/Linux:

```bash
openssl rand -hex 32
```

For PowerShell:

```powershell
[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

Do not put the ML key in a `VITE_` variable or in any client-side setting.
Generate this key once and paste the same value into the API's
`ML_API_KEY` setting in Part 3. The ML root health route does not validate the
key; the API-to-ML forecast requests do.

### Deploy and check ML

Click **Save, Build, and Deploy** (the exact button wording may vary). Wait for
the build and deployment to finish. Open the service URL in a browser; `/`
should return a small JSON health response. If private networking is enabled,
the URL intended for service-to-service traffic may differ from the public
health-check URL. Copy the internal URL for the API configuration.

If the build fails while installing scientific dependencies, check that the
service is using Python 3.11 and that its build command is exactly
`pip install -r requirements.txt`.

## Part 3: Deploy the Express API

### Create the API service

1. In Render, choose **New → Web Service** and connect the same GitHub
   repository and branch.
2. Set **Root Directory** to `server`.
3. Select Node as the runtime and Node 22 if Render asks for a version.
4. Set:
   - **Build Command:** `npm ci`
   - **Start Command:** `npm start`
5. Create the service. Render supplies the `PORT` variable; normally do not
   enter a fixed port yourself.

### Add API environment variables

Open the API service's **Environment** settings and add:

| Variable | Value |
|---|---|
| `DB_HOST` | Internal PostgreSQL hostname |
| `DB_PORT` | PostgreSQL port |
| `DB_NAME` | PostgreSQL database name |
| `DB_USER` | PostgreSQL username |
| `DB_PASSWORD` | PostgreSQL password |
| `JWT_SECRET` | A new long random secret, different from the ML key |
| `ML_API_KEY` | The exact same key configured on the ML service |
| `ML_SERVICE_URL` | ML service's internal URL, if deploying ML |
| `CORS_ORIGIN` | Add the frontend origin after Part 5 |
| `NODE_ENV` | Initially use `development` only for the demo-account setup below |
| `FRONTEND_URL` | Production frontend origin used by notification links |
| `EMAIL_PROVIDER` | `gmail` for Gmail SMTP; set `resend` only when intentionally selected |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional Gmail SMTP; `SMTP_PASS` is a Google App Password |
| `NOTIFICATIONS_INLINE_WORKER_ENABLED` | Defaults to `true`; set `false` only with a dedicated worker |
| `NOTIFICATIONS_WORKER_INTERVAL_MS` | Optional polling interval; defaults to `30000` |
| `NOTIFICATIONS_DEMO_MODE` | Set `true` to simulate sends without contacting providers |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Optional Resend provider; never required for notifications |
| `TELEGRAM_ENABLED` | Keep `false` unless the owner explicitly enables Telegram notifications |
| `TELEGRAM_BOT_TOKEN` | Optional server-only BotFather token; never expose it to the browser |

Generate `JWT_SECRET` with `openssl rand -hex 32` on macOS/Linux or the
PowerShell command in Part 2. Store it only in Render's API environment
settings. If the ML service is skipped, leave `ML_SERVICE_URL` unset; ML routes
will be unavailable.

To find the internal address, open the ML web service in the Render dashboard
and select **Connect**. Copy its **Internal URL** (Render may label this
section **Private Network**). Use that value for `ML_SERVICE_URL`; it looks
like `http://<internal-hostname>:<port>`. The API and ML service should be in
the same Render region for private networking. Do not use `localhost` or the
API service's URL, and do not append an ML endpoint path.

Values such as `74.220.48.0/24` and `74.220.56.0/24` are CIDR network ranges,
not the ML service's URL or hostname. Do not use them for `ML_SERVICE_URL`.

If Render does not show an Internal URL for your service/plan, use the ML
service's public URL instead, for example
`https://major-project-test.onrender.com` from your deployment log. The ML
endpoints that access data require `X-API-Key`, so keep the matching
`ML_API_KEY` only in the API and ML service environment settings; never put it
in the frontend.

Optional integrations:

- Leave AI provider variables unset unless you are presenting the AI
  assistant. If enabled, set `AI_PROVIDER`, `AI_API_KEY`, and optionally
  `AI_MODEL` on the **API only**.
- Leave `APIFY_API_TOKEN`, `APIFY_ACTOR_ID`, and `APIFY_ACTOR_INPUT` unset
  unless you are presenting competitive pricing.
- Leave Razorpay variables unset unless you have deliberately configured a
  test-mode payment flow. The project does not treat an unconfigured payment
  as successful.
- Redis is optional and is not required for a basic demo.

### Configure free-first notifications

The API applies the notification schema migration during startup. This
application is single-shop: notification preferences and recipients use the
configured shop record; inventory itself is not multi-tenant.

For Gmail delivery, enable 2-Step Verification and create a Google App
Password. Set `EMAIL_PROVIDER=gmail`, `SMTP_HOST=smtp.gmail.com`,
`SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASS` (the App
Password), `SMTP_FROM`, and `FRONTEND_URL` in the API environment. Gmail
quotas/rate limits apply. A provider acceptance is recorded as **sent**; it
does not prove inbox delivery. Adding a recipient no longer sends an SMTP
verification message, so this avoids blocking recipient setup when Render
cannot reach Gmail SMTP. It does not repair delivery: if a test email still
times out, resolve outbound SMTP connectivity or deliberately configure an
alternative provider after reviewing its limits.

Resend is optional: set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and
`RESEND_FROM_EMAIL` only if you choose it and have verified its sender.
If Gmail is intentionally blocked on Render and you want HTTPS delivery,
you may additionally set `EMAIL_FALLBACK_PROVIDER=resend` while keeping
`EMAIL_PROVIDER=gmail`. This fallback is disabled unless explicitly configured
and is used only after Gmail SMTP ports 465 and 587 both fail. It is not
automatic; review the Resend free-tier and account limits before enabling it.
Telegram is optional and disabled by default. To enable it, create a bot with
`@BotFather`, set `TELEGRAM_BOT_TOKEN` in the API's secret environment, set
`TELEGRAM_ENABLED=true`, and have the receiving account send `/start` to the
bot. Enter that account's numeric chat ID in Notification Settings and
explicitly opt in. Standard Telegram bot messages have no per-message fee;
Telegram rate limits and normal network/data charges apply. Keep the token
server-side. After sending `/start`, use **Find my chats** in Notification
Settings to discover chat IDs without exposing the token to the browser. The
`npm run --prefix server telegram:chat-ids` command remains a local fallback.
Orvix no longer sends through WhatsApp Cloud API; the
manual WhatsApp action still opens a prefilled `wa.me` link for the owner to
send.

The startup migrations apply `006_notification_system.sql` and
`007_telegram_notifications.sql`, followed by `008_owner_added_email_recipients.sql`.
The forward migrations remove WhatsApp Cloud API settings, cancel pending
WhatsApp attempts while keeping historical delivery records, and activate
existing owner-added email recipients without sending verification emails.

The API runs the persistent notification worker inline by default, supporting
this single-service demo. If the platform offers a dedicated worker, run
`npm run notifications:worker` from the `server` root directory (or
`npm run notifications:worker --prefix server` from the repository root)
against the same database and set `NOTIFICATIONS_INLINE_WORKER_ENABLED=false`
on the API. Database claims are idempotent across worker instances. Check
`/health/notifications` for the worker heartbeat. Notification preferences are
admin-only; the owner can add and remove recipients without email verification,
configure digest
sections/timezone and alert delivery modes, run a test email, and queue a
daily report or Telegram test.

### First start: create the demo accounts

The application creates its documented demo users on startup when
`NODE_ENV` is not `production`. Production mode skips that process. For a
controlled college demo:

1. Keep the frontend uncreated or do not share its URL yet.
2. Set `NODE_ENV=development` in the API environment.
3. Save the environment setting and wait for a successful deploy.
4. Check the API logs for the startup messages confirming the demo users were
   created/updated, and confirm the API is listening.
5. Immediately set `NODE_ENV=production` in the API environment and redeploy.
6. Wait for the production deployment to finish before sharing the frontend.

The known demo credentials are listed in the **Demo accounts** section of
[README.md](./README.md). Development mode is only a temporary bootstrap
because it can return more detailed errors and startup refreshes those
well-known account passwords. Do not leave a public demo API in development
mode. Do not use these credentials for real data.

If the demo accounts already exist in your database, you can leave
`NODE_ENV=production`; the startup bootstrap is not needed again. The database
keeps those accounts after the API is switched to production.

### Verify API and database startup

When the API reports a successful deployment, open:

```text
https://<your-api-service>.onrender.com/
https://<your-api-service>.onrender.com/health/db
```

The first should show the API health message; the second should report a
database connection. Also inspect the Render service logs. Confirm that the
shop, invoice/sales, forecast, purchasing, customer-purchase, and inventory
initialization steps did not log errors.

The database health route proves the API can connect to PostgreSQL; it does
not prove every migration succeeded. Read the logs as well. If an initializer
failed, fix the SQL/permissions problem before continuing.

## Part 4: Seed synthetic demo data

Do this after the database schema and API startup migrations are successful.
The seeder creates synthetic shop, product, customer, inventory, sales,
invoice, and notification data. It is not a production data import.

Render's web Shell is not available on the free compute plan. You do not need
to upgrade just to seed data: run the existing seeder from your own computer
and connect it to Render PostgreSQL through the database's external connection
details.

1. In the Render dashboard, open the PostgreSQL resource and find its
   **External Database URL/connection details**. Use the external host and
   port—not the internal host used by Render services. If Render does not
   provide external database access for your database plan, skip to the
   fallback below.
2. From the repository root on your computer, install the server dependencies:

```bash
npm ci --prefix server
```

By default this creates approximately 300 products, 250 customers, 5,000
sales, and 500 invoices. The seeder performs many database operations
sequentially and does not print intermediate progress, so a remote free
database can take several minutes. Start with the smaller demo dataset below:
20 products, 20 customers, 100 sales, and 20 invoices over 90 days. To use the
defaults, omit the `SEED_*` variables from the seeder command.

Run the seeder once. It first removes records with the `DEMO-` prefix before
recreating that dataset, so rerunning it replaces its prior demo sample data.
It does not clear unrelated records. For a clean college demo, do not mix
real or manually entered business records into the same database.

Before running it, provide the external database values to a local Bash
session. The seeder reads the individual `DB_*` variables; it does not read
`DATABASE_URL`. Starting a Bash session also makes the following prompts work
as written on macOS, whose default shell is usually zsh:

```bash
bash
```

After Bash opens, run the following commands in that Bash session:

Run each `read` command individually: type/paste the command, press Enter,
wait for its prompt, enter just that one value, and press Enter again. Do not
paste the whole block at once, because interactive prompts can consume the
remaining pasted lines as input.

```bash
read -r -p "External DB host: " DB_HOST
read -r -p "External DB port: " DB_PORT
read -r -p "Database name: " DB_NAME
read -r -p "Database user: " DB_USER
read -r -s -p "Database password: " DB_PASSWORD
printf '\n'
export DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD
PGSSLMODE=require SEED_PRODUCTS=20 SEED_CUSTOMERS=20 SEED_SALES=100 SEED_INVOICES=20 SEED_DAYS=90 npm run seed:demo --prefix server
unset DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD
exit
```

Enter the values shown in Render's PostgreSQL external connection details.
For the host, copy the complete hostname between `@` and `/` in the external
connection URL, including its DNS suffix (for example,
`dpg-example.oregon-postgres.render.com`), not just the `dpg-...` prefix. The
password prompt does not display what you type. These exported variables
override any local `server/.env` values for this command only. Do not put
hosted database credentials in a committed file or paste them into chat. The
`PGSSLMODE=require` prefix enables TLS for the external PostgreSQL connection.

By default, the seed command replaces existing generated `DEMO-` records. To
append another batch instead, set `SEED_APPEND=true` on the seed command. The
counts then mean additional records for that run:

```bash
PGSSLMODE=require SEED_APPEND=true SEED_PRODUCTS=60 SEED_CUSTOMERS=60 SEED_SALES=800 SEED_INVOICES=50 SEED_DAYS=90 npm run seed:demo --prefix server
```

If Render does not offer external database access on your plan, no Render web
Shell upgrade is required for the rest of the demo, but this script cannot
reach the database from your computer. Use the app's UI to enter a small
amount of demo data, if an admin account is available, or choose a database
plan that permits an external connection. Do not expose the database to the
public internet as a workaround.

## Part 5: Deploy the React frontend

### Create the static site

1. In Render, choose **New → Static Site** and connect the same GitHub
   repository and branch.
2. Set **Root Directory** to `client`.
3. Set:
   - **Build Command:** `npm ci && npm run build`
   - **Publish Directory:** `dist`
4. Add this environment variable before the build:

```text
VITE_API_URL=https://<your-api-service>.onrender.com/api
```

Replace the example host with the actual public API URL from Render. This is a
build-time variable: changing it requires a new frontend build/deploy.

5. Create the static site and wait for the build to complete.
6. In the static site's **Redirects/Rewrites** settings, add a rewrite:
   - **Source:** `/*`
   - **Destination:** `/index.html`
   - **Action:** Rewrite (not a redirect)

This fallback is required for React Router routes such as `/products` and
`/inventory-intelligence` to work when opened directly or refreshed.

### Set API CORS to the frontend origin

After Render gives the static site its public URL, update the API environment:

```text
CORS_ORIGIN=https://<your-static-site>.onrender.com
```

Use the exact origin only: include `https://`, do not add `/` or a path after
the hostname, and do not enter multiple origins unless you intentionally use
more than one frontend domain. Save and redeploy the API.

If you later add a custom domain to the frontend, update `CORS_ORIGIN` to that
custom origin and redeploy the API.

### Frontend secrets warning

Only public configuration such as `VITE_API_URL` belongs in the client build.
Never use `VITE_` for a database password, JWT secret, AI provider key, Razorpay
secret, or ML API key. Vite embeds client environment values into files
downloaded by every browser visitor.

## Part 6: Walk through the demo

1. Open the frontend's Render URL.
2. Refresh the landing/login page once to confirm static-site routing works.
3. Sign in with one of the accounts listed in [README.md](./README.md).
4. Check the dashboards and products. Seed data should make the analytics and
   sales screens more representative than an empty database.
5. Try one end-to-end sales workflow with synthetic data if appropriate.
6. If ML is deployed, check the Analytics/forecast page and the API logs for
   ML connection errors.
7. If a browser request fails, use browser developer tools' Network tab to
   inspect the request URL and response, and check the API's Render logs.

The API and ML health checks are not authenticated and do not query the
database or run forecasts, so they are suitable for lightweight uptime
monitoring. Use these URLs:

```text
API: https://<your-api-service>.onrender.com/health
Frontend: https://<your-static-site>.onrender.com/health.json
ML: https://<your-ml-service>.onrender.com/health
```

The frontend health check is a static JSON file served by the static site. All
three health checks respond to GET and HEAD requests, as used by uptime
monitors. ML data endpoints require the internal
`X-API-Key`; do not test them by exposing that key in a browser address or
client-side code.

## Troubleshooting

### Frontend opens, but API requests fail

- Confirm `VITE_API_URL` is the public API origin plus `/api`.
- Confirm the API service is running and `/health/db` responds.
- Confirm `CORS_ORIGIN` exactly matches the frontend origin.
- Save and redeploy the frontend after changing `VITE_API_URL`; save and
  redeploy the API after changing `CORS_ORIGIN`.
- In browser developer tools, make sure requests are sent to the deployed API,
  not `localhost`.

### API logs report an `X-Forwarded-For` trust-proxy error

- Ensure the latest API code is deployed. The server trusts one Render proxy
  hop so Express rate limiting can determine the client IP safely; no
  `trust proxy` environment variable is needed.

### API starts, but database health fails

- Recheck the database host, port, name, username, and password in Render.
- Use the internal database host when the API is on Render.
- Confirm the database is available and that its service region/network
  configuration allows the API to connect.
- Read API logs for authentication or connection errors. Do not paste database
  credentials into screenshots, public issues, or chat messages.

### ML service exits during startup with missing database variables

An error such as `Missing required environment variables: DB_USER,
DB_PASSWORD, DB_NAME` means the ML process imported its database module without
those settings. The dependency build may have succeeded; the application exits
later while starting, and Render's subsequent "No open ports detected" message
is a consequence of that crash, not necessarily a port-command problem.

The API and ML services have separate Render environment settings. Adding
database variables to the API does not automatically add them to the ML
service. Open the **ML service → Environment** settings and configure all of
these using the same hosted database credentials as the API:

```text
DB_HOST=<Render PostgreSQL internal hostname>
DB_PORT=<Render PostgreSQL port>
DB_NAME=<Render PostgreSQL database name>
DB_USER=<Render PostgreSQL username>
DB_PASSWORD=<Render PostgreSQL password>
ML_API_KEY=<same secret configured in the API>
```

Save the settings and redeploy/restart the ML service. Then read its latest
logs from the top: it should finish importing the app and start listening on
Render's `$PORT`. Open its `/` health URL to confirm it is running. Do not
copy the database values into source files or commit them to GitHub.

### ML service exits with `ModuleNotFoundError: No module named 'psycopg'`

This is a Python PostgreSQL driver mismatch, not a missing Render port. The
deployed code builds a `postgresql://` SQLAlchemy URL, which selects the
`psycopg` (version 3) driver with newer SQLAlchemy versions. The project's
requirements install `psycopg2-binary`, not `psycopg`.

The database URL in `ml-service/database.py` should explicitly select the
installed driver:

```python
DATABASE_URL = f"postgresql+psycopg2://{DB_AUTH}@{DB_HOST}:{DB_PORT}/{DB_NAME}"
```

The current workspace version uses this explicit dialect. Make sure that
change is committed and pushed to the branch connected to Render, then deploy
that commit to the ML service. The Render build log should show the new commit
SHA; if it still checks out an older commit, it is still running the old
database URL code. There is no need to change
`FORECAST_FULL_RETRAIN_CHANGED_FRACTION` to fix this import error.

### API starts, but routes fail with missing-table errors

- Confirm both initial SQL files were applied in the correct order.
- Confirm the database user has schema/table creation and alteration
  privileges.
- Review all API startup logs for migration errors.
- Redeploy the API after fixing the database issue. Do not repeatedly seed
  until the schema initializers have completed successfully.

### Demo login fails

- Confirm the first API deploy used `NODE_ENV=development` long enough to
  create the known accounts.
- Check the API logs for demo-user creation/update messages and database
  errors.
- Confirm you are using credentials from the README and the correct login
  page.
- If changing `NODE_ENV` back to development temporarily, do not share the
  public demo URL during that period; it resets known demo passwords on
  startup.

### Forecasts do not load

- Confirm the ML service has deployed and its root health route responds.
- Confirm API and ML services use the same PostgreSQL database values.
- Confirm their `ML_API_KEY` values match exactly.
- Confirm API `ML_SERVICE_URL` is the ML service's internal URL, including
  scheme and port as provided by Render.
- Review both services' logs. Restart/redeploy after environment changes.
- Remember that some forecast results require sufficient sales history; the
  seeded sample data is useful for this demo.

### Product images and prices

Product images use public HTTP/HTTPS URLs. Add or edit a product URL in the
product form; CSV imports may include an `image_url` column. Product images
are not uploaded to the API's local filesystem, and invalid or unreachable
URLs display the client fallback. Keep the remote image host available to
browser clients and permitted by the API's Content Security Policy. Legacy
database image values are not migrated automatically.

Generated demo products use product-specific INR prices. To inspect pricing
updates for existing listed demo SKUs from an API shell connected to the
intended database, preview first:

```bash
npm run prices:demo
```

Only after reviewing the preview, explicitly apply the demo-only changes:

```bash
npm run prices:demo -- --apply
```

The updater is read-only by default and targets only the listed `DEMO-` SKU
range plus Slippers SKU `111222`. It updates current product prices, not
historical invoices or sales.

### Build command or root directory errors

Check that each Render resource has the correct root:

| Resource | Root directory | Build command |
|---|---|---|
| API | `server` | `npm ci` |
| ML | `ml-service` | `pip install -r requirements.txt` |
| Frontend | `client` | `npm ci && npm run build` |

Each root has its own dependency manifest/lockfile or Python requirements
file. Do not run the root project `npm install` command as the service build.

## Demo-day checklist

- [ ] Latest intended code is committed and pushed.
- [ ] PostgreSQL is available and the two initial SQL files ran successfully.
- [ ] API is in `NODE_ENV=production` after demo-account bootstrap.
- [ ] API `/health/db` returns a successful response.
- [ ] API startup logs show no schema/migration errors.
- [ ] Synthetic demo data is loaded.
- [ ] Frontend `VITE_API_URL` points to the deployed API.
- [ ] API `CORS_ORIGIN` exactly matches the deployed frontend origin.
- [ ] Static-site route rewrite is enabled.
- [ ] Login and the workflows you plan to present have been tested.
- [ ] ML is either verified end-to-end or intentionally omitted.
- [ ] No real customer, financial, or credential data is in the demo database.
- [ ] The public demo link and account credentials are shared only with the
  intended audience.

## After the presentation

If the deployment is no longer needed, delete or suspend the Render services
and database from the Render dashboard. If keeping the demo online, rotate
known demo passwords, review who can access the URL, and keep only synthetic
data in the database. Never reuse demo secrets for another project.
