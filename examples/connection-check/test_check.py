"""python3 -m unittest：不連網路，也不需要安裝 mcp 套件。資料全部是虛構的。"""
import asyncio
import contextlib
import logging
import sys
import tempfile
import types
import unittest
import warnings
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

import check
import diagnose as dg

# 虛構的機密，用來確認它們不會出現在任何輸出
FAKE_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.ZmFrZXNpZ25hdHVyZQ"
FAKE_OPAQUE = "tk9Qw3eRt5yUi7oPa1sDf4gHj6kLz8xC"
FAKE_EMAIL = "someone.fake@example.com"
FAKE_WATCH = [{"股號": "ZZ901", "股名": "虛構鋼鐵", "群組": "祕密清單"}, {"股號": "ZZ902", "股名": "虛構生技", "群組": "祕密清單"}]
SECRETS = [FAKE_JWT, FAKE_OPAQUE, FAKE_EMAIL, "shortpw1", "虛構鋼鐵", "虛構生技", "ZZ901", "ZZ902", "祕密清單"]
GOOD = {
    "list_watchlist": {"自選股": FAKE_WATCH, "不重複檔數": 2, "網站": FAKE_EMAIL},
    "stock_snapshot": {"個股": {"股號": "DEMO01", "名稱": "示範一號"}, "資料日期": "2030-01-15"},
    "stock_health": {"總分": "18/30", "健檢日期": "2030-01-14"},
    "list_strategies": {"result": [{"trick_key": "DemoA"}]},
}
TOOL_NAMES = [*GOOD, "add_to_watchlist", "remove_from_watchlist"]


class LoginRequired(RuntimeError):
    """和 wistock_client.LoginRequired 同名：分類靠類別名稱。"""


class ConnectTimeout(Exception):
    pass


class Group(Exception):
    """模擬 anyio 包出來的 ExceptionGroup（Python 3.10 沒有內建的）。"""

    def __init__(self, *exceptions):
        super().__init__("group")
        self.exceptions = exceptions


class Fake:
    """假的 MCP：answers 是 工具名 → 回傳值、例外，或「永遠不回」(HANG)。記下每一次呼叫。"""

    HANG = object()

    def __init__(self, names=TOOL_NAMES, connect=None, **answers):
        self.names, self.connect_error, self.answers, self.calls = names, connect, {**GOOD, **answers}, []

    async def _give(self, value):
        if value is self.HANG:
            await asyncio.sleep(3600)
        if isinstance(value, BaseException):
            raise value
        return value

    @contextlib.asynccontextmanager
    async def open(self):
        await self._give(self.connect_error)

        async def names():
            return await self._give(self.names)

        async def call(tool, args):
            self.calls.append((tool, args))
            return await self._give(self.answers[tool])

        yield check.Session(names, call)


def results_of(fake, timeout=5):
    return asyncio.run(check.run_checks(fake.open, "DEMO01", timeout))


def by_tool(results):
    return {r["tool"]: r for r in results}


class CliCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.report = Path(self.tmp.name) / "r.md"

    def cli(self, *argv, fake=None):
        out, err = StringIO(), StringIO()
        patch = mock.patch.object(check, "open_wistock", fake.open) if fake else contextlib.nullcontext()
        with patch, redirect_stdout(out), redirect_stderr(err):
            code = check.main([*argv, "--out", str(self.report)])
        text = self.report.read_text(encoding="utf-8") if self.report.exists() else ""
        return code, out.getvalue() + err.getvalue(), text


class Statuses(unittest.TestCase):
    def status(self, answer, tool="stock_snapshot", timeout=5):
        return by_tool(results_of(Fake(**{tool: answer}), timeout))[tool]

    def test_success_with_dates_or_says_no_date(self):
        r = by_tool(results_of(Fake()))
        self.assertEqual({x["status"] for x in r.values()}, {"成功"})
        self.assertEqual((r["stock_snapshot"]["date"], r["stock_health"]["date"]), ("2030-01-15", "2030-01-14"))
        self.assertEqual({r[t]["date"] for t in ("list_watchlist", "list_strategies", "tools/list")}, {"沒有提供日期"})
        self.assertEqual(r["list_watchlist"]["detail"], "自選股 2 檔")

    def test_bad_date_is_not_copied_into_the_report(self):
        data = {**GOOD["stock_snapshot"], "資料日期": "2030-13-99 <script>"}
        self.assertEqual(self.status(data)["date"], "沒有提供日期")

    def test_not_logged_in(self):
        for error in (LoginRequired("x"), Group(Group(LoginRequired("x")))):
            r = self.status(error)
            self.assertEqual(r["status"], "未登入")
            self.assertIn("wistock_client.py login", r["step"])

    def test_http_401_is_not_logged_in(self):
        error = RuntimeError("401")
        error.response = types.SimpleNamespace(status_code=401)
        self.assertEqual(self.status(error)["status"], "未登入")

    def test_no_access_uses_the_two_existing_wordings(self):
        for code, words in (("mcp_not_enabled", "還沒有開通 MCP"), ("plan_required", "級別不含")):
            r = self.status(RuntimeError(f"stock_snapshot 失敗：{code}: nope"))
            self.assertEqual(r["status"], "沒有權限")
            self.assertIn(words, r["detail"])
            self.assertIn("@wistock", r["step"])

    def test_access_guidance_matches_the_jupyter_example(self):
        source = (check.HERE.parent / "jupyter-starter" / "wistock_df.py").read_text(encoding="utf-8")
        for words in (dg.TRIAL_URL, dg.access_message("mcp_not_enabled"), dg.access_message("plan_required"),
                      dg.ACCESS_STEP.replace(dg.TRIAL_URL, "{TRIAL_URL}")):
            self.assertIn(words, source)

    def test_no_data(self):
        for tool, answer in (("stock_snapshot", {"result": None}), ("stock_health", {"note": "無健檢資料"}),
                             ("list_strategies", {"result": []})):
            self.assertEqual(self.status(answer, tool)["status"], "查不到資料", tool)

    def test_unexpected_shape_is_an_error_not_empty_data(self):
        for tool in check.ALLOWED_TOOLS:
            self.assertEqual(self.status("<html>", tool)["status"], "其他錯誤", tool)

    def test_timeout_of_one_call_does_not_stop_the_rest(self):
        r = by_tool(results_of(Fake(stock_snapshot=Fake.HANG), timeout=0.2))
        self.assertEqual((r["stock_snapshot"]["status"], r["list_strategies"]["status"]), ("逾時", "成功"))

    def test_timeout_from_the_http_library(self):
        self.assertEqual(self.status(ConnectTimeout())["status"], "逾時")

    def test_connect_timeout_marks_everything(self):
        results = results_of(Fake(connect=Fake.HANG), timeout=0.2)
        self.assertEqual({r["status"] for r in results}, {"逾時"})
        self.assertEqual(len(results), 6)

    def test_other_error(self):
        r = self.status(ValueError("壞掉了"))
        self.assertEqual((r["status"], r["detail"]), ("其他錯誤", "錯誤類別 ValueError"))

    def test_http_status_and_unknown_class_names(self):
        error = type("SomethingNew", (Exception,), {})("x")
        error.response = types.SimpleNamespace(status_code=503)
        self.assertEqual(self.status(error)["detail"], "HTTP 503，錯誤類別 其他錯誤")

    def test_missing_package_says_how_to_install(self):
        first = results_of(Fake(connect=ModuleNotFoundError("No module named 'mcp'")))[0]
        self.assertIn("pip install -r requirements.txt", first["step"])

    def test_tool_list_missing_or_empty(self):
        self.assertEqual(results_of(Fake(names=["stock_health"]))[1]["status"], "其他錯誤")
        self.assertEqual(results_of(Fake(names=[]))[1]["status"], "查不到資料")

    def test_connection_dropping_midway_reports_the_real_cause(self):
        @contextlib.asynccontextmanager
        async def open_session():
            broken = asyncio.Event()

            async def names():
                return TOOL_NAMES

            async def call(tool, args):
                broken.set()
                await asyncio.sleep(3600)

            task = asyncio.current_task()

            async def killer():
                await broken.wait()
                task.cancel()

            helper = asyncio.ensure_future(killer())
            try:
                yield check.Session(names, call)
            except asyncio.CancelledError:
                raise LoginRequired("中途失效") from None
            finally:
                helper.cancel()

        results = asyncio.run(check.run_checks(open_session, "DEMO01", 5))
        self.assertEqual(results[2]["status"], "未登入")


    def test_cancelled_connection_is_reported_not_crashing(self):
        @contextlib.asynccontextmanager
        async def open_session():
            holder = asyncio.current_task()

            async def names():
                holder.cancel()
                await asyncio.sleep(3600)

            yield check.Session(names, names)

        results = asyncio.run(check.run_checks(open_session, "DEMO01", 5))
        self.assertEqual({r["status"] for r in results[1:]}, {"其他錯誤"})
        self.assertEqual(len(results), 6)


class Whitelist(unittest.TestCase):
    def test_write_tools_are_blocked_before_reaching_the_server(self):
        fake = Fake()

        async def attempt():
            async with fake.open() as session:
                for tool in ("add_to_watchlist", "remove_from_watchlist", "stock_angle"):
                    with self.assertRaises(check.ToolNotAllowed):
                        await session.call(tool, {"stock": "DEMO01"})

        asyncio.run(attempt())
        self.assertEqual(fake.calls, [])

    def test_a_full_run_calls_exactly_the_four_read_tools(self):
        fake = Fake()
        results_of(fake)
        self.assertEqual(fake.calls, [("list_watchlist", {}), ("stock_snapshot", {"stock": "DEMO01"}),
                                      ("stock_health", {"stock": "DEMO01"}), ("list_strategies", {})])
        self.assertEqual(check.ALLOWED_TOOLS, {t for t, _ in fake.calls})


class WatchlistCount(CliCase):
    def test_successful_watchlist_shows_only_the_count(self):
        _, screen, report = self.cli(fake=Fake())
        self.assertIn("自選股 2 檔", report)
        for text in (screen, report):
            for secret in SECRETS:
                self.assertNotIn(secret, text)


class NoRawTextComesOut(CliCase):
    """伺服器、例外、網址、路徑的原文一律不輸出。每個進得來的地方都塞假機密，終端機與報告都不能出現。"""

    HOME = str(Path.home())
    POISON = (f'password "shortpw1" token {FAKE_OPAQUE} jwt {FAKE_JWT} mail {FAKE_EMAIL} '
              f'watch 虛構鋼鐵 ZZ901 虛構生技 ZZ902 祕密清單 at {HOME}/private-notes')
    FORBIDDEN = [*SECRETS, HOME, "private-notes"]

    def assert_clean(self, screen, report, where):
        for name, text in (("終端機", screen), ("報告", report)):
            for secret in self.FORBIDDEN:
                self.assertNotIn(secret.lower(), text.lower(), f"{where}：{name}出現 {secret}")

    def run_clean(self, where, *argv, fake=None):
        code, screen, report = self.cli(*argv, fake=fake)
        self.assertTrue(report, where)
        self.assert_clean(screen, report, where)
        return code, screen, report

    def errors(self):
        status = RuntimeError(self.POISON)
        status.response = types.SimpleNamespace(status_code=self.POISON)
        chained = ValueError(self.POISON)
        chained.__cause__ = OSError(self.POISON)
        return [RuntimeError(self.POISON), RuntimeError(f"mcp_not_enabled {self.POISON}"),
                RuntimeError(f"timed out {self.POISON}"), LoginRequired(self.POISON), ModuleNotFoundError(self.POISON),
                type(FAKE_OPAQUE, (Exception,), {})(self.POISON), Group(chained), status,
                FileNotFoundError(2, self.POISON, f"{self.HOME}/private-notes")]

    def test_exception_messages_at_every_step(self):
        for error in self.errors():
            for where in ("connect", "names", *check.ALLOWED_TOOLS):
                fake = Fake(**{where: error})
                self.run_clean(f"{where}：{type(error).__name__[:20]}", fake=fake)

    def test_server_fields_at_every_step(self):
        answers = {
            "note": {"note": self.POISON},
            "string": self.POISON,
            "list": [self.POISON],
            "dates": {"個股": {"股號": self.POISON, "名稱": self.POISON}, "資料日期": self.POISON, "健檢日期": self.POISON,
                      "總分": self.POISON, "result": [{"trick_key": self.POISON}], "網站": self.POISON,
                      "自選股": [*FAKE_WATCH, {"股號": self.POISON}], "不重複檔數": self.POISON},
        }
        for kind, answer in answers.items():
            fake = Fake(names=[self.POISON, *check.ALLOWED_TOOLS], **{t: answer for t in check.ALLOWED_TOOLS})
            self.run_clean(kind, fake=fake)
        self.run_clean("缺工具", fake=Fake(names=[self.POISON, FAKE_EMAIL]))

    def test_library_logs_and_warnings_are_silenced(self):
        class Noisy(Fake):
            async def _give(inner, value):
                logging.getLogger("mcp.client").error(self.POISON)
                warnings.warn(self.POISON)
                return await super()._give(value)

        logging.disable(logging.NOTSET)
        self.run_clean("套件自己的訊息", fake=Noisy())

    def test_crash_outside_the_checks_prints_no_traceback_text(self):
        class Odd(BaseException):
            pass

        code, screen, report = self.cli(fake=Fake(list_strategies=Odd(self.POISON)))
        self.assertEqual(code, 1)
        self.assert_clean(screen, report, "健檢本身出錯")

    def test_interrupt_prints_no_traceback(self):
        out, err = StringIO(), StringIO()
        with mock.patch.object(check, "diagnose_all", side_effect=KeyboardInterrupt(self.POISON)), \
                redirect_stdout(out), redirect_stderr(err):
            self.assertEqual(check.main([]), 130)
        self.assert_clean(out.getvalue(), err.getvalue(), "中斷")

    def test_server_url(self):
        for url in (f"https://{FAKE_EMAIL}:shortpw1@host.example/{FAKE_OPAQUE}?k={FAKE_JWT}#虛構鋼鐵",
                    f"https://host.example{self.HOME}/private-notes", f"https://u.{FAKE_OPAQUE}:shortpw1#x@host.example/",
                    f"https://u.{FAKE_OPAQUE}:12/shortpw1@host.example/", f"{self.HOME}/private-notes",
                    f"https://[{FAKE_OPAQUE}", self.POISON):
            with mock.patch.dict("os.environ", {"WISTOCK_MCP_URL": url}):
                self.run_clean(url[:30], fake=Fake(connect=ValueError(url)))

    def test_report_location_is_not_printed(self):
        secret_dir = Path(self.tmp.name) / "private-notes"
        out, err = StringIO(), StringIO()
        with mock.patch.object(check, "DEFAULT_REPORT", secret_dir / "connection-check.md"), \
                mock.patch.object(check, "open_wistock", Fake().open), redirect_stdout(out), redirect_stderr(err):
            self.assertEqual(check.main([]), 0)
        self.assertNotIn("private-notes", out.getvalue() + err.getvalue())
        self.report = secret_dir  # 目標是資料夾：寫不進去
        with mock.patch.object(check, "open_wistock", Fake().open), redirect_stdout(out), redirect_stderr(err):
            self.assertEqual(check.main(["--out", str(secret_dir)]), 1)
        self.assertNotIn("private-notes", out.getvalue() + err.getvalue())


class Cli(CliCase):
    def test_demo_runs_without_the_mcp_package_and_without_connecting(self):
        with mock.patch.dict(sys.modules, {"wistock_client": None, "mcp": None, "httpx2": None}):
            code, screen, report = self.cli("--demo")
        self.assertEqual(code, 0)
        for text in (screen, report):
            self.assertIn("示範資料", text)
            self.assertIn("全部成功", text)
            self.assertNotIn("2330", text)

    def test_exit_codes(self):
        self.assertEqual(self.cli(fake=Fake())[0], 0)
        self.assertEqual(self.cli(fake=Fake(stock_health={"note": "無健檢資料"}))[0], 1)
        self.assertEqual(self.cli(fake=Fake(connect=LoginRequired("x")))[0], 3)
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit) as e:
            check.main(["--timeout", "0"])
        self.assertEqual(e.exception.code, 2)

    def test_report_has_one_table_row_per_check(self):
        _, screen, report = self.cli(fake=Fake(stock_health={"note": "無健檢資料"}))
        self.assertEqual(sum(x.startswith("| ") for x in report.splitlines()), 7)
        self.assertIn("下一步", screen)

    def test_default_server_is_the_one_wistock_client_uses(self):
        source = (check.HERE.parent / "python-automation" / "wistock_client.py").read_text(encoding="utf-8")
        self.assertIn(f'os.environ.get("WISTOCK_MCP_URL", "{check.DEFAULT_URL}")', source)

    def test_server_name_is_only_the_host(self):
        for url, want in (("https://chat.wistock.ai/mcp", "chat.wistock.ai"), ("http://127.0.0.1:9/mcp", "127.0.0.1"),
                          ("http://localhost:8/mcp", "localhost"), ("https://u:pw@host.example:8443/mcp?k=1", "host.example"),
                          ("host.example/mcp", "（網址格式不對）"), ("https://user:12@x/mcp", "（網址格式不對）"),
                          ("https://deadbeef1234/mcp", "（網址格式不對）"), ("http://[::1]:8/mcp", "::1")):
            self.assertEqual(dg.host_of(url), want, url)


class RealAdapter(CliCase):
    """open_wistock 接 wistock_client 的那一段：用假模組代替，不需要安裝套件。"""

    def module(self, connect):
        async def call(client, tool, args):
            client.called.append(tool)
            return GOOD[tool]

        return types.SimpleNamespace(connect=connect, call=call)

    def test_lists_tools_and_calls_through_the_shared_login(self):
        client = types.SimpleNamespace(called=[])

        async def list_tools():
            return types.SimpleNamespace(tools=[types.SimpleNamespace(name=n) for n in TOOL_NAMES])

        client.list_tools = list_tools

        @contextlib.asynccontextmanager
        async def connect():
            yield client

        with mock.patch.dict(sys.modules, {"wistock_client": self.module(connect)}):
            code, _, report = self.cli()
        self.assertEqual(code, 0, report)
        self.assertEqual(client.called, ["list_watchlist", "stock_snapshot", "stock_health", "list_strategies"])

    def test_login_required_from_the_shared_client(self):
        @contextlib.asynccontextmanager
        async def connect():
            raise LoginRequired("還沒登入")
            yield

        with mock.patch.dict(sys.modules, {"wistock_client": self.module(connect)}):
            code, screen, _ = self.cli()
        self.assertEqual(code, 3)
        self.assertIn("未登入", screen)


if __name__ == "__main__":
    unittest.main()
