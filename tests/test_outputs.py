from claude_cell.server import outputs as out


def test_stream_figure_result_traceback_order():
    outputs = [
        {"output_type": "stream", "name": "stdout", "text": ["loading\n", "done\n"]},
        {"output_type": "display_data", "data": {"image/png": "iVBORw0K\n", "text/plain": "<Figure>"}},
        {"output_type": "stream", "name": "stderr", "text": "warn\n"},
        {"output_type": "execute_result", "data": {"text/plain": "42", "text/html": "<b>42</b>"}},
        {"output_type": "error", "ename": "ValueError", "evalue": "bad",
         "traceback": ["\x1b[0;31mValueError\x1b[0m: bad"]},
    ]
    text, pngs = out.outputs_to_text(outputs)
    assert pngs == ["iVBORw0K"]
    assert text.index("loading") < text.index("[figure 1]") < text.index("[stderr]") < text.index("[result] 42")
    assert "ValueError: bad" in text and "\x1b" not in text


def test_progress_bars_collapse_and_truncation():
    s = "".join(f"{i}%\r" for i in range(100)) + "100%\n"
    assert out.clean_text(s) == "100%\n"
    long = "x" * 50_000
    t = out.clean_text(long, limit=1000)
    assert len(t) < 1100 and "truncated" in t


def test_images_capped():
    outputs = [{"output_type": "display_data", "data": {"image/png": f"p{i}"}} for i in range(6)]
    text, pngs = out.outputs_to_text(outputs, max_images=4)
    assert len(pngs) == 4 and text.count("[figure]") == 2


def test_context_block_mentions_what_matters():
    ctx = {
        "kernel": "Python 3.11 (.venv)",
        "variables": "- df: DataFrame shape=(3, 2)",
        "restarted": True,
        "ran": [{"id": "abcdef123456", "cell_type": "code", "source": "1/0", "execution_count": 4,
                 "outputs": [{"output_type": "error", "ename": "ZeroDivisionError", "evalue": "division by zero",
                              "traceback": ["ZeroDivisionError: division by zero"]}]}],
        "cells": [{"id": "abcdef123456", "cell_type": "code", "source": "1/0", "outputs": []}],
        "attached": [],
    }
    block = out.context_block(ctx, path="nb/a.ipynb", kernel_cwd="/p/nb", root="/p", first_turn=True)
    assert block.startswith("<notebook_context>") and block.endswith("</notebook_context>")
    for needle in ("nb/a.ipynb", "/p/nb", "df: DataFrame", "restarted", "[cell abcdef12]",
                   "ZeroDivisionError", "Notebook outline"):
        assert needle in block
    later = out.context_block({**ctx, "restarted": False}, path="nb/a.ipynb", kernel_cwd="/p/nb",
                              root="/p", first_turn=False)
    assert "Notebook outline" not in later and "restarted" not in later
