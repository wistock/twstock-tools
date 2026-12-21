"""python3 -m unittest：不連網路、不推送。測試資料在 fixtures/evidence.json，是依 Wistock 回傳結構合成的假資料（股號、股名、數值都是虛構的）。

AI 與推送都用假的 http 物件（FakeServers），並驗證呼叫次數與送出的內容；真正的 httpx 連線另外用本機的小伺服器測一次。
"""
import asyncio
import contextlib
import copy
import importlib.util
import json
import json as jsonlib
import re
import sqlite3
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from decimal import Decimal
from io import StringIO
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlparse

import checker
import evidence
import llm
import push
import render
import researcher
import settings
import sources
import transport

FIX = json.loads((Path(__file__).parent / "fixtures" / "evidence.json").read_text(encoding="utf-8"))
run = asyncio.run
STOCK = {"code": "SYN001", "name": "合成股001", "industry": "資訊服務", "hits": 2, "total": 3}
LLM_ENV = {"LLM_BASE_URL": "http://127.0.0.1:18803/v1", "LLM_API_KEY": "sk-test-secret", "LLM_MODEL": "test-model"}
TG_ENV = {"TELEGRAM_BOT_TOKEN": "123456:SECRET-token", "TELEGRAM_CHAT_ID": "-100123"}


class LoginRequired(RuntimeError):
    """名字和 wistock_client.LoginRequired 一樣：sources.is_login_error 靠類別名稱判斷。"""


class FakeWistock:
    """假的 Wistock：run_strategies 回存下來的那一頁，其他工具依代號與面向回存下來的資料。"""

    def __init__(self, day=None, fail=(), matched=None, login_error=False):
        self.page = copy.deepcopy(FIX["run_strategies"])
        if day:
            self.page["資料日期"] = day
        if matched is not None:
            self.page["清單"] = [s for s in self.page["清單"] if s["股號"] in matched]
            self.page["該門檻符合"] = len(self.page["清單"])
            self.page["候選總數(命中≥1)"] = len(self.page["清單"])
        self.fail, self.calls, self.login_error = set(fail), [], login_error

    async def __call__(self, tool, args=None):
        args = args or {}
        self.calls.append((tool, args))
        if self.login_error:
            raise LoginRequired("登入已失效")
        if tool == "run_strategies":
            return copy.deepcopy(self.page)
        code = args["stock"]
        if code in self.fail:
            raise RuntimeError(f"{tool} 失敗：資料來源暫時異常")
        key = "health" if tool == "stock_health" else {"籌碼": "chip", "獲利成長": "growth"}[args["facet"]]
        return copy.deepcopy(FIX[code][key])

    def count(self, tool):
        return sum(1 for t, _ in self.calls if t == tool)


def facts_for(code="SYN001"):
    stock = {**STOCK, "code": code}
    return evidence.build_facts(stock, "2026-12-16", FIX[code]["health"], FIX[code]["chip"], FIX[code]["growth"])


def good_output(facts):
    f = {x.label: x for x in facts}
    hits, conc, flow, eps = f["命中策略數"], f["5 日籌碼集中度"], f["主力買賣超（單日）"], f["EPS（單季）"]
    return {"reasons": [
        {"text": f"同時命中 {hits.shown} 個策略（共 3 個策略）", "facts": [hits.id]},
        {"text": f"5 日籌碼集中度為 {conc.shown}%，單日主力買賣超 {flow.shown} 張", "facts": [conc.id, flow.id]},
        {"text": f"最近一季每股盈餘 {eps.shown} 元", "facts": [eps.id]}],
        "invalidation": {"text": "主力單日買賣超越過零軸，方向就變了", "fact": flow.id,
                         "direction": "below" if flow.value >= 0 else "above", "threshold": 0}}


class FakeServers:
    """假裝 LLM、Telegram、webhook 三個伺服器的 http 物件；記下每一次請求（種類、網址、內容、標頭）。"""

    def __init__(self, llm_answers=None, telegram_status=200, webhook_status=204, llm_status=200, raw_llm=None):
        self.requests, self.llm_answers, self.raw_llm, self.llm_calls = [], llm_answers, raw_llm, 0
        self.statuses = {"telegram": telegram_status, "webhook": webhook_status, "llm": llm_status}
        self.connect_error = set()

    async def post(self, url, json=None, headers=None):
        host = urlparse(url).hostname
        kind = "telegram" if host == "api.telegram.org" else "llm" if host == "127.0.0.1" else "webhook"
        self.requests.append((kind, url, json, headers or {}))
        if kind in self.connect_error:
            raise transport.TransportError("ConnectError")
        status = self.statuses[kind]
        if kind == "telegram":
            return transport.Reply(status, jsonlib.dumps({"ok": status == 200, "description": "chat not found"}))
        if kind == "webhook":
            return transport.Reply(status, "ok")
        if status != 200:
            return transport.Reply(status, "upstream error")
        self.llm_calls += 1
        if self.raw_llm is not None:
            return transport.Reply(200, self.raw_llm(self.llm_calls))
        answer = self.llm_answers(json, self.llm_calls) if self.llm_answers else self.default_answer(json)
        return transport.Reply(200, jsonlib.dumps({"choices": [{"message": {"content": answer}}]}))

    @staticmethod
    def default_answer(body):
        code = body["messages"][1]["content"].split("股票：")[1].split(" ")[0]
        return jsonlib.dumps(good_output(facts_for(code)[0]), ensure_ascii=False)

    @contextlib.asynccontextmanager
    async def client(self):
        yield self

    def of(self, kind):
        return [r for r in self.requests if r[0] == kind]


def memory_ledger():
    conn = sqlite3.connect(":memory:")
    conn.executescript(push.SCHEMA)
    return conn


def make_cfg(out, **kw):
    return {**settings.DEFAULTS, "db": ":memory:", "out": out, **kw}


class PipelineCase(unittest.TestCase):
    """跑完整流程的測試共用：暫存資料夾、攔截輸出、不真的等待。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.conn = memory_ledger()
        self.addCleanup(self.conn.close)
        push.PAUSE = 0

    def go(self, wistock, servers, *, channels=None, llm_cfg="default", **kw):
        cfg = make_cfg(self.tmp.name, **kw.pop("cfg", {}))
        llm_cfg = settings.llm_settings(LLM_ENV) if llm_cfg == "default" else llm_cfg
        channels = settings.channels_from_env({**TG_ENV, "WEBHOOK_URL": "https://example.invalid/hook"}) if channels is None else channels
        out, err = [], []

        async def main():
            async with servers.client() as http:
                return await researcher.run(wistock, http, cfg, llm_cfg, channels, self.conn, out=out.append, err=err.append, **kw)

        return run(main()), "\n".join(out), "\n".join(err)


class SyntheticFixtures(unittest.TestCase):
    """fixtures 是公開的：不得放真實股號、股名、券商或數值（MCP 原始資料不能整批公開）。"""

    def test_only_synthetic_codes_and_names(self):
        codes, names = set(), set()

        def scan(x):
            if isinstance(x, list):
                for v in x:
                    scan(v)
            if not isinstance(x, dict):
                return
            for k, v in x.items():
                if k in ("股號", "代號", "券商代號"):
                    codes.add(v)
                elif k in ("股名", "名稱", "券商名稱"):
                    names.add(v)
                elif k == "已比較":
                    names.update(v)
                elif k == "項目" and "·" in v:
                    names.add(v.split("·")[0])
                elif k == "股票":   # 「合成股001（SYN001）」
                    name, _, code = v.rstrip("）").partition("（")
                    names.add(name)
                    codes.add(code)
                scan(v)

        scan(FIX)
        codes |= set(FIX) - {"run_strategies"}
        self.assertGreater(len(codes), 15)
        self.assertEqual(sorted(c for c in codes if not re.fullmatch(r"SYNE?\d{2,3}|SB\d{2}", c)), [])
        self.assertEqual(sorted(n for n in names if not n.startswith("合成")), [])


class EvidenceTest(unittest.TestCase):
    def test_facts_have_value_unit_date_tool(self):
        facts, missing = facts_for("SYN001")
        self.assertEqual(missing, [])
        by = {f.label: f for f in facts}
        self.assertEqual([f.id for f in facts], [f"F{i}" for i in range(1, len(facts) + 1)])
        self.assertEqual((by["命中策略數"].value, by["命中策略數"].tool, by["命中策略數"].date), (2, "run_strategies", "2026-12-16"))
        self.assertEqual((by["健檢總分"].value, by["健檢總分"].unit, by["健檢總分"].also), (21, "分（滿分 30）", (30,)))
        self.assertEqual((by["主力買賣超（單日）"].value, by["主力買賣超（單日）"].unit, by["主力買賣超（單日）"].date), (450, "張", "2026-12-17"))
        self.assertEqual((by["EPS（單季）"].value, by["EPS（單季）"].date), (2.35, "2026Q3"))
        for f in facts:
            self.assertTrue(f.unit and f.date and f.tool, f)

    def test_derived_numbers_are_flagged_and_correct(self):
        facts, _ = facts_for("SYN001")
        by = {f.label: f for f in facts}
        flow = [s for s in FIX["SYN001"]["chip"]["圖表數列"] if s["圖表"] == "主力買賣超"][0]["數列"]
        self.assertEqual(by["主力買賣超（最近 5 筆合計）"].value, sum(sorted(flow.items())[i][1] for i in range(-5, 0)))
        self.assertTrue(by["主力買賣超（最近 5 筆合計）"].derived)
        self.assertAlmostEqual(by["大戶持股比例較上一期變化"].value, 0.24, places=6)
        self.assertTrue(by["大戶持股比例較上一期變化"].derived)
        self.assertFalse(by["收盤價"].derived)

    def test_missing_series_is_reported_not_invented(self):
        facts, missing = facts_for("SYN002")  # 金融股沒有毛利率
        self.assertEqual(missing, ["毛利率"])
        self.assertNotIn("毛利率", [f.label for f in facts])

    def test_wrong_stock_payload_is_rejected(self):
        stock = {**STOCK, "code": "SYN001"}
        facts, missing = evidence.build_facts(stock, "2026-12-16", FIX["SYN002"]["health"], FIX["SYN002"]["chip"], FIX["SYN002"]["growth"])
        self.assertEqual([f.label for f in facts], ["命中策略數"])
        self.assertEqual(len(missing), 3)
        self.assertTrue(all("不是 SYN001" in m for m in missing))

    def test_source_that_failed_is_named(self):
        facts, missing = evidence.build_facts(STOCK, "2026-12-16", None, FIX["SYN001"]["chip"], FIX["SYN001"]["growth"])
        self.assertEqual(missing, ["stock_health（查詢失敗）"])
        self.assertIn("收盤價", [f.label for f in facts])

    def test_bad_payloads_do_not_become_numbers(self):
        health = copy.deepcopy(FIX["SYN001"]["health"])
        health["總分"] = "很高"
        chip = copy.deepcopy(FIX["SYN001"]["chip"])
        for s in chip["圖表數列"]:
            if s["圖表"] == "主力買賣超":
                s["數列"] = {"2026-12-16": "N/A", "2026-12-17": True}
        facts, missing = evidence.build_facts(STOCK, "2026-12-16", health, chip, None)
        labels = [f.label for f in facts]
        self.assertNotIn("健檢總分", labels)
        self.assertNotIn("主力買賣超（單日）", labels)
        self.assertTrue(any("stock_health" in m for m in missing) and "主力買賣超" in missing)

    def test_gather_collects_errors_and_reraises_login(self):
        health, chip, growth, errors = run(evidence.gather(FakeWistock(fail={"SYN001"}), STOCK))
        self.assertEqual((health, chip, growth), (None, None, None))
        self.assertEqual(len(errors), 3)
        with self.assertRaises(RuntimeError) as cm:
            run(evidence.gather(FakeWistock(login_error=True), STOCK))
        self.assertTrue(sources.is_login_error(cm.exception))

    def test_gather_queries_one_at_a_time_with_exact_args(self):
        w = FakeWistock()
        run(evidence.gather(w, STOCK))
        self.assertEqual(w.calls, [("stock_health", {"stock": "SYN001"}), ("stock_angle", {"stock": "SYN001", "facet": "籌碼"}),
                                   ("stock_angle", {"stock": "SYN001", "facet": "獲利成長"})])


class CheckerTest(unittest.TestCase):
    def setUp(self):
        self.facts, _ = facts_for("SYN001")
        self.by = {f.label: f for f in self.facts}
        self.out = good_output(self.facts)

    def problems(self, out=None):
        return checker.check(out or self.out, self.facts, "SYN001")

    def reason(self, text, ids=None, n=0):
        out = copy.deepcopy(self.out)
        out["reasons"][n] = {"text": text, "facts": out["reasons"][n]["facts"] if ids is None else ids}
        return out

    def test_good_output_passes(self):
        self.assertEqual(self.problems(), [])

    def test_invented_number_is_blocked(self):
        for text in ("5 日籌碼集中度為 35.5%", "單日主力買賣超 4,500 張", "營收年增 25%"):
            self.assertTrue(self.problems(self.reason(text, [self.by["5 日籌碼集中度"].id])), text)

    def test_number_must_come_from_the_cited_fact(self):
        flow = self.by["主力買賣超（單日）"].id
        self.assertEqual(self.problems(self.reason("5 日籌碼集中度為 18.36%", [flow])) != [], True)

    def test_format_differences_are_tolerated(self):
        conc, flow5 = self.by["5 日籌碼集中度"].id, self.by["主力買賣超（最近 5 筆合計）"].id
        for text, ids in (("集中度約 18.4%", [conc]), ("集中度約 18%", [conc]), ("集中度 +18.36 %", [conc]),
                          ("最近 5 筆主力合計約 12,480 張", [flow5]), ("主力合計 12480 張", [flow5]),
                          ("主力合計約 1.2 萬張", [flow5]), ("2026-12-16 與 12/16 都是日期", [conc]),
                          ("同時命中 2/3 個策略", [self.by["命中策略數"].id]), ("健檢 21 分（滿分 30）", [self.by["健檢總分"].id])):
            self.assertEqual(self.problems(self.reason(text, ids)), [], text)

    def test_sign_and_unit_must_match(self):
        conc, flow = self.by["5 日籌碼集中度"].id, self.by["主力買賣超（單日）"].id
        self.assertTrue(self.problems(self.reason("主力單日 -450 張", [flow])))   # 實際是正的
        self.assertTrue(self.problems(self.reason("5 日籌碼集中度 -18.36%", [conc])))
        self.assertTrue(self.problems(self.reason("單日主力買賣超 450%", [flow])))   # 單位錯
        self.assertTrue(self.problems(self.reason("集中度 18.36 張", [conc])))

    def test_unknown_or_missing_fact_ids(self):
        self.assertTrue(any("不存在" in p for p in self.problems(self.reason("同時命中 2 個", ["F99"]))))
        self.assertTrue(self.problems(self.reason("同時命中 2 個", []))) 
        out = self.reason("同時命中 2 個", ["F1"])
        out["reasons"][0]["facts"] = "F1"
        self.assertTrue(self.problems(out))

    def test_reason_count_and_shape(self):
        out = copy.deepcopy(self.out)
        out["reasons"].pop()
        self.assertTrue(any("3 項" in p for p in self.problems(out)))
        out = copy.deepcopy(self.out)
        out["reasons"][0]["text"] = "第一行\n第二行"
        self.assertTrue(self.problems(out))
        self.assertTrue(self.problems(self.reason("這檔很強，建議買進", ["F1"])))
        self.assertTrue(self.problems({"reasons": "x", "invalidation": None}))

    def test_invalidation_rules(self):
        flow = self.by["主力買賣超（單日）"]
        ok = lambda **kw: self.problems({**self.out, "invalidation": {**self.out["invalidation"], **kw}})
        self.assertEqual(ok(), [])
        self.assertEqual(ok(direction="above", threshold=1000), [])
        self.assertTrue(any("已經成立" in p for p in ok(direction="above", threshold=100)))   # 450 已高於 100
        self.assertTrue(any("已經成立" in p for p in ok(direction="below", threshold=500)))
        self.assertTrue(ok(fact="F99"))
        self.assertTrue(ok(direction="up"))
        for bad in ("0", None, True, float("nan")):
            self.assertTrue(ok(threshold=bad), bad)
        self.assertTrue(ok(text="跌破 9,999 張就不成立"))                       # 文字裡編數字
        self.assertEqual(ok(text="低於 100 張就不成立", threshold=100, direction="below"), [])  # 門檻本身可以寫
        self.assertEqual(flow.value, 450)

    def test_parse_output(self):
        data = json.dumps(self.out, ensure_ascii=False)
        self.assertEqual(checker.parse_output(f"```json\n{data}\n```"), self.out)
        self.assertEqual(checker.parse_output(f"好的，結果如下：{data} 以上。"), self.out)
        for bad in ("", "我覺得這檔不錯", "{壞掉的 json", "[1, 2]", None):
            with self.assertRaises(checker.OutputError):
                checker.parse_output(bad)

    def test_decimal_matching_edges(self):
        self.assertTrue(checker._same(22.42, Decimal("22.4"), 1))
        self.assertTrue(checker._same(22.45, Decimal("22.5"), 1))   # 四捨五入
        self.assertTrue(checker._same(22.49, Decimal("22.4"), 1))   # 捨去
        self.assertFalse(checker._same(22.42, Decimal("22.3"), 1))


def reply_with(*answers):
    """依序回答：每次呼叫 LLM 就吐下一個答案（最後一個重複使用）。"""
    return lambda body, n: answers[min(n, len(answers)) - 1]


class LLMTest(unittest.TestCase):
    cfg = settings.llm_settings(LLM_ENV)

    def explain(self, servers):
        facts, _ = facts_for("SYN001")

        async def go():
            async with servers.client() as http:
                return await llm.explain(http, self.cfg, STOCK, facts)

        return run(go()), facts

    def test_first_try_passes_and_request_is_compatible(self):
        servers = FakeServers()
        x, _ = self.explain(servers)
        self.assertTrue(x.ok)
        self.assertEqual((x.attempts, servers.llm_calls), (1, 1))
        kind, url, body, headers = servers.requests[0]
        self.assertEqual(url, "http://127.0.0.1:18803/v1/chat/completions")
        self.assertEqual(headers["Authorization"], "Bearer sk-test-secret")
        self.assertEqual(sorted(body), ["messages", "model"])   # 不送 temperature／max_tokens／response_format
        self.assertEqual(body["model"], "test-model")
        self.assertEqual([m["role"] for m in body["messages"]], ["system", "user"])
        self.assertIn("F1｜命中策略數｜2個（共 3 個策略）｜資料日期 2026-12-16｜run_strategies", body["messages"][1]["content"])

    def test_non_json_then_good_retries_once_with_feedback(self):
        facts, _ = facts_for("SYN001")
        servers = FakeServers(reply_with("我覺得這檔不錯", json.dumps(good_output(facts), ensure_ascii=False)))
        x, _ = self.explain(servers)
        self.assertTrue(x.ok)
        self.assertEqual((x.attempts, servers.llm_calls), (2, 2))
        roles = [m["role"] for m in servers.requests[1][2]["messages"]]
        self.assertEqual(roles, ["system", "user", "assistant", "user"])
        self.assertIn("找不到 JSON", servers.requests[1][2]["messages"][3]["content"])

    def test_fabricated_number_is_caught_then_retry_succeeds(self):
        facts, _ = facts_for("SYN001")
        bad = good_output(facts)
        bad["reasons"][1]["text"] = "5 日籌碼集中度高達 88.8%"
        servers = FakeServers(reply_with(json.dumps(bad, ensure_ascii=False), json.dumps(good_output(facts), ensure_ascii=False)))
        x, _ = self.explain(servers)
        self.assertTrue(x.ok and x.attempts == 2)
        self.assertIn("88.8%", servers.requests[1][2]["messages"][3]["content"])

    def test_still_failing_after_retry_is_not_ok(self):
        facts, _ = facts_for("SYN001")
        bad = good_output(facts)
        bad["reasons"][1]["text"] = "5 日籌碼集中度高達 88.8%"
        servers = FakeServers(reply_with(json.dumps(bad, ensure_ascii=False)))
        x, _ = self.explain(servers)
        self.assertFalse(x.ok)
        self.assertFalse(x.call_failed)
        self.assertEqual((x.attempts, servers.llm_calls), (2, 2))
        self.assertTrue(any("88.8%" in p for p in x.problems))
        self.assertIsNone(x.output)

    def test_server_errors_retry_once_then_call_failed(self):
        servers = FakeServers(llm_status=503)
        x, _ = self.explain(servers)
        self.assertEqual((x.ok, x.call_failed, x.attempts, len(servers.requests)), (False, True, 2, 2))

    def test_auth_error_stops_immediately_without_leaking_key(self):
        servers = FakeServers(llm_status=401)
        with self.assertRaises(llm.LLMError) as cm:
            self.explain(servers)
        self.assertEqual(len(servers.requests), 1)
        self.assertNotIn("sk-test-secret", str(cm.exception))
        self.assertIn("401", str(cm.exception))

    def test_odd_response_shapes(self):
        facts, _ = facts_for("SYN001")
        text = json.dumps(good_output(facts), ensure_ascii=False)
        parts = [{"type": "text", "text": text[:30]}, {"type": "text", "text": text[30:]}]   # 內容拆成多段
        x, _ = self.explain(FakeServers(raw_llm=lambda n: json.dumps({"choices": [{"message": {"content": parts}}]})))
        self.assertTrue(x.ok)
        for raw in ({"error": "nope"}, {"choices": []}, {"choices": [{"message": {"content": 123}}]}):
            x, _ = self.explain(FakeServers(raw_llm=lambda n, raw=raw: json.dumps(raw)))
            self.assertTrue(x.call_failed, raw)
        x, _ = self.explain(FakeServers(raw_llm=lambda n: "<html>gateway</html>"))
        self.assertTrue(x.call_failed)
        self.assertIn("格式", x.problems[0])

    def test_connection_failure_retries_once_then_call_failed(self):
        servers = FakeServers()
        servers.connect_error.add("llm")
        x, _ = self.explain(servers)
        self.assertEqual((x.call_failed, x.attempts, len(servers.requests)), (True, 2, 2))
        self.assertIn("ConnectError", x.problems[0])


class RenderPushTest(unittest.TestCase):
    def setUp(self):
        push.PAUSE = 0

    def test_split_message(self):
        self.assertEqual(render.split_message("短短的", 100), ["短短的"])
        text = "\n\n".join(f"第 {i} 段\n" + "內容" * 40 for i in range(12))
        chunks = render.split_message(text, 300)
        self.assertGreater(len(chunks), 3)
        self.assertTrue(all(len(c) <= 300 for c in chunks))
        self.assertTrue(chunks[0].startswith(f"(1/{len(chunks)})\n") and chunks[-1].startswith(f"({len(chunks)}/{len(chunks)})\n"))
        body = "".join(c.split("\n", 1)[1] for c in chunks)
        for i in range(12):
            self.assertIn(f"第 {i} 段", body)

    def test_split_message_hard_cuts_a_single_huge_line(self):
        chunks = render.split_message("字" * 1000, 200)
        self.assertTrue(all(len(c) <= 200 for c in chunks))
        self.assertEqual(sum(len(c.split("\n", 1)[1]) for c in chunks), 1000)

    def test_telegram_request_and_leak_free_errors(self):
        ch = settings.channels_from_env(TG_ENV)[0]
        servers = FakeServers()
        sent = lambda: run(self._push(servers, ch, "哈囉"))
        self.assertEqual(sent(), 1)
        kind, url, body, _ = servers.requests[0]
        self.assertEqual(url, "https://api.telegram.org/bot123456:SECRET-token/sendMessage")
        self.assertEqual(body, {"chat_id": "-100123", "text": "哈囉", "disable_web_page_preview": True})
        servers = FakeServers(telegram_status=400)
        with self.assertRaises(push.PushError) as cm:
            run(self._push(servers, ch, "哈囉"))
        self.assertNotIn("SECRET", str(cm.exception))
        self.assertIn("chat not found", str(cm.exception))

    def test_connection_error_does_not_leak_url(self):
        ch = settings.channels_from_env(TG_ENV)[0]
        servers = FakeServers()
        servers.connect_error.add("telegram")
        with self.assertRaises(push.PushError) as cm:
            run(self._push(servers, ch, "x"))
        self.assertNotIn("SECRET", str(cm.exception))
        self.assertIn("ConnectError", str(cm.exception))

    def test_webhook_payload_by_service(self):
        cases = {"https://discord.com/api/webhooks/1/abc": {"content": "x"}, "https://hooks.slack.com/services/T/B/C": {"text": "x"},
                 "https://example.invalid/hook": {"content": "x", "text": "x"}}
        for url, expect in cases.items():
            ch = settings.channels_from_env({"WEBHOOK_URL": url})[0]
            servers = FakeServers()
            run(self._push(servers, ch, "x"))
            self.assertEqual(servers.requests[0][2], expect, url)
            self.assertEqual(servers.requests[0][1], url)

    def test_long_message_is_split_per_channel_limit(self):
        ch = settings.channels_from_env({"WEBHOOK_URL": "https://discord.com/api/webhooks/1/abc"})[0]
        servers = FakeServers()
        text = "\n".join(f"第 {i} 行 " + "字" * 60 for i in range(80))
        n = run(self._push(servers, ch, text))
        self.assertEqual(n, len(servers.requests))
        self.assertGreater(n, 2)
        self.assertTrue(all(len(r[2]["content"]) <= 2000 for r in servers.requests))

    def test_ledger(self):
        conn = memory_ledger()
        chans = settings.channels_from_env({**TG_ENV, "WEBHOOK_URL": "https://example.invalid/h"})
        self.assertEqual([c["name"] for c in push.pending_channels(conn, chans, "2026-12-16")], ["telegram", "webhook"])
        push.mark_sent(conn, "2026-12-16", chans[0], 2)
        self.assertEqual([c["name"] for c in push.pending_channels(conn, chans, "2026-12-16")], ["webhook"])
        self.assertEqual(len(push.pending_channels(conn, chans, "2026-12-17")), 2)
        conn.close()

    @staticmethod
    async def _push(servers, ch, text):
        async with servers.client() as http:
            return await push.push(http, ch, text)


class SettingsTest(unittest.TestCase):
    def write(self, tmp, obj):
        p = Path(tmp) / "c.json"
        p.write_text(json.dumps(obj) if not isinstance(obj, str) else obj, encoding="utf-8")
        return p

    def test_defaults_and_overrides(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = settings.load_config(self.write(tmp, {"top_n": 3, "min_hits": 3}))
            self.assertEqual((cfg["top_n"], cfg["min_hits"], cfg["strategies"]), (3, 3, settings.DEFAULTS["strategies"]))
            self.assertEqual(cfg["db"], str(Path(tmp) / "researcher.db"))
            self.assertEqual(cfg["global_filters"], [{"欄位": "市值", "op": "gt", "值": 0}])

    def test_bad_configs(self):
        bad = [{"top_n": 0}, {"top_n": 11}, {"top_n": "5"}, {"top_n": True}, {"min_hits": 4}, {"min_hits": 0}, {"strategies": ["OnlyOne"]},
               {"strategies": ["A", "A", "B"]}, {"global_filters": [{"欄位": "市值"}]}, {"notify_when_empty": "yes"}, {"db": ""},
               {"topn": 5}, "[1,2]", "{壞掉"]
        with tempfile.TemporaryDirectory() as tmp:
            for obj in bad:
                with self.assertRaises(ValueError, msg=obj):
                    settings.load_config(self.write(tmp, obj))
            with self.assertRaises(ValueError):
                settings.load_config(Path(tmp) / "不存在.json")

    def test_llm_settings(self):
        self.assertEqual(settings.llm_settings({"LLM_BASE_URL": "https://api.example.com/v1/", "LLM_API_KEY": "k", "LLM_MODEL": "m"})["base_url"],
                         "https://api.example.com/v1")
        self.assertEqual(settings.llm_settings({"LLM_BASE_URL": "http://localhost:11434/v1", "LLM_MODEL": "llama"})["api_key"], "")
        bad = [{}, {"LLM_BASE_URL": "https://a/v1", "LLM_API_KEY": "k"}, {"LLM_BASE_URL": "https://a.com/v1", "LLM_MODEL": "m"},
               {"LLM_BASE_URL": "http://remote.example.com/v1", "LLM_API_KEY": "k", "LLM_MODEL": "m"},
               {"LLM_BASE_URL": "ftp://a.com", "LLM_API_KEY": "k", "LLM_MODEL": "m"}]
        for env in bad:
            with self.assertRaises(ValueError, msg=env):
                settings.llm_settings(env)

    def test_channels(self):
        self.assertEqual(settings.channels_from_env({}), [])
        self.assertEqual([c["kind"] for c in settings.channels_from_env({**TG_ENV, "WEBHOOK_URL": "https://hooks.slack.com/x"})], ["telegram", "slack"])
        for env in ({"TELEGRAM_BOT_TOKEN": "123456:abc"}, {"TELEGRAM_CHAT_ID": "1"}, {**TG_ENV, "TELEGRAM_BOT_TOKEN": "壞掉"},
                    {**TG_ENV, "TELEGRAM_CHAT_ID": "abc"}, {"WEBHOOK_URL": "http://example.com/hook"}):
            with self.assertRaises(ValueError, msg=env):
                settings.channels_from_env(env)

    def test_env_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / ".env"
            f.write_text('# 註解\n\nLLM_MODEL="from-file"\nexport LLM_API_KEY=abc\nWEBHOOK_URL=https://x.example/h\n', encoding="utf-8")
            env = {"LLM_API_KEY": "from-env"}
            self.assertEqual(settings.load_env_file(f, env), 2)
            self.assertEqual(env, {"LLM_API_KEY": "from-env", "LLM_MODEL": "from-file", "WEBHOOK_URL": "https://x.example/h"})
            self.assertEqual(settings.load_env_file(Path(tmp) / "沒有.env", {}), 0)
            f.write_text("這行不對\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                settings.load_env_file(f, {})


class RunTest(PipelineCase):
    def test_normal_run_pushes_once_and_records(self):
        wistock, servers = FakeWistock(), FakeServers()
        code, out, err = self.go(wistock, servers, cfg={"top_n": 3})
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(wistock.count("run_strategies"), 1)
        self.assertEqual((wistock.count("stock_health"), wistock.count("stock_angle")), (3, 6))
        self.assertEqual(servers.llm_calls, 3)
        self.assertEqual(len(servers.of("telegram")), 1)
        self.assertEqual(len(servers.of("webhook")), 1)
        text = servers.of("telegram")[0][2]["text"]
        for needle in ("資料日期 2026-12-16", "1. SYN001 合成股001", "2. SYN002 合成股002", "3. SYN003 合成股003", "失效條件：", "Wistock", "不是投資建議", "test-model"):
            self.assertIn(needle, text)
        self.assertNotIn("4.", text)
        self.assertEqual(sorted(self.conn.execute("SELECT channel, day FROM sent")), [("telegram", "2026-12-16"), ("webhook", "2026-12-16")])
        saved = json.loads((Path(self.tmp.name) / "2026-12-16.json").read_text(encoding="utf-8"))
        self.assertEqual([s["code"] for s in saved["stocks"]], ["SYN001", "SYN002", "SYN003"])
        self.assertTrue(all(s["ai"]["ok"] for s in saved["stocks"]))
        self.assertTrue((Path(self.tmp.name) / "2026-12-16.md").read_text(encoding="utf-8").startswith("盤後研究員"))

    def test_rerun_same_day_does_not_resend(self):
        wistock, servers = FakeWistock(), FakeServers()
        self.go(wistock, servers, cfg={"top_n": 2})
        before = (len(servers.requests), servers.llm_calls, wistock.count("stock_health"))
        wistock2 = FakeWistock()
        code, out, err = self.go(wistock2, servers, cfg={"top_n": 2})
        self.assertEqual(code, 0)
        self.assertIn("已經推送過", out)
        self.assertEqual((len(servers.requests), servers.llm_calls), before[:2])
        self.assertEqual(wistock2.calls[0][0], "run_strategies")
        self.assertEqual(len(wistock2.calls), 1)   # 只問了一次資料日期

    def test_force_resends(self):
        wistock, servers = FakeWistock(), FakeServers()
        self.go(wistock, servers, cfg={"top_n": 1})
        self.go(FakeWistock(), servers, cfg={"top_n": 1}, force=True)
        self.assertEqual(len(servers.of("telegram")), 2)

    def test_new_day_is_pushed_and_older_day_is_refused(self):
        servers = FakeServers()
        self.go(FakeWistock(), servers, cfg={"top_n": 1})
        code, out, _ = self.go(FakeWistock(day="2026-12-17"), servers, cfg={"top_n": 1})
        self.assertEqual(code, 0)
        self.assertEqual(len(servers.of("telegram")), 2)
        with self.assertRaises(sources.QueryError):
            self.go(FakeWistock(day="2026-12-10"), servers, cfg={"top_n": 1})
        self.assertEqual(len(servers.of("telegram")), 2)

    def test_second_channel_added_later_only_gets_the_missing_one(self):
        servers = FakeServers()
        tg = settings.channels_from_env(TG_ENV)
        self.go(FakeWistock(), servers, channels=tg, cfg={"top_n": 1})
        both = settings.channels_from_env({**TG_ENV, "WEBHOOK_URL": "https://example.invalid/hook"})
        self.go(FakeWistock(), servers, channels=both, cfg={"top_n": 1})
        self.assertEqual((len(servers.of("telegram")), len(servers.of("webhook"))), (1, 1))

    def test_dry_run_prints_and_never_sends_or_records(self):
        wistock, servers = FakeWistock(), FakeServers()
        code, out, _ = self.go(wistock, servers, dry_run=True, cfg={"top_n": 1})
        self.assertEqual(code, 0)
        self.assertIn("1. SYN001 合成股001", out)
        self.assertEqual([r[0] for r in servers.requests], ["llm"])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM sent").fetchone()[0], 0)
        code, out, _ = self.go(FakeWistock(), servers, dry_run=True, cfg={"top_n": 1})   # 再跑一次還是會印
        self.assertIn("1. SYN001 合成股001", out)

    def test_no_llm_lists_every_fact_without_calling_ai(self):
        servers = FakeServers()
        code, out, _ = self.go(FakeWistock(), servers, llm_cfg=None, dry_run=True, cfg={"top_n": 2})
        self.assertEqual((code, servers.requests), (0, []))
        self.assertIn("查到的事實：", out)
        self.assertIn("F8 主力買賣超（單日） 450張（2026-12-17，stock_angle）", out)
        self.assertIn("缺資料：毛利率", out)
        self.assertIn("這份沒有用 AI", out)
        self.assertNotIn("失效條件", out)

    def test_empty_intersection_is_announced(self):
        servers = FakeServers()
        code, out, _ = self.go(FakeWistock(matched=()), servers)
        self.assertEqual(code, 0)
        text = servers.of("telegram")[0][2]["text"]
        self.assertIn("今天沒有個股同時命中", text)
        self.assertEqual((servers.llm_calls, len(servers.of("webhook"))), (0, 1))
        servers = FakeServers()
        code, out, _ = self.go(FakeWistock(matched=()), servers, cfg={"notify_when_empty": False}, dry_run=False, force=True)
        self.assertEqual((code, servers.requests), (0, []))
        self.assertIn("不推送", out)

    def test_llm_returns_non_json_every_time_marks_stock_and_still_sends_others(self):
        def answers(body, n):
            code = body["messages"][1]["content"].split("股票：")[1].split(" ")[0]
            return "抱歉我不會" if code == "SYN002" else FakeServers.default_answer(body)

        servers = FakeServers(answers)
        code, out, err = self.go(FakeWistock(), servers, cfg={"top_n": 3})
        text = servers.of("telegram")[0][2]["text"]
        self.assertEqual(code, 0)
        self.assertEqual(servers.llm_calls, 1 + 2 + 1)   # SYN002 試了兩次
        self.assertIn("2. SYN002 合成股002（金融保險）命中 2/3\n（AI 輸出未通過檢查，已嘗試 2 次", text)
        self.assertIn("F13 月營收年增率 -11.52%", text)    # 沒過檢查就退回事實清單，數字仍在
        self.assertIn("SYN002 AI 輸出未通過檢查", err)

    def test_llm_fabricating_numbers_is_blocked_not_sent(self):
        def answers(body, n):
            out = json.loads(FakeServers.default_answer(body))
            out["reasons"][2]["text"] = "預估明年每股盈餘 9.99 元"
            return json.dumps(out, ensure_ascii=False)

        servers = FakeServers(answers)
        code, out, err = self.go(FakeWistock(), servers, cfg={"top_n": 1})
        text = servers.of("telegram")[0][2]["text"]
        self.assertNotIn("9.99", text)   # 被擋下的內容不會出現在推送裡
        self.assertIn("AI 輸出未通過檢查", text)
        self.assertIn("9.99", err)       # 原因留在標準錯誤與稽核檔
        saved = json.loads((Path(self.tmp.name) / "2026-12-16.json").read_text(encoding="utf-8"))
        self.assertFalse(saved["stocks"][0]["ai"]["ok"])
        self.assertIn("9.99", "".join(saved["stocks"][0]["ai"]["problems"]))

    def test_llm_down_aborts_without_sending(self):
        servers = FakeServers(llm_status=503)
        code, out, err = self.go(FakeWistock(), servers, cfg={"top_n": 2})
        self.assertEqual(code, 1)
        self.assertEqual(servers.of("telegram") + servers.of("webhook"), [])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM sent").fetchone()[0], 0)
        self.assertIn("呼叫 AI 都失敗", err)

    def test_bad_llm_key_raises_for_exit_1(self):
        with self.assertRaises(llm.LLMError):
            self.go(FakeWistock(), FakeServers(llm_status=401), cfg={"top_n": 1})

    def test_one_stock_without_evidence_still_sends_but_exits_1(self):
        servers = FakeServers()
        code, out, err = self.go(FakeWistock(fail={"SYN002"}), servers, cfg={"top_n": 2})
        text = servers.of("telegram")[0][2]["text"]
        self.assertEqual(code, 1)
        self.assertIn("缺資料：stock_health（查詢失敗）、stock_angle 籌碼（查詢失敗）、stock_angle 獲利成長（查詢失敗）", text)
        self.assertIn("SYN002 查詢失敗", err)
        self.assertIn("（事實太少，沒有請 AI 寫理由）", text)
        self.assertEqual(servers.llm_calls, 1)   # 查不到佐證的那檔不浪費 AI 呼叫
        self.assertEqual(len(servers.of("telegram")), 1)

    def test_all_evidence_failing_aborts(self):
        servers = FakeServers()
        code, out, err = self.go(FakeWistock(fail={"SYN001", "SYN002"}, matched=("SYN001", "SYN002")), servers, cfg={"top_n": 2})
        self.assertEqual(code, 1)
        self.assertEqual(servers.requests, [])
        self.assertIn("都查不到", err)

    def test_push_failure_is_not_recorded_and_other_channel_still_goes(self):
        servers = FakeServers(telegram_status=400)
        code, out, err = self.go(FakeWistock(), servers, cfg={"top_n": 1})
        self.assertEqual(code, 1)
        self.assertEqual([r[0] for r in self.conn.execute("SELECT channel FROM sent")], ["webhook"])
        self.assertIn("telegram", err)
        self.assertNotIn("SECRET", err + out)
        servers.statuses["telegram"] = 200   # 修好之後重跑：只補送 telegram
        code, _, _ = self.go(FakeWistock(), servers, cfg={"top_n": 1})
        self.assertEqual(code, 0)
        self.assertEqual((len(servers.of("webhook")), self.conn.execute("SELECT COUNT(*) FROM sent").fetchone()[0]), (1, 2))

    def test_long_report_is_split(self):
        servers = FakeServers()
        channels = settings.channels_from_env({"WEBHOOK_URL": "https://discord.com/api/webhooks/1/abc"})
        code, _, _ = self.go(FakeWistock(), servers, channels=channels, llm_cfg=None, cfg={"top_n": 5})
        chunks = [r[2]["content"] for r in servers.of("webhook")]
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(c) <= 2000 for c in chunks))
        self.assertEqual(self.conn.execute("SELECT chunks FROM sent").fetchone()[0], len(chunks))

    def test_login_failure_propagates(self):
        with self.assertRaises(RuntimeError) as cm:
            self.go(FakeWistock(login_error=True), FakeServers())
        self.assertTrue(sources.is_login_error(cm.exception))

    def test_strategies_and_filters_are_passed_to_wistock(self):
        wistock = FakeWistock()
        self.go(wistock, FakeServers(), cfg={"top_n": 1})
        tool, args = wistock.calls[0]
        self.assertEqual(args["trick_keys"], settings.DEFAULTS["strategies"])
        self.assertEqual((args["min_hits"], args["global_filters"]), (2, [{"欄位": "市值", "op": "gt", "值": 0}]))


class MainTest(unittest.TestCase):
    """設定錯誤在連網之前就要結束（結束碼 2）。"""

    def main(self, argv, env):
        err = StringIO()
        with redirect_stderr(err), redirect_stdout(StringIO()):
            code = run(researcher.main(argv, env))
        return code, err.getvalue()

    def test_config_errors_exit_2_before_any_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"
            bad.write_text('{"top_n": 99}', encoding="utf-8")
            noenv = ["--env-file", str(Path(tmp) / "none.env")]
            cases = [(["--dry-run", "--config", str(bad), "--no-llm"] + noenv, {}, "top_n"),
                     (["--dry-run"] + noenv, {}, "LLM_BASE_URL"),
                     (["--no-llm"] + noenv, {}, "推送管道"),
                     (["--no-llm"] + noenv, {"TELEGRAM_BOT_TOKEN": "123456:abc"}, "TELEGRAM_CHAT_ID"),
                     (["--dry-run", "--no-llm", "--config", str(Path(tmp) / "nope.json")] + noenv, {}, "讀不了")]
            for argv, env, word in cases:
                code, err = self.main(argv, env)
                self.assertEqual(code, 2, argv)
                self.assertIn(word, err)

    def test_secrets_never_appear_in_config_errors(self):
        code, err = self.main(["--dry-run", "--env-file", "/nonexistent.env"], {**LLM_ENV, "LLM_BASE_URL": "ftp://x"})
        self.assertEqual(code, 2)
        self.assertNotIn("sk-test-secret", err)


class _Echo(BaseHTTPRequestHandler):
    seen = []

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        _Echo.seen.append((self.path, self.headers.get("Authorization"), self.headers.get("Content-Type"), json.loads(body)))
        code = 500 if self.path.startswith("/boom") else 200
        data = json.dumps({"choices": [{"message": {"content": "你好"}}]}).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@unittest.skipUnless(importlib.util.find_spec("httpx2"), "沒有安裝 httpx2（跟 mcp 一起裝）")
class RealHttpTest(unittest.TestCase):
    """真的用 httpx 連本機的小伺服器：確認實際送出的網址、標頭、內容，以及連不上時不洩漏網址。"""

    def test_wire_format_and_errors(self):
        server = HTTPServer(("127.0.0.1", 0), _Echo)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"

        async def go():
            async with transport.open_http(read=10) as http:
                llm_cfg = {"base_url": base + "/v1", "api_key": "sk-wire", "model": "m"}
                reply = await llm.complete(http, llm_cfg, [{"role": "user", "content": "嗨"}])
                bad = await http.post(base + "/boom", json={"a": 1})
                try:
                    await http.post("http://127.0.0.1:1/bot123:SECRET/sendMessage", json={})
                except transport.TransportError as e:
                    return reply, bad, str(e)

        reply, bad, err = run(go())
        self.assertEqual(reply, "你好")
        self.assertEqual(bad.status_code, 500)
        self.assertEqual(_Echo.seen[0][:3], ("/v1/chat/completions", "Bearer sk-wire", "application/json"))
        self.assertEqual(_Echo.seen[0][3], {"model": "m", "messages": [{"role": "user", "content": "嗨"}]})
        self.assertNotIn("SECRET", err)
        self.assertNotIn("127.0.0.1", err)


class ReuseTest(unittest.TestCase):
    def test_uses_signal_backtest_fetch_and_validation(self):
        self.assertEqual(sources.fetch_signals.__module__, "collect")
        self.assertTrue(sources.is_day("2026-12-16") and not sources.is_day("2026-13-01"))

    def test_fetch_signals_reads_the_saved_page(self):
        snap = run(sources.fetch_signals(FakeWistock(), settings.DEFAULTS))
        self.assertEqual((snap["day"], len(snap["stocks"]), snap["candidates"]), ("2026-12-16", 6, 50))
        self.assertEqual([s["code"] for s in snap["stocks"]][:3], ["SYN001", "SYN002", "SYN003"])
        self.assertIn("命中數可能偏少", snap["note"])


if __name__ == "__main__":
    unittest.main()
