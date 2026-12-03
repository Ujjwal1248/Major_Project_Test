from datetime import date, datetime, timedelta
from math import ceil
from typing import Any, Dict, Iterable, List, Optional


def _as_date(value: Any) -> Optional[date]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value)[:10])


def select_forecast_window(
    daily_values: Any,
    as_of: date,
    horizon_days: int,
) -> Optional[List[Dict[str, Any]]]:
    if not isinstance(daily_values, list):
        return None

    start_date = as_of + timedelta(days=1)
    for start_index, value in enumerate(daily_values):
        if not isinstance(value, dict):
            continue
        try:
            if _as_date(value.get("date")) != start_date:
                continue
            window = daily_values[start_index:start_index + horizon_days]
            window_dates = [_as_date(day.get("date")) for day in window]
        except (AttributeError, TypeError, ValueError):
            continue
        if len(window) == horizon_days and all(
            day == start_date + timedelta(days=index)
            for index, day in enumerate(window_dates)
        ):
            return window
    return None


def _number(value: Any, default: float = 0.0) -> float:
    if value is None:
        return default
    return float(value)


def _money(value: float) -> float:
    return round(value, 2)


def _stock_value(batches: Iterable[Dict[str, Any]]) -> float:
    return sum(
        max(0.0, _number(batch.get("quantity_remaining")))
        * _number(batch.get("unit_cost"))
        for batch in batches
    )


def _simulate_product(
    product: Dict[str, Any],
    forecast: List[Dict[str, Any]],
    batches: List[Dict[str, Any]],
    incoming_orders: List[Dict[str, Any]],
    *,
    horizon_days: int,
    as_of: date,
    demand_change_percent: float,
    delivery_delay_days: int,
    additional_order_quantity: int,
) -> Dict[str, Any]:
    if len(forecast) < horizon_days:
        raise ValueError(f"Forecast does not cover {horizon_days} days.")

    daily_forecast = forecast[:horizon_days]
    forecast_dates = [_as_date(day.get("date")) for day in daily_forecast]
    if any(day is None for day in forecast_dates):
        raise ValueError("Forecast contains an invalid date.")
    if any(
        forecast_dates[index] != forecast_dates[0] + timedelta(days=index)
        for index in range(horizon_days)
    ):
        raise ValueError("Forecast dates are not consecutive.")

    product_stock = _number(product.get("stock_quantity"))
    working_batches = []
    for batch in batches:
        quantity = _number(batch.get("quantity_remaining"))
        if quantity > 0:
            working_batches.append({
                "id": int(batch.get("id") or 0),
                "expiry_date": _as_date(batch.get("expiry_date")),
                "received_at": _as_date(batch.get("received_at")),
                "quantity_remaining": quantity,
                "unit_cost": _number(batch.get("unit_cost")),
            })

    tracked_stock = sum(batch["quantity_remaining"] for batch in working_batches)
    if tracked_stock > product_stock:
        raise ValueError("Tracked batch quantity exceeds product stock.")
    untracked_stock = product_stock - tracked_stock
    if untracked_stock > 0:
        working_batches.append({
            "id": 0,
            "expiry_date": _as_date(product.get("expiry_date")),
            "received_at": None,
            "quantity_remaining": untracked_stock,
            "unit_cost": _number(product.get("cost_price")),
        })

    start_day = forecast_dates[0]
    scheduled_deliveries = []
    for order in incoming_orders:
        quantity = _number(order.get("quantity_remaining"))
        if quantity <= 0:
            continue
        due_date = _as_date(order.get("expected_delivery_date"))
        if due_date is None:
            continue
        adjusted_due_date = due_date + timedelta(days=delivery_delay_days)
        if adjusted_due_date < start_day:
            continue
        scheduled_deliveries.append({
            "date": adjusted_due_date,
            "quantity": quantity,
            "unit_cost": _number(order.get("unit_cost"), _number(product.get("cost_price"))),
            "source": "purchase_order",
        })

    lead_time = product.get("lead_time_days")
    if additional_order_quantity > 0:
        if lead_time is None:
            raise ValueError("Supplier lead time is unavailable for the additional order.")
        scheduled_deliveries.append({
            "date": start_day + timedelta(
                days=max(0, int(lead_time) + delivery_delay_days - 1)
            ),
            "quantity": float(additional_order_quantity),
            "unit_cost": _number(
                product.get("supplier_unit_cost"),
                _number(product.get("cost_price")),
            ),
            "source": "scenario_order",
        })

    current_stock_value = _stock_value(working_batches)
    initial_inventory_value = current_stock_value
    total_sold = 0.0
    total_lost = 0.0
    total_revenue = 0.0
    total_cost_of_goods = 0.0
    total_wastage = 0.0
    total_wastage_value = 0.0
    stockout_days = 0
    daily_inventory_value = 0.0
    timeline = []
    unit_price = _number(product.get("selling_price")) * (
        1 - _number(product.get("discount_percentage")) / 100
    )

    for index, forecast_day in enumerate(daily_forecast):
        current_day = forecast_dates[index]
        opening_stock = sum(batch["quantity_remaining"] for batch in working_batches)
        expired_quantity = 0.0
        expired_value = 0.0
        for batch in working_batches:
            expiry_date = batch["expiry_date"]
            if expiry_date is not None and expiry_date < current_day:
                expired_quantity += batch["quantity_remaining"]
                expired_value += batch["quantity_remaining"] * batch["unit_cost"]
                batch["quantity_remaining"] = 0.0

        due_deliveries = [
            item for item in scheduled_deliveries if item["date"] == current_day
        ]
        scheduled_deliveries = [
            item for item in scheduled_deliveries if item["date"] != current_day
        ]
        delivery_quantity = sum(item["quantity"] for item in due_deliveries)
        for delivery in due_deliveries:
            working_batches.append({
                "id": 0,
                "expiry_date": None,
                "received_at": current_day,
                "quantity_remaining": delivery["quantity"],
                "unit_cost": delivery["unit_cost"],
            })

        base_demand = max(0.0, _number(
            forecast_day.get("event_adjusted", forecast_day.get("predicted"))
        ))
        adjusted_demand = base_demand * (1 + demand_change_percent / 100)
        remaining_demand = adjusted_demand
        units_sold = 0.0
        cost_of_goods = 0.0
        eligible_batches = sorted(
            working_batches,
            key=lambda batch: (
                batch["expiry_date"] or date.max,
                batch["received_at"] or date.min,
                batch["id"],
            ),
        )
        for batch in eligible_batches:
            if batch["quantity_remaining"] <= 0:
                continue
            if batch["expiry_date"] is not None and batch["expiry_date"] < current_day:
                continue
            sold = min(remaining_demand, batch["quantity_remaining"])
            batch["quantity_remaining"] -= sold
            remaining_demand -= sold
            units_sold += sold
            cost_of_goods += sold * batch["unit_cost"]
            if remaining_demand <= 0:
                break

        lost_sales = max(0.0, remaining_demand)
        closing_stock = sum(batch["quantity_remaining"] for batch in working_batches)
        revenue = units_sold * unit_price
        gross_profit = revenue - cost_of_goods
        total_sold += units_sold
        total_lost += lost_sales
        total_revenue += revenue
        total_cost_of_goods += cost_of_goods
        total_wastage += expired_quantity
        total_wastage_value += expired_value
        stockout_days += int(lost_sales > 0)
        closing_value = _stock_value(working_batches)
        daily_inventory_value += (current_stock_value + closing_value) / 2
        current_stock_value = closing_value
        timeline.append({
            "date": current_day.isoformat(),
            "opening_stock": round(opening_stock, 2),
            "incoming_deliveries": round(delivery_quantity, 2),
            "adjusted_demand": round(adjusted_demand, 2),
            "units_sold": round(units_sold, 2),
            "unfulfilled_demand": round(lost_sales, 2),
            "expiry_wastage_quantity": round(expired_quantity, 2),
            "expiry_wastage_value": _money(expired_value),
            "revenue": _money(revenue),
            "gross_profit": _money(gross_profit),
            "closing_stock": round(closing_stock, 2),
            "stockout": lost_sales > 0,
        })

    ending_stock = sum(batch["quantity_remaining"] for batch in working_batches)
    average_demand = (
        sum(
            max(0.0, _number(day.get("event_adjusted", day.get("predicted"))))
            * (1 + demand_change_percent / 100)
            for day in daily_forecast
        ) / horizon_days
    )
    safety_stock = max(
        _number(product.get("reorder_level")),
        ceil(average_demand * 7),
    )
    target_stock = (
        ceil(average_demand * (int(lead_time) + 14)) + safety_stock
        if lead_time is not None else None
    )
    first_stockout = next(
        (day for day in timeline if day["stockout"]),
        None,
    )
    reorder_level = _number(product.get("reorder_level"))
    reorder_needed = (
        product_stock <= reorder_level
        or ending_stock <= reorder_level
        or (
            first_stockout is not None
            and lead_time is not None
            and (date.fromisoformat(first_stockout["date"]) - start_day).days + 1
            <= int(lead_time) + 7
        )
    )
    if reorder_needed and target_stock is not None:
        recommended_order_quantity = max(0, ceil(target_stock - ending_stock))
    else:
        recommended_order_quantity = None if lead_time is None else 0

    recommended_order_date = None
    if (
        recommended_order_quantity is not None
        and recommended_order_quantity > 0
        and lead_time is not None
    ):
        if product_stock <= reorder_level or ending_stock <= reorder_level:
            recommended_order_date = as_of.isoformat()
        elif first_stockout is not None:
            stockout_date = date.fromisoformat(first_stockout["date"])
            recommended_order_date = max(
                as_of, stockout_date - timedelta(days=int(lead_time))
            ).isoformat()

    average_inventory_value = daily_inventory_value / horizon_days
    risk = (
        "high" if stockout_days > 0
        else "medium" if ending_stock <= reorder_level or total_wastage > 0
        else "low"
    )
    return {
        "starting_stock": round(product_stock, 2),
        "projected_ending_stock": round(ending_stock, 2),
        "expected_units_sold": round(total_sold, 2),
        "lost_sales_units": round(total_lost, 2),
        "revenue": _money(total_revenue),
        "cost_of_goods_sold": _money(total_cost_of_goods),
        "gross_profit": _money(total_revenue - total_cost_of_goods),
        "starting_inventory_value": _money(
            initial_inventory_value
        ),
        "ending_inventory_value": _money(current_stock_value),
        "average_inventory_value": _money(average_inventory_value),
        "inventory_turnover": (
            round(total_cost_of_goods / average_inventory_value, 4)
            if average_inventory_value > 0 else None
        ),
        "stockout_days": stockout_days,
        "stockout_risk": risk,
        "expiry_wastage_quantity": round(total_wastage, 2),
        "expiry_wastage_value": _money(total_wastage_value),
        "overstock_quantity": (
            round(max(0.0, ending_stock - target_stock), 2)
            if target_stock is not None else None
        ),
        "recommended_order_quantity": recommended_order_quantity,
        "recommended_order_date": recommended_order_date,
        "supplier_lead_time_days": lead_time,
        "target_stock": target_stock,
        "timeline": timeline,
    }


def simulate_inventory(
    products: List[Dict[str, Any]],
    forecasts: Dict[int, List[Dict[str, Any]]],
    batches: Dict[int, List[Dict[str, Any]]],
    incoming_orders: Dict[int, List[Dict[str, Any]]],
    *,
    horizon_days: int,
    as_of: date,
    demand_change_percent: float,
    delivery_delay_days: int,
    additional_order_quantity: int,
) -> Dict[str, Any]:
    product_results = []
    for product in products:
        product_id = int(product["id"])
        forecast = forecasts.get(product_id)
        if not forecast or len(forecast) < horizon_days:
            raise ValueError(
                f"No stored forecast covers {horizon_days} days for {product['name']}."
            )
        baseline = _simulate_product(
            product,
            forecast,
            batches.get(product_id, []),
            incoming_orders.get(product_id, []),
            horizon_days=horizon_days,
            as_of=as_of,
            demand_change_percent=0,
            delivery_delay_days=0,
            additional_order_quantity=0,
        )
        scenario = _simulate_product(
            product,
            forecast,
            batches.get(product_id, []),
            incoming_orders.get(product_id, []),
            horizon_days=horizon_days,
            as_of=as_of,
            demand_change_percent=demand_change_percent,
            delivery_delay_days=delivery_delay_days,
            additional_order_quantity=additional_order_quantity,
        )
        product_results.append({
            "product_id": product_id,
            "product_name": product["name"],
            "category": product.get("category") or "Uncategorized",
            "forecast_source": "stored_forecast_result",
            "forecast_generated_at": product.get("forecast_generated_at"),
            "forecast_method": product.get("forecast_method"),
            "baseline": baseline,
            "scenario": scenario,
            "difference": {
                key: (
                    round(scenario[key] - baseline[key], 2)
                    if isinstance(scenario.get(key), (int, float))
                    and isinstance(baseline.get(key), (int, float))
                    else None
                )
                for key in (
                    "projected_ending_stock",
                    "expected_units_sold",
                    "lost_sales_units",
                    "revenue",
                    "gross_profit",
                    "stockout_days",
                    "expiry_wastage_quantity",
                )
            },
        })

    aggregate = {}
    metric_keys = (
        "starting_stock",
        "projected_ending_stock",
        "expected_units_sold",
        "lost_sales_units",
        "revenue",
        "cost_of_goods_sold",
        "gross_profit",
        "starting_inventory_value",
        "ending_inventory_value",
        "expiry_wastage_quantity",
        "expiry_wastage_value",
        "overstock_quantity",
        "recommended_order_quantity",
    )
    for side in ("baseline", "scenario"):
        aggregate[side] = {}
        for key in metric_keys:
            values = [item[side].get(key) for item in product_results]
            aggregate[side][key] = (
                round(sum(value for value in values if isinstance(value, (int, float))), 2)
                if values and all(isinstance(value, (int, float)) for value in values)
                else None
            )
        aggregate[side]["stockout_days"] = sum(
            item[side]["stockout_days"] for item in product_results
        )
        aggregate[side]["average_inventory_value"] = _money(sum(
            item[side]["average_inventory_value"] or 0
            for item in product_results
        ))
        aggregate[side]["products_at_high_risk"] = sum(
            item[side]["stockout_risk"] == "high" for item in product_results
        )
        aggregate[side]["products_at_medium_risk"] = sum(
            item[side]["stockout_risk"] == "medium" for item in product_results
        )
        aggregate[side]["stockout_risk"] = (
            "high" if aggregate[side]["stockout_days"] > 0
            else "medium" if aggregate[side]["products_at_medium_risk"] > 0
            else "low"
        )
        aggregate[side]["product_count"] = len(product_results)
        average_inventory = sum(
            item[side]["average_inventory_value"] or 0 for item in product_results
        )
        cogs = aggregate[side]["cost_of_goods_sold"]
        aggregate[side]["inventory_turnover"] = (
            round(cogs / average_inventory, 4)
            if cogs is not None and average_inventory > 0 else None
        )

    aggregate["difference"] = {
        key: (
            round(aggregate["scenario"][key] - aggregate["baseline"][key], 2)
            if isinstance(aggregate["scenario"].get(key), (int, float))
            and isinstance(aggregate["baseline"].get(key), (int, float))
            else None
        )
        for key in metric_keys + ("stockout_days",)
    }
    return {
        "as_of": as_of.isoformat(),
        "horizon_days": horizon_days,
        "assumptions": {
            "forecast_source": "Latest stored completed forecast with a consecutive window starting tomorrow",
            "demand_change_percent": demand_change_percent,
            "delivery_delay_days": delivery_delay_days,
            "additional_order_quantity_per_product": additional_order_quantity,
            "additional_order_arrival": "Supplier lead time plus scenario delay",
            "overdue_purchase_orders": "Not assumed to arrive unless their shifted expected date falls within the projection",
            "stock_rotation": "FEFO; stock expiring before a forecast day is wasted before sales",
        },
        "summary": aggregate,
        "products": product_results,
    }
