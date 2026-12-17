"""AI 輸出的驗收：程式核對，不靠 AI 自律。不連網路。

通過的條件（全部成立才算過）：
1. 是 JSON，結構正確：剛好 3 行理由，每行至少引用 1 個存在的事實編號；一條失效條件。
2. 每一行裡出現的數字，都必須在「該行引用的事實」裡找得到（容許四捨五入、千分位、正負號、萬／億換算）。
   有單位的數字（%、張、元…）單位也要對得上。清單沒有的數字一律擋掉。
3. 失效條件：指向一個存在的事實、方向是 above／below、門檻是數字，而且「現在還沒越過門檻」
   （已經越過就等於理由當場失效）。
4. 不出現買賣建議、目標價這類字眼。

程式「不驗證」的是語意：數字對、但句子把方向講反（例如把賣超說成買超），這種檢查不出來，
所以每行理由都會附上引用的事實，讓人對照。
"""
import json
import re
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

REASON_COUNT = 3
MAX_REASON_CHARS = 80
FORBIDDEN = ("目標價", "建議", "推薦", "停損", "停利", "保證", "必漲", "穩賺", "進場", "出場", "勸")
COUNT_UNITS = "日天月季年週周個檔項家筆期次"
UNIT_FAMILY = {"%": "pct", "％": "pct", "個百分點": "pct", "百分點": "pct", "pp": "pct",
               "張": "張", "萬張": "張", "元": "元", "倍": "倍", "分": "分"}
NUMBER = re.compile(r"(?<![A-Za-z0-9.])([+\-−＋－]?)(\d[\d,]*(?:\.\d+)?)\s*(萬張|萬|億|個百分點|百分點|pp|%|％|張|元|倍|點|分|["
                    + COUNT_UNITS + r"])?")


class OutputError(ValueError):
    """AI 回的東西連 JSON 都不是。"""


def parse_output(text):
    """從 AI 的回覆取出 JSON 物件（容許外面包了 ```json 框或前後有一句話）。"""
    if not isinstance(text, str) or not text.strip():
        raise OutputError("AI 回覆是空的")
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise OutputError("AI 回覆裡找不到 JSON 物件")
    try:
        data = json.loads(text[start:end + 1])
    except ValueError as e:
        raise OutputError(f"AI 回覆不是合法的 JSON（{e}）") from e
    if not isinstance(data, dict):
        raise OutputError("AI 回覆的 JSON 不是物件")
    return data


def unit_family(unit):
    """事實單位 → 家族（百分比、張、元…）。'分（滿分 30）' → '分'。"""
    for key in sorted(UNIT_FAMILY, key=len, reverse=True):
        if unit.startswith(key):
            return UNIT_FAMILY[key]
    return None


def _same(value, written, decimals):
    """value 照 decimals 位數四捨五入（或直接捨去）後，等於文字寫的數字。"""
    q = Decimal(1).scaleb(-decimals)
    exact = Decimal(str(round(abs(value), 8)))
    return written in (exact.quantize(q, ROUND_HALF_UP), exact.quantize(q, ROUND_DOWN))


def _matches(fact, sign, written, decimals, unit):
    """文字裡的一個數字，能不能對上這筆事實。"""
    value = fact.value
    if unit in ("萬", "萬張"):
        value /= 1e4
    elif unit == "億":
        value /= 1e8
    if unit and (family := UNIT_FAMILY.get(unit)) and family != unit_family(fact.unit):
        return False
    if sign == "-" and value >= 0 or sign == "+" and value <= 0:
        return False
    return _same(value, written, decimals) or (not unit and any(written == Decimal(a) for a in fact.also))


def _clean(text, facts, code):
    """拿掉不是「數值」的數字：事實編號、股號、資料日期（含 12/16 這種短寫）。"""
    text = re.sub(r"F\d+", " ", text).replace(code, " ")
    dates = {f.date for f in facts}
    for d in dates:
        text = text.replace(d, " ")
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", d):
            text = re.sub(rf"(?<!\d){int(d[5:7])}[/-]{int(d[8:])}(?!\d)|(?<!\d){d[5:7]}[/-]{d[8:]}(?!\d)", " ", text)
    return text


def _loose_numbers(facts):
    """標籤、單位、期別裡的數字（5 日、2026Q3 的 3…）：只給「幾日、幾個月」這類計數用。"""
    pool = " ".join(f"{f.label} {f.unit} {f.date}" for f in facts)
    return {Decimal(n) for n in re.findall(r"\d+", pool)}


def number_problems(text, cited, facts, code, extra=()):
    """text 裡每個數字都要對得上 cited（被引用的事實）或 extra（失效條件的門檻）。回傳問題清單。"""
    loose, problems = _loose_numbers(facts), []
    for m in NUMBER.finditer(_clean(text, facts, code)):
        sign, raw, unit = m.group(1), m.group(2).replace(",", ""), m.group(3)
        sign = "-" if sign in ("-", "−", "－") else "+" if sign in ("+", "＋") else ""
        written, decimals = Decimal(raw), len(raw.partition(".")[2])
        if any(_matches(f, sign, written, decimals, unit) for f in cited):
            continue
        if any(_same(t, written, decimals) for t in extra if not sign or (t < 0) == (sign == "-")):
            continue
        if unit and unit in COUNT_UNITS and written in loose:
            continue
        problems.append(f"數字「{m.group(0).strip()}」在引用的事實裡找不到")
    return problems


def _cited(ids, by_id, where):
    if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
        return [], [f"{where}沒有引用事實編號（facts 要是像 [\"F2\"] 的陣列）"]
    unknown = [i for i in ids if i not in by_id]
    if unknown:
        return [], [f"{where}引用了不存在的事實編號：{'、'.join(unknown)}"]
    return [by_id[i] for i in dict.fromkeys(ids)], []


def _check_reasons(output, facts, by_id, code):
    reasons = output.get("reasons")
    if not isinstance(reasons, list) or len(reasons) != REASON_COUNT:
        return [f"reasons 要剛好 {REASON_COUNT} 項"]
    problems = []
    for n, item in enumerate(reasons, 1):
        where = f"第 {n} 行理由"
        text = item.get("text") if isinstance(item, dict) else None
        if not isinstance(text, str) or not text.strip():
            problems.append(f"{where}沒有 text")
            continue
        if "\n" in text or len(text) > MAX_REASON_CHARS:
            problems.append(f"{where}要是一句話（不換行、{MAX_REASON_CHARS} 字內）")
        problems += [f"{where}出現「{w}」，不可以寫買賣建議" for w in FORBIDDEN if w in text]
        cited, errs = _cited(item.get("facts"), by_id, where)
        problems += errs
        if not errs:
            problems += [f"{where}：{p}" for p in number_problems(text, cited, facts, code)]
    return problems


def _check_invalidation(output, facts, by_id, code):
    inv = output.get("invalidation")
    if not isinstance(inv, dict):
        return ["缺少 invalidation（失效條件）"]
    text, fact = inv.get("text"), by_id.get(inv.get("fact"))
    threshold = inv.get("threshold")
    if not isinstance(text, str) or not text.strip() or "\n" in text:
        return ["失效條件要有一句話的 text"]
    if fact is None:
        return [f"失效條件指向不存在的事實編號：{inv.get('fact')!r}"]
    if inv.get("direction") not in ("above", "below"):
        return ["失效條件的 direction 要是 above 或 below"]
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or threshold != threshold or abs(threshold) == float("inf"):
        return ["失效條件的 threshold 要是數字"]
    if (inv["direction"] == "above" and fact.value > threshold) or (inv["direction"] == "below" and fact.value < threshold):
        return [f"失效條件現在就已經成立（{fact.id} 目前 {fact.value:g}，門檻 {threshold:g}）"]
    problems = [f"失效條件：{p}" for p in number_problems(text, [fact], facts, code, extra=(Decimal(str(threshold)),))]
    return problems + [f"失效條件出現「{w}」，不可以寫買賣建議" for w in FORBIDDEN if w in text]


def check(output, facts, code):
    """核對 AI 輸出。回傳問題清單，空的才算通過。"""
    by_id = {f.id: f for f in facts}
    return _check_reasons(output, facts, by_id, code) + _check_invalidation(output, facts, by_id, code)
