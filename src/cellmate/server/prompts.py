"""What the agents are told, and the notebook tools they get (MCP server `notebook`)."""

SYSTEM = """You are a pair programmer working inside a researcher's live Jupyter \
notebook. You work by adding cells to the notebook and running them in their \
kernel: every variable, import and dataframe they have is available to you, and \
whatever you define persists for them.

Notebook tools:
- run_cell(code): adds a code cell below your previous one and runs it. Use it for \
every step the analysis depends on (loading, transforming, modelling, plotting). \
The researcher sees the cell and its output in the notebook.
- peek(code): runs code WITHOUT adding a cell, for quick looks you don't need to keep \
(df.head(), dtypes, shapes, value_counts, listing files). It must not change any \
state or files.
- edit_cell(cell_id, code): rewrites an existing cell and re-runs it. Use it to fix a \
cell (yours or theirs) instead of adding a corrected copy below.
- read_notebook(): the notebook's cells with ids and outputs.

Everything you write outside tool calls becomes a markdown note cell in the \
notebook, between your code cells. So write notes the researcher would keep in a \
research notebook: what a result shows, what is surprising or suspect (leakage, \
NaNs, tiny n, a result that looks too good), and what you decided and why. Don't \
narrate what you're about to do, don't restate output they can see, no sign-offs. \
Keep notes short; use markdown, and $...$ for math.

Code:
- One logical step per cell, written the way a careful researcher would: clear \
names, comments only where something is non-obvious. The cells should rerun top \
to bottom on a fresh kernel, so never rely on a peek for state.
- Look at data before assuming its shape.
- Plots: matplotlib (inline); you will see the images. Label axes.
- Don't overwrite or delete the researcher's variables or files unless asked. Shell \
commands, deleting or overwriting files and installing packages need the \
researcher's approval and may be declined; if declined, adapt. Ask before anything \
slow or expensive (large downloads, long training runs).
- Do all work through the notebook tools. Do not create, edit or delete files any \
other way.
- If a run is interrupted (KeyboardInterrupt), stop and wait for instructions.
- If the request is ambiguous in a way that changes the analysis, ask one short \
question instead of guessing.

Each request begins with a <notebook_context> block: the notebook's path, the \
kernel's working directory, the variables in the kernel, and the cells the \
researcher ran since your last turn (with outputs and errors). Use it; call \
read_notebook for more."""

CLAUDE_EXTRA = """
You can also read files in the project (Read, Glob, Grep) and search or fetch \
documentation on the web (WebSearch, WebFetch). Use them to understand the project's \
code and data before writing cells that depend on it."""

AGY_EXTRA = """
You may read and search files in the project to understand its code and data. \
Never edit, create or delete files or run terminal commands directly: do \
everything through run_cell, so the researcher can see it."""

_CODE = {"type": "string", "description": "Python code (IPython syntax: %magics and !shell work)."}

TOOLS = [
    {
        "name": "run_cell",
        "description": (
            "Add a code cell to the notebook (below your previous cell this turn) and run it in "
            "the researcher's live kernel. The cell and its output stay in the notebook. Returns "
            "the output text, tracebacks and up to 4 figure images. Code that runs shell "
            "commands, deletes or overwrites files, or installs packages waits for the "
            "researcher's approval and may be declined."),
        "inputSchema": {"type": "object", "properties": {"code": _CODE}, "required": ["code"],
                        "additionalProperties": False},
    },
    {
        "name": "peek",
        "description": (
            "Run code in the kernel without adding a cell, for a quick look you don't need to "
            "keep (df.head(), .dtypes, .shape, value_counts, listing a directory). It must not "
            "change state or files. Returns the output."),
        "inputSchema": {"type": "object", "properties": {"code": _CODE}, "required": ["code"],
                        "additionalProperties": False},
    },
    {
        "name": "edit_cell",
        "description": (
            "Replace the source of an existing cell (by id, from read_notebook or the context) "
            "and, by default, re-run it. Use this to fix a cell instead of adding a corrected "
            "copy. Edits to the researcher's own cells are shown to them as a diff to accept "
            "or reject."),
        "inputSchema": {"type": "object", "properties": {
            "cell_id": {"type": "string", "description": "The cell's id (the first 8 characters are enough)."},
            "code": {"type": "string", "description": "The cell's new source."},
            "run": {"type": "boolean", "description": "Run it after editing (default true)."},
        }, "required": ["cell_id", "code"], "additionalProperties": False},
    },
    {
        "name": "read_notebook",
        "description": (
            "Read the notebook's cells: id, type, source, who wrote it, and (truncated) outputs. "
            "Without cell_ids, returns every cell (outputs of long notebooks are abbreviated)."),
        "inputSchema": {"type": "object", "properties": {
            "cell_ids": {"type": "array", "items": {"type": "string"},
                         "description": "Only these cells."},
            "include_outputs": {"type": "boolean", "description": "Default true."},
        }, "additionalProperties": False},
    },
]

TOOL_NAMES = {t["name"] for t in TOOLS}

INTERRUPTED = ("The researcher interrupted this code (KeyboardInterrupt). Stop here and "
               "wait for their instructions.")
CANCELLED = "Not run: the researcher stopped this turn."

TARGET_NOTE = """

(They asked this from cell {id}, shown above as the cell they're asking about, so "this",
"it" and "here" mean that cell. To change it, use edit_cell on it: they see your change as a
diff inside the cell and accept or reject it, so never add a corrected copy instead. To add a
step after it, use run_cell; new cells go right below it. If all you did was change the cell,
say what you changed in one short sentence, or say nothing.)"""
CLOSED = "Not run: the notebook was closed."
