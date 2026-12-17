"""python3 -m unittest -v test_chart_style：中文字型的挑選與圖上「資料來源」標示。不需要連網路；setup() 那組需要 matplotlib。"""
import contextlib
import io
import os
import unittest
from types import SimpleNamespace
from unittest import mock

import chart_style

try:
    import matplotlib
    matplotlib.use("Agg")
    from matplotlib import pyplot as plt
except ModuleNotFoundError as e:
    if e.name != "matplotlib":
        raise
    matplotlib = None


class PickFontTests(unittest.TestCase):
    def test_prefers_common_fonts_in_order(self):
        self.assertEqual(chart_style.pick_font({"DejaVu Sans", "Noto Sans CJK TC", "Microsoft JhengHei"}), "Microsoft JhengHei")
        self.assertEqual(chart_style.pick_font({"DejaVu Sans", "WenQuanYi Zen Hei"}), "WenQuanYi Zen Hei")

    def test_no_chinese_font_returns_none(self):
        self.assertIsNone(chart_style.pick_font({"DejaVu Sans", "Arial"}))
        self.assertIsNone(chart_style.pick_font(set()))

    def test_explicit_font_must_exist(self):
        self.assertEqual(chart_style.pick_font({"My Font"}, "My Font"), "My Font")
        with self.assertRaisesRegex(ValueError, "找不到字型"):
            chart_style.pick_font({"Noto Sans CJK TC"}, "My Font")   # 指定了就不悄悄換別的


class StyleTests(unittest.TestCase):
    def test_text_follows_font_availability(self):
        zh, en = chart_style.Style("Noto Sans CJK TC"), chart_style.Style(None)
        self.assertEqual((zh.t("成交量", "Volume"), en.t("成交量", "Volume")), ("成交量", "Volume"))
        self.assertEqual((zh.stock("2330", "台積電"), en.stock("2330", "台積電")), ("台積電", "2330"))
        self.assertEqual(zh.stock("2330", ""), "2330")
        self.assertEqual((zh.label("2330", "台積電"), en.label("2330", "台積電"), zh.label("2330", "")), ("台積電（2330）", "2330", "2330"))

    def test_stamp_text_names_source_and_date(self):
        zh, en = chart_style.Style("f"), chart_style.Style(None)
        self.assertEqual(zh.stamp_text(["2026-12-17"]), "資料來源：Wistock｜資料日期：2026-12-17")
        self.assertEqual(en.stamp_text(["2026-12-17"]), "Source: Wistock | Data date: 2026-12-17")
        self.assertEqual(zh.stamp_text(["2026-12-16", "2026-12-17"]), "資料來源：Wistock｜資料日期：2026-12-16、2026-12-17")
        self.assertEqual(zh.stamp_text([], ["2026Q3"]), "資料來源：Wistock｜最新一期：2026Q3")
        self.assertEqual(zh.stamp_text(["2026-12-17"], note="分點只有當天"), "資料來源：Wistock｜資料日期：2026-12-17｜分點只有當天")
        self.assertEqual(zh.stamp_text(), "資料來源：Wistock")

    def test_bad_date_raises(self):
        with self.assertRaises(ValueError):
            chart_style.Style("f").stamp_text(["昨天"])

    def test_stamp_reads_dataframe_attrs_and_dedupes(self):
        fig = mock.Mock()
        a = SimpleNamespace(attrs={"data_date": "2026-12-17"})
        b = SimpleNamespace(attrs={"data_date": "2026-12-17"})
        c = SimpleNamespace(attrs={"data_date": None, "last_period": "2026Q3"})
        chart_style.Style("f").stamp(fig, a, b)
        self.assertEqual(fig.text.call_args.args[2], "資料來源：Wistock｜資料日期：2026-12-17")
        chart_style.Style("f").stamp(fig, c)
        self.assertEqual(fig.text.call_args.args[2], "資料來源：Wistock｜最新一期：2026Q3")
        chart_style.Style("f").stamp(fig, "2026-12-15")
        self.assertEqual(fig.text.call_args.args[2], "資料來源：Wistock｜資料日期：2026-12-15")


@unittest.skipIf(matplotlib is None, "沒有安裝 matplotlib")
class SetupTests(unittest.TestCase):
    def setUp(self):
        self.saved = dict(matplotlib.rcParams)
        self.addCleanup(lambda: matplotlib.rcParams.update(self.saved))

    def setup_quietly(self, *args):
        with contextlib.redirect_stdout(io.StringIO()):
            return chart_style.setup(*args)

    def fonts(self, *names):
        return mock.patch("matplotlib.font_manager.fontManager", SimpleNamespace(ttflist=[SimpleNamespace(name=n) for n in names]))

    def test_uses_chinese_font_when_available(self):
        with self.fonts("DejaVu Sans", "PingFang TC"), mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("WISTOCK_FONT", None)
            st = self.setup_quietly()
        self.assertTrue(st.cjk)
        self.assertEqual(matplotlib.rcParams["font.sans-serif"][0], "PingFang TC")
        self.assertFalse(matplotlib.rcParams["axes.unicode_minus"])

    def test_falls_back_to_english_labels(self):
        with self.fonts("DejaVu Sans"), mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("WISTOCK_FONT", None)
            st = self.setup_quietly()
        self.assertFalse(st.cjk)
        self.assertEqual(st.t("成交量", "Volume"), "Volume")

    def test_environment_variable_selects_font(self):
        with self.fonts("DejaVu Sans", "My Font", "Microsoft JhengHei"), mock.patch.dict(os.environ, {"WISTOCK_FONT": "My Font"}):
            self.assertEqual(self.setup_quietly().font, "My Font")
        with self.fonts("DejaVu Sans"), mock.patch.dict(os.environ, {"WISTOCK_FONT": "Nope"}), self.assertRaises(ValueError):
            self.setup_quietly()

    def test_stamp_draws_text_on_a_real_figure(self):
        fig = plt.figure()
        chart_style.Style(None).stamp(fig, "2026-12-17")
        self.assertEqual([t.get_text() for t in fig.texts], ["Source: Wistock | Data date: 2026-12-17"])
        plt.close(fig)


if __name__ == "__main__":
    unittest.main()
