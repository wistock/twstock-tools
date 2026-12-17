"""送 HTTP 的最薄一層：只有 POST JSON。把 httpx 包起來有兩個理由：

1. 連線錯誤的訊息預設會帶整個網址（Telegram 的 token 就在網址裡），這裡統一改成只留錯誤類型。
2. 其他模組（llm、push）與測試不必安裝 httpx，也能用假的 http 物件測試。

httpx 只在真的要連網時才載入（`open_http()`）。
"""
import contextlib
from dataclasses import dataclass


class TransportError(RuntimeError):
    """連不上、逾時、被中斷。訊息只有錯誤類型，不含網址與金鑰。"""


@dataclass
class Reply:
    status_code: int
    text: str

    def json(self):
        import json
        return json.loads(self.text)


class Http:
    def __init__(self, client, httpx):
        self._client, self._httpx = client, httpx

    async def post(self, url, json=None, headers=None):
        try:
            r = await self._client.post(url, json=json, headers=headers)
        except self._httpx.HTTPError as e:
            raise TransportError(type(e).__name__) from None
        return Reply(r.status_code, r.text)


@contextlib.asynccontextmanager
async def open_http(connect=30, read=180):
    """真的連網用的 http。read 要夠長：有些 AI 模型要想幾分鐘才回。"""
    import httpx2
    async with httpx2.AsyncClient(timeout=httpx2.Timeout(connect, read=read)) as client:
        yield Http(client, httpx2)
