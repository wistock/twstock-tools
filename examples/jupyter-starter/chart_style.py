"""matplotlib 的中文字型與「資料來源」標示。找不到中文字型時，圖上的文字改用英文，不會變成一排方框。

    import chart_style
    st = chart_style.setup()                 # 印出用了哪個字型；指定字型：setup("Microsoft JhengHei") 或環境變數 WISTOCK_FONT
    ax.set_title(st.t("近 8 季毛利率", "Gross margin, last 8 quarters"))
    ax.plot(x, y, label=st.stock("2330", "台積電"))   # 沒有中文字型時標籤改用股號
    fig.suptitle(st.label("2330", "台積電"))  # 單檔圖的總標題：台積電（2330）；沒有中文字型時是 2330
    st.stamp(fig, df)                        # 圖底標「資料來源：Wistock｜資料日期：…」

這個檔案載入時不需要 matplotlib；只有 setup() 會用到它。
"""
import os
import re

SOURCE = "Wistock"
# 由常見到少見：Windows、macOS、Linux 各自內建或常裝的繁體／通用中文字型
CJK_FONTS = (
    "Microsoft JhengHei", "PingFang TC", "Heiti TC", "Noto Sans CJK TC", "Noto Sans TC", "Source Han Sans TC",
    "Noto Serif CJK TC", "WenQuanYi Zen Hei", "WenQuanYi Micro Hei", "AR PL UKai TW", "AR PL UMing TW",
    "Noto Sans CJK JP", "Noto Sans CJK SC", "Microsoft YaHei", "SimHei", "Arial Unicode MS",
)


def pick_font(available, preferred=None):
    """從系統有的字型裡挑一個中文字型；指定了但系統沒有就丟例外（不要悄悄換成別的）；都沒有回 None。"""
    names = set(available)
    if preferred:
        if preferred not in names:
            raise ValueError(f"找不到字型「{preferred}」。這台電腦有的中文字型可用 chart_style.installed_cjk() 查。")
        return preferred
    return next((f for f in CJK_FONTS if f in names), None)


class Style:
    """setup() 的結果：知道有沒有中文字型，並據此選圖上的文字。"""

    def __init__(self, font=None):
        self.font = font
        self.cjk = font is not None

    def t(self, zh, en):
        return zh if self.cjk else en

    def stock(self, code, name):
        return name if self.cjk and name else code

    def label(self, code, name):
        """圖的總標題用：有中文字型是「台積電（2330）」，沒有就只有股號。"""
        return f"{name}（{code}）" if self.cjk and name else code

    def stamp(self, fig, *data, note=""):
        """在圖的左下角標資料來源與資料日期。data 可以放幾個 DataFrame（讀 attrs）或日期字串；日期不只一個時全部列出。"""
        days, periods = [], []
        for d in data:
            attrs = getattr(d, "attrs", None) or {}
            day = attrs.get("data_date") or (d if isinstance(d, str) else None)
            if day:
                days.append(day)
            elif attrs.get("last_period"):
                periods.append(attrs["last_period"])
        fig.text(0.01, 0.005, self.stamp_text(sorted(set(days)), sorted(set(periods)), note), ha="left", va="bottom",
                 fontsize=8, color="#555555")

    def stamp_text(self, days=(), periods=(), note=""):
        for day in days:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(day)):
                raise ValueError(f"資料日期要是 YYYY-MM-DD：{day!r}")
        parts = [self.t(f"資料來源：{SOURCE}", f"Source: {SOURCE}")]
        if days:
            parts.append(self.t("資料日期：", "Data date: ") + self.t("、", ", ").join(days))
        elif periods:
            parts.append(self.t("最新一期：", "Latest period: ") + self.t("、", ", ").join(periods))
        if note:
            parts.append(note)
        return "｜".join(parts) if self.cjk else " | ".join(parts)


def installed_cjk():
    from matplotlib import font_manager
    names = {f.name for f in font_manager.fontManager.ttflist}
    return [f for f in CJK_FONTS if f in names]


def setup(font=None):
    """設定 matplotlib：挑中文字型、負號正常顯示。回傳 Style。"""
    import matplotlib
    from matplotlib import font_manager

    available = {f.name for f in font_manager.fontManager.ttflist}
    chosen = pick_font(available, font or os.environ.get("WISTOCK_FONT") or None)
    matplotlib.rcParams["axes.unicode_minus"] = False
    if chosen:
        matplotlib.rcParams["font.sans-serif"] = [chosen, *matplotlib.rcParams["font.sans-serif"]]
        matplotlib.rcParams["font.family"] = "sans-serif"
        print(f"圖表字型：{chosen}")
    else:
        print("找不到中文字型，圖上的文字先用英文。要顯示中文請看 README〈中文字型〉。")
    return Style(chosen)
