# cellmate documentation

cellmate is JupyterLab with Claude Code (`claude`) and Antigravity (`agy`) built into the notebook. You type a request at the bottom of a notebook. The agent answers with ordinary code and markdown cells that run in your own kernel, and every step can be reviewed, undone, rewound or verified by the other agent.

These pages go from installing it to how it works inside.

## For researchers

| Page | Read it when… |
|---|---|
| [Getting started](getting-started.md) | You're installing cellmate and want a guided first session. |
| [User guide](usage.md) | You want the complete manual: every button, shortcut, slash command, panel, message and setting, explained step by step. |
| [Recipes](recipes.md) | You have a task in mind (a first look at a dataset, a paper reproduction, an ablation, a long training run, a dead end to back out of) and want a workflow for it. |
| [`cm` command reference](cli.md) | You need every flag of the launcher, what it prints and what it writes. |
| [Configuration](configuration.md) | You want to change a setting or a shortcut, or find where cellmate keeps its files. |
| [Security & approvals](security.md) | You want to know what the agent may do without asking, what needs your approval, what is refused, and the limits of those checks. |
| [Troubleshooting & FAQ](troubleshooting.md) | Something isn't working, or you have a "can it…?" question. |

## Reference

| Page | Contents |
|---|---|
| [Agent tools & context](agent-tools.md) | Every notebook tool the agents can call, what each does to the notebook, what the agent gets back, what it is told, and what it sees at the start of each turn. |
| [Notebook format](notebook-format.md) | What cellmate stores in your `.ipynb` files, and why they stay portable. |

## For contributors

| Page | Contents |
|---|---|
| [Architecture](architecture.md) | The three components, a turn from end to end, the WebSocket protocol, the MCP endpoint, the agent adapters, and where state lives. |
| [Development](development.md) | Dev setup, building the extension, the test suite and its fake agents, and step-by-step guides for adding a tool, a slash command or a setting. |

## Screenshots

| | |
|---|---|
| ![A notebook turn](notebook.png) | ![Rewind and delete controls](going-back.png) |
| A turn: request, margin thread, code, chart and note | Hovering a request shows its controls; the Drawer outlines the turns |
