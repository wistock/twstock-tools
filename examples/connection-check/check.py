"""MCP 連線健檢：跑一次，逐項檢查哪裡正常、哪裡壞掉，並產生一頁可以貼給別人看的診斷報告。只讀不寫。

    python check.py             連上 Wistock MCP 實際檢查（登入沿用 ../python-automation 的授權檔）
    python check.py --demo      用虛構資料示範，不連線、不用安裝套件
    python check.py --timeout 90    每一步最多等幾秒（預設 30）

報告寫到 reports/connection-check.md。終端機和報告只有固定的說明文字與檢查過的欄位，
伺服器回的文字、錯誤訊息、網址裡的帳密與參數、檔案路徑都不會寫出來。
結束代碼：0 全部成功、1 有項目沒通過、2 指令參數不對、3 要重新登入。
"""
import argparse
import asyncio
import contextlib
import datetime
import importlib.metadata
import logging
import os
import platform
import re
import sys
import unicodedata
import warnings
from pathlib import Path

import diagnose as dg

HERE = Path(__file__).resolve().parent
DEFAULT_REPORT = HERE / "reports" / "connection-check.md"
ALLOWED_TOOLS = frozenset({"list_watchlist", "stock_snapshot", "stock_health", "list_strategies"})
NO_DATE = "沒有提供日期"
DEFAULT_URL = "https://chat.wistock.ai/mcp"  # 和 wistock_client 的預設值一致（test_check 檢查）
LIVE_STOCK, DEMO_STOCK = "2330", "DEMO01"
CONNECT_LABEL, TOOLS_LABEL = "連線與登入", "工具清單"


class ToolNotAllowed(RuntimeError):
    """健檢只准呼叫 ALLOWED_TOOLS 裡的唯讀工具。"""


class Session:
    """健檢唯一能碰到 MCP 的入口：只能列工具、呼叫白名單裡的工具。"""

    def __init__(self, list_tools, call):
        self._list_tools, self._call = list_tools, call

    async def tool_names(self):
        return await self._list_tools()

    async def call(self, tool, args=None):
        if tool not in ALLOWED_TOOLS:
            raise ToolNotAllowed(f"健檢不允許呼叫 {tool}")
        return await self._call(tool, args or {})


@contextlib.asynccontextmanager
async def open_wistock():
    """重用 python-automation 的登入與授權換新。"""
    sys.path.insert(0, str(HERE.parent / "python-automation"))
    try:
        import wistock_client
    finally:
        sys.path.pop(0)
    async with wistock_client.connect() as client:
        async def names():
            return [t.name for t in (await client.list_tools()).tools]

        async def call(tool, args):
            return await wistock_client.call(client, tool, args)

        yield Session(names, call)


@contextlib.asynccontextmanager
async def open_demo():
    """虛構資料：股號、股名、數字都是假的。"""
    data = {
        "list_watchlist": {"自選股": [{"股號": "DEMO01", "股名": "示範一號"}, {"股號": "DEMO02", "股名": "示範二號"}], "不重複檔數": 2},
        "stock_snapshot": {"個股": {"股號": "DEMO01", "名稱": "示範一號"}, "資料日期": "2030-01-15"},
        "stock_health": {"股票": "示範一號（DEMO01）", "健檢日期": "2030-01-15", "總分": "18/30"},
        "list_strategies": {"result": [{"trick_key": "DemoA"}, {"trick_key": "DemoB"}, {"trick_key": "DemoC"}]},
    }

    async def names():
        return sorted(data)

    async def call(tool, args):
        return data[tool]

    yield Session(names, call)


def row(label, status, detail, tool="", date=NO_DATE, step=None, error=None):
    return {"label": label, "tool": tool, "status": status, "date": date, "detail": detail,
            "step": step or dg.next_step(status, error)}


def failed(label, error, tool=""):
    """例外 → 一列結果。例外訊息只用來分類，不寫出來。"""
    return row(label, dg.classify(error), dg.describe(error), tool, error=error)


def day_of(value):
    """只放行真的日期，而且寫出去的是自己重新格式化的字串。"""
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value, re.ASCII):
        return NO_DATE
    try:
        return datetime.date.fromisoformat(value).isoformat()
    except ValueError:
        return NO_DATE


def unreadable(label, tool, data):
    """回應裡沒有預期的欄位。伺服器有附說明（note）或明確給空值，算查不到資料；其他算格式看不懂。"""
    if isinstance(data, dict) and isinstance(data.get("note"), str):
        return row(label, dg.NO_DATA, "伺服器說沒有資料", tool)
    if data is None or (isinstance(data, dict) and "result" in data and not data["result"]):
        return row(label, dg.NO_DATA, "伺服器回傳空的結果", tool)
    return row(label, dg.ERROR, "回應格式和預期不同", tool)


def read_watchlist(label, tool, data):
    """只回檔數。"""
    listing = data.get("自選股") if isinstance(data, dict) else None
    if not isinstance(listing, list):
        return row(label, dg.ERROR, "回應格式和預期不同", tool)
    count = data.get("不重複檔數")
    if type(count) is not int or count < 0:
        count = len({str(x.get("股號")) for x in listing if isinstance(x, dict)})
    step = None if count else "自選股是空的：要用自選股功能，先到 Wistock 加股票"
    return row(label, dg.OK, f"自選股 {count} 檔", tool, step=step)


def read_snapshot(label, tool, data):
    if not isinstance(data, dict) or not isinstance(data.get("個股"), dict):
        return unreadable(label, tool, data)
    return row(label, dg.OK, "有回傳個股行情", tool, date=day_of(data.get("資料日期")))


def read_health(label, tool, data):
    if not isinstance(data, dict) or not data.get("總分"):
        return unreadable(label, tool, data)
    return row(label, dg.OK, "有回傳健檢分數", tool, date=day_of(data.get("健檢日期")))


def read_strategies(label, tool, data):
    listing = data.get("result") if isinstance(data, dict) else data
    if not isinstance(listing, list) or not listing:
        return unreadable(label, tool, data)
    return row(label, dg.OK, f"共 {len(listing)} 個策略", tool)


def plan(stock):
    return [("自選股", "list_watchlist", {}, read_watchlist),
            (f"個股行情（{stock}）", "stock_snapshot", {"stock": stock}, read_snapshot),
            (f"個股健檢（{stock}）", "stock_health", {"stock": stock}, read_health),
            ("選股策略清單", "list_strategies", {}, read_strategies)]


def read_tools(names):
    if not names:
        return row(TOOLS_LABEL, dg.NO_DATA, "工具清單是空的", "tools/list")
    missing = sorted(ALLOWED_TOOLS - set(names))
    if missing:
        return row(TOOLS_LABEL, dg.ERROR, f"共 {len(names)} 個工具，缺少健檢要用的：{'、'.join(missing)}", "tools/list")
    return row(TOOLS_LABEL, dg.OK, f"共 {len(names)} 個工具，健檢要用的都在", "tools/list")


def ended_with(holder):
    """連線那個 task 結束的原因。被取消時沒有例外可拿，直接取會讓整支程式中斷。"""
    return (None if holder.cancelled() else holder.exception()) or ConnectionError("連線已中斷")


async def within(coro, holder, timeout):
    """等一個步驟：超過時間算逾時；連線本身先斷掉時，丟出斷線的真正原因。"""
    task = asyncio.ensure_future(coro)
    done, _ = await asyncio.wait({task, holder}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
    if task in done:
        return task.result()
    task.cancel()
    await asyncio.wait({task}, timeout=1)
    if holder in done:
        raise ended_with(holder)
    raise TimeoutError("沒有回應")


async def check_tools(session, holder, stock, timeout):
    results = []
    try:
        results.append(read_tools(await within(session.tool_names(), holder, timeout)))
    except Exception as e:
        results.append(failed(TOOLS_LABEL, e, "tools/list"))
    for label, tool, args, read in plan(stock):  # 一個一個查，不要同時大量發送
        try:
            data = await within(session.call(tool, args), holder, timeout)
            results.append(read(label, tool, data))
        except Exception as e:
            results.append(failed(label, e, tool))
    return results


def not_run(first, stock):
    """連線沒成功：其他項目沿用同一個原因，並講明沒有執行。"""
    rest = [(TOOLS_LABEL, "tools/list")] + [(label, tool) for label, tool, _, _ in plan(stock)]
    return [first] + [row(label, first["status"], "沒有執行：連線沒有成功", tool, step="先解決「連線與登入」")
                      for label, tool in rest]


async def run_checks(open_session, stock, timeout):
    ready, finished = asyncio.get_running_loop().create_future(), asyncio.Event()

    async def hold():  # 連線的開與關要在同一個 task 裡
        async with open_session() as session:
            ready.set_result(session)
            await finished.wait()

    holder = asyncio.ensure_future(hold())
    await asyncio.wait({holder, ready}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
    try:
        if not ready.done():
            error = ended_with(holder) if holder.done() else TimeoutError("沒有連上")
            return not_run(failed(CONNECT_LABEL, error), stock)
        connected = row(CONNECT_LABEL, dg.OK, "連線成功，登入有效")
        return [connected, *await check_tools(ready.result(), holder, stock, timeout)]
    finally:
        finished.set()
        if not ready.done():
            holder.cancel()
        done, _ = await asyncio.wait({holder}, timeout=5)
        if not done:
            holder.cancel()
        elif not holder.cancelled():
            holder.exception()  # 取走例外；結果已經記在上面


def server_name():
    return dg.host_of(os.environ.get("WISTOCK_MCP_URL", DEFAULT_URL))


def environment(demo):
    try:
        sdk = importlib.metadata.version("mcp")
    except importlib.metadata.PackageNotFoundError:
        sdk = "未安裝"
    now = datetime.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M %z")
    server = "沒有連線（示範）" if demo else server_name()
    return f"檢查時間 {now}｜伺服器 {server}｜{platform.system()}｜Python {platform.python_version()}｜mcp 套件 {sdk}"


def title(demo):
    return "Wistock MCP 連線健檢" + ("（示範資料，不是真的檢查結果）" if demo else "")


def verdict(results):
    bad = sum(r["status"] != dg.OK for r in results)
    return f"{bad} 項需要處理" if bad else "全部成功"


def width(text):
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in text)


def table(results, demo):
    rows = [("項目", "結果", "資料日期", "說明")]
    rows += [(r["label"], r["status"], r["date"], r["detail"]) for r in results]
    sizes = [max(width(x[i]) for x in rows) for i in range(3)]
    lines = [title(demo), environment(demo), ""]
    lines += ["  ".join(c + " " * (sizes[i] - width(c)) for i, c in enumerate(x[:3])) + "  " + x[3] for x in rows]
    steps = [f"- {r['label']}：{r['step']}" for r in results if r["step"] != dg.next_step(dg.OK)]
    if steps:
        lines += ["", "下一步", *steps]
    return "\n".join([*lines, "", verdict(results)])


def markdown(results, demo):
    head = ["項目", "工具", "結果", "資料日期", "說明", "下一步"]
    lines = [f"# {title(demo)}", "", environment(demo), "", f"**{verdict(results)}**", "",
             "| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    keys = ("label", "tool", "status", "date", "detail", "step")
    lines += ["| " + " | ".join(r[k] for k in keys) + " |" for r in results]
    return "\n".join([*lines, "", "本報告只含固定說明與檢查過的欄位，不含伺服器原文。資料來源：Wistock。", ""])


def exit_code(results):
    if any(r["status"] == dg.NO_LOGIN for r in results):
        return 3
    return 0 if all(r["status"] == dg.OK for r in results) else 1


def positive(text):
    value = float(text)
    if not 0 < value < float("inf"):
        raise argparse.ArgumentTypeError("秒數要大於 0")
    return value


def parse_args(argv):
    ap = argparse.ArgumentParser(description="Wistock MCP 連線健檢（只讀不寫）")
    ap.add_argument("--demo", action="store_true", help="用虛構資料示範，不連線")
    ap.add_argument("--timeout", type=positive, default=30.0, help="每一步最多等幾秒（預設 30）")
    ap.add_argument("--out", type=Path, help="報告檔路徑")
    return ap.parse_args(argv)


def save_report(results, args):
    """寫報告檔。畫面上不印實際路徑（裡面常有使用者名稱）。"""
    default = DEFAULT_REPORT.with_name("connection-check-demo.md") if args.demo else DEFAULT_REPORT
    path = args.out or default
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(markdown(results, args.demo), encoding="utf-8")
    except OSError as e:
        print(f"報告寫不進去（{dg.error_name(e)}）：確認有寫入權限，或用 --out 換一個位置", file=sys.stderr)
        return False
    place = "--out 指定的檔案" if args.out else f"這個範例資料夾的 reports/{default.name}"
    print(f"報告已寫到：{place}")
    return True


def diagnose_all(args):
    open_session, stock = (open_demo, DEMO_STOCK) if args.demo else (open_wistock, LIVE_STOCK)
    logging.disable(logging.CRITICAL)  # 套件自己印的紀錄與警告帶原文；結果一律由表格交代
    sys.unraisablehook = lambda *_: None  # 收尾時「忽略的例外」也會帶原文
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return asyncio.run(run_checks(open_session, stock, args.timeout))


def main(argv):
    args = parse_args(argv)
    with contextlib.suppress(AttributeError, ValueError):
        sys.stdout.reconfigure(errors="replace")
    try:
        results = diagnose_all(args)
    except KeyboardInterrupt:
        print("已中斷", file=sys.stderr)
        return 130
    except BaseException as e:  # 讓 Python 印追蹤訊息的話，例外原文和路徑都會跑出來
        print(f"健檢本身發生錯誤（{dg.error_name(e)}），沒有產生報告", file=sys.stderr)
        return 1
    print(table(results, args.demo))
    if not save_report(results, args):
        return 1
    return exit_code(results)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
