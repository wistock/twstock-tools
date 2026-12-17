"""呼叫 OpenAI 相容的 Chat Completions，並要求 AI 只根據事實清單寫理由。

- 只用 httpx 直接呼叫 POST {LLM_BASE_URL}/chat/completions，不裝任何 AI 公司的 SDK。
- 刻意不送 temperature、max_tokens、response_format：各家對這三個欄位的支援不一樣（有的會直接回 400），
  輸出格式改由提示詞要求、程式驗收（checker.py）。
- 驗收不過就把問題告訴 AI 重寫一次；還是不過就回報失敗，不會把沒過的內容送出去。
"""
from dataclasses import dataclass, field

import checker
import transport

RETRYABLE = {408, 409, 425, 429}
MAX_ATTEMPTS = 2  # 第一次＋重試一次
MIN_FACTS = 4     # 事實少於這個數（例如佐證資料全查不到）就不請 AI 寫，免得它只能對著命中數空談

SYSTEM = """你是台股盤後研究助理。你只能根據使用者給的「事實清單」寫作。
規則：
1. 只輸出一個 JSON 物件，不要任何其他文字，不要 Markdown 程式碼框。
2. reasons 剛好 3 項。每項的 text 是一句繁體中文（80 字內，不換行），facts 是這句引用的事實編號陣列（至少 1 個，例如 ["F2","F8"]）。
3. 句子裡出現的每個數字，都必須原樣來自該句引用的事實（可以四捨五入，不可以改變數值、不可以自己加減乘除、不可以寫清單沒有的數字或日期）。
4. 事實的資料日期不一樣時，要照實講，不要寫成同一天。程式算出來的事實（標「程式計算」）可以引用。
5. invalidation 是「哪個數字變了，這些理由就不成立」：fact 填一個事實編號；direction 填 "above" 或 "below"，意思是該數字高於／低於 threshold 時理由不成立；
   threshold 是數字，而且該事實「目前」的數值還沒越過它；text 用一句話說明。
6. 不給買賣建議、不寫目標價、不預測股價，只描述這些數字顯示了什麼。
輸出格式：
{"reasons":[{"text":"…","facts":["F1"]},{"text":"…","facts":["F2"]},{"text":"…","facts":["F3"]}],
 "invalidation":{"text":"…","fact":"F3","direction":"below","threshold":0}}"""


class LLMError(RuntimeError):
    """呼叫 AI 本身失敗（連不上、HTTP 錯誤、回傳格式不對）。訊息不含金鑰。"""

    def __init__(self, message, fatal=False):
        super().__init__(message)
        self.fatal = fatal  # True＝重試也沒用（金鑰錯、模型不存在）


@dataclass
class Explanation:
    ok: bool
    output: dict = None
    problems: list = field(default_factory=list)
    attempts: int = 0
    call_failed: bool = False  # 失敗是因為呼叫本身壞了，不是 AI 寫的東西沒過檢查
    skipped: bool = False      # 事實太少，根本沒有呼叫 AI


def fact_lines(facts):
    return "\n".join(f"{f.id}｜{f.label}｜{f.shown}{f.unit}｜資料日期 {f.date}｜{f.tool}{'（程式計算）' if f.derived else ''}" for f in facts)


def build_messages(stock, facts, previous=None, problems=()):
    user = f"股票：{stock['code']} {stock['name']}（{stock['industry']}）\n事實清單（編號｜項目｜數值與單位｜資料日期｜出處）：\n{fact_lines(facts)}\n\n請依規則輸出 JSON。"
    messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]
    if previous is not None:
        messages += [{"role": "assistant", "content": previous},
                     {"role": "user", "content": "上一次的輸出沒有通過程式檢查，問題如下：\n- " + "\n- ".join(problems) + "\n請修正後重新輸出完整的 JSON，其他規則不變。"}]
    return messages


async def complete(http, llm, messages):
    """送出一次對話，回傳 AI 的文字。HTTP 非 2xx 或格式不對丟 LLMError。"""
    headers = {"Content-Type": "application/json"}
    if llm["api_key"]:
        headers["Authorization"] = f"Bearer {llm['api_key']}"
    try:
        r = await http.post(f"{llm['base_url']}/chat/completions", headers=headers, json={"model": llm["model"], "messages": messages})
    except transport.TransportError as e:
        raise LLMError(f"連不上 LLM（{e}）") from None
    if r.status_code >= 400:
        raise LLMError(f"LLM 回傳 HTTP {r.status_code}：{r.text[:200]}", fatal=r.status_code < 500 and r.status_code not in RETRYABLE)
    try:
        content = r.json()["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        raise LLMError("LLM 回傳的格式不是 Chat Completions（找不到 choices[0].message.content）") from None
    if isinstance(content, list):  # 少數服務把內容拆成多段
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    if not isinstance(content, str):
        raise LLMError("LLM 回傳的內容不是文字")
    return content


async def explain(http, llm, stock, facts):
    """要 AI 寫三行理由與失效條件，並驗收。驗收不過就帶著問題重試一次。"""
    if len(facts) < MIN_FACTS:
        return Explanation(False, None, [f"事實只有 {len(facts)} 筆，不足以寫理由，沒有呼叫 AI"], 0, skipped=True)
    previous, problems = None, []
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            text = await complete(http, llm, build_messages(stock, facts, previous, problems))
        except LLMError as e:
            if e.fatal:
                raise
            problems, previous = [str(e)], None
            if attempt == MAX_ATTEMPTS:
                return Explanation(False, None, problems, attempt, call_failed=True)
            continue
        try:
            output = checker.parse_output(text)
            problems = checker.check(output, facts, stock["code"])
        except checker.OutputError as e:
            output, problems = None, [str(e)]
        if not problems:
            return Explanation(True, output, [], attempt)
        previous = text
    return Explanation(False, None, problems, MAX_ATTEMPTS)
