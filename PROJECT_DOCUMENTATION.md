# IntelliStock / Orvix — Technical Project Reference

> **Scope and evidence.** This reference describes the checked-out source in
> this repository as inspected on 2026-12-02. Source code, route definitions,
> SQL, package manifests, and existing tests are the primary evidence;
> README/setup text is treated as supporting material. Statements labelled
> **Verified** are directly supported by code or configuration. **Review
> finding** identifies a behavior or gap inferred from those sources that
> should be confirmed against the product's intended policy. No credentials,
> secret values, or API keys are reproduced here.

### Documentation refresh summary

- Reconfirmed the active React routes, Express route mounts, and Vite proxy
  target against the current source tree.
- Reconfirmed the backend, client, and ML environment variable names in the
  checked-in example files.
- Documented the inventory-batch migration, FEFO stock allocation, aging and
  forecast-based risk reporting, and their staff/admin dashboard/API.
- Updated product-image, demo-pricing, INR display, and route-loading notes to
  match the client and server implementation.
- Documented the recipient-controlled notification system, delivery worker,
  provider setup, and its single-shop boundary.
- Added the admin-only, read-only inventory what-if simulator, its saved
  scenario API/table, forecast and FEFO data requirements, and focused tests.
- Updated the audit date and retained source-linked findings so follow-on
  developers can distinguish implemented behavior from policy risks.

## 1. Project overview

IntelliStock (the web UI brands itself **Orvix**) is a retail inventory and
store-operations application. It combines product/catalog maintenance,
stock tracking, point-of-sale billing, customer records, sales reporting,
role-specific dashboards, and demand analytics. A separate Python service
provides statistical forecasts; the Express API is the browser-facing
application boundary and the shared PostgreSQL database is the durable
business-data store.

The application has three role labels: `admin`, `staff`, and `customer`.
Admins have access to management dashboards and forecasting; staff handle
inventory, billing and purchase approvals; customers browse available stock,
submit carts for approval, and can pay for approved requests through Razorpay
when configured. The backend enforces roles independently of the React route
guards.

The repository is a local-development codebase, not a packaged deployment:
the root package delegates commands to the client and server, the ML service
has its own Python requirements, and SQL setup scripts live under the server.
No container or deployment manifest is present in the inspected project file
inventory.

## 2. Technology stack

| Area | Technologies and role |
|---|---|
| Browser client | JavaScript, React 18, React Router 6, Vite 5. Axios handles HTTP; Tailwind CSS 3, PostCSS, and project CSS provide styling. |
| UI/data libraries | Framer Motion, Recharts, Lucide React, Swiper, Luxon, React Hook Form, Zod, Zustand, and resolver integration are declared in [client/package.json](client/package.json). `@tanstack/react-query` and the older `react-query` are both declared; the inspected active screens use Axios directly. |
| API server | Node.js/CommonJS, Express 5, PostgreSQL via `pg`. Joi validates selected requests. |
| API/security/operations libraries | `jsonwebtoken`, `bcrypt`/`bcryptjs`, `helmet`, `cors`, `compression`, `express-rate-limit`, `multer`, `csv-parser`, `winston`, Swagger JS Doc/UI, and UUID utilities. Multer is used for temporary CSV imports, not product images. Razorpay SDK supports customer-order payments. Redis is optional in the cache helper. |
| ML/analytics | Python, FastAPI, Uvicorn, SQLAlchemy, psycopg2, pandas, NumPy, scikit-learn `LinearRegression`, and joblib. Dependencies are listed in [ml-service/requirements.txt](ml-service/requirements.txt). |
| Persistence | PostgreSQL holds application and forecast data. The ML service reads from the same database. |
| External services | Apify actor API for competitive-price searches; Razorpay for customer checkout and webhook events; optional Redis for response caching. |

Version floors mentioned by the project setup documentation are Node.js 18+,
npm 9+, Python 3.10+, and PostgreSQL 13+. The Python requirement file uses
minimum package versions rather than a lock file. The Node package manifests
and lock files pin compatible dependency resolutions.

## 3. Project structure

```text
.
├── client/                 React/Vite application
│   └── src/
│       ├── api/            Axios instance and feature API wrappers
│       ├── components/     Layout, tables, charts, scanner, forms, UI kit
│       ├── pages/          Route-level screens and older screen variants
│       ├── productImageUrls.js  External fallback URLs for catalog products
│       └── utils/          Shared client helpers, including INR formatting
├── server/                 Express API
│   ├── controllers/        Business logic and SQL orchestration
│   ├── db/                 PostgreSQL connection, schema, patches, migrations
│   ├── middleware/         Auth, role, request, validation, audit, CSRF, limits
│   ├── routes/             HTTP endpoint definitions and role checks
│   ├── scripts/            Demo-data and maintenance scripts
│   ├── tests/              Node built-in test-runner unit tests
│   ├── utils/              Cache, logging, sanitization, totals, signatures
│   └── uploads/            CSV/runtime uploads; product images are external
├── ml-service/             FastAPI analytics/forecast service and unit tests
│   ├── database.py         SQLAlchemy engine configuration
│   ├── forecasting.py      Forecast feature engineering and model helper
│   ├── main.py             HTTP service endpoints and model orchestration
│   └── models/              Generated global model artifact location
├── README.md               High-level setup, features, routes
├── ML_SERVICE.md           ML behavior and endpoint notes
├── TESTING_GUIDE.md        Local workflow and public/synthetic seed instructions
├── SETUP.sh                Older server-oriented setup helper
└── package.json            Root command delegation
```

### Important files

- [client/src/main.jsx](client/src/main.jsx) mounts the React application;
  [client/src/App.jsx](client/src/App.jsx) declares active routes and
  client-side role guards. Route pages are lazy-loaded with a shared
  [PageSkeleton](client/src/components/PageSkeleton.jsx) suspense fallback.
- [client/src/components/ProductImage.jsx](client/src/components/ProductImage.jsx)
  validates external image URLs and renders a fallback when a URL fails;
  [client/src/productImageUrls.js](client/src/productImageUrls.js) provides
  display-only external photo URLs for the listed demo product names.
- [client/src/utils/currency.js](client/src/utils/currency.js) centralizes
  Indian rupee formatting for price and monetary displays.
- [client/src/api/axios.js](client/src/api/axios.js) attaches bearer tokens,
  handles `FormData`, and redirects to login on HTTP 401.
- [server/server.js](server/server.js) composes middleware, mounts route
  groups, initializes runtime tables, seeds demo users, and starts the
  forecast worker timer.
- [server/db/schema.sql](server/db/schema.sql) defines core tables;
  [server/db/add-shop-and-customers.sql](server/db/add-shop-and-customers.sql)
  defines invoices and customer-related tables. Additional schemas and
  runtime-created tables are discussed below.
- [server/swagger.js](server/swagger.js) configures the OpenAPI specification
  served at `/api-docs`.
- [ml-service/main.py](ml-service/main.py) provides FastAPI endpoints;
  [ml-service/forecasting.py](ml-service/forecasting.py) contains the
  daily-demand forecasting algorithm.
- [README.md](README.md), [ML_SERVICE.md](ML_SERVICE.md), and
  [TESTING_GUIDE.md](TESTING_GUIDE.md) explain the intended local workflow,
  but some details differ from the current runtime wiring; see
  [Current status and findings](#9-current-status-and-findings).

Several alternate/legacy page files are present, including `Dashboard`,
`AdminDashboard`, `PremiumDashboard`, `PremiumProducts`, `PremiumLogin`,
`Billing`, `PremiumBilling`, `BillingDashboard`, and `PremiumAnalytics`.
They are not imported as route screens by the current [client/src/App.jsx](client/src/App.jsx);
the active application uses the `Modern*` shell and the route components
listed in [Features](#6-features).

### Active browser routes

| Route | Client role(s) | Purpose |
|---|---|---|
| `/login`, `/register` | Public | Authentication entry points |
| `/admin` | Admin | Main management dashboard |
| `/staff` | Admin, staff | Staff operations dashboard |
| `/products`, `/inventory` | Admin, staff | Catalog and stock management |
| `/inventory-simulator` | Admin | Forecast-driven, read-only inventory what-if scenarios |
| `/billing`, `/sales`, `/purchase-requests` | Admin, staff | POS, sales history and customer purchase approval |
| `/competitive-pricing`, `/purchasing`, `/business-assistant` | Admin, staff | Pricing research, supplier purchasing and AI assistant |
| `/notifications` | Admin, staff | Shop notification center, actions, delivery history and export |
| `/notification-settings` | Admin | Verified recipients, provider choices, digest and alert preferences |
| `/analytics`, `/reports`, `/company-profile` | Admin | Forecast/analytics, reporting and company setup |
| `/client` | Customer | Catalog, cart, AI shopping chat and purchase requests |
| `/profile` | All authenticated roles | Account profile and password management |

## 4. Architecture

The client makes HTTP requests to Express (normally through Vite's `/api`
proxy). Express handles JWT and role authorization, validation, business
logic, SQL transactions, and integrations. The ML service is called by
Express with a service API key; browser code does not need that key. Both
services read/write the same PostgreSQL instance, though business writes are
intended to go through Express.

```mermaid
flowchart LR
  Browser["React / Vite browser client"] -->|"Bearer JWT, /api requests"| API["Express REST API"]
  API --> PG[("PostgreSQL")]
  API -->|"X-API-Key"| ML["FastAPI ML service"]
  ML --> PG
  API -->|"actor request (optional)"| Apify["Apify actor API"]
  API -->|"Razorpay SDK / webhook"| Razorpay["Razorpay"]
  API -. "optional cache helper" .-> Redis[("Redis")]
```

```mermaid
sequenceDiagram
  participant U as User
  participant C as React client
  participant E as Express API
  participant DB as PostgreSQL
  participant M as FastAPI ML
  U->>C: Sign in / perform workflow
  C->>E: HTTP request + bearer JWT
  E->>E: Verify token, role, request data
  E->>DB: Read/write business data (transaction where needed)
  opt Forecast generation
    E->>DB: Queue job
    E->>M: Worker sends internal forecast request + X-API-Key
    M->>DB: Read sales/products/events; persist model state
    E->>DB: Persist job results and completion
    C->>E: Poll job status/results
  end
  E-->>C: JSON response
  C-->>U: Update screen / receipt / chart
```

### Component responsibilities

1. **Client:** Route-level screens, local view state, forms, charts, customer
   carts, POS cart and receipts. Its Axios interceptor reads the JWT from
   `localStorage` or `sessionStorage`.
2. **Express API:** Role-protected endpoints, validation, SQL queries and
   transactional workflows. Controllers are separated by product, sales,
   invoice, customer/shop, dashboard, report, forecast, occasion, and pricing
   responsibilities.
3. **PostgreSQL:** System of record for users, products, inventory, invoices,
   sales, customer records, notifications, audit logs, event calendar, and
   forecast job/result state.
4. **ML service:** Authenticates internal requests with `X-API-Key`, loads
   demand histories from PostgreSQL, trains or reuses linear models, and
   returns forecasts and descriptive statistics.
5. **External integrations:** Apify is called synchronously for competitive
   price search. Razorpay checkout is restricted to approved customer
   requests; captured payment confirmation precedes invoice and sales
   persistence.

## 5. Data and API reference

### Database

The relational model is split between static SQL and startup-time table
initializers:

| Tables | Purpose / notable relationships |
|---|---|
| `users` | Account name/email, bcrypt password hash, role (`admin`, `staff`, `customer`). |
| `products` | Name, unique optional SKU, category/brand/description, cost and selling prices, discount, stock, reorder level, expiry, image URL, active flag. |
| `sales` | Product, quantity, total amount, payment method, sale time, and transaction/invoice identifier. References products. Invoice operations create corresponding sale rows. |
| `shop_details` | Shop identity, address, tax/business details, logo and contact fields. Declared in core SQL and ensured at startup. |
| `customers`, `customer_interactions` | POS customer profiles, purchase totals/loyalty fields and interaction history. |
| `invoices`, `invoice_items` | Header totals/payment/notes and line items; invoice items reference products and invoice headers. |
| `loyalty_programs`, `low_stock_alerts` | Additional tables in the shop/customer SQL patch; alert routes read and acknowledge low-stock records. |
| `notifications` | Role-scoped messages and read state; migration `001_create_notifications.sql` also defines it. |
| `notification_preferences` | Per-configured-shop Telegram opt-in, digest schedule/sections, alert settings, quiet hours, reminders and demo mode. |
| `notification_events`, `notification_delivery_attempts` | Deduplicated alert history/action state and provider-specific queued/retrying/sent/failed/simulated delivery attempts. Provider acceptance is not confirmed delivery. |
| `notification_digest_runs`, `notification_worker_heartbeat` | Idempotent per-shop/local-date digest scheduling and notification worker liveness. |
| `audit_logs` | User, action, table/record, JSON snapshots and request metadata; schema is in `schema_audit.sql`. |
| `product_price_history` | Previous/new selling price, actor and timestamp; ensured by the API at startup. |
| `occasions`, `occasion_category_mappings` | Event date/region/type, impact windows and affected product categories; ensured and seeded with initial example events during API startup. |
| `customer_purchase_requests`, `customer_purchase_request_items` | Customer cart snapshot, status/payment state, Razorpay IDs, approval metadata, amounts, and item snapshot. Ensured at API startup. |
| `forecast_model_state` | Per-product model parameters, dataset signature, train date/window, validation metrics and version. |
| `forecast_jobs`, `forecast_results` | Database-backed asynchronous job lifecycle and persisted per-product predictions/reorder data. Active duplicate requests are constrained by a partial unique index. |
| `suppliers`, `supplier_products` | Supplier contacts, default lead times, product availability, and per-supplier purchase costs. |
| `purchase_orders`, `purchase_order_items` | Supplier order headers and product/cost snapshots with quantity ordered and received; order state is constrained to the purchasing workflow. |
| `purchase_order_receipts`, `purchase_order_receipt_items` | Idempotency-keyed receiving records, receiving actor, delivered quantities, and purchase cost. |
| `inventory_batches` | Batch-level receipt date, optional expiry/supplier/receipt link, received and remaining quantity, and unit purchase cost. |
| `inventory_batch_movements` | Signed stock ledger for receipts, FEFO sales/reservations, releases, adjustments, returns, and recorded wastage; reversal links prevent duplicate reversals. |
| `inventory_returns`, `inventory_return_items` | Invoice-linked return records, returned quantities/disposition, and source-batch/cost references. |
| `inventory_simulator_scenarios` | Admin-owned simulator configuration and server-calculated result snapshots. |

`schema.sql` is not the complete runtime schema. Initial setup also needs
`add-shop-and-customers.sql`; audit schema has its own script. The API creates
the forecast, event, customer purchase-request, supplier purchase-order,
product-description, price-history, and some compatibility structures during
startup. Purchasing tables are defined in and applied from
[003_supplier_purchase_orders.sql](server/db/migrations/003_supplier_purchase_orders.sql);
optional product descriptions are added by
[004_product_description.sql](server/db/migrations/004_product_description.sql),
and [005_inventory_intelligence.sql](server/db/migrations/005_inventory_intelligence.sql)
creates the batch ledger, return records, receipt expiry field, and customer
invoice-item link. Startup runs migration 005 after the customer-purchase and
supplier-purchasing tables are initialized; positive legacy product stock is
backfilled into one idempotent opening batch per product.
Startup then runs
[006_notification_system.sql](server/db/migrations/006_notification_system.sql)
and [007_telegram_notifications.sql](server/db/migrations/007_telegram_notifications.sql)
to create the notification tables, remove automated WhatsApp preferences,
and add optional Telegram bot settings. Pending WhatsApp attempts are
cancelled while historical records are retained. These settings are
associated with the configured shop record; the application remains
single-shop and inventory/products do not have `shop_id` tenancy.
This split means a database may be only partially
usable if required base tables or initialization scripts are absent.

### API groups

All paths below are mounted under `/api` unless otherwise noted. Exact
payload schemas and response examples are available through Swagger at
`/api-docs`.

| Base path | Main operations | Access enforced in routes |
|---|---|---|
| `/auth` | Register, login, current user, logout, change password, admin create-user | Registration/login public; password/current-user/logout require JWT; user creation admin only. |
| `/products` | List/search/filter, metadata, low-stock, create/update/delete, stock patch, external image URLs, discounts, CSV upload | Catalog reads for all roles; stock/product management staff/admin; global discount and CSV upload admin only. |
| `/sales` | Create sale and paginated/grouped history | Staff/admin. |
| `/invoices` | Create/update/get/list invoices; low-stock alerts and acknowledgement | Staff/admin. |
| `/dashboard` | KPIs, sales summaries, trends, revenue, products, profit, inventory and alerts | Admin-only for many dashboard metrics; several summaries/inventory views also allow staff. |
| `/analytics` | Same dashboard router mounted at this prefix; includes bounded `/overview` | Admin/staff for overview. |
| `/reports` | Monthly and advanced sales reports | Staff/admin. |
| `/ml` and `/admin` | Legacy analytics proxy plus forecast jobs/products, train/forecast, trend and optimization | ML route definitions generally require admin. The same router is mounted under both prefixes. |
| `/purchase-requests` | Customer request submission/list/payment; staff approval/rejection/cancel; webhook | Customer or staff/admin by operation; signed Razorpay webhook is public at the route layer. |
| `/purchasing` | Supplier CRUD, purchase orders, submit/approve/cancel transitions, idempotent partial receipts, reports, and replenishment recommendations | Staff/admin. |
| `/inventory-intelligence` | Batch aging/forecast overview, actual batch-wastage recording, and invoice-linked inventory returns | Staff/admin. |
| `/inventory-simulator` | Product catalog, what-if simulation, and saved scenario snapshots/comparison | Admin only; simulation calls FastAPI with the server-side ML API key. |
| `/business-assistant` | Natural-language, allowlisted sales/inventory/product/profit/reorder queries with structured verified results | Admin/staff; profit and slow-moving product tools are admin-only. |
| `/customer-shopping` | Product chat, signed product-result context, and backend-validated cart snapshots | Authenticated customer only; cart changes are returned to the existing client cart and do not write inventory. |
| `/competitive-pricing` | Search actor prices and update a product price | Staff/admin. |
| `/occasions` | Event CRUD and occasion forecast | Admin. |
| `/shop` | Shop details, customer CRUD/search/frequent customers/details | Shop-details GET is public; write and customer routes staff/admin. |
| `/notifications` | Notification Center, actions, CSV and delivery history; settings, recipient management, Telegram chat discovery, test and digest controls | Admin/staff use events; admins only manage settings/recipients and queue test/report messages. |
| `/audit-logs` | View, summarize and clean audit records | Admin. |

Additional server endpoints include `/` (health message), `/health/db`,
`/health/notifications` (notification worker heartbeat),
`/api/profile`, `/api-docs`, and `/api-docs.json`. `/uploads` remains a static
mount for the runtime upload directory, but new product images are external
URLs and are not written there.

**Not an active API group:** [server/routes/payment.routes.js](server/routes/payment.routes.js) defines
standalone payment endpoints, but `server/server.js` does not mount this
router, and the referenced `server/controllers/payment.controller.js` is not
present in the inspected source tree. The working payment flow is implemented
within the purchase-request controller instead.

## 6. Features

### Identity and roles

- Registration and sign-in use Joi validation, bcrypt password hashing, and
  one-hour JWTs. The client stores tokens in local or session storage based
  on its remember-me selection.
- `verifyToken` validates bearer JWTs; `authorizeRoles` performs server-side
  role checks. React's `ProtectedRoute` mirrors the role-based navigation but
  is not the security boundary.
- Current user/password operations are implemented in
  [server/controllers/auth.controller.js](server/controllers/auth.controller.js)
  and [server/routes/auth.routes.js](server/routes/auth.routes.js).

### Products and inventory

- Product listing, text search, filters, pagination, metadata, low-stock
  listing, active-state filtering, create/update/delete, and CSV ingestion are
  implemented in [server/controllers/product.controller.js](server/controllers/product.controller.js).
- Product create/update accepts an optional public HTTP(S) `image_url`; image
  files are not uploaded or compressed. Server validation rejects local paths
  and unsupported URL schemes. CSV import remains a separate temporary file
  upload workflow and may include an external `image_url`.
- The shared `ProductImage` component prefers a valid stored URL, otherwise
  uses a name-based external fallback for the listed demo catalog, and shows an
  accessible placeholder if the image is unavailable. Existing legacy image
  values are not migrated or rewritten by this fallback.
- The client formats money as INR. Demo catalog prices are selected by product
  template and tier in [server/utils/demo-product-pricing.js](server/utils/demo-product-pricing.js);
  `seed-demo-data.js` uses those prices for new synthetic records. Existing
  matching demo records can be previewed and explicitly updated with
  `npm --prefix server run prices:demo` and
  `npm --prefix server run prices:demo -- --apply`. The default command is
  read-only; the apply command updates only the listed demo SKU range and
  `111222` Slippers record, and does not change schema or historical sales.
- Active route components are imported with `React.lazy` and use shared
  suspense skeletons; product images use browser lazy loading and async
  decoding to reduce initial work and layout disruption.
- SKU/barcode values can be entered manually or read through browser
  `BarcodeDetector` when supported; see
  [client/src/components/BarcodeScanner.jsx](client/src/components/BarcodeScanner.jsx).
- The Analytics stock action uses `expected_stock` as a compare-and-set
  guard; the API returns HTTP 409 with current stock if inventory changed
  after the displayed recommendation.
- Role-gated screens include Products and Inventory. Shared visual primitives
  and filters live in `client/src/components/`.

### Inventory aging, FEFO and inventory intelligence

- The staff/admin dashboard is `/inventory-intelligence`
  ([client/src/pages/InventoryIntelligence.jsx](client/src/pages/InventoryIntelligence.jsx)).
  It reads live batch, product, sales, forecast and purchase-order data from
  `GET /api/inventory-intelligence/overview`; filters include product,
  category, supplier, date range, aging-band ends and an expiry-alert period.
- Batch age is calculated from its received timestamp. The default inclusive
  aging bands are 0–30, 31–60, 61–90 and 91+ days; aging quantities/values,
  category totals, expiry exposure, forecast stock horizons, risk levels and
  CSV export are shown in the report.
- `inventory_batches` is the FEFO source for batch selection while
  `products.stock_quantity` remains the compatibility total. POS invoices,
  direct sales, customer stock reservations, product stock changes, CSV
  imports, demo seeding and supplier receipts update both representations
  transactionally. Sales consume earliest-expiring unexpired stock first;
  null-expiry batches sort after dated batches. Reservation cancellation
  restores the allocated batches.
- If existing production stock has no corresponding batch records, allocation
  uses the positive difference between `products.stock_quantity` and remaining
  tracked batches as untracked legacy stock. It does not create or edit batch
  rows; the normal sale/adjustment updates the product total, and the server
  logs each such allocation. Stock with an expired product expiry date remains
  ineligible.
- Overstock projections use saved daily forecasts when present and weighted
  recent sales as the fallback/forecast-horizon extension. Confirmed incoming
  supplier orders are included at their expected arrival horizon. Predicted
  unsold-before-expiry quantities/values are distinct from actual recorded
  wastage. Recommendations are advisory; the system does not automatically
  change prices or place orders.
- Staff/admin users can record a batch disposal using
  `POST /api/inventory-intelligence/batches/:batchId/wastage` and submit
  invoice-linked inventory returns using
  `POST /api/inventory-intelligence/invoices/:invoiceId/returns`. Sellable
  returns enter a new batch; unsellable returns are recorded as actual
  wastage. These return endpoints update inventory only; they do not initiate
  or reconcile customer payment refunds.
- Implementation: [server/utils/inventory-batches.js](server/utils/inventory-batches.js),
  [server/utils/inventory-intelligence.js](server/utils/inventory-intelligence.js),
  [server/controllers/inventory-intelligence.controller.js](server/controllers/inventory-intelligence.controller.js),
  and [server/db/migrations/005_inventory_intelligence.sql](server/db/migrations/005_inventory_intelligence.sql).

### POS, sales and invoices

- The active POS page is `ModernBilling`; it loads products/customers,
  supports cart and discount handling, creates or updates invoices, refreshes
  stock, and renders a receipt. The backend independently calculates totals
  in cents, validates price and stock, locks product rows, allocates stock
  across FEFO batches, and commits invoice items, sales rows, batch movements
  and stock reductions in one transaction.
- `calculateInvoiceTotals` in
  [server/utils/invoice-totals.js](server/utils/invoice-totals.js) allocates
  discounts across lines, calculates GST after discount, and rejects invalid
  quantities/discounts.
- `POST /api/sales` is a separate single-product sale endpoint; it also locks
  and decrements stock and mirrors low-stock/large-sale notifications into
  the legacy inbox and deduplicated Notification Center events after commit.
- Sales history supports pagination, sort, and grouping by transaction ID.
- Core implementation: [server/controllers/invoice.controller.js](server/controllers/invoice.controller.js),
  [server/controllers/sales.controller.js](server/controllers/sales.controller.js),
  and [client/src/pages/ModernBilling.jsx](client/src/pages/ModernBilling.jsx).

### Customer purchasing and online payment

1. Customer browses available, priced products and builds a cart held in
   client state in [client/src/pages/ClientDashboard.jsx](client/src/pages/ClientDashboard.jsx).
2. `POST /api/purchase-requests` re-reads current prices and stock, calculates
   totals, and saves an item snapshot; submission itself does not reserve
   stock.
3. Staff/admin approval locks the request and product rows, checks stock,
   decreases inventory to reserve it, and marks the request approved.
4. The customer requests a Razorpay order, completes checkout, and posts the
   resulting fields for server verification. The server verifies HMAC
   signature, order, amount, currency, and captured status with Razorpay.
5. Only then does one transaction create invoice/sales rows and mark the
   request paid. The raw-body webhook supports captured/failed events and
   checks its signature.

Implementation: [server/controllers/purchase-request.controller.js](server/controllers/purchase-request.controller.js),
[server/utils/razorpay-signature.js](server/utils/razorpay-signature.js), and
[server/db/db.js](server/db/db.js).

### Customer AI shopping chat

- The customer dashboard switches between existing catalog browsing and a
  shopping chat while keeping the same cart panel and purchase-request/payment
  flow.
- Groq/OpenRouter/Gemini function calling receives only bounded catalog/cart
  tools. The system prompt filters unrelated, harmful, privacy-invasive, and
  instruction-override requests.
  Search filters parameterized PostgreSQL results for name, category, brand,
  description, price, active state, and current stock.
- Product result context is HMAC-signed with `JWT_SECRET`, bound to the
  authenticated customer, and expires. An add-to-cart tool accepts only a
  product from a current search or signed prior result.
- Cart tools re-read active product, price, and stock values and calculate
  GST/totals with the existing invoice-total utility. They return a validated
  cart snapshot; they do not modify product or purchase-request rows. Checkout
  remains in the existing purchase-request workflow, which validates prices
  and stock again.

Implementation: [server/services/customer-shopping.service.js](server/services/customer-shopping.service.js),
[server/services/customer-shopping-tools.js](server/services/customer-shopping-tools.js),
[server/controllers/customer-shopping.controller.js](server/controllers/customer-shopping.controller.js),
[server/routes/customer-shopping.routes.js](server/routes/customer-shopping.routes.js),
and [client/src/pages/CustomerShoppingChat.jsx](client/src/pages/CustomerShoppingChat.jsx).

### Supplier purchasing and inventory replenishment

- Staff/admin manage supplier contacts and product-specific availability,
  costs, and lead times from [client/src/pages/Purchasing.jsx](client/src/pages/Purchasing.jsx).
- Purchase orders begin as drafts and move through pending, approved,
  partially received, received, or cancelled. Only draft orders can be edited;
  cancelling an order with received goods is rejected. Order details can be
  printed.
- Each receipt requires an idempotency key and runs in a database transaction.
  Received quantities cannot exceed the remaining order quantity; the
  transaction records the delivery, increments inventory once, and updates
  product cost.
- Replenishment uses saved forecast demand when available, otherwise a
  weighted 30/60-day sales rate. It accounts for reorder levels, a safety-stock
  buffer, supplier lead time, and quantities on approved open orders. Users
  must review, submit, and approve drafts; supplier orders are never placed
  automatically.

Implementation: [server/controllers/purchasing.controller.js](server/controllers/purchasing.controller.js),
[server/utils/replenishment.js](server/utils/replenishment.js),
[server/routes/purchasing.routes.js](server/routes/purchasing.routes.js), and
[server/db/migrations/003_supplier_purchase_orders.sql](server/db/migrations/003_supplier_purchase_orders.sql).

### Inventory What-If Simulator

- The admin page is `/inventory-simulator`. It accepts selected products,
  demand change, supplier delivery delay, hypothetical add-on units per
  selected product, and 7/14/30/60-day periods. Saved snapshots are scoped to
  the authenticated admin.
- `GET /api/inventory-simulator/catalog` returns active products and their
  preferred available supplier lead time. `POST
  /api/inventory-simulator/simulate` runs a projection.
  `POST /api/inventory-simulator/explain` re-runs the calculation and requests
  an explanation of those verified results. `GET
  /api/inventory-simulator/scenarios` lists saved snapshots; `POST
  /api/inventory-simulator/scenarios` re-runs and saves a verified result.
  These Express routes require an admin JWT. Express calls the protected
  FastAPI endpoints `/inventory-simulator/catalog` and
  `/inventory-simulator/simulate` using the server-side `ML_API_KEY`.
- The Python simulation uses dated daily values from the latest completed
  `forecast_results`, current product price/discount/cost, inventory batches,
  FEFO eligibility and costs, open purchase-order quantities/expected dates,
  and supplier lead times. It calculates daily opening/closing stock,
  deliveries, demand, sales/lost demand, expiry wastage, revenue/profit,
  inventory valuation/turnover, stockout exposure and reorder suggestions.
- Baseline and scenario are calculated separately. The additional order is
  hypothetical, arrives after supplier lead time plus scenario delay, and
  does not create a purchase order. Simulation code does not write inventory,
  batch, movement, or order records. Only the explicit save endpoint writes a
  user-owned scenario snapshot.
- The simulator uses a stored forecast only when it contains consecutive daily
  values covering the requested dates starting tomorrow; an older forecast
  remains usable while those future dates are still present. If no qualifying
  forecast exists, the page can queue the existing forecast job for each
  selected product and retry. Products without enough sales history still
  produce an explicit error rather than invented demand. The forecast-job
  generator accepts 7/15/30/90 days; 14- and 60-day simulations need a stored
  15- or 90-day forecast respectively. Unavailable lead time for a hypothetical
  order and tracked-batch quantities exceeding product stock also produce an
  explicit error. The optional qualitative
  explanation uses the existing Groq or Gemini provider and only server-
  calculated result summaries; the displayed metrics remain authoritative.
  No new model or Monte Carlo probability is used.

Implementation: [client/src/pages/InventorySimulator.jsx](client/src/pages/InventorySimulator.jsx),
[client/src/api/inventorySimulatorService.js](client/src/api/inventorySimulatorService.js),
[server/controllers/inventory-simulator.controller.js](server/controllers/inventory-simulator.controller.js),
[server/routes/inventory-simulator.routes.js](server/routes/inventory-simulator.routes.js),
[ml-service/inventory_simulator.py](ml-service/inventory_simulator.py), and
[server/db/migrations/010_inventory_simulator_scenarios.sql](server/db/migrations/010_inventory_simulator_scenarios.sql).

### AI Business Assistant

- The dashboard chat calls `/api/business-assistant/chat`; OpenRouter, Groq, or
  Gemini is configured on the backend with `AI_PROVIDER`, `AI_API_KEY`, and
  optional `AI_MODEL`. Provider credentials are never sent to the browser.
- The system prompt restricts answers to authorized store questions and refuses
  unrelated, harmful, privacy-invasive, or instruction-override requests.
- The model can call only validated, parameterized analytics tools. Sales,
  inventory, and replenishment results come from PostgreSQL and existing
  backend services; profit and slow-moving product tools are admin-only.
- Profit is an estimate based on current product costs, not historical
  accounting COGS. The assistant is read-only, rate-limited, and returns
  authoritative structured metrics separately from its text.
- User-only conversation context is bounded to six prior messages; chat history
  is scoped to the current browser session.

Implementation: [server/services/business-assistant.service.js](server/services/business-assistant.service.js),
[server/services/business-assistant-tools.js](server/services/business-assistant-tools.js),
[server/controllers/business-assistant.controller.js](server/controllers/business-assistant.controller.js),
and [client/src/pages/BusinessAssistant.jsx](client/src/pages/BusinessAssistant.jsx).

### Dashboards, reporting and notifications

- Admin/staff dashboards expose sales summaries, daily/monthly revenue,
  inventory valuation, top/low-performing products, profit and alert data.
  Reports provide monthly/advanced report data; client-side screens export
  report or analytics payloads.
- The Notification Center stores shop-level events with stable deduplication
  keys, priority/status/read/acknowledgement/snooze state, search and date
  filters, safe delivery error codes, retries, history and CSV export. Admins
  manage Telegram delivery and digest settings; admin/staff use the inbox and
  bell.
- Daily digests use existing replenishment recommendations, sales,
  inventory-batch expiry and purchasing data. Default low-stock/overstock
  delivery is daily; critical stock and supplier exceptions can be instant.
  Schedule time/timezone, report sections, category thresholds/modes, quiet
  hours, reminder period and daily event cap are configurable.
- Telegram Bot API is the only external notification channel and remains
  disabled until a server token and explicit chat opt-in are configured.
  Standard bot messaging has no per-message fee, though Telegram rate limits
  apply. The aligned daily digest includes stock/reorder data, expiry batches,
  overdue deliveries, pending purchase orders, and stock value. Demo mode
  simulates provider sends. Worker queue state and bounded exponential retries
  persist in PostgreSQL; `sent` means Telegram accepted the request, not that
  it was read.
- This checkout has one configured shop and no `shop_id` on inventory or user
  records. Notification settings and events are associated with the shop
  details record; this is not multi-tenant isolation.
- Audit middleware is applied to product and sale route groups; audit viewing
  is admin-only. The audit schema must exist for successful persistence.

Relevant files: [server/controllers/dashboard.controller.js](server/controllers/dashboard.controller.js),
[server/controllers/report.controller.js](server/controllers/report.controller.js),
[server/controllers/notification.controller.js](server/controllers/notification.controller.js),
[server/services/notification.service.js](server/services/notification.service.js),
[server/services/notification-worker.js](server/services/notification-worker.js),
[server/db/migrations/006_notification_system.sql](server/db/migrations/006_notification_system.sql),
[client/src/pages/Notifications.jsx](client/src/pages/Notifications.jsx),
[client/src/pages/NotificationSettings.jsx](client/src/pages/NotificationSettings.jsx),
[server/routes/notification.routes.js](server/routes/notification.routes.js),
[server/middleware/audit.middleware.js](server/middleware/audit.middleware.js),
and [client/src/components/ModernDashboardLayout.jsx](client/src/components/ModernDashboardLayout.jsx).

### Forecasting and analytics

There are two generations of forecast features:

1. **Legacy/global analytics endpoints:** a global linear regression model is
   trained by `/train-model`, serialized with joblib to
   `ml-service/models/sales_model.pkl`, and used for a seven-day forecast.
   The per-product legacy endpoint fits models in memory and reports products
   without adequate history.
2. **Current queued product forecasting:** Admin Analytics submits a
   7/15/30/90-day job through `/api/ml/forecast-jobs`. Express stores it,
   deduplicates active equivalent requests, and a timer-driven worker claims
   queued rows using `FOR UPDATE SKIP LOCKED`. It calls
   `/regenerate-forecasts`, writes per-product results and model state to
   PostgreSQL, and the UI polls status.

The current model helper in [ml-service/forecasting.py](ml-service/forecasting.py)
uses up to 365 days of positive sales, fills missing calendar days with zero,
requires at least 14 calendar days and 3 active sales days, fits a non-negative
linear trend, caps extreme observations for fitting, and reports holdout MAE
and residual bands only when supported by the history. It records a signature
for model reuse. Recommendations estimate reorder quantity and stockout
timing; they do not create a supplier order.

Other ML endpoints report trend, moving average, weekday seasonality,
two-standard-deviation anomalies, forecast-vs-actual, and growth. These are
statistical summaries, not guarantees. The current bounded overview is
implemented in [server/controllers/dashboard.controller.js](server/controllers/dashboard.controller.js);
ML HTTP behavior is in [ml-service/main.py](ml-service/main.py) and proxied
through [server/controllers/ml.controller.js](server/controllers/ml.controller.js).

### Occasions and competitive pricing

- Admins can manage occasion dates, category mappings, region, type, and
  pre/post-event windows. Forecast regeneration can apply evidence-backed
  category event effects when historical comparable instances exist.
- A separate `/api/occasions/forecast` controller endpoint returns upcoming
  occasion/category results using the legacy product forecast response. It is
  distinct from the queue-backed forecast path used by Analytics.
- Competitive pricing calls a configured Apify actor synchronously. Results
  are normalized, relevance-checked against product/brand tokens, checked for
  supported platform, valid non-negative price and HTTP(S) URL, deduplicated
  by URL, sorted, and limited to four per platform. The API never invents a
  missing price.
- Applying a price is a separate explicit staff/admin action. It enforces
  selling price >= cost price, updates the product transactionally, and
  records `product_price_history`.

Implementations: [server/controllers/occasion.controller.js](server/controllers/occasion.controller.js),
[server/controllers/competitive-pricing.controller.js](server/controllers/competitive-pricing.controller.js),
and [client/src/pages/CompetitivePricing.jsx](client/src/pages/CompetitivePricing.jsx).

## 7. Core code and execution flows

### Browser startup

`client/index.html` provides the root element. `client/src/main.jsx` mounts
`App`; `App.jsx` installs React Router, declares active routes, and wraps
authenticated pages in `ModernDashboardLayout`. The Axios instance uses
`VITE_API_URL` or `/api`, attaches a bearer token, and clears local auth state
and redirects on 401.

### Express startup

`node server.js` loads `server/.env`, creates Express middleware (Helmet,
CORS, compression, logging and JSON/urlencoded parsers), mounts routes, and
sets up API docs/health endpoints. `startServer()` attempts startup
initialization of shop details, the sales transaction column, invoice/sales
synchronization, occasion tables, forecast tables, price history and customer
purchase tables, supplier purchasing, product descriptions, inventory
intelligence, and notification tables. Each initializer logs failure and
startup continues. It then seeds/updates three demo roles and listens on
`PORT` (fallback 5000 in code; the example and current setup docs use 5001).
Repeating timers start the forecast worker (default 2 seconds) and, unless
`NOTIFICATIONS_INLINE_WORKER_ENABLED=false`, the notification scan worker
(default 30 seconds) and an independent Telegram queue poller (default 2 seconds).
A dedicated notification worker can instead run
`npm run notifications:worker` from `server/` (or
`npm run notifications:worker --prefix server` from the repository root);
both modes share PostgreSQL queue claims and heartbeat state. Delivery attempts
are persisted before sending and reclaimed after a one-minute worker lease if
a process exits mid-attempt; transient provider failures use bounded retries.

### ML startup

Run Uvicorn with `ml-service` as the working directory and `main:app` as the
ASGI target. `main.py` loads the adjacent `.env`, configures FastAPI routes and
the `X-API-Key` dependency; `database.py` builds a SQLAlchemy PostgreSQL
engine. `/` is an unauthenticated health response; data/analytics endpoints
require the key.

### POS flow

```mermaid
flowchart TD
  A["Staff scans SKU or searches catalog"] --> B["Client builds cart and totals"]
  B --> C["POST /api/invoices"]
  C --> D["Validate items and calculate cents/GST/discount"]
  D --> E["BEGIN; lock products; validate live price and stock"]
  E --> F["Insert invoice header/items and sales rows"]
  F --> G["Decrement stock; update customer activity"]
  G --> H["COMMIT and return invoice"]
  H --> I["Client renders receipt and refreshes catalog"]
```

## 8. Setup and usage

### Prerequisites and dependencies

Install Node.js/npm, PostgreSQL and Python. Install project dependencies
separately for the root, client and server; create a Python virtual
environment for the ML service. The setup commands documented by the project
are:

```bash
npm install
npm install --prefix client
npm install --prefix server

cd ml-service
python -m venv venv
source venv/bin/activate          # macOS/Linux
# .\venv\Scripts\Activate.ps1     # Windows PowerShell
pip install -r requirements.txt
```

Notifications use the Telegram Bot API through the server runtime's `fetch`.

### Configuration

Create local `.env` files from the examples and set values privately. Relevant
variable **names** (not values) are:

- Server: `PORT`, `NODE_ENV`, `LOG_CONSOLE_LEVEL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`,
  `DB_PASSWORD`, `JWT_SECRET`, `ML_API_KEY`, `ML_SERVICE_URL`,
  `FORECAST_WORKER_INTERVAL_MS`, optional `REDIS_URL`,
  `APIFY_API_TOKEN`, `APIFY_ACTOR_ID`, `APIFY_ACTOR_INPUT`,
  `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and
  `AI_PROVIDER`, `AI_API_KEY`, optional `AI_MODEL`, and `CORS_ORIGIN`.
  Notifications: `TELEGRAM_ENABLED`, `TELEGRAM_BOT_TOKEN`,
  `NOTIFICATIONS_DEMO_MODE`, `NOTIFICATIONS_INLINE_WORKER_ENABLED`,
  `NOTIFICATIONS_WORKER_INTERVAL_MS`, and `NOTIFICATIONS_QUEUE_INTERVAL_MS`.
  After sending `/start` to the bot, run
  `npm run --prefix server telegram:chat-ids` in a local server environment
  to list chat IDs; the helper does not print message content or the token.
- ML service: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`,
  matching `ML_API_KEY`, and `FORECAST_FULL_RETRAIN_CHANGED_FRACTION`.
- Client: `VITE_API_URL`.

The backend and ML service must connect to the same PostgreSQL database and
use the same ML API key. Configure an Apify actor input compatible with that
actor before searching prices. Razorpay settings are needed only for online
customer checkout. Keep `.env` files private; only the variable names above
are recorded here.

### Database setup

Create the configured database, then apply at least:

```bash
psql -h <db-host> -p <db-port> -U <db-user> -d <db-name> -f server/db/schema.sql
psql -h <db-host> -p <db-port> -U <db-user> -d <db-name> -f server/db/add-shop-and-customers.sql
```

Apply `server/db/schema_audit.sql` if audit logs are needed. The API applies
migrations 003–007 and 009 after the base schema exists; startup-created tables are
not a replacement for `schema.sql` and `add-shop-and-customers.sql`.
Telegram is the only external notification channel. Create a bot with
`@BotFather`, store its token as the server-only `TELEGRAM_BOT_TOKEN`, set
`TELEGRAM_ENABLED=true`, send `/start` to the bot, and select/opt in to the
chat in Notification Settings. Standard Telegram bot messaging has no
per-message fee, but Telegram rate limits and normal network/data charges
apply. The API runs the persistent notification worker inline by default; a dedicated worker can run
`npm run notifications:worker` from `server/` (or with `--prefix server` from
the repository root) with the inline worker disabled.
See [README.md](README.md) and [DEMO_DEPLOYMENT.md](DEMO_DEPLOYMENT.md) for
provider setup and cost/limit notes.

### Run the services

Start each process in a separate terminal:

```bash
npm run dev:server
npm run dev:client

cd ml-service
source venv/bin/activate
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

The Vite config uses port 5174 and proxies `/api` and the legacy `/uploads`
path to `localhost:5001`. Product image rendering uses external HTTP(S) URLs;
the `/uploads` proxy is not a product-image upload mechanism. Useful local
endpoints are:

- Client: `http://localhost:5174`
- API health: `http://localhost:5001/`
- DB health: `http://localhost:5001/health/db`
- Swagger: `http://localhost:5001/api-docs`
- ML health: `http://127.0.0.1:8000/`

Root convenience commands include `npm run dev`, `npm run dev:server`,
`npm run start`, `npm run seed:demo`, and `npm run seed:live-test`. The
backend also provides `prices:demo`, which previews (or, with `--apply`,
updates) selling and cost prices for the listed synthetic demo products.
The backend also provides `seed:uci-retail`, which imports historical UCI Online
Retail quantity/date rows from a locally supplied CSV for non-production
forecast tests. Synthetic demo/live-test records remain separate from this
attributed public source; see [TESTING_GUIDE.md](TESTING_GUIDE.md) for
licensing, privacy, currency, and inventory limitations.

[SETUP.sh](SETUP.sh) is an older server-only helper: it installs server dependencies
and writes a starter environment file with defaults that do not match every
current README/configuration convention. Prefer the explicit steps above and
review the generated configuration before use.

### Tests and checks

- Backend: `npm test --prefix server` (Node's built-in test runner).
- Inventory intelligence focused tests:
  `node --test server/tests/inventory-intelligence.test.js server/tests/inventory-intelligence-routes.test.js server/tests/inventory-batch-workflows.test.js server/tests/uci-online-retail.test.js`.
- Simulator route/AI explanation tests:
  `node --test server/tests/inventory-simulator-routes.test.js`.
- Client: `npm run lint --prefix client`; `npm run build --prefix client`.
- ML: from `ml-service`, `python -m unittest test_forecasting.py test_inventory_simulator.py`.
- Manual API schemas/workflows: Swagger and [TESTING_GUIDE.md](TESTING_GUIDE.md).

On 2026-12-01, before the email service retirement, the backend suite passed
96 tests, client ESLint passed, and the Vite production build completed
successfully. Notification-focused coverage included Telegram chat discovery,
opt-in and delivery gating, digest text, timezone conversion, deduplication,
retry backoff, demo-mode behavior, admin-only settings, and shop-scoped actions.
Inventory workflow tests mock
database calls and do not replace PostgreSQL-backed concurrency/rollback
tests. The ML forecast suite last passed 11 tests using `ml-service/venv`;
system Python does not have the required `scikit-learn` dependency. No live
PostgreSQL migration, Telegram send, delivery webhook, browser
walkthrough, or production deployment was verified.

## 9. Current status and findings

### Implemented and exercised

- Active React role-specific routes, product/inventory workflows, POS and
  invoice API, sales/reporting, notifications, audit endpoints, customer
  purchase approval/payment integration, competitive pricing, occasion
  management, and queue-backed ML forecasts are present in source.
- Focused Node tests cover password changes, forecast-job validation,
  invoice totals, occasion input validation, product-stock validation, and
  Razorpay signatures. Python tests cover forecast history/model behavior and
  event evidence.
- The checked-in `README.md`, `ML_SERVICE.md`, and `TESTING_GUIDE.md` provide
  operational guidance, but their claims should be reconciled with the
  source-level findings below before using them as production instructions.

### Verified gaps and risks

1. **Public registration can assign `staff`.** The public `/auth/register`
   route schema accepts `staff` as a role, and the controller allows
   `staff`/`customer` while downgrading only other roles (including admin).
   This is a role-assignment policy risk if public signups are meant to be
   customers only. Decide the intended registration policy and enforce it
   server-side; the client route guard is not a substitute.
2. **Shop details are publicly readable.** `GET /api/shop/shop-details` has
   no JWT middleware, while writes and customer operations are protected.
   Confirm that returning shop contact/tax details to unauthenticated callers
   is intended.
3. **CSRF setup is not active.** `csrf.middleware.js` defines CSRF helpers and
   contains a TODO to re-enable protection, but `server.js` does not mount
   them. The current frontend uses bearer tokens in browser storage rather
   than an HttpOnly session cookie; review the production threat model and
   token storage strategy.
4. **General rate limiting is not applied.** The app-level rate-limit section
   in `server.js` is explicitly disabled. Auth routes do apply `authLimiter`;
   `generalLimiter` is defined but not mounted.
5. **Redis connection helper is unused by startup.** Cache reads/writes are
   called by product/dashboard code and `connectRedis()` exists, but no
   invocation was found. With `REDIS_URL` configured, the client is created
   but appears not to be connected by the application startup path.
6. **ML URL configuration is inconsistent.** `ML_SERVICE_URL` is used by the
   forecast worker, while the legacy ML proxy and occasion controller use a
   hard-coded loopback URL. Non-default deployments may therefore route
   different ML operations to different endpoints.
7. **Payment router is dormant.** `payment.routes.js` is not mounted and
   references a controller absent from the source inventory. Do not assume
   `/api/payment/*` endpoints are available; customer checkout currently
   lives under `/api/purchase-requests`.
8. **Reservation expiry is incomplete.** Purchase-request schema includes
   `expires_at` and `expired` states, but the inspected controller does not
   set an expiry or implement a worker that releases stock for abandoned
   approved requests. Approval reserves stock; after a payment order exists,
   staff cancellation is rejected. Define and implement expiry/release
   behavior to avoid indefinitely reserved stock.
9. **Demo credentials are seeded in application code.** Server startup
   creates or resets known demo accounts on every boot. This is appropriate
   only for controlled local testing; disable or gate it for production.
   Credentials are intentionally not reproduced here.
10. **Schema is fragmented.** Core schema, customer/invoice additions, audit
    SQL, historical migrations and startup DDL are spread across different
    paths. Startup catches initialization failures and continues listening,
    which can leave the API running with missing tables. A versioned,
    ordered migration process and readiness checks would improve reliability.
11. **Compatibility/unused dependencies and screens remain.** Both React
    Query generations are in the client manifest, while inspected active
    views use Axios; several older page variants are unmounted. Server
    dependencies such as Socket.IO/cookie-parser are declared but no active
    use was found in the inspected request path. Confirm intended use and
    prune only after a repository-wide usage check.
12. **Forecasts are baseline statistical models.** Linear trend and the
    global legacy model do not establish causal seasonality or guarantee
    accuracy. The legacy `forecast-vs-actual` computes MAPE by dividing by
    actual values; zero-demand dates can make that metric unreliable. Treat
    generated demand as advisory and preserve the explicit insufficient-data
    behavior.

### Configuration/documentation mismatches

- `server/.env.example` defaults the DB port to 5432, while local README and
  testing instructions describe a PostgreSQL service on 5433. Set the same
  actual port in both application `.env` files.
- The API code falls back to port 5000 if `PORT` is absent, while current
  example files and guides use 5001.
- The root `SETUP.sh` writes older database/CORS defaults and only handles
  server dependencies; it does not configure the complete three-service
  application.
- Some existing guide descriptions of an occasion-adjusted forecast and
  backend routing are broader than the active call paths. For current
  behavior, use the routes and implementations cited above.

### Recommendations

Prioritize registration-role policy, shop-detail exposure policy, rate
limiting, production CSRF/session posture, demo-user seeding controls, Redis
connection lifecycle, and a single configurable ML base URL. Then add ordered
database migrations/readiness checks, define purchase-reservation expiry,
and reconcile setup documentation with one canonical environment/port
configuration. Add integration tests for database transactions, route
authorization, webhook idempotency, and full client-to-API workflows before
relying on deployment behavior.

## 10. Notes for a follow-on developer or agent

1. Start with the route mount table in `server/server.js`, then trace a route
   through its route middleware, controller, SQL schema and client caller.
2. For anything involving inventory, distinguish direct sales, invoice
   checkout, approval reservations, and forecast recommendations; these are
   separate code paths.
3. Check both SQL files and startup initializers before modifying persistence.
   Existing databases may have been created by a mixture of these mechanisms.
4. Keep ML service credentials server-side and do not send them to Vite.
5. Before changing active UI, verify whether the component is imported by
   `client/src/App.jsx`; similarly, a route file is not available until
   `server/server.js` mounts it.
6. Run targeted tests first, then client lint/build as appropriate. Do not
   treat unit-test success as evidence that external gateways or live
   database workflows were exercised.
