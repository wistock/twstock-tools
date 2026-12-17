"""python3 -m unittest：不連網路。沒裝 mcp 套件時，只跳過登入那一組。"""
import importlib.util
import json
import tempfile
import time
import unittest
from pathlib import Path

import daily_chip_alert as d


def sample(force, conc, day="2026-12-16"):
    return {"個股": {"名稱": "範例", "代號": "0000"}, "資料日期": day, "當日價量": {"收": 10.0},
            "圖表數列": [{"圖表": "主力買賣超", "數列": force}, {"圖表": "籌碼集中度", "數列": conc}]}


class Rules(unittest.TestCase):
    def test_streak(self):
        for values, want in [([], 0), ([0], 0), ([1, -1, -2, -3], -3), ([5, 0, 2, 3], 2), ([-1, 4], 1)]:
            self.assertEqual(d.streak(values), want, values)

    def test_three_days_same_side_alerts_two_days_does_not(self):
        days = ["2026-12-14", "2026-12-15", "2026-12-16"]
        self.assertIn("主力連 3 日賣超", d.analyze(sample(dict(zip(days, [-1, -2, -3])), {}))["提醒"])
        self.assertEqual(d.analyze(sample(dict(zip(days, [1, -2, -3])), {}))["提醒"], [])

    def test_concentration_turn_and_jump(self):
        r = d.analyze(sample({}, {"2026-12-15": -1, "2026-12-16": 2.5}))
        self.assertEqual(r["提醒"], ["集中度由負轉正", "集中度一天變動 +3.50 個百分點"])
        self.assertEqual(d.analyze(sample({}, {"2026-12-15": -1, "2026-12-16": -2}))["提醒"], [])

    def test_missing_today_is_reported_not_replaced_by_yesterday(self):
        r = d.analyze(sample({"2026-12-13": -1, "2026-12-14": -1, "2026-12-15": -1}, {}))
        self.assertEqual((r["提醒"], r["缺"]), ([], ["主力買賣超", "籌碼集中度"]))
        self.assertIn("查不到主力買賣超、籌碼集中度", d.summary([r], "2026-12-16"))

    def test_page_escapes_and_labels_source(self):
        data = sample({"2026-12-16": 0}, {"2026-12-16": 0})
        data["個股"]["名稱"] = "<script>x"
        page = d.page([d.analyze(data)], "2026-12-16")
        self.assertNotIn("<script>", page)
        for must in ("資料來源：Wistock", "資料日期 2026-12-16", "不是投資建議", "<svg"):
            self.assertIn(must, page)

    def test_bad_dates_never_reach_files_or_page(self):
        for bad in ("../../x", "2026-13-01", "<b>", "", None, 20261216, "2026-12-16\n"):
            self.assertFalse(d.is_day(bad), bad)
            with self.assertRaises(ValueError):
                d.save([], bad, "unused")
        r = d.analyze(sample({"<script>": 1, "2026-12-16": 2}, {}))
        self.assertEqual(list(r["主力"]), ["2026-12-16"])

    def test_save_writes_csv_and_html(self):
        with tempfile.TemporaryDirectory() as t:
            d.save([d.analyze(sample({"2026-12-16": 5}, {"2026-12-16": 1}))], "2026-12-16", t)
            self.assertIn("範例", (Path(t) / "2026-12-16.csv").read_text("utf-8-sig"))


@unittest.skipUnless(importlib.util.find_spec("mcp"), "沒有安裝 mcp")
class Refresh(unittest.TestCase):
    def setUp(self):
        import wistock_client
        self.w = wistock_client
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.store = wistock_client.Store(Path(self.dir.name) / "oauth.json")
        self.calls = []

    def http(self, status, body=None):
        test = self

        class Http:
            def post(self, url, data, timeout):
                test.calls.append(data)
                return test.w.httpx2.Response(status, json=body or {}, request=test.w.httpx2.Request("POST", url))
        return Http()

    def login(self, expires_at):
        self.store.write(client={"client_id": "c"}, expires_at=expires_at, tokens={"access_token": "a1", "token_type": "Bearer", "refresh_token": "r1"})

    def test_login_is_kept_per_site_and_https_only(self):
        a, b = (self.w.Store(url=u).path for u in ("https://a.example/mcp", "https://b.example:8443/mcp"))
        self.assertEqual((a.name, b.name), ("oauth-a.example.json", "oauth-b.example-8443.json"))
        self.w.Store(url="http://127.0.0.1:9000/mcp")
        for bad in ("http://a.example/mcp", "ftp://a.example", "a.example/mcp"):
            with self.assertRaises(ValueError):
                self.w.Store(url=bad)

    def test_not_logged_in(self):
        with self.assertRaises(self.w.LoginRequired):
            self.w.refresh_if_needed(self.store, self.http(200))

    def test_valid_token_is_not_refreshed(self):
        self.login(time.time() + 3000)
        self.w.refresh_if_needed(self.store, self.http(500))
        self.assertEqual(self.calls, [])

    def test_expired_token_is_rotated_and_private(self):
        self.login(0)
        self.w.refresh_if_needed(self.store, self.http(200, {"access_token": "a2", "refresh_token": "r2", "expires_in": 3600}))
        self.assertEqual((self.calls[0]["refresh_token"], self.calls[0]["client_id"]), ("r1", "c"))
        data = json.loads(self.store.path.read_text())
        self.assertEqual((data["tokens"]["access_token"], data["tokens"]["refresh_token"]), ("a2", "r2"))
        self.assertGreater(data["expires_at"], time.time() + 3000)
        self.assertFalse(self.store.path.with_suffix(".lock").exists())
        if self.w.os.name == "posix":
            self.assertEqual(self.store.path.stat().st_mode & 0o077, 0)

    def test_revoked_login_says_login_again_but_server_error_does_not(self):
        self.login(0)
        with self.assertRaises(self.w.LoginRequired):
            self.w.refresh_if_needed(self.store, self.http(400))
        with self.assertRaises(self.w.httpx2.HTTPStatusError):
            self.w.refresh_if_needed(self.store, self.http(503))


if __name__ == "__main__":
    unittest.main()
