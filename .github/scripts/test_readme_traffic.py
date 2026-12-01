import unittest
import xml.etree.ElementTree as ET

import readme_traffic as traffic


def day(date, count):
    return {"timestamp": date + "T00:00:00Z", "count": count}


class TrafficTests(unittest.TestCase):
    def test_seed_and_overlap(self):
        payload = {"clones": [day("2026-11-30", 5427), day("2026-12-01", 100)]}
        days = traffic.merge_days({}, payload)
        self.assertEqual(days, {"2026-12-01": 100})
        self.assertEqual(traffic.total_clones(days), 17039)
        self.assertEqual(traffic.merge_days(days, payload), days)

    def test_refresh_revises_daily_counts_and_retains_history(self):
        days = {"2026-12-01": 100, "2026-12-02": 200}
        result = traffic.merge_days(days, {"clones": [day("2026-12-02", 220),
                                                      day("2026-12-03", 150)]})
        self.assertEqual(result, {"2026-12-01": 100, "2026-12-02": 220,
                                  "2026-12-03": 150})
        self.assertEqual(traffic.merge_days(result, {"clones": []}), result)

    def test_invalid_count_and_badge(self):
        with self.assertRaises(ValueError):
            traffic.merge_days({}, {"clones": [day("2026-12-01", -1)]})
        badge = traffic.render_badge({})
        ET.fromstring(badge)
        self.assertIn("16,939", badge)
        self.assertIn("Nov 17, 2026", badge)


if __name__ == "__main__":
    unittest.main()
