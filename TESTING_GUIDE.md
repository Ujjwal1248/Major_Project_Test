# Orvix Feature Testing Guide

This guide explains how to load a large, repeatable dataset and exercise the
frontend, backend, and ML service locally.

## Start the services

The current local PostgreSQL setup uses a passwordless Homebrew PostgreSQL
instance on port `5433`. The server uses port `5001` because macOS Control
Center occupies port `5000`.

Open three terminals:

```bash
# Terminal 1: API server
npm run dev:server

# Terminal 2: React client
npm run dev:client

# Terminal 3: ML service
cd ml-service
source venv/bin/activate
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

Open `http://localhost:5174` (or the Vite port shown in the terminal).

## Load the large demo dataset

Run this after the API database has been initialized:

```bash
npm run seed:demo --prefix server
```

The default run creates:

- 300 named retail products across seven categories, with realistic Indian
  retail brands, INR price bands, margins, expiry dates, and stock levels
- 250 named customers across major Indian cities with loyalty and
  frequent-customer data
- 5,000 sales spread across the previous two years, all payment methods, and
  seasonal occasion periods
- 500 invoices with invoice items and customer purchase history
- Low-stock alerts, notifications, and a demo shop profile

The seed is safe to rerun: only rows marked with the `DEMO-` prefix are
replaced. It does not delete or alter unrelated records.

Demo product prices are generated from product-specific INR price bands and
the product's Classic/Essential/Plus/Premium tier. To preview corrected
selling and cost prices for the listed existing demo products, run:

```bash
npm --prefix server run prices:demo
```

The command is read-only unless explicitly passed `--apply`. Review its
preview, then run the following only when you intend to change the listed demo
catalog records:

```bash
npm --prefix server run prices:demo -- --apply
```

It targets `DEMO-` SKUs numbered 00001–00060 (excluding 00017) and the
`111222` Slippers SKU. It updates product selling/cost prices, not schema or
historical sale/invoice amounts. It does not change other products.

For a smaller or larger dataset:

```bash
SEED_PRODUCTS=1000 SEED_CUSTOMERS=1000 SEED_SALES=20000 \
SEED_INVOICES=2000 npm run seed:demo --prefix server
```

### Current-time live-test dataset

For dashboards and forecasting that need a larger, recent time series, use the
separate `LIVE-TEST-` namespace:

```bash
npm run seed:live-test --prefix server
```

This mode creates realistic synthetic test data dated within the previous two
years by default (relative to each run), including named retail products,
Indian customer profiles, category-specific prices, and seasonal sales
patterns. It replaces only its own `LIVE-TEST-` rows and
preserves all `DEMO-` and unrelated records. Configure large runs without
changing the script:

```bash
LIVE_TEST_PRODUCTS=5000 LIVE_TEST_CUSTOMERS=5000 \
LIVE_TEST_SALES=100000 LIVE_TEST_INVOICES=10000 LIVE_TEST_DAYS=730 \
npm run seed:live-test --prefix server
```

The live-test dataset is realistic synthetic data, not externally sourced
business, customer, or sales data. It is suitable for development, forecasting
and feature testing, but must not be represented as real business data. Both
seed modes are repeatable in the
operational sense: rerunning them replaces only the rows belonging to that
mode, rather than accumulating duplicates.

### Import public historical retail transactions

For demand-model tests using real transaction history, download the **Online
Retail** dataset from the [UCI Machine Learning Repository](https://archive.ics.uci.edu/dataset/352/online+retail).
The dataset is attributed to Daqing Chen and the UCI Machine Learning
Repository and is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Do not commit the downloaded dataset to this repository.

Export the workbook's `Online Retail` worksheet as UTF-8 CSV, retaining the
`InvoiceNo`, `StockCode`, `Description`, `Quantity`, `InvoiceDate`, and
`UnitPrice` column names, then import it in a development/test database:

```bash
npm run seed:uci-retail --prefix server -- /path/to/OnlineRetail.csv
```

The importer keeps positive, non-cancelled product quantities and transaction
dates, groups repeated product lines per invoice, and uses the `UCI-ONLINE-`
prefix so reruns replace only this feed. Customer identifiers and country
fields are ignored. The source is UK historical data from 2010–2011; it does
not include current inventory, expiry dates, purchase costs, or INR prices.
Accordingly, imported products have zero stock and zero price, and sales
amounts are set to zero rather than mislabeling GBP as INR. Use this feed for
historical quantity/forecast tests only, not revenue, margin, POS, or inventory
valuation checks. It is a static public dataset, not a live retail feed.

Demo accounts are created by the API server:

| Role | Email | Password |
|---|---|---|
| Admin | `admin@example.com` | `password123` |
| Staff | `staff@example.com` | `password123` |
| Customer | `client@example.com` | `password123` |

## Frontend workflows

### Admin

Sign in as the admin and test:

1. **Dashboard** (`/admin`): KPI cards, revenue trends, top/low-performing
   products, profit, inventory valuation, and alert summaries.
2. **Products** (`/products`): search, filtering, metadata, add/edit/delete,
   product-code/SKU entry with camera barcode scanning, discounts, external
   HTTP/HTTPS image URL entry and preview, bulk CSV upload, and pagination.
   Verify that an invalid or unreachable image URL shows the shared fallback.
   CSV rows may provide an optional external `image_url`; image files are not
   uploaded. The client also provides external photo fallbacks for the listed
   demo product names when a row has no usable image URL. Confirm product
   prices appear in INR and that direct route navigation shows its skeleton
   while the route chunk loads.
3. **Inventory** (`/inventory`): stock levels, low-stock alerts, and inventory
   actions.
4. **Billing** (`/billing`): scan a product barcode or enter its SKU to add it
   directly to the cart, then apply a discount, attach a customer, choose a
   payment method, create an invoice, and download it. Invoice creation
   validates stock inside a database transaction, so an unavailable or invalid
   quantity is rejected without changing inventory.
5. **Sales** (`/sales`): inspect transactions, pagination, grouped sales, and
   payment methods.
6. **Analytics** (`/analytics`): train the model, view demand forecasts,
   reorder suggestions, trends, moving averages, seasonality, anomalies,
   forecast-vs-actual, growth, best sellers, and inventory optimization.
   The Upcoming occasions panel detects configured events within 30 days,
   maps them to product categories, and shows historical demand changes and
   adjusted product forecasts. Categories without enough historical sales are
   marked as "Insufficient history" rather than receiving an invented estimate.
7. **Competitive Pricing** (`/competitive-pricing`): select a product or open
   the page from Products, then click **Connect / Search Prices**. The backend
   calls the configured Apify actor and displays only valid returned results.
   Select a competitor price or enter a manual value, click **Change Price**,
   and confirm. Admin/staff authorization, cost protection, and PostgreSQL
   price-history recording are enforced. Configure `APIFY_API_TOKEN`,
   `APIFY_ACTOR_ID`, and actor-specific JSON input in `server/.env` before
   testing.
8. **Reports** (`/reports`): monthly and advanced date-filtered sales reports
   and CSV export.
9. **Company Profile** (`/company-profile`): save shop details used on invoices.
10. **Profile** (`/profile`): change password and save preferences.
11. **Notifications and audit logs**: verify seeded notifications and review
    admin-only activity records.

### Staff

Sign in as staff and verify product CRUD, camera barcode/SKU lookup, inventory,
billing, customers, invoices, sales, notifications, and reports. Staff cannot access admin
dashboard analytics, ML controls, audit logs, or global discounts.
Open **Purchase Approvals** (`/purchase-requests`), approve a pending customer
request, and confirm the requested quantity is reserved. Reject another pending
request and confirm its inventory remains unchanged.

### Supplier purchasing and replenishment

Open **Purchasing** (`/purchasing`) as staff or admin:

1. Add a supplier with contact/address details and link active products with
   purchase costs, lead times, and availability. Search for it, open supplier
   details, edit it, and verify a supplier with purchase history cannot be
   deleted.
2. Review AI replenishment signals. Check that the recommendation uses the
   current saved forecast when available, otherwise recent sales, and accounts
   for current stock, reorder level, supplier lead time, and approved open
   quantities. Edit the recommended quantity before saving a draft PO.
3. Submit the draft and approve it. Verify the status sequence is Draft →
   Pending → Approved; attempt an invalid transition and verify the API rejects
   it.
4. Receive part of an order line. Confirm only that quantity is added to stock
   and the PO becomes Partially Received. Retry the same receipt using the
   same `Idempotency-Key` and confirm stock does not change a second time.
5. Try receiving more than the remaining quantity and confirm the request is
   rejected without changing stock. Receive the balance and confirm the PO is
   Received, receipt history is visible, the product's latest purchase cost is
   retained, and the PO details can be printed.
6. Review the purchase-order report and test supplier search, draft editing,
   cancellation, and staff/admin role access.

Run the backend unit suite, including replenishment and purchase-order workflow
rules, with `npm --prefix server test`. The PostgreSQL migration is applied by
the API on startup; local schema validation can be performed inside a
transaction and rolled back without retaining test data.

### AI Business Assistant

Configure `AI_PROVIDER=openrouter`, `groq`, or `gemini` and its server-side key
in `server/.env` (never in a client environment file). For OpenRouter, set
`AI_MODEL` to an available tool-calling model ID. Sign in as staff or admin,
open **Business Assistant** (`/business-assistant`), and try the suggested
sales, comparison, top-product, inventory, and reorder questions. Verify that
the response includes structured figures/tables, chat survives page refresh
within the browser session, loading and provider errors are visible, and clear
chat resets the conversation. Profit and slow-moving-product questions are
available to admins only.

The backend tests cover role-filtered tools, validation before database access,
store-date range boundaries, backend-calculated sales comparisons and estimated
profit. When the AI provider returns HTTP 429, supported sales and inventory
questions use the same role-checked backend tools; unsupported requests do not
query store data. As a route-level check, confirm customers cannot access
`POST /api/business-assistant/chat`; send more than 10 requests in one minute
to verify the limit. Test with a valid provider key for live function-calling;
unit tests do not contact external AI APIs. The backend test matrix exercises
every currently displayed staff/admin suggested question with the provider
rate-limited.

### Customer

Sign in as the customer and verify product browsing, product search/filtering,
add named products and adjust quantities in the visible cart, then submit it for
staff approval. Confirm the request appears as pending and cannot be paid before
approval. After staff approves it, use Razorpay Test Mode checkout and confirm
that a verified captured payment creates one invoice and one set of sales rows.
Customer accounts cannot modify products, approve requests, create invoices,
manage customers, or access admin analytics.

#### AI shopping chat

Set the server-side `AI_PROVIDER` and `AI_API_KEY`, then open the customer
dashboard and switch between **Browse** and **AI shopping chat**. Search by
product need, category, brand, description, and a maximum budget. Confirm
results are live, in-stock products with current prices and that the lowest
price match is identified when a budget is applied. Ask to add one of the
displayed products, change its quantity, remove it, and show the current cart.
Verify the existing cart panel updates and totals match the server-calculated
cart summary. Try an unavailable quantity and confirm the cart remains
unchanged. Submit the same cart through the existing purchase-request button,
approve it as staff, and complete payment through the existing Razorpay flow.

The customer-chat backend tests cover description and price filtering,
customer-bound product context, add/update/remove operations, live-price and
stock validation, server-calculated totals, and customer-only route access.
They also verify that explicit single- and multi-product add requests use a
catalog-validated server path without depending on an AI provider response,
natural-language catalog searches can run during provider throttling, and cart
read/update/remove requests use the verified cart directly. A request to add
the best result uses signed recent product context and revalidates stock and
price. When several products match an explicit add request, the backend
chooses the highest-relevance in-stock result that can fulfill the requested
quantity and confirms the selected product in the chat results. Customer
suggestions for budgeted product search, kitchen recommendations, an
unspecified brand, and cart contents/totals are covered by the backend tests.
Product descriptions are optional; add or edit them in the staff product form.
The API applies `server/db/migrations/004_product_description.sql` at startup.

Configure `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and
`RAZORPAY_WEBHOOK_SECRET` in `server/.env` before testing checkout. Configure
the Razorpay webhook URL as
`http://localhost:5001/api/purchase-requests/webhook` and enable
`payment.captured` and `payment.failed`. A client-side success callback alone
must never mark a purchase paid.

### Barcode scanning

The scanner uses the browser's native `BarcodeDetector` API and requires
`https://` or `localhost` camera permission. Chrome-based browsers currently
provide the broadest support. If the browser does not support camera barcode
detection, the same control provides a manual product-code/SKU input.

## Direct API and ML checks

For the complete ML-service architecture, endpoint reference, model behavior,
authentication, and failure cases, read [ML_SERVICE.md](./ML_SERVICE.md).

Use the Swagger UI at `http://localhost:5001/api-docs`. Authenticate with a
login response token using the `Authorization: Bearer <token>` header.

Backend health:

```bash
curl http://localhost:5001/
curl http://localhost:5001/health/db
```

ML health and authenticated data:

```bash
curl http://127.0.0.1:8000/
curl -H 'X-API-Key: YOUR_GENERATED_ML_API_KEY' \
  http://127.0.0.1:8000/sales-data
```

The backend ML routes proxy these operations under `/api/ml`: model training,
global and product forecasts, reorder suggestions, trend analysis, moving
average, seasonality, anomaly detection, forecast-vs-actual, growth rate,
sales analytics, best sellers, and inventory optimization.

### Competitive pricing checks

Use an admin or staff token and test each of these cases:

1. Select one platform and verify only that platform appears.
2. Select several platforms and verify each is capped at four results.
3. Start a second search and verify results from the previous product disappear
   while loading.
4. Search a product with no valid actor matches and verify the UI shows an
   empty state, not generated prices.
5. Inspect result links, numeric prices, availability, timestamps, and the
   lowest-price highlight.
6. Attempt a price below `cost_price`; the API must reject it.
7. Confirm a valid price change and verify `product_price_history` contains
   the previous price, new price, user, and timestamp.
8. Use a customer token and verify both search and price update are denied.

The backend accepts only supported platform labels, valid HTTP(S) URLs,
non-negative numeric prices, and relevant product-name/brand matches. It does
not bypass CAPTCHA or anti-bot controls and does not fabricate unavailable
prices. Configure `APIFY_API_TOKEN`, `APIFY_ACTOR_ID`, and valid
`APIFY_ACTOR_INPUT` before live testing.

## Useful API route groups

- `/api/auth`: register, login, current user, logout, admin user creation
- `/api/products`: CRUD, search, filters, metadata, low stock, discounts, CSV
- `/api/sales`: create and list sales
- `/api/invoices`: create/list/get invoices and low-stock alert actions
- `/api/occasions`: admin-managed occasion calendar and category mappings
- `/api/occasions/forecast`: upcoming 30-day occasions with PostgreSQL-backed
  historical demand adjustments layered on the ML product forecast
- `/api/shop`: shop profile and customer management
- `/api/dashboard`: KPIs, revenue, profit, inventory, and product analytics
- `/api/reports`: monthly and advanced sales reports
- `/api/notifications`: list and mark notifications read
- `/api/audit-logs`: admin audit history and cleanup
- `/api/ml`: backend-to-ML analytics proxy

## Resetting seeded data

Rerun the same seed command. Demo mode removes only records with the `DEMO-`
marker; live-test mode removes only `LIVE-TEST-` records. Neither mode removes
the other namespace or unrelated data. To remove all application data, use a
deliberate database backup/restore or explicit SQL truncation; do not use that
for routine testing.

Card Number: 4100 2800 0000 1007
























# Orvix — Make the Website Look Human-Designed, Not AI-Generated
I want you to redesign the existing Orvix IntelliStock website so it looks like a professionally designed, premium software product created by an experienced product design team.

The current design direction should not look like a typical AI-generated website.

Do not simply add more gradients, glassmorphism, glowing cards, animations, or futuristic effects.

The goal is to create a distinctive visual identity with excellent design judgment, strong typography, carefully considered spacing, and a consistent interface.

## Design Inspiration
Study the design quality and interface principles of:

- Linear: [https://linear.app/](https://linear.app/)
- Raycast: [https://raycast.com/](https://raycast.com/)
- Vercel: [https://vercel.com/](https://vercel.com/)
- Stripe: [https://stripe.com/](https://stripe.com/)
Use these as design references, not templates to copy.

## Avoid Generic AI Design
Do not use:

- Generic purple-blue gradient backgrounds.
- Excessive neon glow.
- Glassmorphism on every card.
- Random decorative blobs or floating shapes.
- Excessive rounded cards.
- Identical dashboard cards repeated everywhere.
- Huge headings on ordinary dashboard pages.
- Generic icons without meaningful purpose.
- Unnecessary animations.
- Generic landing-page layouts inside the application.
- Fake statistics or decorative charts.
Every visual element must have a clear purpose.

## Create a Distinct Orvix Identity
Design Orvix as a premium retail business operating system.

Use a sophisticated visual direction with:

- Deep neutral backgrounds.
- Restrained accent colors.
- Strong typography.
- Precise alignment.
- Clean borders.
- Carefully balanced whitespace.
- Distinctive navigation.
- Elegant data tables.
- Professional charts.
- Subtle and intentional animations.
Choose a specific design direction and apply it consistently across the application.

Do not make every section look identical.

## Focus on Real Product Design
Redesign the application as a real business product, not a portfolio concept.

The dashboard should prioritize useful business information.

Inventory screens should prioritize product discovery, stock management, filtering, and fast actions.

POS should prioritize speed, clarity, and usability.

Reports should prioritize data visualization and analysis.

AI assistant screens should feel like integrated product features, not generic chatbot templates.

## Make the Interface Feel Carefully Crafted
Pay attention to:

- Exact spacing between elements.
- Font sizes and font weights.
- Line heights.
- Table density.
- Button proportions.
- Icon alignment.
- Border contrast.
- Hover states.
- Focus states.
- Empty states.
- Loading states.
- Error states.
- Responsive behavior.
Use subtle animations only when they improve feedback or navigation.

Avoid animations that make the application feel like a presentation or demo.

## Implementation Requirements
Inspect the entire existing application before making changes.

Preserve all existing features, backend APIs, authentication, role permissions, inventory logic, POS, payments, and business workflows.

Use existing React, Vite, and Tailwind architecture.

Create reusable design tokens and components.

Redesign all existing pages so they share the same visual identity.

Do not redesign only the dashboard.

Do not replace functional screens with static mockups.

Do not introduce fake data.

After implementation, inspect the actual rendered application and refine it.

Check every major screen for visual consistency, spacing, responsiveness, and usability.

## Final Quality Standard
The finished website should look like a premium SaaS product that could genuinely be launched commercially.

A person should not immediately recognize it as an AI-generated website.

Prioritize originality, restraint, consistency, and excellent product design over flashy effects.



Change the overall theme and color of the website

Use this logo whereever needed in the website [Orvix Futuristic Tech Logo.png](file:///Users/ujjwalagrawal/Downloads/Orvix%20Futuristic%20Tech%20Logo.png)