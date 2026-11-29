import hashlib
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Set

import numpy as np
import pandas as pd
from sklearn.linear_model import LinearRegression


def forecast_history(daily_sales: pd.DataFrame, as_of: date) -> pd.DataFrame:
    if daily_sales.empty:
        return pd.DataFrame(columns=["sale_date", "quantity"])
    frame = daily_sales[["sale_date", "quantity"]].copy()
    frame["sale_date"] = pd.to_datetime(frame["sale_date"], errors="coerce").dt.date
    frame["quantity"] = pd.to_numeric(frame["quantity"], errors="coerce")
    frame = frame.dropna(subset=["sale_date", "quantity"])
    first_allowed_day = as_of - timedelta(days=364)
    frame = frame[
        (frame["sale_date"] >= first_allowed_day)
        & (frame["sale_date"] <= as_of)
        & (frame["quantity"] > 0)
    ]
    return frame.groupby("sale_date", as_index=False)["quantity"].sum().sort_values("sale_date")


def forecast_history_signature(daily_sales: pd.DataFrame, as_of: date) -> str:
    history = forecast_history(daily_sales, as_of)
    serialized = "|".join(
        f"{row.sale_date}:{float(row.quantity):.8f}"
        for row in history.itertuples()
    )
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def forecast_history_start(daily_sales: pd.DataFrame, as_of: date):
    history = forecast_history(daily_sales, as_of)
    return history["sale_date"].min() if not history.empty else None


def eligible_for_forecast(daily_sales: pd.DataFrame, as_of: date) -> bool:
    history = forecast_history(daily_sales, as_of)
    return (
        not history.empty
        and (as_of - min(history["sale_date"])).days + 1 >= 14
        and len(history) >= 3
    )


def estimate_historical_event_effect(
    category_sales: Dict[date, float],
    occurrences: List[Dict[str, Any]],
    location_terms: Set[str],
) -> Dict[str, Any]:
    ratios = []
    evidence_days = 0
    for occurrence in occurrences:
        region = str(occurrence.get("region") or "").strip().lower()
        if region and (not location_terms or not any(
            term in region or region in term for term in location_terms
        )):
            continue

        event_date = pd.Timestamp(occurrence["occasion_date"]).date()
        event_start = event_date - timedelta(days=int(occurrence["pre_event_days"]))
        event_end = event_date + timedelta(days=int(occurrence["post_event_days"]))
        baseline_start = event_start - timedelta(days=30)
        event_dates = [day for day in category_sales if event_start <= day <= event_end]
        baseline_dates = [day for day in category_sales if baseline_start <= day < event_start]
        if len(event_dates) < 3 or len(baseline_dates) < 7:
            continue

        event_daily_mean = sum(category_sales[day] for day in event_dates) / (
            (event_end - event_start).days + 1
        )
        baseline_daily_mean = sum(category_sales[day] for day in baseline_dates) / 30
        if baseline_daily_mean <= 0:
            continue
        ratios.append(event_daily_mean / baseline_daily_mean)
        evidence_days += len(event_dates) + len(baseline_dates)

    effect = None
    if len(ratios) >= 2:
        ratio = float(np.median(ratios))
        effect = {
            "multiplier": ratio,
            "change_percent": round((ratio - 1) * 100, 1),
            "evidence_occurrences": len(ratios),
            "evidence_days": evidence_days,
            "evidence_type": "historical_same_event_category",
        }
    return {
        "effect": effect,
        "evidence_occurrences": len(ratios),
        "evidence_days": evidence_days,
    }


def forecast_product(
    daily_sales: pd.DataFrame,
    horizon_days: int,
    as_of: date,
    history_window_days: int = 365,
    minimum_history_days: int = 14,
    minimum_active_days: int = 3,
    model_parameters: Optional[Dict[str, float]] = None,
    stored_validation_mae: Optional[float] = None,
) -> Dict[str, Any]:
    """Fit a non-negative daily linear trend and return auditable forecast details."""
    if horizon_days not in (7, 15, 30, 90):
        raise ValueError("horizon_days must be one of 7, 15, 30, or 90")

    if daily_sales.empty:
        return {
            "sufficient_data": False,
            "reason": "No valid sales history",
            "history_days": 0,
            "active_days": 0,
        }

    frame = daily_sales[["sale_date", "quantity"]].copy()
    frame["sale_date"] = pd.to_datetime(frame["sale_date"], errors="coerce").dt.normalize()
    frame["quantity"] = pd.to_numeric(frame["quantity"], errors="coerce")
    frame = frame.dropna(subset=["sale_date", "quantity"])
    frame = frame[(frame["quantity"] > 0) & (frame["sale_date"].dt.date <= as_of)]
    if frame.empty:
        return {
            "sufficient_data": False,
            "reason": "No valid positive sales in the history window",
            "history_days": 0,
            "active_days": 0,
        }

    first_allowed_day = as_of - timedelta(days=history_window_days - 1)
    frame = frame[frame["sale_date"].dt.date >= first_allowed_day]
    grouped = frame.groupby("sale_date", as_index=True)["quantity"].sum().sort_index()
    start = max(grouped.index.min().date(), first_allowed_day)
    calendar = pd.date_range(start=start, end=as_of, freq="D")
    values = grouped.reindex(calendar, fill_value=0).to_numpy(dtype=float)
    active_days = int(np.count_nonzero(values))
    history_days = len(values)

    if history_days < minimum_history_days or active_days < minimum_active_days:
        return {
            "sufficient_data": False,
            "reason": (
                f"Requires at least {minimum_history_days} calendar days and "
                f"{minimum_active_days} days with sales"
            ),
            "history_days": history_days,
            "active_days": active_days,
        }

    positive_values = values[values > 0]
    lower_quartile, upper_quartile = np.quantile(positive_values, [0.25, 0.75])
    interquartile_range = upper_quartile - lower_quartile
    outlier_cap = upper_quartile + 3 * interquartile_range
    outlier_days = int(np.count_nonzero(values > outlier_cap)) if interquartile_range > 0 else 0
    if outlier_days:
        values = np.minimum(values, outlier_cap)

    x_values = np.arange(history_days, dtype=float)
    if model_parameters:
        slope = float(model_parameters["slope"])
        intercept = float(model_parameters["intercept"])
    else:
        model = LinearRegression().fit(x_values.reshape(-1, 1), values)
        slope = float(model.coef_[0])
        intercept = float(model.intercept_)
    future_x = np.arange(history_days, history_days + horizon_days, dtype=float)
    predicted = np.maximum(0, slope * future_x + intercept)

    holdout_size = min(30, max(7, int(history_days * 0.2)))
    validation_mae = None
    residual_bounds = None
    if model_parameters:
        validation_mae = stored_validation_mae
    elif history_days - holdout_size >= minimum_history_days:
        validation_model = LinearRegression().fit(
            x_values[:-holdout_size].reshape(-1, 1),
            values[:-holdout_size],
        )
        validation_predictions = np.maximum(
            0,
            validation_model.predict(x_values[-holdout_size:].reshape(-1, 1)),
        )
        residuals = values[-holdout_size:] - validation_predictions
        validation_mae = float(np.mean(np.abs(residuals)))
        if holdout_size >= 14:
            low_error, high_error = np.quantile(residuals, [0.1, 0.9])
            residual_bounds = {
                "lower": np.maximum(0, predicted + low_error).round(2).tolist(),
                "upper": np.maximum(0, predicted + high_error).round(2).tolist(),
                "method": "rolling_holdout_residual_quantiles",
                "sample_size": int(holdout_size),
            }

    forecast_dates = [
        (as_of + timedelta(days=offset)).isoformat()
        for offset in range(1, horizon_days + 1)
    ]
    return {
        "sufficient_data": True,
        "method": "linear_trend_with_daily_zero_fill",
        "forecast_total": round(float(predicted.sum()), 2),
        "daily_values": [
            {"date": forecast_date, "predicted": round(float(value), 2)}
            for forecast_date, value in zip(forecast_dates, predicted)
        ],
        "history_days": history_days,
        "active_days": active_days,
        "outlier_days_winsorized_for_fit": outlier_days,
        "history_start": calendar[0].date().isoformat(),
        "history_end": as_of.isoformat(),
        "generated_at": pd.Timestamp.now(tz="UTC").isoformat(),
        "validation_mae": (
            round(validation_mae, 4) if validation_mae is not None else None
        ),
        "uncertainty": residual_bounds,
        "slope": slope,
        "intercept": intercept,
    }
