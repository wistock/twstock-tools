"""把錯誤分類，並挑出可以寫進報告的欄位。不連網路，也不需要安裝任何套件。

原則：伺服器回的文字、例外訊息、網址、檔案路徑一律不輸出。報告裡只有這裡與 check.py 寫死的文字，
加上幾種檢查過的值：HTTP 狀態碼（整數）、已知清單裡的例外類別名稱、整數、格式正確的日期與主機名稱。
用「過濾不該出現的字」擋不完，所以只放行認得的。
"""
import re
from urllib.parse import urlsplit

OK = "成功"
NO_LOGIN = "未登入"
NO_ACCESS = "沒有權限"
NO_DATA = "查不到資料"
TIMEOUT = "逾時"
ERROR = "其他錯誤"

LOGIN_COMMAND = "python ../python-automation/wistock_client.py login"
LOGIN_FILE = "登入檔存在家目錄的 .wistock-python 資料夾（有設 WISTOCK_HOME 就在那個資料夾）"
TRIAL_URL = "https://www.wistock.ai/mcp/?src=dev"
ACCESS_CODES = re.compile(r"mcp_not_enabled|plan_required")
# 只有這些例外類別名稱會寫出來；名稱取自這份清單，不是取自例外本身
KNOWN_ERRORS = (
    "LoginRequired", "ToolNotAllowed", "MCPError", "RuntimeError", "ValueError", "KeyError", "TypeError", "JSONDecodeError",
    "TimeoutError", "ConnectTimeout", "ReadTimeout", "WriteTimeout", "PoolTimeout", "ConnectError", "ReadError", "WriteError",
    "RemoteProtocolError", "HTTPStatusError", "ConnectionError", "ConnectionResetError", "ConnectionRefusedError", "SSLError",
    "OSError", "FileNotFoundError", "PermissionError", "ModuleNotFoundError", "CancelledError",
)


def chain(error):
    """一個例外連同它包著的、引發它的例外（anyio 會把真正的錯誤包進 ExceptionGroup）。"""
    queue, seen = [error], []
    while queue:
        e = queue.pop(0)
        if e is None or any(e is s for s in seen):
            continue
        seen.append(e)
        queue += [*getattr(e, "exceptions", ()), e.__cause__, e.__context__]
    return seen


def _named(error, test):
    return any(test(cls.__name__) for cls in type(error).__mro__)


def http_status(error):
    """回應的 HTTP 狀態碼；不是合理的整數就當沒有。"""
    for e in chain(error):
        code = getattr(getattr(e, "response", None), "status_code", None)
        if type(code) is int and 100 <= code <= 599:
            return code
    return None


def error_name(error):
    """第一個真正的錯誤（拆掉 ExceptionGroup）的類別名稱；不在清單裡就只說「其他錯誤」。"""
    while getattr(error, "exceptions", None):
        error = error.exceptions[0]
    name = type(error).__name__
    return next((known for known in KNOWN_ERRORS if known == name), ERROR)


def error_text(error):
    """只在程式內部拿來判斷分類，不可以輸出。"""
    return " ".join(str(e) for e in chain(error))


def classify(error):
    errors, text = chain(error), error_text(error)
    if any(_named(e, lambda n: n == "LoginRequired") for e in errors) or http_status(error) == 401:
        return NO_LOGIN
    if ACCESS_CODES.search(text):
        return NO_ACCESS
    if any(_named(e, lambda n: "Timeout" in n) for e in errors) or "timed out" in text.lower():
        return TIMEOUT
    return ERROR


def access_message(text):
    """沒有權限時的引導，和其他 Python 範例說一樣的話。回傳的一定是這兩句固定文字之一。"""
    if "mcp_not_enabled" in text:
        return "你的 Wistock 帳號還沒有開通 MCP"
    return "你的帳號可以用 MCP，但目前的級別不含這項功能"


def describe(error):
    """失敗時「說明」欄的文字。"""
    status = classify(error)
    if status == NO_ACCESS:
        return access_message(error_text(error))
    if status == NO_LOGIN:
        return "還沒登入，或登入已失效"
    code = http_status(error)
    return (f"HTTP {code}，" if code else "") + f"錯誤類別 {error_name(error)}"


ACCESS_STEP = f"可以先免費開通（再送 30 天進階版，每個帳號一次）：{TRIAL_URL}；已開通過或有問題，請洽官方 LINE @wistock。"


def next_step(status, error=None):
    if status == OK:
        return "不用處理"
    if status == NO_LOGIN:
        return f"執行 {LOGIN_COMMAND}，完成後重跑健檢。{LOGIN_FILE}"
    if status == NO_ACCESS:
        return ACCESS_STEP
    if status == NO_DATA:
        return "資料每個交易日晚上更新，稍後重跑；一直查不到就把這份報告傳給官方 LINE @wistock"
    if status == TIMEOUT:
        return "檢查網路、防火牆與代理設定後重跑；網路慢可以加 --timeout 90"
    errors = chain(error) if error else []
    if any(_named(e, lambda n: n == "ModuleNotFoundError") for e in errors):
        return "套件沒裝好：pip install -r requirements.txt"
    if any(_named(e, lambda n: "Connect" in n) for e in errors):
        return "檢查網路能不能連到伺服器；有設 WISTOCK_MCP_URL 的話確認網址沒打錯"
    return "稍後重跑；一直發生就把這份報告傳給官方 LINE @wistock"


def host_of(url):
    """網址只取主機名稱。帳密、路徑、參數都不取；網址寫法有疑問就整個不印。"""
    bad = "（網址格式不對）"
    try:
        parts = urlsplit(url)
        host, _ = parts.hostname, parts.port  # 埠號不是數字時，代表帳密把網址切壞了
    except ValueError:
        return bad
    if parts.scheme not in ("http", "https") or "@" in parts.path + parts.query + parts.fragment:
        return bad
    if not host or not re.fullmatch(r"localhost|(?=[a-z0-9.-]{4,80}$)[a-z0-9-]+(\.[a-z0-9-]+)+|[0-9a-f]{0,4}:[0-9a-f:]{1,40}", host, re.ASCII):
        return bad
    return host
