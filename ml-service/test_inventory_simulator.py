import unittest
from datetime import date, timedelta

from inventory_simulator import select_forecast_window, simulate_inventory


class InventorySimulatorTests(unittest.TestCase):
    def setUp(self):
        self.as_of = date(2026, 12, 1)
        self.product = {
            "id": 1,
            "name": "Tea",
            "category": "Grocery",
            "stock_quantity": 10,
            "cost_price": 2,
            "selling_price": 5,
            "discount_percentage": 0,
            "reorder_level": 2,
            "lead_time_days": 2,
            "expiry_date": None,
        }
        self.batches = {
            1: [{
                "id": 1,
                "quantity_remaining": 10,
                "unit_cost": 2,
                "expiry_date": None,
                "received_at": self.as_of,
            }]
        }

    def run_simulation(
        self,
        *,
        demand_change=0,
        delivery_delay=0,
        additional_quantity=0,
        daily_demand=2,
        batches=None,
        stock=None,
        orders=None,
        horizon=7,
        forecast_days=None,
    ):
        product = dict(self.product)
        if stock is not None:
            product["stock_quantity"] = stock
        forecast = [{
            "date": (self.as_of + timedelta(days=index + 1)).isoformat(),
            "predicted": daily_demand,
        } for index in range(horizon if forecast_days is None else forecast_days)]
        return simulate_inventory(
            [product],
            {1: forecast},
            self.batches if batches is None else batches,
            {1: orders or []},
            horizon_days=horizon,
            as_of=self.as_of,
            demand_change_percent=demand_change,
            delivery_delay_days=delivery_delay,
            additional_order_quantity=additional_quantity,
        )["products"][0]

    def test_selects_current_window_from_a_forecast_generated_earlier(self):
        stored_forecast = [{
            "date": (self.as_of - timedelta(days=6) + timedelta(days=index)).isoformat(),
            "predicted": index,
        } for index in range(90)]

        selected = select_forecast_window(stored_forecast, self.as_of, 7)

        self.assertEqual(
            [day["date"] for day in selected],
            [(self.as_of + timedelta(days=index)).isoformat() for index in range(1, 8)],
        )
        self.assertEqual([day["predicted"] for day in selected], list(range(7, 14)))

    def test_rejects_forecast_without_full_future_window(self):
        stored_forecast = [{
            "date": (self.as_of - timedelta(days=6) + timedelta(days=index)).isoformat(),
            "predicted": index,
        } for index in range(7)]

        self.assertIsNone(select_forecast_window(stored_forecast, self.as_of, 7))

    def test_daily_stock_balance_and_lost_sales(self):
        result = self.run_simulation()
        baseline = result["baseline"]

        self.assertEqual(baseline["starting_stock"], 10)
        self.assertEqual(baseline["expected_units_sold"], 10)
        self.assertEqual(baseline["lost_sales_units"], 4)
        self.assertEqual(baseline["projected_ending_stock"], 0)
        self.assertEqual(baseline["stockout_days"], 2)
        self.assertEqual(self.batches[1][0]["quantity_remaining"], 10)
        for day in baseline["timeline"]:
            self.assertAlmostEqual(
                day["opening_stock"] + day["incoming_deliveries"]
                - day["units_sold"] - day["expiry_wastage_quantity"],
                day["closing_stock"],
            )

    def test_demand_decrease_changes_sales_and_ending_stock(self):
        result = self.run_simulation(demand_change=-50)

        self.assertEqual(result["scenario"]["expected_units_sold"], 7)
        self.assertEqual(result["scenario"]["lost_sales_units"], 0)
        self.assertEqual(result["scenario"]["projected_ending_stock"], 3)
        self.assertEqual(result["difference"]["revenue"], -15)

    def test_fefo_excludes_expired_stock_and_tracks_wastage(self):
        first_day = self.as_of + timedelta(days=1)
        batches = {
            1: [
                {
                    "id": 1,
                    "quantity_remaining": 4,
                    "unit_cost": 2,
                    "expiry_date": first_day - timedelta(days=1),
                    "received_at": self.as_of,
                },
                {
                    "id": 2,
                    "quantity_remaining": 2,
                    "unit_cost": 3,
                    "expiry_date": first_day,
                    "received_at": self.as_of,
                },
            ]
        }

        result = self.run_simulation(
            batches=batches, stock=6, daily_demand=1, horizon=3
        )["scenario"]

        self.assertEqual(result["expected_units_sold"], 1)
        self.assertEqual(result["expiry_wastage_quantity"], 5)
        self.assertEqual(result["projected_ending_stock"], 0)

    def test_delivery_delay_causes_lost_sales_and_extra_order_is_hypothetical(self):
        first_day = self.as_of + timedelta(days=1)
        orders = [{
            "quantity_remaining": 14,
            "expected_delivery_date": first_day,
            "unit_cost": 2,
        }]
        result = self.run_simulation(
            stock=0,
            batches={1: []},
            orders=orders,
            delivery_delay=2,
            additional_quantity=4,
            daily_demand=2,
        )

        self.assertEqual(result["baseline"]["lost_sales_units"], 0)
        self.assertGreater(result["scenario"]["lost_sales_units"], 0)
        self.assertEqual(result["scenario"]["timeline"][0]["incoming_deliveries"], 0)
        self.assertEqual(
            orders[0]["expected_delivery_date"],
            first_day,
            "Simulation must not mutate purchase-order data.",
        )

    def test_hypothetical_order_uses_supplier_cost_without_creating_inventory(self):
        product = dict(self.product, supplier_unit_cost=4, lead_time_days=0)
        forecast = [{"date": (self.as_of + timedelta(days=1)).isoformat(), "predicted": 2}]
        result = simulate_inventory(
            [dict(product, stock_quantity=0)],
            {1: forecast},
            {1: []},
            {1: []},
            horizon_days=1,
            as_of=self.as_of,
            demand_change_percent=0,
            delivery_delay_days=0,
            additional_order_quantity=4,
        )["products"][0]["scenario"]

        self.assertEqual(result["expected_units_sold"], 2)
        self.assertEqual(result["cost_of_goods_sold"], 8)
        self.assertEqual(result["gross_profit"], 2)
        self.assertEqual(result["projected_ending_stock"], 2)
        self.assertEqual(product["stock_quantity"], 10)

    def test_overdue_open_order_is_not_assumed_to_arrive_without_a_future_date(self):
        result = self.run_simulation(
            stock=0,
            batches={1: []},
            daily_demand=1,
            horizon=1,
            orders=[{
                "quantity_remaining": 5,
                "expected_delivery_date": self.as_of,
                "unit_cost": 2,
            }],
        )["baseline"]

        self.assertEqual(result["timeline"][0]["incoming_deliveries"], 0)
        self.assertEqual(result["lost_sales_units"], 1)

    def test_rejects_missing_forecast_and_unreconciled_batch_stock(self):
        with self.assertRaisesRegex(ValueError, "No stored forecast"):
            self.run_simulation(horizon=14, forecast_days=7)

        with self.assertRaisesRegex(ValueError, "exceeds product stock"):
            self.run_simulation(
                stock=5,
                batches={1: [{
                    "quantity_remaining": 6,
                    "unit_cost": 2,
                    "expiry_date": None,
                }]},
            )


if __name__ == "__main__":
    unittest.main()
