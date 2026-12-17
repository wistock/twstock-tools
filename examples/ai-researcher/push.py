"""推送管道（Telegram、Discord／Slack 相容的 webhook）與「這個資料日期已經推過」的紀錄。

- 錯誤訊息絕不含金鑰或 webhook 網址（Telegram 的 token 在網址裡，連線錯誤預設會把網址印出來）。
- LINE：LINE Notify 已經停止服務，這裡不支援；替代做法見 README。
"""
import asyncio
import datetime
import sqlite3

import render
import transport

TELEGRAM_API = "https://api.telegram.org"
PAUSE = 1.0  # 段與段之間停幾秒（測試會改成 0）
SCHEMA = """
CREATE TABLE IF NOT EXISTS sent (
    day TEXT NOT NULL,          -- 資料日期
    channel TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    chunks INTEGER NOT NULL,
    PRIMARY KEY (day, channel)
);
"""


class PushError(RuntimeError):
    """推送失敗。訊息只有管道名稱與原因，不含金鑰。"""


def open_ledger(path):
    conn = sqlite3.connect(path)
    conn.executescript(SCHEMA)
    return conn


def pending_channels(conn, channels, day):
    """這個資料日期還沒推過的管道。"""
    done = {r[0] for r in conn.execute("SELECT channel FROM sent WHERE day = ?", (day,))}
    return [c for c in channels if c["name"] not in done]


def mark_sent(conn, day, channel, chunks):
    with conn:
        conn.execute("INSERT OR REPLACE INTO sent VALUES (?,?,?,?)",
                     (day, channel["name"], datetime.datetime.now().isoformat(timespec="seconds"), chunks))


def _request(channel, chunk):
    if channel["kind"] == "telegram":
        return (f"{TELEGRAM_API}/bot{channel['token']}/sendMessage",
                {"chat_id": channel["chat_id"], "text": chunk, "disable_web_page_preview": True})
    body = {"content": chunk} if channel["kind"] == "discord" else {"text": chunk} if channel["kind"] == "slack" else {"content": chunk, "text": chunk}
    return channel["url"], body


async def send_chunk(http, channel, chunk):
    url, body = _request(channel, chunk)
    try:
        r = await http.post(url, json=body)
    except transport.TransportError as e:
        raise PushError(f"{channel['name']}：連線失敗（{e}）") from None
    detail = ""
    if channel["kind"] == "telegram":
        try:
            ok, detail = r.json().get("ok"), str(r.json().get("description", ""))[:120]
        except ValueError:
            ok = False
        if r.status_code != 200 or ok is not True:
            raise PushError(f"{channel['name']}：Telegram 回報失敗（HTTP {r.status_code} {detail}）")
    elif not 200 <= r.status_code < 300:
        raise PushError(f"{channel['name']}：webhook 回報失敗（HTTP {r.status_code}）")


async def push(http, channel, text):
    """依管道長度限制切段後一段一段送（段間停一下，避免被限速）。回傳段數。"""
    chunks = render.split_message(text, channel["limit"])
    for i, chunk in enumerate(chunks):
        if i:
            await asyncio.sleep(PAUSE)
        await send_chunk(http, channel, chunk)
    return len(chunks)
