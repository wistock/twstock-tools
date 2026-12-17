"""把結果排成一則可以直接推到手機的純文字（也是合法的 Markdown），並依管道長度限制切段。不連網路。"""
from dataclasses import dataclass, field

from evidence import Fact, fmt_number

DIRECTION = {"above": "高於", "below": "低於"}
DISCLAIMER = "這是資料整理，不是投資建議。"


@dataclass
class Entry:
    stock: dict
    facts: list
    missing: list = field(default_factory=list)
    explanation: object = None   # llm.Explanation；--no-llm 時是 None
    errors: list = field(default_factory=list)  # 查詢失敗的工具與原因


def fact_text(f: Fact):
    tail = "，程式計算" if f.derived else ""
    return f"{f.id} {f.label} {f.shown}{f.unit}（{f.date}，{f.tool}{tail}）"


def _invalidation_text(inv, by_id):
    f = by_id[inv["fact"]]
    return (f"{f.id} {f.label}{DIRECTION[inv['direction']]} {fmt_number(inv['threshold'])}{f.unit.split('（')[0]}時，上面的理由就不成立"
            f"（目前 {f.shown}{f.unit.split('（')[0]}，{f.date}）。AI 的說明：{inv['text'].strip()}")


def _entry_block(n, e):
    s = e.stock
    lines = [f"{n}. {s['code']} {s['name']}（{s['industry'] or '未分類'}）命中 {s['hits']}/{s['total']}"]
    x = e.explanation
    by_id = {f.id: f for f in e.facts}
    if x is not None and x.ok:
        for mark, item in zip("①②③", x.output["reasons"]):
            lines.append(f"{mark} {item['text'].strip()}（{'、'.join(dict.fromkeys(item['facts']))}）")
        lines.append("失效條件：" + _invalidation_text(x.output["invalidation"], by_id))
        cited = {i for r in x.output["reasons"] for i in r["facts"]} | {x.output["invalidation"]["fact"]}
        lines.append("數字依據：")
        lines += [fact_text(f) for f in e.facts if f.id in cited]
    else:
        if x is not None:
            if x.skipped:
                lines.append("（事實太少，沒有請 AI 寫理由）")
            else:
                why = "AI 呼叫失敗" if x.call_failed else "AI 輸出未通過檢查"
                lines.append(f"（{why}，已嘗試 {x.attempts} 次，這檔不附理由；被擋下的內容不會送出）")
        lines.append("查到的事實：")
        lines += [fact_text(f) for f in e.facts]
    if e.missing:
        lines.append("缺資料：" + "、".join(e.missing))
    return "\n".join(lines)


def render_report(day, summary, entries, model=None):
    """summary：matched（達標檔數）、candidates、min_hits、strategies（策略數）、note（母體說明）。"""
    head = [f"盤後研究員｜資料日期 {day}"]
    if not entries:
        head.append(f"今天沒有個股同時命中 {summary['min_hits']}/{summary['strategies']} 個以上的策略"
                    f"（命中至少 1 個的有 {summary['candidates']} 檔）。")
    else:
        head.append(f"{summary['strategies']} 個策略中至少命中 {summary['min_hits']} 個的個股共 {summary['matched']} 檔"
                    f"（命中至少 1 個的有 {summary['candidates']} 檔），依命中數列出前 {len(entries)} 檔。")
    if summary.get("note"):
        head.append(f"母體提醒：{summary['note']}")
    blocks = ["\n".join(head)] + [_entry_block(n, e) for n, e in enumerate(entries, 1)]
    by = f"理由由 AI（{model}）只根據上列數字整理，程式已核對引用與數字" if model else "這份沒有用 AI，只列查到的事實"
    blocks.append(f"資料來源：Wistock。{by}。{DISCLAIMER}")
    return "\n\n".join(blocks)


def split_message(text, limit):
    """依管道長度限制切段：先照段落（空行）、再照行、最後硬切；每段開頭標 (1/3)。"""
    if len(text) <= limit:
        return [text]
    room = limit - 8  # 留給 "(10/10)\n"
    pieces = []
    for block in text.split("\n\n"):
        pieces += [block] if len(block) <= room else _split_long(block, room)
    chunks, cur = [], ""
    for p in pieces:
        if cur and len(cur) + 2 + len(p) > room:
            chunks.append(cur)
            cur = p
        else:
            cur = f"{cur}\n\n{p}" if cur else p
    chunks.append(cur)
    return [f"({i}/{len(chunks)})\n{c}" for i, c in enumerate(chunks, 1)]


def _split_long(block, room):
    out, cur = [], ""
    for line in block.split("\n"):
        while len(line) > room:
            if cur:
                out.append(cur)
                cur = ""
            out.append(line[:room])
            line = line[room:]
        if cur and len(cur) + 1 + len(line) > room:
            out.append(cur)
            cur = line
        else:
            cur = f"{cur}\n{line}" if cur else line
    if cur:
        out.append(cur)
    return out
