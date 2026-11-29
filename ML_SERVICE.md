# IntelliStock ML service

The ML service is a Python FastAPI application in `ml-service/`. It reads
sales and product data from the same PostgreSQL database as the backend and
returns forecasting and analytics data. It does not own application
authentication or write business data.

## Responsibilities

- Load sales history from PostgreSQL with SQLAlchemy
- Aggregate sales into daily demand series
- Train and persist a scikit-learn linear regression model
- Generate seven-day global and per-product forecasts
- Generate daily per-product forecasts asynchronously from Analytics requests
- Reuse product models when the relevant sales dataset is unchanged
- Apply event adjustments only when comparable category/event sales support them
- Calculate trend, moving average, seasonality, anomaly, growth, and
  forecast-vs-actual metrics
- Enforce `X-API-Key` authentication on all data and analytics endpoints

The Express backend calls these endpoints and exposes them through its
protected `/api/ml` routes. Direct browser calls to the ML service are not
required.

## Setup

```bash
cd ml-service
python -m venv venv
source venv/bin/activate              # macOS/Linux
# .\venv\Scripts\Activate.ps1         # Windows PowerShell
pip install -r requirements.txt
```

Create `.env` from `.env.example`:

```env
DB_USER=your_postgres_user
DB_PASSWORD=
DB_HOST=127.0.0.1
DB_PORT=5433
DB_NAME=intellistock_db
ML_API_KEY=use-a-long-random-shared-key
FORECAST_FULL_RETRAIN_CHANGED_FRACTION=0.35
```

An empty password works only when PostgreSQL is configured for local trust
authentication. The backend `ML_API_KEY` must match this value exactly.

Start the service:

```bash
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

Health check:

```bash
curl http://127.0.0.1:8000/
```

Authenticated example:

```bash
curl -H "X-API-Key: YOUR_ML_API_KEY" \
  http://127.0.0.1:8000/sales-data
```

## Endpoint reference

Every endpoint below except `/` requires `X-API-Key`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Service health message |
| GET | `/sales-data` | Row count and first sales rows |
| POST | `/train-model` | Train and save the global model |
| GET | `/forecast` | Seven-day aggregate demand forecast |
| GET | `/product-forecast` | Seven-day forecast for each active product |
| POST | `/regenerate-forecasts` | Internal queued forecast generation with selected horizon/product |
| GET | `/trend-analysis` | Linear-regression slope and Growing/Declining/Stable label |
| GET | `/moving-average` | Seven-day smoothed sales series |
| GET | `/seasonality-analysis` | Day/month sales seasonality summaries |
| GET | `/anomaly-detection` | Unusual sales observations |
| GET | `/forecast-vs-actual` | Compares forecast values with observed demand |
| GET | `/growth-rate` | Sales growth calculation |

The exact response payloads can also be inspected through the backend Swagger
documentation and the implementation in `ml-service/main.py`.

## Training and forecast behavior

### Global model

`POST /train-model` loads all sales quantities ordered by `sale_date`,
aggregates them by date, creates a sequential `day_number`, and fits
`sklearn.linear_model.LinearRegression`. The fitted model is saved to
`ml-service/models/sales_model.pkl`. Training fails with HTTP 422 when there
is no sales data.

`GET /forecast` loads that saved model, rebuilds the daily series to locate
the latest day number, predicts the next seven sequential days, and clamps
negative predictions to zero. Training must happen before forecasting.

### Legacy product forecast

`GET /product-forecast` loops over active products and trains an in-memory
linear regression for each product with at least three days containing sales.
Products with fewer than three history points are returned in
`metadata.insufficient_products`, not assigned an invented forecast.
Forecast metadata includes history points, confidence, generated time, and
the number of sufficient products.

### Analytics forecast regeneration

The Analytics page does not download the full sales history or use a
fixed-growth projection. It requests a bounded Express analytics overview and
uses the database-backed forecast job queue for predictions:

1. The client posts a horizon (`7`, `15`, `30`, or `90` days), an optional
   product ID, and an optional full-retrain request to `/api/ml/forecast-jobs`.
2. Express records a queued job and returns its ID immediately. A worker
   claims queued work with `FOR UPDATE SKIP LOCKED`; ordinary application
   requests remain available while inference runs.
3. The worker calls the internal `POST /regenerate-forecasts` endpoint using
   `X-API-Key`, then persists results and model metadata in PostgreSQL.
4. The UI polls `/api/ml/forecast-jobs/latest` for status and displays the
   latest completed predictions while new work is running.

The internal endpoint fits a non-negative daily linear trend after zero-filling
calendar gaps. It requires at least 14 calendar days and 3 sale days, and
returns an explicit insufficient-data reason otherwise. Missing or invalid
quantities are excluded from model input; original sale records are not
modified. Extreme values are winsorized only for model fitting. Holdout MAE
and empirical residual bounds are returned only when the sample supports
them; no confidence percentage is inferred.

Per-product model parameters and dataset signatures are stored in
`forecast_model_state`. A model is reused when its recent history signature
and rolling-window start are unchanged. New/changed products are recalculated;
the changed-product fraction can trigger a full recalculation. Set
`FORECAST_FULL_RETRAIN_CHANGED_FRACTION` (default `0.35`, clamped to
`0.01..1.0`) to change that threshold. Users can request a full retraining
explicitly; Express requires a separate confirmation flag for that request.

Configure the backend worker in `server/.env`:

```env
ML_SERVICE_URL=http://127.0.0.1:8000
ML_API_KEY=the-same-secret-as-the-ML-service
FORECAST_WORKER_INTERVAL_MS=2000
```

Configure the model recalculation threshold in `ml-service/.env`:

```env
FORECAST_FULL_RETRAIN_CHANGED_FRACTION=0.35
```

The backend creates `forecast_model_state`, `forecast_jobs`, and
`forecast_results` at startup. Forecast job states are `queued`, `running`,
`completed`, `failed`, and `cancelled`. Only queued jobs can be cancelled.
Duplicate active jobs with the same dataset and request configuration are
deduplicated. Configure and run the Express worker for the queue to process
jobs.

Upcoming festivals, holidays, promotions, and local events are stored in
`occasions`, with region, category mappings, and configurable pre/post-event
windows. A region-specific event is only considered when it matches the shop's
configured city or state. Event adjustments require at least two comparable
historical occurrences with sufficient event and baseline sales days; otherwise
the forecast remains unadjusted and the result records that there was not
enough evidence. Actual sales are never adjusted.

The Express routes also expose:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/analytics/overview?range=7d` | Bounded daily trend, period comparison, category/product demand, payment mix, and inventory counts |
| PATCH | `/api/products/:id/stock` | Apply an explicit non-negative stock quantity with stale-write protection (staff/admin) |
| GET | `/api/ml/forecast-products?search=...` | Search active products for an optional forecast target |
| POST | `/api/ml/forecast-jobs` | Queue generation; full retraining requires `confirmed: true` |
| GET | `/api/ml/forecast-jobs/latest` | Latest job, freshness, completed forecast results, and recommendations |
| GET | `/api/ml/forecast-jobs/:jobId` | Lightweight job status; pass `?include_forecasts=true` for up to 100 completed results |
| POST | `/api/ml/forecast-jobs/:jobId/cancel` | Cancel a queued job |

The Analytics stock-processing action only updates inventory after a user
enters a quantity and clicks **Apply stock**. The update includes the stock
value originally displayed; if inventory changed in another workflow in the
meantime, the API responds with a conflict and the current quantity instead
of overwriting it. It does not create a supplier purchase order.

### Analytics interpretation

- Trend uses the regression slope of daily total quantity. Values above `0.5`
  are growing, below `-0.5` are declining, and values in between are stable.
- Moving average smooths short-term daily variation.
- Seasonality groups demand by calendar periods available in the endpoint
  implementation.
- Anomaly detection identifies observations that differ materially from the
  normal sales pattern.
- Forecast-vs-actual and growth-rate endpoints are analytical comparisons;
  they do not mutate inventory or prices.

These are lightweight baseline models intended for operational insight. They
are not a guarantee of future demand and should be reviewed with stock,
occasion, expiry, and business context.

## Backend integration

Configure the backend with the same key:

```env
ML_API_KEY=the-exact-same-value-as-ml-service
```

The backend ML controller sends `X-API-Key` and proxies training, forecast,
trend, moving average, seasonality, anomaly, growth, and comparison requests.
If the key is missing or different, the ML service returns HTTP 500 for
missing configuration or HTTP 401 for an invalid request key.

## Data requirements and failures

The service needs:

- A reachable PostgreSQL database
- Existing `sales` data for training and analytics
- An active `products` table for product forecasts
- Correct date and quantity values

Expected failures include no sales data (HTTP 422), no active products
(HTTP 422), missing model before training (HTTP 404), invalid API key
(HTTP 401), and database/configuration errors. The service does not silently
manufacture demand values.

## Model files and maintenance

The generated model is stored at `models/sales_model.pkl`. Retrain after
loading a new seed dataset or after a meaningful amount of new sales data.
Do not commit credentials. Keep the model artifact local or store it in the
deployment artifact registry if production deployment requires persistence.
