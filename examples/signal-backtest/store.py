"""收集與回測共用的小東西：日期驗證、設定檔、SQLite 資料表、股價資料解析、連線。

這個檔案不連網路、也不需要安裝 mcp 套件；只有 `open_client()` 會去載入 `../python-automation/wistock_client.py`。
"""
import contextlib
import datetime
import json
import re
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

DEFAULT_CONFIG = {
    # 籌碼／券商類：主力連續買超、高勝率券商買超排名、獲利最佳券商買超排名（trick_key 以 list_strategies 為準）
    "strategies": ["MajorBrkTopNContBuy", "HighWinBrokerNetBuyRank", "TopProfitBrokerNetBuyRank"],
    "min_hits": 2,
    # 市值 > 0：只留個股。ETF 沒有市值，籌碼類策略常把債券 ETF 列進來，回測會被拉偏（實測 28 檔裡 17 檔是 ETF）
    "global_filters": [{"欄位": "市值", "op": "gt", "值": 0}],
    "db": "signals.db",
    "benchmark": {"code": "0050", "name": "元大台灣50"},
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    day TEXT PRIMARY KEY,            -- Wistock 回報的資料日期
    collected_at TEXT NOT NULL,      -- 這一筆是什麼時候收的（本機時間）
    strategies_json TEXT NOT NULL,   -- 當天查詢用的策略 trick_key
    min_hits INTEGER NOT NULL,
    matched INTEGER NOT NULL,        -- 達到門檻的檔數
    candidates INTEGER,              -- 命中至少 1 個策略的檔數
    incomplete_note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS signals (
    day TEXT NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    industry TEXT NOT NULL DEFAULT '',
    hits INTEGER NOT NULL,
    total INTEGER NOT NULL,
    strategies_json TEXT NOT NULL,   -- 查詢用的策略清單（回傳只給「命中幾個」，沒有說是哪幾個）
    incomplete_note TEXT NOT NULL DEFAULT '',
    entry_close REAL,                -- 訊號當天收盤；查不到時是空的，回測會改用 prices 表
    PRIMARY KEY (day, code)
);
CREATE TABLE IF NOT EXISTS prices (
    code TEXT NOT NULL,
    day TEXT NOT NULL,
    open REAL,
    close REAL NOT NULL,
    volume INTEGER,
    PRIMARY KEY (code, day)
);
"""


class QueryError(RuntimeError):
    """Wistock 回傳的內容不能用（缺資料日期、格式不對、分頁對不上）。要讓排程以非零結束。"""


def is_login_error(exc):
    """LoginRequired 是 RuntimeError 的子類；它要一路往上丟，讓排程以代碼 3 結束，不能被當成「這一檔查不到」。"""
    return any(c.__name__ == "LoginRequired" for c in type(exc).__mro__)


def is_day(text):
    """只接受 2026-12-16 這種真的日期：日期會變成檔名、資料庫鍵值與網頁內容，不能照單全收。"""
    if not isinstance(text, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text, re.ASCII):
        return False
    try:
        return bool(datetime.date.fromisoformat(text))
    except ValueError:
        return False


def is_code(text):
    """股號：4～6 碼英數字（2330、00679B、6285）。"""
    return isinstance(text, str) and re.fullmatch(r"[0-9A-Z]{4,8}", text, re.ASCII) is not None


def check_strategy_settings(cfg):
    """檢查 strategies／min_hits／global_filters 三個欄位；其他範例（例如 ai-researcher）也用同一份規則。"""
    strategies = cfg["strategies"]
    if (not isinstance(strategies, list) or len(strategies) < 2 or len(set(strategies)) != len(strategies)
            or not all(isinstance(s, str) and re.fullmatch(r"[A-Za-z0-9_]+", s) for s in strategies)):
        raise ValueError("strategies 要是至少 2 個、不重複的 trick_key（run_strategies 不接受單一策略）")
    if not isinstance(cfg["min_hits"], int) or isinstance(cfg["min_hits"], bool) or not 1 <= cfg["min_hits"] <= len(strategies):
        raise ValueError(f"min_hits 要是 1 到 {len(strategies)} 的整數")
    gf = cfg["global_filters"]
    if gf is not None and not (isinstance(gf, list) and all(isinstance(c, dict) and {"欄位", "op", "值"} <= set(c) for c in gf)):
        raise ValueError('global_filters 要是條件陣列，例如 [{"欄位": "市場別", "op": "eq", "值": "上市"}]，或不填（null）')


def load_config(path=None):
    """讀設定檔。沒指定、也沒有 config.json 時用內建預設。設定不合理就丟 ValueError，不偷偷改。"""
    cfg = dict(DEFAULT_CONFIG)
    file = Path(path) if path else HERE / "config.json"
    base = file.parent if (path or file.exists()) else HERE  # db 的相對路徑以設定檔所在資料夾為準
    if path or file.exists():
        try:
            loaded = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            raise ValueError(f"設定檔讀不了：{file}（{e}）") from e
        if not isinstance(loaded, dict):
            raise ValueError(f"設定檔要是 JSON 物件：{file}")
        cfg.update(loaded)
    check_strategy_settings(cfg)
    bench = cfg["benchmark"]
    if not isinstance(bench, dict) or not is_code(bench.get("code")) or not isinstance(bench.get("name"), str):
        raise ValueError('benchmark 要寫成 {"code": "0050", "name": "元大台灣50"}')
    if not isinstance(cfg["db"], str) or not cfg["db"]:
        raise ValueError("db 要是檔案路徑")
    cfg["db"] = str(base / cfg["db"])  # 絕對路徑時 pathlib 會直接採用絕對路徑
    return cfg


def open_db(path):
    conn = sqlite3.connect(path)
    conn.executescript(SCHEMA)
    return conn


def parse_history(data):
    """stock_price_history 的回傳 → [(日期, 開, 收, 量)]，依日期排序。

    沒有日K、或一筆都讀不出來就丟 QueryError；個別壞掉的列（日期不對、收盤不是正數）略過並不計入。
    """
    rows = data.get("日K") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        note = data.get("note") if isinstance(data, dict) else data
        raise QueryError(f"stock_price_history 沒有回傳日K：{str(note)[:200]}")
    out = {}
    for r in rows:
        if not isinstance(r, dict) or not is_day(r.get("日期")):
            continue
        close, open_, vol = r.get("收"), r.get("開"), r.get("量(張)")
        if isinstance(close, bool) or not isinstance(close, (int, float)) or not close > 0:
            continue
        out[r["日期"]] = (r["日期"], open_ if isinstance(open_, (int, float)) else None, float(close),
                          int(vol) if isinstance(vol, (int, float)) else None)
    if rows and not out:
        raise QueryError("stock_price_history 的日K一列都讀不出來")
    return sorted(out.values())


def upsert_prices(conn, code, rows):
    conn.executemany("INSERT OR REPLACE INTO prices (code, day, open, close, volume) VALUES (?,?,?,?,?)",
                     [(code, *r) for r in rows])


def cached_last_day(conn, code):
    return conn.execute("SELECT MAX(day) FROM prices WHERE code = ?", (code,)).fetchone()[0]


@contextlib.asynccontextmanager
async def open_client():
    """連上 Wistock MCP，產生 `call(工具名, 參數)`。重用 python-automation 的登入與授權換新。"""
    sys.path.insert(0, str(HERE.parent / "python-automation"))
    try:
        import wistock_client
    finally:
        sys.path.pop(0)
    async with wistock_client.connect() as client:
        async def call(tool, args=None):
            return await wistock_client.call(client, tool, args)
        yield call


def run(coro):
    """排程入口：登入失效時印出該怎麼做並以代碼 3 結束（沿用 python-automation 的處理）。"""
    sys.path.insert(0, str(HERE.parent / "python-automation"))
    try:
        import wistock_client
    finally:
        sys.path.pop(0)
    return wistock_client.run(coro)
