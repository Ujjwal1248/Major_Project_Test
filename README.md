# Orvix

Orvix is an AI-powered retail operations platform for inventory, point of
sale, sales analytics, demand forecasting, and competitive price research.
The repository contains three cooperating services:

| Service | Directory | Purpose | Local URL |
|---|---|---|---|
| Web client | `client/` | React dashboards, POS, reports, and workflows | `http://localhost:5174` |
| REST API | `server/` | Authentication, business rules, PostgreSQL access, and ML proxying | `http://localhost:5001` |
| ML service | `ml-service/` | Forecasting and sales analytics in FastAPI | `http://127.0.0.1:8000` |

PostgreSQL is the shared source of truth. The backend is the only service
that should be exposed to the browser; it protects ML credentials and applies
authorization and validation.

## Features

- Role-based authentication for `admin`, `staff`, and `customer`
- Product, SKU/barcode, stock, reorder-level, and expiry management
- External HTTP/HTTPS product-image URLs with lazy loading and a shared
  fallback; product images are never uploaded to local server storage
- INR-formatted product, POS, inventory, and dashboard prices, with product-
  specific prices for generated demo catalog items
- Batch-level inventory aging and FEFO stock allocation across POS sales,
  reservations, stock adjustments, customer returns, and supplier receipts
- Inventory Intelligence dashboard with product/category aging reports,
  configurable expiry alerts, forecast-informed overstock and wastage risks,
  recommendations, and CSV export
- POS cart, customer lookup, invoice creation, payment methods, and stock-safe
  transactions
- Customer carts with named purchase requests, staff/admin approval, reserved
  stock, and Razorpay-verified payment completion
- Customer AI shopping chat that searches live product details, recommends
  within a budget, and updates the existing cart after server-side validation
- Revenue, profit, inventory, sales-history, report, and dashboard analytics
- ML-powered global and product-level demand forecasts
- On-demand, background product forecast regeneration with incremental model
  reuse, freshness status, and reorder recommendations
- Trend, moving-average, seasonality, anomaly, growth, and forecast comparison
  analysis
- Occasion calendar with category-specific historical demand adjustments
- Apify-backed competitive pricing search with platform checkboxes, relevance
  matching, deduplication, and four-result-per-platform limits
- Manual price updates for authorized users with cost protection and price
  history
- Supplier contacts, supplied products, lead times, purchase costs, and
  supplier purchase history
- Draft-to-approval purchase-order workflow, partial receipts, receiving
  history, inventory updates, printable order details, and reports
- AI-assisted replenishment recommendations using saved forecasts or recent
  sales, safety stock, supplier lead times, and open orders; human review and
  approval is required before ordering
- Optional UCI Online Retail historical transaction import for real-world
  demand-model testing; source attribution and data limitations are documented
  in `TESTING_GUIDE.md`
- Role-aware AI Business Assistant for grounded sales, inventory, product,
  profit, period-comparison, and replenishment questions
- PostgreSQL-backed Notification Center with deduplicated stock/expiry/
  purchasing alerts, admin-controlled recipients, daily stock digests, delivery
  history, CSV export, quiet hours, reminders, retries, and demo mode
- Responsive Orvix UI with light/dark theme, route-level code splitting,
  skeleton loading states, Framer Motion transitions, and API-driven
  notification read state
- Swagger API documentation at `/api-docs`

### Notifications

The current application data model is single-shop; notification preferences,
recipients, and events are associated with the configured shop record and do
not add multi-tenant isolation to inventory tables. Only admins can manage
notification recipients and delivery settings. Admins/staff can use the
Notification Center at `/notifications`; admins configure it at
`/notification-settings`.

Email is off until configured and enabled. Gmail SMTP with an App Password is
the free-first option. Resend is optional. Only admin-added email addresses
receive reports/alerts. Adding a recipient activates it immediately without
SMTP verification; an admin must confirm the address and recipient permission.
The default low-stock and overstock
delivery mode is one daily digest; critical stock and supplier exceptions
default to instant delivery. Use **Send Test Email** and **Send Daily Report
Now** to queue manually requested messages. The API accepts a provider
submission as `sent`; it cannot confirm inbox delivery without provider
delivery webhooks.

Optional Telegram bot notifications use the free standard Bot API and remain
disabled until a server-side bot token and an owner-confirmed chat opt-in are
configured. Telegram rate limits and normal internet/data charges apply.
Orvix does not use WhatsApp Cloud API; the Notification Center's
**Share manually** action still opens WhatsApp with a prefilled message for
the owner to review and send. Set `NOTIFICATIONS_DEMO_MODE=true` to simulate
notification sends without contacting any provider.

## Architecture

1. The React client sends authenticated requests to `/api`.
2. Express validates JWTs, roles, request data, and business rules.
3. PostgreSQL stores users, products, sales, invoices, notifications, price
   history, occasions, and audit records.
4. The backend calls the ML service with `X-API-Key`; the browser never needs
   the ML key.
5. Analytics reads bounded aggregate data from PostgreSQL and enqueues
   forecasting in a database-backed worker, so forecasts do not require the
   browser to fetch paginated sale records.
5. The backend calls the configured Apify actor for competitive price searches.
   Only verified records returned by the actor are displayed.

## Requirements

- Node.js 18 or newer
- npm 9 or newer
- Python 3.10 or newer
- PostgreSQL 13 or newer
- Optional: an Apify account and actor authorized to collect public marketplace
  data

## Installation

```bash
npm install
npm install --prefix client
npm install --prefix server

cd ml-service
python -m venv venv
source venv/bin/activate              # macOS/Linux
# .\venv\Scripts\Activate.ps1         # Windows PowerShell
pip install -r requirements.txt
```

## Deployment

For a step-by-step college demo deployment on Render, including PostgreSQL
initialization, API/ML/frontend configuration, demo account bootstrap, sample
data, and troubleshooting, see [DEMO_DEPLOYMENT.md](./DEMO_DEPLOYMENT.md).

## Environment configuration

Copy each example file and adjust values for your machine:

```bash
cp server/.env.example server/.env
cp ml-service/.env.example ml-service/.env
cp client/.env.example client/.env.local
```

### Backend: `server/.env`

```env
PORT=5001
NODE_ENV=development
DB_HOST=127.0.0.1
DB_PORT=5433
DB_NAME=intellistock_db
DB_USER=your_postgres_user
DB_PASSWORD=
JWT_SECRET=use-a-long-random-secret
ML_API_KEY=use-the-same-value-in-ml-service
APIFY_API_TOKEN=
APIFY_ACTOR_ID=
APIFY_ACTOR_INPUT={}
RAZORPAY_KEY_ID=rzp_test_your_key_id
RAZORPAY_KEY_SECRET=your_razorpay_test_key_secret
RAZORPAY_WEBHOOK_SECRET=your_razorpay_webhook_secret
AI_PROVIDER=openrouter
AI_API_KEY=your_server_side_provider_key
AI_MODEL=google/gemma-4-31b-it:free
FRONTEND_URL=https://your-production-frontend.example
EMAIL_PROVIDER=gmail
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-gmail-address
SMTP_PASS=your-gmail-app-password
# Optional Resend alternative (set EMAIL_PROVIDER=resend to select it).
RESEND_API_KEY=
RESEND_FROM_EMAIL=
# Optional Telegram Bot API; disabled unless explicitly enabled.
TELEGRAM_ENABLED=false
TELEGRAM_BOT_TOKEN=
NOTIFICATIONS_DEMO_MODE=false
NOTIFICATIONS_INLINE_WORKER_ENABLED=true
NOTIFICATIONS_WORKER_INTERVAL_MS=30000
```

An empty `DB_PASSWORD` is valid for a local PostgreSQL trust configuration.
Use a real password in environments that require password authentication.
Never commit `.env` files or API tokens.
Use Razorpay Test Mode credentials for development; the secret stays on the
backend. A customer submits a named cart at `/client`; staff/admin review it
at `/purchase-requests`. Approval reserves stock, and the customer can then
pay with Razorpay. The backend verifies the checkout signature and confirms
the captured amount with Razorpay before creating the invoice or sales rows.
Requests without configured Razorpay keys remain unpaid and are never treated
as successful payments. Configure the Razorpay webhook URL as
`/api/purchase-requests/webhook` using the webhook secret and enable
`payment.captured` and `payment.failed` events.

For Gmail, enable Google 2-Step Verification and create an App Password; put
that value in the API-only `SMTP_PASS`. Do not use the normal Gmail password.
Provider quotas and send limits still apply. For Resend, configure the optional
server-only key and a verified sender. Set `FRONTEND_URL` to the production
frontend origin so email links point to the deployed app.

The API starts its PostgreSQL-backed notification worker by default. To run a
dedicated worker instead, deploy `npm run notifications:worker --prefix server`
from the repository root (or `npm run notifications:worker` when `server/` is
the process working directory) with access to the same database, and set
`NOTIFICATIONS_INLINE_WORKER_ENABLED=false` on the API. Check
`/health/notifications` for worker heartbeat status. The worker persists digest
runs and delivery attempts, uses row locking to claim
jobs, and retries transient failures with bounded exponential backoff.
Startup applies migrations `006_notification_system.sql` and
`007_telegram_notifications.sql` after the shop, purchasing, and
inventory-batch schemas exist. Migration 007 removes automated WhatsApp
settings and cancels pending WhatsApp Cloud API attempts while preserving
historical delivery records.

To enable Telegram, create a bot with Telegram's `@BotFather`, put its token
in the API service's secret environment as `TELEGRAM_BOT_TOKEN`, and set
`TELEGRAM_ENABLED=true`. From the receiving Telegram account, open the bot
and send `/start`; then enter that account's numeric chat ID in Notification
Settings and explicitly opt in. Run
`npm run --prefix server telegram:chat-ids` in a terminal with the token in
the server environment to list pending chat IDs; the helper prints IDs only,
not messages or the token. Keep the token server-side and never paste it into
the browser. Standard bot messaging has no per-message fee, but Telegram
rate limits and network/data charges apply. Orvix no longer sends through the
WhatsApp Cloud API; its manual `wa.me` share does not require API credentials
and is never an automated send.

The Business Assistant is available to admin and staff users at
`/business-assistant`. Set `AI_PROVIDER` to `openrouter`, `groq`, or `gemini`
and provide that provider's key in `AI_API_KEY`; the key remains on the backend.
`AI_MODEL` selects the provider's model (the example uses an OpenRouter
tool-capable free model). The assistant uses allowlisted, parameterized backend queries and
the existing replenishment service. Profit and slow-moving-product data follow
admin-only reporting permissions; profit is labeled as an estimate based on
current product costs. Requests are read-only and rate-limited.

### ML service: `ml-service/.env`

Use the same database values and the exact same `ML_API_KEY` as the backend.
Set `FORECAST_FULL_RETRAIN_CHANGED_FRACTION` to control how large a share of
changed product datasets triggers a full recalculation (default `0.35`).
See [ML_SERVICE.md](./ML_SERVICE.md) for endpoint behavior and model details.

### Client: `client/.env.local`

```env
VITE_API_URL=http://localhost:5001/api
```

## Database initialization

Create the database, then apply the schema and project SQL patches:

```bash
psql -h 127.0.0.1 -p 5433 -U your_postgres_user -d intellistock_db \
  -f server/db/schema.sql
psql -h 127.0.0.1 -p 5433 -U your_postgres_user -d intellistock_db \
  -f server/db/add-shop-and-customers.sql
```

The API also initializes compatible runtime tables for suppliers and purchase
orders (`server/db/migrations/003_supplier_purchase_orders.sql`), product
descriptions (`server/db/migrations/004_product_description.sql`), price
history, occasion impact windows, forecast model state, forecast jobs, and
forecast results, customer purchase requests, and their item snapshots, and
seeds/updates the demo users on startup when the required tables exist. It
then applies `server/db/migrations/005_inventory_intelligence.sql` after the
customer-purchase and supplier-purchasing tables are initialized. The
migration creates batch/movement/return tables, adds purchase-receipt expiry
dates, and idempotently backfills positive legacy product stock into opening
batches. Keep `products.stock_quantity` and batch quantities in sync by using
the existing stock, POS, purchase receipt, and return workflows.

## Running Orvix

Open three terminals:

```bash
# Terminal 1
npm run dev:server

# Terminal 2
npm run dev:client

# Terminal 3
cd ml-service
source venv/bin/activate
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

Useful URLs:

- Application: `http://localhost:5174`
- Backend health: `http://localhost:5001/`
- Database health: `http://localhost:5001/health/db`
- Swagger UI: `http://localhost:5001/api-docs`
- ML health: `http://127.0.0.1:8000/`

## Root commands

```bash
npm run dev          # client development server
npm run dev:client   # client development server
npm run dev:server   # backend with nodemon
npm run start        # backend without watch mode
npm run seed:demo    # repeatable DEMO- dataset
npm run seed:live-test
npm run seed:uci-retail --prefix server -- /path/to/OnlineRetail.csv
npm --prefix server run prices:demo              # preview listed demo prices
npm --prefix server run prices:demo -- --apply   # explicitly update them
```

Product images are entered as public HTTP/HTTPS URLs in the product form or
`image_url` CSV column. Invalid or unavailable links show a placeholder;
existing database image values are not rewritten automatically. For older
`DEMO-` catalog rows, `prices:demo` previews product-specific INR selling and
cost prices by default. Review the preview before passing `--apply`; the
script only targets the listed demo SKU range and Slippers SKU `111222`.

## Competitive pricing

Competitive Pricing is available to authenticated `admin` and `staff` users
at `/competitive-pricing`. A product can also open a product-specific
comparison page from Products.

### Search flow

1. Select a product.
2. Select one or more platforms: Amazon, Flipkart, Blinkit, Zepto, or Swiggy
   Instamart.
3. Click **Connect / Search Prices**.
4. The backend sends the selected product's brand and name to the configured
   Apify actor and forwards only the selected actor platform values.
5. Results are normalized, relevance-checked, deduplicated by URL, sorted by
   relevance and price, and capped at four results per platform.

The matcher uses product-name terms and brand evidence. Broad categories are
not appended to the search query because terms such as `Grocery` and `Sports`
create unrelated marketplace results. Exact/same-brand evidence receives a
higher score; related-brand results require multiple meaningful product terms.
If a source returns no valid matching records, the UI shows no results rather
than fabricated prices.

### Result validation and limitations

Each displayed result must have:

- A supported platform
- A finite non-negative price
- An HTTP/HTTPS product URL
- A product title/name that passes relevance matching

The actor must return fields that can be mapped to platform, product name,
price, URL, and availability. Actor schemas vary, so `APIFY_ACTOR_INPUT`
must be compatible with the selected actor. CAPTCHA, authentication walls,
anti-bot bypassing, and fake fallback prices are not used.

### Manual price changes

Selecting a competitor price only prepares a value. The price changes only
after an authorized user confirms the update. The API:

- Allows only admin/staff roles
- Rejects invalid or negative values
- Rejects a selling price below the product's purchase cost
- Updates PostgreSQL transactionally
- Records previous price, new price, user ID, and timestamp in
  `product_price_history`

The search never changes a product automatically.

## Main API groups

- `/api/auth` — registration, login, current user, and password workflows
- `/api/products` — CRUD, search, filters, SKU/barcode, stock, discounts, CSV
- `/api/sales` — sales creation and history
- `/api/invoices` — invoice creation, retrieval, and stock-safe checkout
- `/api/dashboard` — KPIs and dashboard analytics
- `/api/analytics` and `/api/reports` — analytics and report data
- `/api/ml` — authenticated backend proxy to the ML service
- `/api/purchasing` — suppliers, purchase orders, receipts, and replenishment
- `/api/inventory-intelligence` — batch aging/forecast overview, actual batch
  wastage records, and invoice-linked inventory returns
- `/api/business-assistant` — authenticated, role-filtered natural-language analytics
- `/api/customer-shopping` — customer-only product chat and validated cart snapshots
- `/api/occasions` — admin occasion and category mapping management
- `/api/competitive-pricing` — Apify searches and authorized price updates
- `/api/notifications` — role-filtered notifications and read state
- `/api/audit-logs` — admin audit history
- `/api/shop` — shop profile and customer management

Use Swagger for exact request and response schemas.

## Demo accounts

| Role | Email | Password |
|---|---|---|
| Admin | `admin@example.com` | `password123` |
| Staff | `staff@example.com` | `password123` |
| Customer | `client@example.com` | `password123` |

Change demo credentials before using the application outside local testing.

## Testing

See [TESTING_GUIDE.md](./TESTING_GUIDE.md) for seed data, role-based
workflows, ML checks, competitive pricing checks, and reset behavior.
See [client/README.md](./client/README.md) for frontend-specific development
and build commands.

Inventory Intelligence unit tests:

```bash
node --test server/tests/inventory-intelligence.test.js server/tests/inventory-intelligence-routes.test.js server/tests/inventory-batch-workflows.test.js server/tests/uci-online-retail.test.js
```

The return API records inventory disposition only; it does not process a
payment refund. Overstock and wastage projections are advisory and do not
automatically change prices or create supplier orders.
