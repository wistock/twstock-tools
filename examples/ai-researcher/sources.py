"""Wistock 端的共用零件：直接重用 signal-backtest（選股分頁抓取、驗證）與 python-automation（登入）。

這個檔案只負責把別的範例資料夾放進 import 路徑，不放任何商業邏輯。
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
_SIBLING = HERE.parent / "signal-backtest"

if not (_SIBLING / "collect.py").exists():
    raise ImportError(f"找不到 {_SIBLING}：ai-researcher 要和 signal-backtest、python-automation 放在同一個 examples/ 底下")

sys.path.insert(0, str(_SIBLING))
try:
    import collect  # noqa: E402  signal-backtest 的選股抓取（含分頁、日期、數量對帳）
    import store  # noqa: E402  signal-backtest 的驗證與連線（再往下重用 python-automation 的登入）
finally:
    sys.path.remove(str(_SIBLING))

QueryError = store.QueryError
is_login_error = store.is_login_error
is_day = store.is_day
is_code = store.is_code
fetch_signals = collect.fetch_signals
open_client = store.open_client
run = store.run
check_strategy_settings = store.check_strategy_settings
