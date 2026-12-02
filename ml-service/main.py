import os
import hashlib
from pathlib import Path
from typing import Optional, Dict, Any, List
from datetime import date, datetime, timedelta, timezone

from dotenv import load_dotenv

env_path = Path(__file__).parent / ".env"
load_dotenv(dotenv_path=env_path)

from fastapi import FastAPI, HTTPException, Header, Depends
from pydantic import BaseModel
import pandas as pd
import numpy as np
import joblib
from sklearn.linear_model import LinearRegression
from sqlalchemy import text

from database import engine
from forecasting import (
    eligible_for_forecast,
    forecast_history_signature,
    forecast_history_start,
    forecast_product,
    estimate_historical_event_effect,
)
from inventory_simulator import simulate_inventory

app = FastAPI(title="IntelliStock ML Service")

MODEL_PATH = Path("models") / "sales_model.pkl"

ML_API_KEY = os.getenv("ML_API_KEY")


def require_api_key(x_api_key: Optional[str] = Header(default=None, alias="X-API-Key")):
    if not ML_API_KEY:
        raise HTTPException(status_code=500, detail="ML_API_KEY is not configured")
    if not x_api_key or x_api_key != ML_API_KEY:
        raise HTTPException(status_code=401, detail="Invalid or missing API key")
    return x_api_key


# ── Health check ──────────────────────────────────────────────────────────────
@app.get("/")
def root():
    return {"message": "IntelliStock ML Service Running"}

@app.get("/health")
@app.head("/health")
def health():
    return {"status": "ok", "service": "orvix-ml"}


class InventorySimulationRequest(BaseModel):
    product_ids: List[int]
    horizon_days: int
    demand_change_percent: float = 0
    delivery_delay_days: int = 0
    additional_order_quantity: int = 0


@app.get("/inventory-simulator/catalog")
def inventory_simulator_catalog(_auth=Depends(require_api_key)):
    products = pd.read_sql(
        text(
            """
            SELECT p.id, p.name, p.sku, p.category, p.stock_quantity,
                   p.reorder_level, p.cost_price, p.selling_price,
                   p.discount_percentage, lead.lead_time_days
            FROM products p
            LEFT JOIN LATERAL (
              SELECT COALESCE(sp.lead_time_days, supplier.lead_time_days) AS lead_time_days,
                     sp.unit_cost AS supplier_unit_cost
              FROM supplier_products sp
              JOIN suppliers supplier ON supplier.id = sp.supplier_id
              WHERE sp.product_id = p.id AND sp.available = TRUE
              ORDER BY sp.unit_cost, COALESCE(sp.lead_time_days, supplier.lead_time_days)
              LIMIT 1
            ) lead ON TRUE
            WHERE p.is_active = TRUE
            ORDER BY p.category NULLS LAST, p.name, p.id
            LIMIT 5000
            """
        ),
        engine,
    )
    product_rows = products.to_dict(orient="records")
    categories = sorted({
        str(product["category"]).strip()
        for product in product_rows
        if product.get("category") and str(product["category"]).strip()
    })
    return {"products": product_rows, "categories": categories}


@app.post("/inventory-simulator/simulate")
def run_inventory_simulation(
    request: InventorySimulationRequest,
    _auth=Depends(require_api_key),
):
    if not request.product_ids or len(request.product_ids) > 100:
        raise HTTPException(
            status_code=422,
            detail="Select between 1 and 100 products for simulation.",
        )
    if len(set(request.product_ids)) != len(request.product_ids) or any(
        product_id <= 0 for product_id in request.product_ids
    ):
        raise HTTPException(status_code=422, detail="Product identifiers must be unique positive integers.")
    if request.horizon_days not in (7, 14, 30, 60):
        raise HTTPException(status_code=422, detail="horizon_days must be 7, 14, 30, or 60.")
    if (
        not np.isfinite(request.demand_change_percent)
        or request.demand_change_percent < -100
        or request.demand_change_percent > 1000
        or request.delivery_delay_days < 0
        or request.delivery_delay_days > 3650
        or request.additional_order_quantity < 0
        or request.additional_order_quantity > 2147483647
    ):
        raise HTTPException(status_code=422, detail="Scenario controls are outside supported limits.")

    as_of_value = pd.read_sql(
        text("SELECT CURRENT_DATE AS as_of"),
        engine,
    ).iloc[0]["as_of"]
    as_of = pd.Timestamp(as_of_value).date()
    products = pd.read_sql(
        text(
            """
            SELECT p.id, p.name, p.sku, p.category, p.stock_quantity,
                   p.reorder_level, p.expiry_date, p.cost_price, p.selling_price,
                   p.discount_percentage, lead.lead_time_days,
                   lead.supplier_unit_cost
            FROM products p
            LEFT JOIN LATERAL (
              SELECT COALESCE(sp.lead_time_days, supplier.lead_time_days) AS lead_time_days,
                     sp.unit_cost AS supplier_unit_cost
              FROM supplier_products sp
              JOIN suppliers supplier ON supplier.id = sp.supplier_id
              WHERE sp.product_id = p.id AND sp.available = TRUE
              ORDER BY sp.unit_cost, COALESCE(sp.lead_time_days, supplier.lead_time_days)
              LIMIT 1
            ) lead ON TRUE
            WHERE p.is_active = TRUE AND p.id = ANY(:product_ids)
            ORDER BY p.name, p.id
            """
        ),
        engine,
        params={"product_ids": request.product_ids},
    ).to_dict(orient="records")
    if len(products) != len(request.product_ids):
        raise HTTPException(status_code=404, detail="One or more selected products are unavailable.")

    product_ids = [int(product["id"]) for product in products]
    forecast_rows = pd.read_sql(
        text(
            """
            SELECT r.product_id, r.daily_values, r.generated_at, r.method
            FROM forecast_results r
            JOIN forecast_jobs j ON j.id = r.job_id AND j.status = 'completed'
            WHERE r.product_id = ANY(:product_ids)
              AND r.horizon_days >= :horizon_days
            ORDER BY r.product_id, r.generated_at DESC, r.job_id DESC
            """
        ),
        engine,
        params={
            "product_ids": product_ids,
            "horizon_days": request.horizon_days,
        },
    ).to_dict(orient="records")
    forecasts = {}
    forecast_metadata = {}
    for row in forecast_rows:
        product_id = int(row["product_id"])
        if product_id in forecasts:
            continue
        daily_values = row["daily_values"] or []
        if len(daily_values) < request.horizon_days:
            continue
        selected_values = daily_values[:request.horizon_days]
        try:
            forecast_dates = [
                date.fromisoformat(str(value["date"])[:10])
                for value in selected_values
            ]
        except (KeyError, TypeError, ValueError):
            continue
        if any(
            forecast_dates[index] != as_of + timedelta(days=index + 1)
            for index in range(request.horizon_days)
        ):
            continue
        forecasts[product_id] = selected_values
        forecast_metadata[product_id] = {
            "generated_at": row["generated_at"].isoformat()
            if hasattr(row["generated_at"], "isoformat") else str(row["generated_at"]),
            "method": row["method"],
        }

    missing_forecasts = [
        product["name"]
        for product in products
        if int(product["id"]) not in forecasts
    ]
    if missing_forecasts:
        names = ", ".join(missing_forecasts[:5])
        raise HTTPException(
            status_code=422,
            detail=(
                f"No current stored forecast covers {request.horizon_days} days "
                f"for: {names}. Generate a current forecast first."
            ),
        )
    for product in products:
        metadata = forecast_metadata[int(product["id"])]
        product["forecast_generated_at"] = metadata["generated_at"]
        product["forecast_method"] = metadata["method"]

    batches = pd.read_sql(
        text(
            """
            SELECT id, product_id, expiry_date, received_at,
                   quantity_remaining, unit_cost
            FROM inventory_batches
            WHERE product_id = ANY(:product_ids) AND quantity_remaining > 0
            ORDER BY product_id, expiry_date ASC NULLS LAST, received_at, id
            """
        ),
        engine,
        params={"product_ids": product_ids},
    )
    batch_map = {
        product_id: rows.drop(columns=["product_id"]).to_dict(orient="records")
        for product_id, rows in batches.groupby("product_id")
    } if not batches.empty else {}

    incoming = pd.read_sql(
        text(
            """
            SELECT poi.product_id,
                   (poi.quantity - poi.received_quantity)::integer AS quantity_remaining,
                   COALESCE(
                     po.expected_delivery_date,
                     po.created_at::date
                       + COALESCE(sp.lead_time_days, supplier.lead_time_days)
                   ) AS expected_delivery_date,
                   poi.unit_cost
            FROM purchase_order_items poi
            JOIN purchase_orders po ON po.id = poi.purchase_order_id
            LEFT JOIN suppliers supplier ON supplier.id = po.supplier_id
            LEFT JOIN supplier_products sp
              ON sp.supplier_id = po.supplier_id AND sp.product_id = poi.product_id
            WHERE poi.product_id = ANY(:product_ids)
              AND po.status IN ('pending', 'approved', 'partially_received')
              AND poi.quantity > poi.received_quantity
            ORDER BY poi.product_id, expected_delivery_date, po.id, poi.id
            """
        ),
        engine,
        params={"product_ids": product_ids},
    )
    incoming_map = {
        product_id: rows.drop(columns=["product_id"]).to_dict(orient="records")
        for product_id, rows in incoming.groupby("product_id")
    } if not incoming.empty else {}

    try:
        return simulate_inventory(
            products,
            forecasts,
            batch_map,
            incoming_map,
            horizon_days=request.horizon_days,
            as_of=as_of,
            demand_change_percent=request.demand_change_percent,
            delivery_delay_days=request.delivery_delay_days,
            additional_order_quantity=request.additional_order_quantity,
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


# ── Sales data preview ────────────────────────────────────────────────────────
@app.get("/sales-data")
def get_sales_data(_auth=Depends(require_api_key)):
    query = """
        SELECT product_id, quantity, total_amount, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)
    return {
        "rows": len(df),
        "preview": df.head().to_dict(orient="records")
    }


# ── Train model (POST — triggers a state change) ──────────────────────────────
@app.post("/train-model")
def train_model(_auth=Depends(require_api_key)):
    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available to train on")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()
    daily_sales["day_number"] = np.arange(len(daily_sales))

    X = daily_sales[["day_number"]]
    y = daily_sales["quantity"]

    model = LinearRegression()
    model.fit(X, y)

    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, MODEL_PATH)

    return {
        "message": "Model trained and saved successfully",
        "data_points": len(daily_sales)
    }


# ── 7-day sales forecast ──────────────────────────────────────────────────────
@app.get("/forecast")
def forecast(_auth=Depends(require_api_key)):
    if not MODEL_PATH.exists():
        raise HTTPException(
            status_code=404,
            detail="Model not trained yet. POST to /train-model first."
        )

    try:
        model = joblib.load(MODEL_PATH)
    except (EOFError, ValueError) as exc:
        raise HTTPException(status_code=500, detail=f"Failed to load model: {exc}")

    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available for forecasting")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()
    last_day_number = len(daily_sales) - 1

    future_days = np.arange(last_day_number + 1, last_day_number + 8).reshape(-1, 1)
    predictions = model.predict(future_days)

    return {
        "next_7_days_forecast": [round(max(0, p), 2) for p in predictions.tolist()]
    }


# ── Per Product 7-day Forecast ─────────────────────────────────────────────────
@app.get("/product-forecast")
def product_forecast(_auth=Depends(require_api_key)):
    product_query = """
        SELECT id
        FROM products
        WHERE is_active = TRUE
        ORDER BY id
    """
    sales_query = """
        SELECT product_id, quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """

    products_df = pd.read_sql(product_query, engine)
    sales_df = pd.read_sql(sales_query, engine)

    if products_df.empty:
        raise HTTPException(status_code=422, detail="No active products available")

    minimum_history_points = 3
    forecasts = {}
    insufficient_products = []

    if not sales_df.empty:
        sales_df["sale_date"] = pd.to_datetime(sales_df["sale_date"])

    for product_id in products_df["id"].tolist():
        product_df = sales_df[sales_df["product_id"] == product_id] if not sales_df.empty else pd.DataFrame()

        daily_sales = (
            product_df.groupby("sale_date")["quantity"]
            .sum()
            .reset_index()
        ) if not product_df.empty else pd.DataFrame(columns=["sale_date", "quantity"])

        history_points = len(daily_sales)
        if history_points < minimum_history_points:
            insufficient_products.append({
                "product_id": int(product_id),
                "history_points": int(history_points),
                "minimum_required": minimum_history_points
            })
            continue

        daily_sales["day_number"] = np.arange(len(daily_sales))
        X = daily_sales[["day_number"]]
        y = daily_sales["quantity"]

        model = LinearRegression()
        model.fit(X, y)

        last_day_number = len(daily_sales) - 1
        future_days = np.arange(last_day_number + 1, last_day_number + 8).reshape(-1, 1)
        predictions = model.predict(future_days)

        confidence = min(0.99, history_points / 30)
        forecasts[int(product_id)] = {
            "forecast_total_next_7_days": round(max(0, sum(predictions)), 2),
            "history_points": int(history_points),
            "confidence": round(float(confidence), 2)
        }

    return {
        "product_forecasts": forecasts,
        "metadata": {
            "minimum_history_points": minimum_history_points,
            "insufficient_products": insufficient_products,
            "sufficient_products": len(forecasts),
            "generated_at": datetime.utcnow().isoformat() + "Z"
        }
    }


class ForecastRegenerationRequest(BaseModel):
    horizon_days: int = 30
    product_id: Optional[int] = None
    full_retrain: bool = False


def _ensure_forecast_model_table():
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE IF NOT EXISTS forecast_model_state (
              product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
              model_version INTEGER NOT NULL DEFAULT 1,
              dataset_signature VARCHAR(64) NOT NULL,
              trained_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
              trained_date DATE NOT NULL,
              history_start DATE,
              history_end DATE,
              history_days INTEGER NOT NULL DEFAULT 0,
              active_days INTEGER NOT NULL DEFAULT 0,
              slope DOUBLE PRECISION NOT NULL,
              intercept DOUBLE PRECISION NOT NULL,
              validation_mae DOUBLE PRECISION,
              method VARCHAR(100) NOT NULL,
              metrics JSONB NOT NULL DEFAULT '{}'::jsonb
            )
            """
        )





def _event_adjustments(category_daily: pd.DataFrame, as_of: date, horizon_days: int):
    try:
        event_rows = pd.read_sql(
            text(
                """
                SELECT o.id, o.name, o.occasion_date, o.active,
                       COALESCE(o.region, '') AS region,
                       COALESCE(o.pre_event_days, 7) AS pre_event_days,
                       COALESCE(o.post_event_days, 7) AS post_event_days,
                       COALESCE(array_agg(m.category)
                         FILTER (WHERE m.category IS NOT NULL), '{}') AS categories
                FROM occasions o
                LEFT JOIN occasion_category_mappings m ON m.occasion_id = o.id
                WHERE o.active = TRUE
                  AND o.occasion_date - COALESCE(o.pre_event_days, 7) <= :forecast_end
                  AND o.occasion_date + COALESCE(o.post_event_days, 7) >= :forecast_start
                GROUP BY o.id
                ORDER BY o.occasion_date
                """
            ),
            engine,
            params={
                "forecast_start": as_of + timedelta(days=1),
                "forecast_end": as_of + timedelta(days=horizon_days),
            },
        )
        historic_event_rows = pd.read_sql(
            text(
                """
                SELECT o.name, o.occasion_date, COALESCE(o.region, '') AS region,
                       COALESCE(o.pre_event_days, 7) AS pre_event_days,
                       COALESCE(o.post_event_days, 7) AS post_event_days,
                       m.category
                FROM occasions o
                JOIN occasion_category_mappings m ON m.occasion_id = o.id
                WHERE o.occasion_date < :as_of
                """
            ),
            engine,
            params={"as_of": as_of},
        )
        shop = pd.read_sql(
            text("SELECT city, state FROM shop_details ORDER BY created_at DESC LIMIT 1"),
            engine,
        )
    except Exception as exc:
        # A missing optional calendar must not make non-event forecasting fail.
        return [], {}, f"Event calendar unavailable: {exc}"

    location_terms = set()
    if not shop.empty:
        location_terms = {
            str(value).strip().lower()
            for value in (shop.iloc[0].get("city"), shop.iloc[0].get("state"))
            if value and str(value).strip()
        }

    daily_by_category = {}
    if not category_daily.empty:
        for category, rows in category_daily.groupby("category"):
            daily_by_category[str(category).strip().lower()] = {
                row.sale_date: float(row.quantity)
                for row in rows.itertuples()
            }

    adjustments = {}
    upcoming = []
    for event in event_rows.to_dict(orient="records"):
        region = str(event["region"] or "").strip().lower()
        if region and not any(term in region or region in term for term in location_terms):
            continue

        event_date = pd.Timestamp(event["occasion_date"]).date()
        event_start = event_date - timedelta(days=int(event["pre_event_days"]))
        event_end = event_date + timedelta(days=int(event["post_event_days"]))
        categories = [str(category) for category in (event["categories"] or [])]
        category_effects = []
        for category in categories:
            category_sales = daily_by_category.get(category.strip().lower(), {})
            history = historic_event_rows[
                (historic_event_rows["name"].str.lower() == str(event["name"]).lower())
                & (historic_event_rows["category"].str.lower() == category.lower())
            ]
            evidence = estimate_historical_event_effect(
                category_sales,
                history.to_dict(orient="records"),
                location_terms,
            )
            effect = evidence["effect"]
            if effect:
                adjustments.setdefault(category.strip().lower(), []).append(
                    {
                        "event_id": int(event["id"]),
                        "name": event["name"],
                        "start": event_start.isoformat(),
                        "end": event_end.isoformat(),
                        **effect,
                    }
                )
            category_effects.append({"category": category, **(effect or {
                "multiplier": None,
                "change_percent": None,
                "evidence_occurrences": evidence["evidence_occurrences"],
                "evidence_days": evidence["evidence_days"],
                "evidence_type": "insufficient_historical_evidence",
            })})
        upcoming.append(
            {
                "id": int(event["id"]),
                "name": event["name"],
                "date": event_date.isoformat(),
                "region": event["region"] or None,
                "categories": category_effects,
            }
        )
    return upcoming, adjustments, None


@app.post("/regenerate-forecasts")
def regenerate_forecasts(
    request: ForecastRegenerationRequest,
    _auth=Depends(require_api_key),
):
    if request.horizon_days not in (7, 15, 30, 90):
        raise HTTPException(status_code=422, detail="horizon_days must be 7, 15, 30, or 90")
    if request.product_id is not None and request.product_id <= 0:
        raise HTTPException(status_code=422, detail="product_id must be a positive integer")

    _ensure_forecast_model_table()
    product_params: Dict[str, Any] = {}
    product_filter = ""
    if request.product_id is not None:
        product_filter = "AND id = :product_id"
        product_params["product_id"] = request.product_id

    products = pd.read_sql(
        text(
            f"""
            SELECT id, name, category, stock_quantity, reorder_level
            FROM products
            WHERE is_active = TRUE {product_filter}
            ORDER BY id
            """
        ),
        engine,
        params=product_params,
    )
    if products.empty:
        raise HTTPException(
            status_code=404 if request.product_id else 422,
            detail="No active products found for forecast",
        )

    product_ids = [int(value) for value in products["id"].tolist()]
    sales_rows = pd.read_sql(
        text(
            """
            SELECT s.product_id, p.category, s.sale_date::date AS sale_date,
                   SUM(s.quantity)::float AS quantity
            FROM sales s
            JOIN products p ON p.id = s.product_id
            WHERE s.sale_date IS NOT NULL
              AND s.sale_date::date <= CURRENT_DATE
              AND s.quantity > 0
            GROUP BY s.product_id, p.category, s.sale_date::date
            ORDER BY s.product_id, s.sale_date::date
            """
        ),
        engine,
    )
    invalid_rows = pd.read_sql(
        text(
            """
            SELECT COUNT(*) AS invalid_rows
            FROM sales
            WHERE sale_date IS NULL OR quantity IS NULL OR quantity <= 0
            """
        ),
        engine,
    )
    duplicate_candidates = pd.read_sql(
        text(
            """
            SELECT COUNT(*) AS duplicate_groups
            FROM (
              SELECT product_id, sale_date, quantity, total_amount
              FROM sales
              GROUP BY product_id, sale_date, quantity, total_amount
              HAVING COUNT(*) > 1
            ) duplicate_rows
            """
        ),
        engine,
    )
    model_rows = pd.read_sql(text("SELECT * FROM forecast_model_state"), engine)
    models = {
        int(row["product_id"]): row
        for row in model_rows.to_dict(orient="records")
    }

    as_of = pd.read_sql(text("SELECT CURRENT_DATE AS as_of"), engine).iloc[0]["as_of"]
    as_of = pd.Timestamp(as_of).date()
    selected_sales = sales_rows[sales_rows["product_id"].isin(product_ids)]
    daily_by_product = {
        int(product_id): rows[["sale_date", "quantity"]].copy()
        for product_id, rows in selected_sales.groupby("product_id")
    }
    signatures = {
        product_id: forecast_history_signature(
            daily_by_product.get(product_id, pd.DataFrame()), as_of
        )
        for product_id in product_ids
    }
    eligible_products = [
        product_id for product_id in product_ids
        if eligible_for_forecast(daily_by_product.get(product_id, pd.DataFrame()), as_of)
    ]
    changed_products = [
        product_id for product_id in eligible_products
        if (
            product_id not in models
            or models[product_id]["dataset_signature"] != signatures[product_id]
            or pd.Timestamp(models[product_id]["history_start"]).date()
            != forecast_history_start(daily_by_product.get(product_id, pd.DataFrame()), as_of)
        )
    ]
    changed_fraction = (
        len(changed_products) / len(eligible_products) if eligible_products else 0
    )
    retrain_threshold = min(
        1.0,
        max(0.01, float(os.getenv("FORECAST_FULL_RETRAIN_CHANGED_FRACTION", "0.35"))),
    )
    full_retrain = request.full_retrain or (
        bool(models) and changed_fraction >= retrain_threshold
    )
    update_mode = (
        "full_retraining" if full_retrain
        else "product_recalculation" if changed_products
        else "model_reuse"
    )

    product_lookup = {
        int(row["id"]): row
        for row in products.to_dict(orient="records")
    }
    forecast_rows = []
    model_updates = []
    insufficient_products = []
    for product_id in product_ids:
        daily = daily_by_product.get(product_id, pd.DataFrame(columns=["sale_date", "quantity"]))
        if not eligible_for_forecast(daily, as_of):
            insufficient_products.append(
                {
                    "product_id": product_id,
                    "product_name": product_lookup[product_id]["name"],
                    "history_days": (
                        (as_of - min(daily["sale_date"])).days + 1 if not daily.empty else 0
                    ),
                    "active_days": len(daily),
                }
            )
            continue

        existing = models.get(product_id)
        can_reuse = (
            not full_retrain
            and existing is not None
            and existing["dataset_signature"] == signatures[product_id]
            and pd.Timestamp(existing["history_start"]).date()
            == forecast_history_start(daily, as_of)
        )
        model_parameters = (
            {"slope": existing["slope"], "intercept": existing["intercept"]}
            if can_reuse else None
        )
        forecast = forecast_product(
            daily,
            request.horizon_days,
            as_of,
            model_parameters=model_parameters,
            stored_validation_mae=(
                existing["validation_mae"] if can_reuse else None
            ),
        )
        if not forecast["sufficient_data"]:
            insufficient_products.append(
                {
                    "product_id": product_id,
                    "product_name": product_lookup[product_id]["name"],
                    "history_days": forecast["history_days"],
                    "active_days": forecast["active_days"],
                    "reason": forecast["reason"],
                }
            )
            continue

        old_model_version = int(existing["model_version"]) if existing else 0
        if not can_reuse:
            model_updates.append(
                {
                    "product_id": product_id,
                    "model_version": old_model_version + 1,
                    "dataset_signature": signatures[product_id],
                    "trained_date": as_of,
                    "history_start": forecast["history_start"],
                    "history_end": forecast["history_end"],
                    "history_days": forecast["history_days"],
                    "active_days": forecast["active_days"],
                    "slope": forecast["slope"],
                    "intercept": forecast["intercept"],
                    "validation_mae": forecast["validation_mae"],
                    "method": forecast["method"],
                    "metrics": {
                        "validation_mae": forecast["validation_mae"],
                        "outlier_days_winsorized_for_fit": forecast[
                            "outlier_days_winsorized_for_fit"
                        ],
                    },
                }
            )

        product = product_lookup[product_id]
        forecast_rows.append(
            {
                "product_id": product_id,
                "product_name": product["name"],
                "category": product["category"] or "Uncategorized",
                "stock_quantity": int(product["stock_quantity"]),
                "reorder_level": int(product["reorder_level"] or 0),
                **forecast,
                "model_version": old_model_version + (0 if can_reuse else 1),
                "model_reused": can_reuse,
                "dataset_signature": signatures[product_id],
            }
        )

    category_daily = (
        sales_rows.groupby(["category", "sale_date"], as_index=False)["quantity"].sum()
        if not sales_rows.empty else pd.DataFrame(columns=["category", "sale_date", "quantity"])
    )
    upcoming_events, event_adjustments, event_calendar_warning = _event_adjustments(
        category_daily, as_of, request.horizon_days
    )

    for forecast in forecast_rows:
        category_key = str(forecast["category"]).strip().lower()
        impacts = event_adjustments.get(category_key, [])
        changed_dates = []
        adjusted_total = 0.0
        for daily_value in forecast["daily_values"]:
            forecast_date = date.fromisoformat(daily_value["date"])
            active_impacts = [
                impact for impact in impacts
                if date.fromisoformat(impact["start"]) <= forecast_date
                <= date.fromisoformat(impact["end"])
            ]
            chosen_impact = max(
                active_impacts,
                key=lambda impact: abs(impact["multiplier"] - 1),
                default=None,
            )
            adjusted = daily_value["predicted"]
            if chosen_impact:
                adjusted *= chosen_impact["multiplier"]
                changed_dates.append(chosen_impact["name"])
            daily_value["event_adjusted"] = round(float(adjusted), 2)
            adjusted_total += adjusted
        forecast["base_forecast_total"] = forecast["forecast_total"]
        forecast["event_adjusted_total"] = round(float(adjusted_total), 2)
        forecast["forecast_total"] = forecast["event_adjusted_total"]
        forecast["event_factors_applied"] = sorted(set(changed_dates))

        stock = forecast["stock_quantity"]
        cumulative = 0.0
        stockout_in_days = None
        for index, value in enumerate(forecast["daily_values"], start=1):
            cumulative += value["event_adjusted"]
            if cumulative >= stock and stockout_in_days is None:
                stockout_in_days = index
        forecast["stockout_in_days"] = stockout_in_days
        forecast["recommended_reorder_quantity"] = max(
            0,
            int(np.ceil(forecast["forecast_total"] - stock)),
            forecast["reorder_level"] - stock,
        )
        forecast["recommendation_reason"] = (
            "Forecast demand or reorder level exceeds current stock"
            if forecast["recommended_reorder_quantity"] > 0
            else "Current stock covers the selected forecast horizon"
        )

    global_signature = hashlib.sha256(
        "|".join(
            f"{product_id}:{signatures[product_id]}"
            for product_id in sorted(signatures)
        ).encode("utf-8")
    ).hexdigest()
    if model_updates:
        with engine.begin() as connection:
            for update in model_updates:
                connection.execute(
                    text(
                        """
                        INSERT INTO forecast_model_state
                          (product_id, model_version, dataset_signature, trained_date,
                           history_start, history_end, history_days, active_days,
                           slope, intercept, validation_mae, method, metrics)
                        VALUES
                          (:product_id, :model_version, :dataset_signature, :trained_date,
                           :history_start, :history_end, :history_days, :active_days,
                           :slope, :intercept, :validation_mae, :method, CAST(:metrics AS jsonb))
                        ON CONFLICT (product_id) DO UPDATE SET
                          model_version = EXCLUDED.model_version,
                          dataset_signature = EXCLUDED.dataset_signature,
                          trained_at = CURRENT_TIMESTAMP,
                          trained_date = EXCLUDED.trained_date,
                          history_start = EXCLUDED.history_start,
                          history_end = EXCLUDED.history_end,
                          history_days = EXCLUDED.history_days,
                          active_days = EXCLUDED.active_days,
                          slope = EXCLUDED.slope,
                          intercept = EXCLUDED.intercept,
                          validation_mae = EXCLUDED.validation_mae,
                          method = EXCLUDED.method,
                          metrics = EXCLUDED.metrics
                        """
                    ),
                    {**update, "metrics": __import__("json").dumps(update["metrics"])},
                )

    return {
        "success": True,
        "horizon_days": request.horizon_days,
        "product_id": request.product_id,
        "forecasts": forecast_rows,
        "upcoming_events": upcoming_events,
        "metadata": {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "as_of_date": as_of.isoformat(),
            "dataset_signature": global_signature,
            "update_mode": update_mode,
            "changed_products": len(changed_products),
            "eligible_products": len(eligible_products),
            "recalculated_products": len(model_updates),
            "reused_models": sum(1 for row in forecast_rows if row["model_reused"]),
            "full_retrain_threshold": retrain_threshold,
            "full_retrain_requested": request.full_retrain,
            "minimum_history_days": 14,
            "minimum_active_days": 3,
            "sufficient_products": len(forecast_rows),
            "insufficient_products": insufficient_products,
            "upcoming_events": upcoming_events,
            "data_quality": {
                "invalid_sales_rows_ignored": int(invalid_rows.iloc[0]["invalid_rows"]),
                "duplicate_candidate_groups_preserved": int(
                    duplicate_candidates.iloc[0]["duplicate_groups"]
                ),
                "outlier_policy": "Extreme daily values are winsorized only for model fitting; source sales are unchanged.",
            },
            "event_calendar_warning": event_calendar_warning,
        },
    }


# ── TREND ANALYSIS (Growing / Declining / Stable) ──────────────────────────────
@app.get("/trend-analysis")
def trend_analysis(_auth=Depends(require_api_key)):
    """
    Analyzes sales trend using linear regression slope.
    Returns: Growing | Declining | Stable
    """
    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()

    daily_sales["day_number"] = np.arange(len(daily_sales))

    X = daily_sales[["day_number"]]
    y = daily_sales["quantity"]

    model = LinearRegression()
    model.fit(X, y)

    slope = float(model.coef_[0])

    if slope > 0.5:
        trend = "📈 Growing"
    elif slope < -0.5:
        trend = "📉 Declining"
    else:
        trend = "➖ Stable"

    return {
        "trend": trend,
        "slope": slope,
        "interpretation": f"Daily sales changing by {slope:.2f} units per day"
    }


# ── MOVING AVERAGE (7-day smoothed trend) ──────────────────────────────────────
@app.get("/moving-average")
def moving_average(_auth=Depends(require_api_key)):
    """
    Calculates 7-day moving average to smooth out noise.
    Useful for chart visualization.
    """
    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()

    daily_sales["moving_avg_7"] = daily_sales["quantity"].rolling(window=7, center=True).mean()

    return {
        "dates": [d.strftime("%Y-%m-%d") for d in daily_sales["sale_date"]],
        "actual_values": daily_sales["quantity"].tolist(),
        "moving_average_7day": [round(x, 2) if not pd.isna(x) else None for x in daily_sales["moving_avg_7"]]
    }


# ── SEASONALITY ANALYSIS (Weekly patterns) ─────────────────────────────────────
@app.get("/seasonality-analysis")
def seasonality_analysis(_auth=Depends(require_api_key)):
    """
    Analyzes sales patterns by day of week.
    Identifies peak days and low days.
    """
    query = """
        SELECT quantity, sale_date
        FROM sales
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    df["weekday"] = df["sale_date"].dt.day_name()

    seasonality = df.groupby("weekday")["quantity"].agg(["mean", "sum", "count"]).round(2).to_dict("index")

    peak_day = df.groupby("weekday")["quantity"].mean().idxmax()
    low_day = df.groupby("weekday")["quantity"].mean().idxmin()

    return {
        "weekly_pattern": seasonality,
        "peak_day": peak_day,
        "low_day": low_day,
        "insight": f"Peak sales on {peak_day}, lowest on {low_day}"
    }


# ── ANOMALY DETECTION (2-sigma outliers) ──────────────────────────────────────
@app.get("/anomaly-detection")
def anomaly_detection(_auth=Depends(require_api_key)):
    """
    Detects unusual sales spikes using statistical methods.
    Flags values > mean + 2*std as anomalies.
    """
    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()

    mean = daily_sales["quantity"].mean()
    std = daily_sales["quantity"].std()
    threshold = mean + (2 * std)

    anomalies = daily_sales[daily_sales["quantity"] > threshold]

    return {
        "mean_sales": round(float(mean), 2),
        "std_deviation": round(float(std), 2),
        "threshold": round(float(threshold), 2),
        "anomaly_count": len(anomalies),
        "anomaly_dates": [d.strftime("%Y-%m-%d") for d in anomalies["sale_date"]],
        "anomaly_values": anomalies["quantity"].round(2).tolist()
    }


# ── FORECAST VS ACTUAL (Model Accuracy) ──────────────────────────────────────
@app.get("/forecast-vs-actual")
def forecast_vs_actual(_auth=Depends(require_api_key)):
    """
    Compares model predictions with actual values.
    Calculates MAPE (Mean Absolute Percentage Error).
    """
    if not MODEL_PATH.exists():
        raise HTTPException(status_code=404, detail="Model not trained yet")

    try:
        model = joblib.load(MODEL_PATH)
    except (EOFError, ValueError) as exc:
        raise HTTPException(status_code=500, detail=f"Failed to load model: {exc}")

    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if df.empty:
        raise HTTPException(status_code=422, detail="No sales data available")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()

    # Get predictions for all historical days
    daily_sales["day_number"] = np.arange(len(daily_sales))
    X = daily_sales[["day_number"]].values
    predictions = model.predict(X)

    # Calculate MAPE
    actual = daily_sales["quantity"].values
    mape = np.mean(np.abs((actual - predictions) / actual)) * 100

    accuracy = 100 - mape

    return {
        "mape_error_percent": round(float(mape), 2),
        "accuracy_percent": round(float(accuracy), 2),
        "data_points": len(daily_sales),
        "interpretation": f"Model accuracy: {accuracy:.1f}%" if accuracy > 50 else "⚠️ Model needs retraining"
    }


# ── GROWTH RATE (Period-over-period) ───────────────────────────────────────────
@app.get("/growth-rate")
def growth_rate(_auth=Depends(require_api_key)):
    """
    Calculates week-over-week and month-over-month growth rates.
    """
    query = """
        SELECT quantity, sale_date
        FROM sales
        ORDER BY sale_date
    """
    df = pd.read_sql(query, engine)

    if len(df) < 14:
        raise HTTPException(status_code=422, detail="Insufficient data for growth rate calculation")

    df["sale_date"] = pd.to_datetime(df["sale_date"])
    daily_sales = df.groupby("sale_date")["quantity"].sum().reset_index()

    # Week-over-week
    weekly_sales = daily_sales.set_index("sale_date").resample("W")["quantity"].sum()
    if len(weekly_sales) > 1:
        wow_growth = ((weekly_sales.iloc[-1] - weekly_sales.iloc[-2]) / weekly_sales.iloc[-2] * 100)
    else:
        wow_growth = 0

    # Latest vs first week
    first_week_total = daily_sales.iloc[:7]["quantity"].sum()
    last_week_total = daily_sales.iloc[-7:]["quantity"].sum()
    overall_growth = ((last_week_total - first_week_total) / first_week_total * 100)

    return {
        "week_over_week_growth_percent": round(float(wow_growth), 2),
        "overall_growth_percent": round(float(overall_growth), 2),
        "first_week_sales": round(float(first_week_total), 2),
        "last_week_sales": round(float(last_week_total), 2)
    }
