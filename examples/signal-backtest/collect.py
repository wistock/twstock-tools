"""每晚收錄：把今天的策略選股名單存進 SQLite。Wistock 的選股名單只有當天，過了就查不到，所以要每天收。

    python collect.py                     用 config.json（沒有就用內建預設）查今天的名單並收錄
    python collect.py --config my.json    指定設定檔
    python collect.py --force             這個資料日期已經收過，也重收一次（會覆蓋當天的紀錄）

資料約晚上 10:30 更新完，請排在交易日 23:00。
結束代碼：0 正常（含「還沒有新資料」）、1 查詢失敗或內容不能用、2 設定檔有問題、3 要重新登入。
"""
import argparse
import asyncio
import datetime
import json
import re
import sys

import store

PAGE_LIMIT = 500  # 分頁上限，避免伺服器行為異常時無限迴圈


def parse_hits(text):
    m = re.fullmatch(r"(\d+)/(\d+)", text) if isinstance(text, str) else None
    if not m or int(m[1]) > int(m[2]):
        raise store.QueryError(f"命中策略數格式不對：{text!r}")
    return int(m[1]), int(m[2])


def parse_page(page):
    """驗證一頁 run_strategies 的回傳，回傳 (資料日期, [個股], 該門檻符合, 候選總數, 說明)。"""
    if not isinstance(page, dict) or not store.is_day(page.get("資料日期")):
        note = page.get("note") if isinstance(page, dict) else page
        raise store.QueryError(f"run_strategies 沒有回傳正確的資料日期：{str(note)[:300]}")
    listing = page.get("清單")
    if not isinstance(listing, list):
        raise store.QueryError("run_strategies 的回傳沒有清單")
    stocks = []
    for item in listing:
        if not isinstance(item, dict) or not store.is_code(item.get("股號")):
            raise store.QueryError(f"清單裡有看不懂的項目：{str(item)[:120]}")
        hits, total = parse_hits(item.get("命中策略數"))
        stocks.append({"code": item["股號"], "name": str(item.get("股名") or ""),
                       "industry": str(item.get("類股") or ""), "hits": hits, "total": total})
    count = lambda k: page.get(k) if isinstance(page.get(k), int) and not isinstance(page.get(k), bool) else None
    note = page.get("母體說明") if isinstance(page.get("母體說明"), str) else ""
    if page.get("清單不完整的策略") and not note:
        note = "部分策略只取得前幾名，命中數可能偏少：" + "、".join(map(str, page["清單不完整的策略"]))
    return page["資料日期"], stocks, count("該門檻符合"), count("候選總數(命中≥1)"), note


async def fetch_signals(call, cfg, already_have=lambda day: False):
    """抓完 run_strategies 所有分頁，回傳 dict。

    清單不是只列達到門檻的：它依命中數由高到低列出「命中至少 1 個」的全部候選，所以要自己篩 hits >= min_hits。
    資料日期已經收過就只抓第一頁（用來判斷），回傳 stocks=None。
    """
    args = {"trick_keys": list(cfg["strategies"]), "min_hits": cfg["min_hits"]}
    if cfg.get("global_filters"):
        args["global_filters"] = cfg["global_filters"]
    day = expected = candidates = None
    note, seen, offset = "", {}, 0
    for _ in range(PAGE_LIMIT):
        page = await call("run_strategies", {**args, **({"offset": offset} if offset else {})})
        page_day, stocks, expected_now, candidates_now, page_note = parse_page(page)
        if day is None:
            day, expected, candidates, note = page_day, expected_now, candidates_now, page_note
            if already_have(day):
                return {"day": day, "stocks": None, "candidates": candidates, "note": note}
        elif page_day != day:
            raise store.QueryError(f"分頁途中資料日期從 {day} 變成 {page_day}（剛好在更新資料），請稍後重跑")
        if not stocks:
            break
        for s in stocks:
            seen.setdefault(s["code"], s)
        offset += len(stocks)
        matched = sum(1 for s in seen.values() if s["hits"] >= cfg["min_hits"])
        if expected is not None and matched >= expected and stocks[-1]["hits"] < cfg["min_hits"]:
            break  # 已經排到沒達標的了，後面不用再抓
        if candidates is not None and offset >= candidates:
            break
    else:
        raise store.QueryError(f"分頁超過 {PAGE_LIMIT} 頁還沒結束")
    matched = [s for s in seen.values() if s["hits"] >= cfg["min_hits"]]
    if expected is not None and len(matched) != expected:
        raise store.QueryError(f"分頁合併後有 {len(matched)} 檔達標，但伺服器說有 {expected} 檔，不寫入")
    return {"day": day, "stocks": matched, "candidates": candidates, "note": note}


async def fetch_entry_closes(call, codes, day):
    """每檔查一次最新一筆日K：回傳 ({代號: 資料列}, [失敗說明])。日K的日期不是資料日期（停牌等）就算查不到。"""
    found, failed = {}, []
    for code in codes:  # 一檔一檔查，不要同時大量發送
        try:
            rows = store.parse_history(await call("stock_price_history", {"stock": code, "recent": 1}))
        except (RuntimeError, store.QueryError) as e:
            if store.is_login_error(e):
                raise
            failed.append(f"{code}：{e}")
            continue
        if not rows or rows[-1][0] != day:
            failed.append(f"{code}：最新一筆日K是 {rows[-1][0] if rows else '（空）'}，不是 {day}")
            continue
        found[code] = rows
    return found, failed


def save_day(conn, snapshot, cfg, closes, force=False):
    """一個交易日一次寫入（同一個交易，要嘛全進、要嘛全不進）。回傳 True＝有寫、False＝這天已收過。"""
    day = snapshot["day"]
    with conn:
        if conn.execute("SELECT 1 FROM runs WHERE day = ?", (day,)).fetchone():
            if not force:
                return False
            conn.execute("DELETE FROM signals WHERE day = ?", (day,))
            conn.execute("DELETE FROM runs WHERE day = ?", (day,))
        strategies = json.dumps(cfg["strategies"], ensure_ascii=False)
        conn.execute("INSERT INTO runs VALUES (?,?,?,?,?,?,?)",
                     (day, datetime.datetime.now().isoformat(timespec="seconds"), strategies, cfg["min_hits"],
                      len(snapshot["stocks"]), snapshot["candidates"], snapshot["note"]))
        for s in snapshot["stocks"]:
            rows = closes.get(s["code"])
            entry = next((r[2] for r in rows if r[0] == day), None) if rows else None
            conn.execute("INSERT INTO signals VALUES (?,?,?,?,?,?,?,?,?)",
                         (day, s["code"], s["name"], s["industry"], s["hits"], s["total"], strategies, snapshot["note"], entry))
            if rows:
                store.upsert_prices(conn, s["code"], rows)
    return True


async def collect(call, cfg, conn, force=False):
    """收今天的名單。回傳 (狀態, 訊息, 失敗清單)；狀態是 saved 或 unchanged。查不到東西會丟 QueryError。"""
    last = conn.execute("SELECT MAX(day) FROM runs").fetchone()[0]
    have = lambda d: conn.execute("SELECT 1 FROM runs WHERE day = ?", (d,)).fetchone() is not None
    snap = await fetch_signals(call, cfg, lambda d: have(d) and not force)
    day = snap["day"]
    if last and day < last:
        raise store.QueryError(f"伺服器回報的資料日期 {day} 比已收錄的最新一天 {last} 還舊，不寫入")
    if snap["stocks"] is None:
        return "unchanged", f"資料日期仍是 {day}，還沒有新資料（或今天沒開盤），沒有寫入。要重收請加 --force", []
    closes, failed = await fetch_entry_closes(call, [s["code"] for s in snap["stocks"]], day)
    save_day(conn, snap, cfg, closes, force)
    days = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
    msg = (f"收錄 {day}：{len(snap['stocks'])} 檔達到「命中 ≥ {cfg['min_hits']}」（命中至少 1 個的有 {snap['candidates']} 檔，"
           f"查詢 {len(cfg['strategies'])} 個策略）；累積 {days} 天")
    if snap["note"]:
        msg += f"\n母體說明：{snap['note']}"
    return "saved", msg, failed


async def main(argv):
    ap = argparse.ArgumentParser(description="每晚收錄策略選股名單")
    ap.add_argument("--config")
    ap.add_argument("--db")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)
    try:
        cfg = store.load_config(args.config)
    except ValueError as e:
        print(f"設定有問題：{e}", file=sys.stderr)
        return 2
    conn = store.open_db(args.db or cfg["db"])
    try:
        async with store.open_client() as call:
            try:
                status, msg, failed = await collect(call, cfg, conn, args.force)
            except (store.QueryError, RuntimeError) as e:
                if store.is_login_error(e):
                    raise
                print(f"查詢失敗：{e}", file=sys.stderr)
                return 1
    finally:
        conn.close()
    print(msg)
    for f in failed:
        print(f"收盤價沒存到（回測時會再補）：{f}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(store.run(main(sys.argv[1:])))
