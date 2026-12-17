"""用 Python 呼叫 Wistock MCP：登入一次，之後排程自動換新授權，不用再開瀏覽器。

    python wistock_client.py login                      第一次：開瀏覽器登入並同意
    python wistock_client.py tools                      列出可用工具
    python wistock_client.py call stock_snapshot '{"stock": "2330"}'

授權存在 ~/.wistock-python/oauth-chat.wistock.ai.json（只有你讀得到；連不同網站會分開存）。這個檔案等同你的登入，不要放進 git 或傳給別人。
"""
import asyncio
import contextlib
import json
import os
import sys
import time
import webbrowser
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx2
from mcp import Client
from mcp.client.auth import OAuthClientProvider
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import AuthorizationCodeResult, OAuthClientInformationFull, OAuthClientMetadata, OAuthToken

MCP_URL = os.environ.get("WISTOCK_MCP_URL", "https://chat.wistock.ai/mcp")
HOME = Path(os.environ.get("WISTOCK_HOME", Path.home() / ".wistock-python"))
PORT = int(os.environ.get("WISTOCK_LOGIN_PORT", "8976"))
EXPIRY_MARGIN = 120  # 剩不到兩分鐘就先換新


def site(url):
    """授權檔依網站分開存，A 站的登入不會送到 B 站。除了自己電腦，一律要求 https。"""
    u = urlparse(url)
    if not u.hostname or not (u.scheme == "https" or (u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost"))):
        raise ValueError(f"MCP 網址必須是 https：{url}")
    return u.hostname + (f"-{u.port}" if u.port else "")


class LoginRequired(RuntimeError):
    """還沒登入，或授權已失效。"""


class Store:
    """授權檔。寫入時先寫暫存檔再取代，中途斷電也不會留下半份。"""

    def __init__(self, path=None, url=None):
        self.path = Path(path or HOME / f"oauth-{site(url or MCP_URL)}.json")

    def read(self):
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}

    def write(self, **changes):
        data = {**self.read(), **changes}
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = self.path.with_suffix(".tmp")
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp, self.path)

    def save_tokens(self, tokens):
        self.write(tokens=tokens, expires_at=time.time() + (tokens.get("expires_in") or 3600))

    # 以下四個是 MCP SDK 要求的介面
    async def get_tokens(self):
        t = self.read().get("tokens")
        return OAuthToken.model_validate(t) if t else None

    async def set_tokens(self, tokens):
        self.save_tokens(tokens.model_dump(mode="json", exclude_none=True))

    async def get_client_info(self):
        c = self.read().get("client")
        return OAuthClientInformationFull.model_validate(c) if c else None

    async def set_client_info(self, info):
        self.write(client=info.model_dump(mode="json", exclude_none=True))


@contextlib.contextmanager
def file_lock(path, timeout=40):
    """同時跑兩支排程時，只讓一支去換新授權：換新用的憑證用過就作廢，兩支同時換會讓登入失效。"""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    start = time.monotonic()
    while True:
        try:
            os.close(os.open(path, os.O_CREAT | os.O_EXCL))
            break
        except FileExistsError:
            with contextlib.suppress(FileNotFoundError):
                if time.time() - path.stat().st_mtime > 60:  # 上一支中途被關掉留下的
                    path.unlink()
                    continue
            if time.monotonic() - start > timeout:
                raise TimeoutError("等待授權換新逾時") from None
            time.sleep(0.2)
    try:
        yield
    finally:
        path.unlink(missing_ok=True)


def refresh_if_needed(store, http=httpx2, force=False):
    """SDK 重新啟動後不知道授權何時到期，所以連線前自己先檢查並換新。"""
    seen = store.read()
    if not seen.get("tokens"):
        raise LoginRequired("還沒登入，請先執行：python wistock_client.py login")
    if not force and seen.get("expires_at", 0) - time.time() > EXPIRY_MARGIN:
        return
    with file_lock(store.path.with_suffix(".lock")):
        data = store.read()
        if data["tokens"]["access_token"] != seen["tokens"]["access_token"]:
            return  # 等鎖的時候別支程式已經換好了
        form = {"grant_type": "refresh_token", "refresh_token": data["tokens"].get("refresh_token", ""),
                "client_id": data["client"]["client_id"], "resource": MCP_URL}
        if data["client"].get("client_secret"):
            form["client_secret"] = data["client"]["client_secret"]
        r = http.post(f"{MCP_URL}/token", data=form, timeout=30)
        if r.status_code in (400, 401):
            raise LoginRequired("登入已失效，請重新執行：python wistock_client.py login")
        r.raise_for_status()
        store.save_tokens({**data["tokens"], **r.json()})


async def wait_for_callback():
    """在自己電腦上等瀏覽器登入完跳回來。"""
    done = asyncio.get_running_loop().create_future()

    async def handle(reader, writer):
        line = (await reader.readline()).decode("latin-1").split(" ")
        url = urlparse(line[1] if len(line) > 1 else "/")
        ok = url.path == "/callback"
        body = "登入完成，可以關掉這個視窗。" if ok else "not found"
        writer.write(f"HTTP/1.1 {'200 OK' if ok else '404 Not Found'}\r\nContent-Type: text/plain; charset=utf-8\r\n"
                     f"Connection: close\r\n\r\n{body}".encode())
        await writer.drain()
        writer.close()
        if ok and not done.done():
            done.set_result({k: v[0] for k, v in parse_qs(url.query).items()})

    async with await asyncio.start_server(handle, "127.0.0.1", PORT):
        q = await asyncio.wait_for(done, 600)
    if "code" not in q:
        raise LoginRequired(f"沒有完成授權：{q.get('error_description') or q.get('error') or '未知原因'}")
    return AuthorizationCodeResult(code=q["code"], state=q.get("state"), iss=q.get("iss"))


async def open_browser(url):
    print(f"請在瀏覽器登入並同意（沒有自動打開就自己貼上）：\n{url}", flush=True)
    webbrowser.open(url)


async def no_browser(url):
    raise LoginRequired("登入已失效，請重新執行：python wistock_client.py login")


@contextlib.asynccontextmanager
async def connect(store=None, interactive=False):
    store = store or Store()
    if not interactive:
        refresh_if_needed(store)
    auth = OAuthClientProvider(
        server_url=MCP_URL,
        client_metadata=OAuthClientMetadata(
            client_name="Wistock Python example", redirect_uris=[f"http://127.0.0.1:{PORT}/callback"],
            grant_types=["authorization_code", "refresh_token"], scope="mcp", token_endpoint_auth_method="none"),
        storage=store,
        redirect_handler=open_browser if interactive else no_browser,
        callback_handler=wait_for_callback,
    )
    async with httpx2.AsyncClient(auth=auth, timeout=httpx2.Timeout(30, read=300)) as http:
        async with Client(streamable_http_client(MCP_URL, http_client=http)) as client:
            yield client


async def call(client, tool, args=None):
    """呼叫一個工具並回傳 Python 資料。工具回報錯誤時丟例外，不會當成空資料。"""
    r = await client.call_tool(tool, args or {})
    text = "\n".join(c.text for c in r.content if getattr(c, "text", None))
    if r.is_error:
        raise RuntimeError(f"{tool} 失敗：{text[:500]}")
    if r.structured_content is not None:
        return r.structured_content
    try:
        return json.loads(text)
    except ValueError:
        return text


async def main(argv):
    cmd = argv[0] if argv else ""
    if cmd == "login":
        store = Store()
        store.write(tokens=None, client=None)
        async with connect(store, interactive=True) as c:
            print(f"登入成功，可用工具 {len((await c.list_tools()).tools)} 個。")
    elif cmd == "tools":
        async with connect() as c:
            for t in (await c.list_tools()).tools:
                print(f"{t.name}\t{(t.description or '').strip().splitlines()[0][:80]}")
    elif cmd == "call" and len(argv) >= 2:
        async with connect() as c:
            print(json.dumps(await call(c, argv[1], json.loads(argv[2]) if len(argv) > 2 else {}), ensure_ascii=False, indent=2))
    else:
        print(__doc__)
        return 2
    return 0


def find_login_error(exc):
    if isinstance(exc, LoginRequired):
        return exc
    for e in (*getattr(exc, "exceptions", ()), exc.__cause__):
        if e and (hit := find_login_error(e)):
            return hit
    return None


def run(coro):
    """給排程用：登入失效時印出該怎麼做，並以代碼 3 結束。"""
    try:
        return asyncio.run(coro)
    except Exception as e:
        if hit := find_login_error(e):
            print(hit, file=sys.stderr)
            return 3
        raise


if __name__ == "__main__":
    sys.exit(run(main(sys.argv[1:])))
