import unittest
from datetime import date, timedelta

import pandas as pd

from forecasting import (
    eligible_for_forecast,
    estimate_historical_event_effect,
    forecast_history_signature,
    forecast_history_start,
    forecast_product,
)


class ForecastProductTests(unittest.TestCase):
    def test_fills_missing_calendar_days_and_returns_requested_horizon(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [
                    as_of - timedelta(days=20),
                    as_of - timedelta(days=10),
                    as_of,
                ],
                "quantity": [2, 4, 6],
            }
        )

        result = forecast_product(sales, 7, as_of)

        self.assertTrue(result["sufficient_data"])
        self.assertEqual(len(result["daily_values"]), 7)
        self.assertEqual(result["history_days"], 21)
        self.assertEqual(result["active_days"], 3)
        self.assertTrue(all(item["predicted"] >= 0 for item in result["daily_values"]))

    def test_insufficient_history_is_explicit(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [as_of - timedelta(days=1), as_of],
                "quantity": [1, 2],
            }
        )

        result = forecast_product(sales, 15, as_of)

        self.assertFalse(result["sufficient_data"])
        self.assertIn("Requires at least", result["reason"])
        self.assertEqual(result["active_days"], 2)

    def test_invalid_or_non_positive_sales_do_not_become_demand(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [as_of, as_of, "invalid"],
                "quantity": [-3, 0, 100],
            }
        )

        result = forecast_product(sales, 30, as_of)

        self.assertFalse(result["sufficient_data"])
        self.assertEqual(result["active_days"], 0)

    def test_rejects_unsupported_horizon(self):
        with self.assertRaises(ValueError):
            forecast_product(pd.DataFrame(), 10, date(2026, 11, 14))

    def test_recent_sales_are_eligible_when_history_span_is_sufficient(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [
                    as_of - timedelta(days=20),
                    as_of - timedelta(days=10),
                    as_of,
                ],
                "quantity": [2, 4, 6],
            }
        )

        self.assertTrue(eligible_for_forecast(sales, as_of))

    def test_unchanged_dataset_signature_is_reused_on_next_day(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [
                    as_of - timedelta(days=30),
                    as_of - timedelta(days=20),
                    as_of - timedelta(days=10),
                ],
                "quantity": [2, 4, 6],
            }
        )

        self.assertEqual(
            forecast_history_signature(sales, as_of),
            forecast_history_signature(sales, as_of + timedelta(days=1)),
        )
        self.assertEqual(
            forecast_history_start(sales, as_of),
            forecast_history_start(sales, as_of + timedelta(days=1)),
        )

    def test_new_sale_changes_only_the_dataset_signature(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [
                    as_of - timedelta(days=30),
                    as_of - timedelta(days=20),
                    as_of - timedelta(days=10),
                ],
                "quantity": [2, 4, 6],
            }
        )
        updated_sales = pd.concat(
            [
                sales,
                pd.DataFrame({"sale_date": [as_of], "quantity": [3]}),
            ],
            ignore_index=True,
        )

        self.assertNotEqual(
            forecast_history_signature(sales, as_of),
            forecast_history_signature(updated_sales, as_of),
        )

    def test_history_window_start_matches_rolling_model_window(self):
        as_of = date(2026, 11, 14)
        sales = pd.DataFrame(
            {
                "sale_date": [
                    as_of - timedelta(days=500),
                    as_of - timedelta(days=400),
                    as_of - timedelta(days=300),
                    as_of - timedelta(days=20),
                ],
                "quantity": [1, 2, 3, 4],
            }
        )

        self.assertEqual(
            forecast_history_start(sales, as_of),
            as_of - timedelta(days=300),
        )

    def test_event_adjustment_requires_two_comparable_occurrences(self):
        sales_by_day = {}
        occurrences = []
        for event_date in (date(2024, 11, 1), date(2025, 11, 1)):
            event_start = event_date - timedelta(days=1)
            for offset in range(30, 0, -1):
                sales_by_day[event_start - timedelta(days=offset)] = 1
            for offset in range(-1, 2):
                sales_by_day[event_date + timedelta(days=offset)] = 6
            occurrences.append({
                "occasion_date": event_date,
                "pre_event_days": 1,
                "post_event_days": 1,
                "region": None,
            })

        estimate = estimate_historical_event_effect(sales_by_day, occurrences, set())

        self.assertEqual(estimate["evidence_occurrences"], 2)
        self.assertEqual(estimate["effect"]["change_percent"], 500)
        self.assertEqual(estimate["effect"]["evidence_type"], "historical_same_event_category")

    def test_single_matching_occurrence_is_insufficient_evidence(self):
        event_date = date(2025, 11, 1)
        event_start = event_date - timedelta(days=1)
        sales_by_day = {
            event_start - timedelta(days=offset): 1
            for offset in range(1, 31)
        }
        sales_by_day.update({
            event_date + timedelta(days=offset): 6
            for offset in range(-1, 2)
        })
        occurrence = {
            "occasion_date": event_date,
            "pre_event_days": 1,
            "post_event_days": 1,
            "region": None,
        }

        estimate = estimate_historical_event_effect(sales_by_day, [occurrence], set())

        self.assertIsNone(estimate["effect"])
        self.assertEqual(estimate["evidence_occurrences"], 1)

    def test_region_mismatch_is_not_used_as_historical_evidence(self):
        event_date = date(2025, 11, 1)
        occurrence = {
            "occasion_date": event_date,
            "pre_event_days": 1,
            "post_event_days": 1,
            "region": "North",
        }

        estimate = estimate_historical_event_effect({}, [occurrence], {"South"})

        self.assertIsNone(estimate["effect"])
        self.assertEqual(estimate["evidence_occurrences"], 0)


if __name__ == "__main__":
    unittest.main()
