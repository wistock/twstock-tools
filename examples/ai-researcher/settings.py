"""設定：config.json（策略、門檻、取幾檔）＋環境變數（LLM 與推送管道的金鑰）。

金鑰一律放環境變數或 .env，不放 config.json，也不要進版控。不連網路。
"""
import json
import os
import re
from pathlib import Path
from urllib.parse import urlparse

import sources

HERE = Path(__file__).resolve().parent

DEFAULTS = {
    # 籌碼／券商類三策略（trick_key 以 list_strategies 為準），至少命中 2 個
    "strategies": ["MajorBrkTopNContBuy", "HighWinBrokerNetBuyRank", "TopProfitBrokerNetBuyRank"],
    "min_hits": 2,
    "global_filters": [{"欄位": "市值", "op": "gt", "值": 0}],  # 市值 > 0＝只看個股，排除 ETF
    "top_n": 5,
    "notify_when_empty": True,  # 今天沒有任何股票達標也推一則，這樣「沒收到訊息＝程式壞了」
    "db": "researcher.db",
    "out": "out",
}
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


def load_config(path=None):
    """讀 config.json（沒指定也沒有這個檔就用預設）。設定不合理就丟 ValueError，不偷偷改。"""
    cfg = dict(DEFAULTS)
    file = Path(path) if path else HERE / "config.json"
    base = file.parent if (path or file.exists()) else HERE
    if path or file.exists():
        try:
            loaded = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            raise ValueError(f"設定檔讀不了：{file}（{e}）") from e
        if not isinstance(loaded, dict):
            raise ValueError(f"設定檔要是 JSON 物件：{file}")
        unknown = sorted(set(loaded) - set(DEFAULTS))
        if unknown:
            raise ValueError(f"設定檔有看不懂的欄位：{'、'.join(unknown)}（打錯字了嗎？）")
        cfg.update(loaded)
    sources.check_strategy_settings(cfg)
    if not isinstance(cfg["top_n"], int) or isinstance(cfg["top_n"], bool) or not 1 <= cfg["top_n"] <= 10:
        raise ValueError("top_n 要是 1 到 10 的整數（訊息太長手機也讀不完）")
    if not isinstance(cfg["notify_when_empty"], bool):
        raise ValueError("notify_when_empty 要是 true 或 false")
    for key in ("db", "out"):
        if not isinstance(cfg[key], str) or not cfg[key]:
            raise ValueError(f"{key} 要是路徑")
        cfg[key] = str(base / cfg[key])
    return cfg


def load_env_file(path, env=None):
    """把 .env 的 KEY=VALUE 讀進環境變數；已經設好的環境變數優先，不會被檔案蓋掉。回傳新增了幾項。"""
    env = os.environ if env is None else env
    file = Path(path)
    if not file.exists():
        return 0
    added = 0
    for n, raw in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        key = key.strip().removeprefix("export ").strip()
        if not sep or not re.fullmatch(r"[A-Z][A-Z0-9_]*", key):
            raise ValueError(f"{file} 第 {n} 行看不懂（要寫成 KEY=值）")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key not in env:
            env[key] = value
            added += 1
    return added


def _https_or_local(url, name):
    u = urlparse(url)
    if u.scheme == "https" or (u.scheme == "http" and u.hostname in LOCAL_HOSTS):
        if u.hostname:
            return u
    raise ValueError(f"{name} 要是 https 網址（只有自己電腦上的服務可以用 http）")


def llm_settings(env):
    """LLM 設定。三個環境變數都要有（本機 Ollama 不需要金鑰）。設定缺漏丟 ValueError，列出缺哪個。"""
    base, key, model = (env.get(k, "").strip() for k in ("LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"))
    missing = [k for k, v in (("LLM_BASE_URL", base), ("LLM_MODEL", model)) if not v]
    if missing:
        raise ValueError(f"沒有設定 {'、'.join(missing)}。不想用 AI 就加 --no-llm")
    u = _https_or_local(base, "LLM_BASE_URL")
    if not key and u.hostname not in LOCAL_HOSTS:
        raise ValueError("沒有設定 LLM_API_KEY（只有本機的 Ollama 這類服務可以不填）")
    return {"base_url": base.rstrip("/"), "api_key": key, "model": model}


def channels_from_env(env):
    """依環境變數決定推送到哪些管道。回傳 [{"name", "kind", ...}]；格式不對丟 ValueError。"""
    out = []
    token, chat = env.get("TELEGRAM_BOT_TOKEN", "").strip(), env.get("TELEGRAM_CHAT_ID", "").strip()
    if token or chat:
        if not (token and chat):
            raise ValueError("TELEGRAM_BOT_TOKEN 與 TELEGRAM_CHAT_ID 要一起設定")
        if not re.fullmatch(r"\d+:[A-Za-z0-9_-]+", token):
            raise ValueError("TELEGRAM_BOT_TOKEN 格式不對（應該像 123456:ABC-def...）")
        if not re.fullmatch(r"-?\d+|@[A-Za-z0-9_]{5,}", chat):
            raise ValueError("TELEGRAM_CHAT_ID 要是數字（群組是負數），或頻道的 @名稱")
        out.append({"name": "telegram", "kind": "telegram", "token": token, "chat_id": chat, "limit": 4000})
    hook = env.get("WEBHOOK_URL", "").strip()
    if hook:
        host = _https_or_local(hook, "WEBHOOK_URL").hostname or ""
        kind = "discord" if host.endswith(("discord.com", "discordapp.com")) else "slack" if host.endswith("slack.com") else "generic"
        out.append({"name": "webhook", "kind": kind, "url": hook, "limit": 1900 if kind == "discord" else 3500})
    return out
