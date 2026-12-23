# Notebook format

cellmate notebooks are ordinary nbformat 4.5 `.ipynb` files. Requests are markdown cells, the agent's work is code and markdown cells, and everything cellmate needs to remember goes under the `cellmate` key of the notebook and cell metadata. Every other tool ignores that key.

- [What other tools see](#what-other-tools-see)
- [Notebook metadata](#notebook-metadata)
- [Cell metadata](#cell-metadata)
- [Attachments](#attachments)
- [What is *not* in the notebook](#what-is-not-in-the-notebook)
- [Stripping cellmate's metadata](#stripping-cellmates-metadata)

---

## What other tools see

- **Kernelspec:** a stock `{"name": "python3", "display_name": "Python 3 (ipykernel)"}`. The project-specific environment comes from a kernelspec that `cm` writes outside the project and puts first on the server's `JUPYTER_PATH`. The notebook itself never names your environment, so it opens with the default Python kernel on GitHub, in VS Code, in Colab or in a colleague's JupyterLab.
- **Request cells** are markdown cells containing your request text (and any pasted images as attachments). Elsewhere they just look like markdown.
- **Agent cells** are plain code and markdown cells with their outputs.
- **Run All** in cellmate never re-sends requests. Other tools treat them as markdown anyway.

---

## Notebook metadata

`metadata.cellmate`:

| Key | Type | Meaning |
|---|---|---|
| `sessions` | `{"claude"?: id, "agy"?: id}` | The agent conversations to resume. Removed on **New conversation**, `/reset`, Undo, Retry, Delete, Rewind, and checkpoint restore. Removed in forks. |
| `agent` | `"claude"` \| `"agy"` | The agent last chosen in this notebook. |
| `models` | `{agent: {"model", "effort"}}` | The model and effort last chosen for each agent. |
| `forked_from` | `{"path", "cell_id"? \| "up_to"?, "at"}` | The notebook this one was forked from, and where it was cut. `cell_id` comes from the Drawer/`/fork`, `up_to` from `cm --fork --up-to`. |
| `pins` | array | Outputs pinned in the Drawer's Inspect tab, with their content (images as base64). Unpin them to remove them from the file. |
| `rename_dismissed` | `true` | You chose **Keep the date** for a dated notebook. |

Example:

```json
"metadata": {
  "kernelspec": {"name": "python3", "display_name": "Python 3 (ipykernel)", "language": "python"},
  "cellmate": {
    "agent": "claude",
    "models": {"claude": {"model": "opus", "effort": "high"}, "agy": {"model": "gemini-4-neon", "effort": ""}},
    "sessions": {"claude": "8f0c2b7e-…"}
  }
}
```

---

## Cell metadata

`cells[i].metadata.cellmate`. On **request cells**:

| Key | Type | Meaning |
|---|---|---|
| `role` | `"prompt"` | This is a request. |
| `kind` | `"verify"` | A verification turn (drawn with a square bead). |
| `agent` | string | Which agent answered. |
| `model` | string | The model label reported for the turn (`Opus 5.5`, `Gemini Neon, high thinking`). |
| `turn` | string | The turn id. Agent cells carry the same id. |
| `sent` | string | The request text as sent. If the cell's text no longer matches, the request has been edited, and `Shift+Enter` re-asks it. |
| `target` | cell id | For `Ctrl/Cmd+K` requests: the cell asked about. |
| `status` | `"ok"`, `"error"`, `"stopped"`, `"undone"` | How the turn ended. Undone turns are skipped by exports. |
| `elapsed` | number | Seconds. |
| `cells` | cell ids | Cells the turn created (what Undo removes). |
| `edits` | `{cell id: source before}` | Your cells the turn edited, with their original source (what Undo restores). |
| `deleted` | array | Your cells the turn deleted: id, index, type, source, outputs, execution count. |
| `moved` | array | Your cells the turn moved: id and original index. |
| `modules` | array | `.py` files the turn created or changed: path, module name, before and after content, symbols, summary. Undo uses these to revert the files. |
| `folded` | boolean | The turn is collapsed. |
| `thought` | string | The model's reasoning, first 6,000 characters (shown under **N steps**). |
| `warnings` | string[] | Warnings from the turn, such as a blocked Antigravity tool or a direct file edit. |
| `error` | string | The error, for failed turns. |
| `plan` | `{"goal"?, "steps", "estimate"?, "prediction", "status", "feedback"?, "verdict"?}` | The plan the agent proposed for this turn (`propose_plan`). `status` is `"approved"` after **Go** or `"changed"` after **Change**; `feedback` is what you typed; `verdict` is `{"outcome": "held" \| "failed" \| "inconclusive", "evidence"}` from `resolve_prediction`. Shown on the request, in the Drawer outline and in reports. |

On **agent cells**:

| Key | Type | Meaning |
|---|---|---|
| `role` | `"agent"` | Written by an agent. |
| `agent`, `turn` | string | Which agent, which turn. |
| `note` | `true` | A markdown cell made from the agent's prose. |
| `helper`, `helper_folded` | boolean | A helper cell (definitions only), and whether it's currently folded to its signature bar. |

On **any code cell**:

| Key | Type | Meaning |
|---|---|---|
| `telemetry` | `{"duration_ms", "peak_vram_gb"?, "delta_vram_gb"?}` | The last run's wall time and CUDA memory, shown in the cell footer. |
| `helper`, `helper_folded` | boolean | Set by **Fold as helper** on your own cells too. |

Cells you write have no `cellmate` metadata until you fold them as helpers or run them (telemetry).

---

## Attachments

Images you paste or drop into the ask line are stored as standard nbformat `attachments` on the request cell, with the markdown referencing them as `![paste-1.png](attachment:paste-1.png)`. They render in any notebook viewer, and the Markdown export writes them out as files.

---

## What is *not* in the notebook

These are kept outside the project, so they never appear in `git status` or bloat the file:

- **Checkpoints:** `$XDG_STATE_HOME/cellmate/projects/<project>/checkpoints/` (the last 20 per notebook).
- **Research Chat tabs:** `$XDG_STATE_HOME/cellmate/projects/<project>/chats.json`.
- **The `peek` looks and file reads** listed under **N steps** are kept in memory for the browser session. The model's reasoning and warnings are saved in the notebook (above).
- **The model list**, the server registry and logs.

The agents' conversations themselves are stored by their CLIs (for example `~/.claude/` for Claude Code). The notebook only stores their ids.

---

## Stripping cellmate's metadata

Most tools ignore `metadata.cellmate`. [`/clean`](usage.md#cleaning-up-a-notebook-clean) already removes the request cells and strips each remaining cell's metadata down to `helper`, `helper_folded` and `telemetry`, and it clears `sessions`. If you want all of it gone, for example before publishing a notebook, remove it with a short script:

```python
import json, sys

path = sys.argv[1]
nb = json.load(open(path))
nb["metadata"].pop("cellmate", None)
for cell in nb["cells"]:
    cell.get("metadata", {}).pop("cellmate", None)
json.dump(nb, open(path, "w"), indent=1)
```

The notebook keeps working in cellmate afterwards, but turns lose their grouping, Undo and the saved conversation. To share results rather than the notebook, `cm --export md` produces a clean report.
