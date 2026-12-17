"""AI 盤後研究員：每晚取多策略交集，查佐證數字，讓 AI 只根據這些數字寫三行理由，推送到手機。

    python researcher.py --dry-run --no-llm     不用 AI、不推送，只印出事實清單版（沒有 API key 也能跑）
    python researcher.py --dry-run              用 AI 寫理由，印到畫面（不推送、不記錄）
    python researcher.py                        用 AI 寫理由，推送到有設定的管道（同一資料日期只送一次）
    python researcher.py --force                這個資料日期推過了也重送

資料約晚上 10:30 更新完，請排在交易日 23:00。
結束代碼：0 正常（含「資料日期沒變、已經推過」）、1 查詢／AI／推送失敗、2 設定有問題、3 要重新登入。
"""
import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

import evidence
import llm
import push
import render
import settings
import sources
import transport

OK, FAILED, BAD_CONFIG = 0, 1, 2
Entry = render.Entry


async def research(call, http, cfg, llm_cfg, snapshot):
    """對達標的前 N 檔：查佐證、整理事實、（有設定 AI 時）請 AI 寫理由並驗收。回傳 [Entry]。"""
    entries = []
    for stock in snapshot["stocks"][:cfg["top_n"]]:
        health, chip, growth, errors = await evidence.gather(call, stock)
        facts, missing = evidence.build_facts(stock, snapshot["day"], health, chip, growth)
        explanation = await llm.explain(http, llm_cfg, stock, facts) if llm_cfg else None
        entries.append(Entry(stock, facts, missing, explanation, errors))
    return entries


def audit_record(day, entries):
    """留一份可稽核的紀錄：事實清單、AI 原始輸出、驗收結果。"""
    return {"day": day, "stocks": [{
        "code": e.stock["code"], "name": e.stock["name"], "hits": f"{e.stock['hits']}/{e.stock['total']}",
        "facts": [vars(f) for f in e.facts], "missing": e.missing, "query_errors": e.errors,
        "ai": None if e.explanation is None else {"ok": e.explanation.ok, "attempts": e.explanation.attempts,
                                                 "problems": e.explanation.problems, "output": e.explanation.output}}
        for e in entries]}


def save_outputs(out_dir, day, text, entries):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{day}.md").write_text(text + "\n", encoding="utf-8")
    (out / f"{day}.json").write_text(json.dumps(audit_record(day, entries), ensure_ascii=False, indent=1), encoding="utf-8")


def exit_code(entries):
    """查詢失敗或 AI 呼叫失敗要讓排程看得到；AI 寫的東西沒過檢查已經寫在訊息裡，不算失敗。"""
    bad = any(e.errors or (e.explanation and e.explanation.call_failed) for e in entries)
    return FAILED if bad else OK


async def run(call, http, cfg, llm_cfg, channels, conn, *, dry_run=False, force=False, out=print, err=None):
    """主流程。call 是 Wistock 呼叫、http 是送 AI 與推送用的連線；全部由呼叫端傳進來（測試用假的）。"""
    err = err or (lambda m: print(m, file=sys.stderr))
    todo = lambda d: channels if dry_run or force else push.pending_channels(conn, channels, d)
    snap = await sources.fetch_signals(call, cfg, lambda d: not dry_run and not todo(d))
    day = snap["day"]
    if not dry_run:
        last = conn.execute("SELECT MAX(day) FROM sent").fetchone()[0]
        if last and day < last:
            raise sources.QueryError(f"伺服器回報的資料日期 {day} 比已推送過的 {last} 還舊，不處理")
    if snap["stocks"] is None:
        out(f"資料日期仍是 {day}，已經推送過了，還沒有新資料（或今天沒開盤），不重複推送。要重送請加 --force")
        return OK
    summary = {"matched": len(snap["stocks"]), "candidates": snap["candidates"], "min_hits": cfg["min_hits"],
               "strategies": len(cfg["strategies"]), "note": snap["note"].replace("，回覆要講明", "")}
    entries = await research(call, http, cfg, llm_cfg, snap) if snap["stocks"] else []
    if entries and all(e.errors and len(e.errors) == 3 for e in entries):
        err("每一檔的佐證資料都查不到（stock_health／stock_angle 全部失敗），不推送；請稍後再試")
        return FAILED
    asked = [e for e in entries if llm_cfg and not e.explanation.skipped]
    if asked and all(e.explanation.call_failed for e in asked):
        err("每一檔呼叫 AI 都失敗，不推送；請檢查 LLM_BASE_URL、LLM_API_KEY、LLM_MODEL 或服務狀態。想不用 AI 就加 --no-llm")
        return FAILED
    text = render.render_report(day, summary, entries, llm_cfg["model"] if llm_cfg else None)
    save_outputs(cfg["out"], day, text, entries)
    for e in entries:
        for p in (e.explanation.problems if e.explanation and not e.explanation.ok and not e.explanation.call_failed and not e.explanation.skipped else []):
            err(f"{e.stock['code']} AI 輸出未通過檢查：{p}")
        for m in e.errors:
            err(f"{e.stock['code']} 查詢失敗：{m}")
    if dry_run:
        out(text)
        return exit_code(entries)
    if not snap["stocks"] and not cfg["notify_when_empty"]:
        out(f"資料日期 {day}：沒有個股達標，依設定不推送")
        return OK
    return await deliver(http, conn, todo(day), day, text, out, err, exit_code(entries))


async def deliver(http, conn, channels, day, text, out, err, code):
    """推到每個還沒送過的管道；任何一個失敗整體就以 1 結束，已成功的管道照樣記錄、不會重送。"""
    for ch in channels:
        try:
            n = await push.push(http, ch, text)
        except push.PushError as e:
            err(f"推送失敗：{e}")
            code = FAILED
            continue
        push.mark_sent(conn, day, ch, n)
        out(f"已推送到 {ch['name']}（資料日期 {day}，{n} 則）")
    return code


def parse_args(argv):
    ap = argparse.ArgumentParser(description="AI 盤後研究員")
    ap.add_argument("--config", help="設定檔（預設讀同資料夾的 config.json，沒有就用內建預設）")
    ap.add_argument("--env-file", help="放金鑰的 .env（預設讀同資料夾的 .env，已設的環境變數優先）")
    ap.add_argument("--db", help="記錄「推過了沒」的 SQLite 檔")
    ap.add_argument("--no-llm", action="store_true", help="不呼叫 AI，只輸出事實清單")
    ap.add_argument("--dry-run", action="store_true", help="印到畫面，不推送、不記錄")
    ap.add_argument("--force", action="store_true", help="這個資料日期推過了也重送")
    return ap.parse_args(argv)


def configure(args, env):
    """讀設定與環境變數。回傳 (cfg, llm 設定或 None, 管道清單)；有問題丟 ValueError。"""
    settings.load_env_file(args.env_file or settings.HERE / ".env", env)
    cfg = settings.load_config(args.config)
    if args.db:
        cfg["db"] = args.db
    llm_cfg = None if args.no_llm else settings.llm_settings(env)
    channels = settings.channels_from_env(env)
    if not args.dry_run and not channels:
        raise ValueError("沒有設定任何推送管道（TELEGRAM_BOT_TOKEN＋TELEGRAM_CHAT_ID，或 WEBHOOK_URL）。先用 --dry-run 看看輸出")
    return cfg, llm_cfg, channels


async def main(argv, env=None):
    args = parse_args(argv)
    try:
        cfg, llm_cfg, channels = configure(args, os.environ if env is None else env)
    except ValueError as e:
        print(f"設定有問題：{e}", file=sys.stderr)
        return BAD_CONFIG
    conn = push.open_ledger(cfg["db"])
    try:
        async with transport.open_http() as http, sources.open_client() as call:
            try:
                return await run(call, http, cfg, llm_cfg, channels, conn, dry_run=args.dry_run, force=args.force)
            except (sources.QueryError, llm.LLMError, RuntimeError) as e:
                if sources.is_login_error(e):
                    raise
                print(f"失敗：{e}", file=sys.stderr)
                return FAILED
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(sources.run(main(sys.argv[1:])))
