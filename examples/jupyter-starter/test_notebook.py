"""python3 -m unittest -v test_notebook：starter.ipynb 的結構檢查。

不執行筆記本（要連線）；檢查的是「放進版控的樣子」：JSON 合法、沒有輸出、沒有執行紀錄（避免把真實資料數值留在 repo）、
程式語法正確、用到的 wd.xxx 都真的存在、每張圖都標資料來源。
"""
import ast
import contextlib
import importlib.util
import io
import json
import re
import tempfile
import unittest
from pathlib import Path

try:
    import wistock_df
except ModuleNotFoundError as e:  # 沒裝 pandas 時，只跳過「wd.xxx 是否存在」那一項
    if e.name != "pandas":
        raise
    wistock_df = None

NOTEBOOK = Path(__file__).parent / "starter.ipynb"
nb = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
source = lambda cell: "".join(cell["source"])


class NotebookTests(unittest.TestCase):
    def test_is_a_valid_notebook(self):
        self.assertEqual(nb["nbformat"], 4)
        self.assertEqual(nb["metadata"]["kernelspec"]["name"], "python3")
        self.assertGreaterEqual(len(code_cells), 6)
        for cell in nb["cells"]:
            self.assertIn(cell["cell_type"], ("markdown", "code"))
            self.assertIsInstance(cell["source"], (str, list))
            self.assertTrue(cell.get("id"), "每格都要有 id（nbformat 4.5）")
        ids = [c["id"] for c in nb["cells"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_committed_without_outputs(self):
        for i, cell in enumerate(code_cells):
            self.assertEqual(cell["outputs"], [], f"第 {i + 1} 個程式格有輸出：清掉再 commit（jupyter nbconvert --clear-output --inplace）")
            self.assertIsNone(cell["execution_count"], f"第 {i + 1} 個程式格有執行紀錄")

    def test_code_cells_compile_with_top_level_await(self):
        for i, cell in enumerate(code_cells):
            compile(source(cell), f"cell {i + 1}", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)

    def test_covers_the_five_analyses(self):
        headings = [line for c in nb["cells"] if c["cell_type"] == "markdown" for line in source(c).splitlines() if line.startswith("## ")]
        for n in range(0, 6):
            self.assertTrue(any(h.startswith(f"## {n}.") for h in headings), f"缺 ## {n}.")
        text = "\n".join(source(c) for c in code_cells)
        for call in ("wd.lookup(", "wd.price(","wd.compare_charts(", "wd.chart(", "wd.broker_table(", "wd.rank(", "wd.strategies(", "wd.health("):
            self.assertIn(call, text)

    def test_first_code_cell_checks_the_connection(self):
        self.assertIn("await wd.check()", source(code_cells[0]))

    def test_every_figure_is_stamped_with_the_source(self):
        shown = [c for c in code_cells if "plt.show()" in source(c)]
        self.assertGreaterEqual(len(shown), 5)
        for cell in shown:
            self.assertRegex(source(cell), r"st\.stamp\(fig", "畫圖的格子要標資料來源與日期")

    @unittest.skipIf(wistock_df is None, "沒有安裝 pandas")
    def test_only_uses_functions_that_exist(self):
        used = set(re.findall(r"\bwd\.(\w+)", "\n".join(source(c) for c in nb["cells"])))
        self.assertTrue(used)
        for name in used:
            self.assertTrue(hasattr(wistock_df, name) or name == "LoginRequired", f"wd.{name} 不存在")

    def test_nothing_internal_in_the_notebook(self):
        text = json.dumps(nb, ensure_ascii=False)
        for word in ("testchat", "access_token", "refresh_token", "/home/", "oauth-"):
            self.assertNotIn(word, text)

    @unittest.skipIf(wistock_df is None or importlib.util.find_spec("matplotlib") is None, "沒有安裝 pandas、matplotlib")
    def test_readme_figures_can_be_redrawn_from_made_up_data(self):
        import make_docs
        with tempfile.TemporaryDirectory() as out, contextlib.redirect_stdout(io.StringIO()):
            saved = make_docs.run_notebook(out)
            self.assertTrue(all(path.stat().st_size > 0 for path in saved))
        self.assertEqual(sorted(p.name for p in saved), sorted(p.name for p in (NOTEBOOK.parent / "docs").glob("*.png")))


if __name__ == "__main__":
    unittest.main()
