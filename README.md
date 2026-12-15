# mcp-task

Run a single MCP tool from your terminal or an existing coding-agent session. Keep a catalog of servers and connect only to the one you select. Each command closes its connection when it finishes.

Use it for independent requests such as looking up a document, querying a local index or checking a build. A workflow that relies on an open browser tab across commands needs a persistent session.

## Try it

Install with Node.js 24 or newer, npm and Git. The package includes [mcporter](https://github.com/openclaw/mcporter) as its MCP client.

```sh
npm install -g github:Palguna1121/mcp-task
mcp-task init
mcp-task list
mcp-task tools demo --brief
mcp-task call demo echo message=hello
```

The bundled demo runs locally. The last command returns your message and working directory.

```json
{
  "message": "hello",
  "cwd": "/path/to/your/project"
}
```

## Connect a server

`init` prints the catalog path and refuses to overwrite an existing file. The default is `~/.config/mcp-task/catalog.json` on systems using the default XDG config location. Choose a different path with `MCP_TASK_CATALOG` or pass `--catalog FILE` to any command. The flag takes precedence.

Add an entry under `servers` in your catalog. This example assumes you already have a local MCP server script or a running HTTP endpoint. Replace the example values with your own.

```json
{
  "local": {
    "servers": {
      "demo": { "builtin": "demo" },
      "docs": {
        "command": "node",
        "args": ["/absolute/path/to/docs-server.js"],
        "env": { "DOCS_LANGUAGE": "en" }
      },
      "index": {
        "url": "http://127.0.0.1:8080/mcp",
        "enabled_tools": ["search"]
      }
    }
  }
}
```

Only use catalogs and server commands you trust. Keep credentials out of shared files and command arguments. The CLI reads its own catalog and leaves your editor settings alone.

```sh
mcp-task list --json
mcp-task tools docs --dry-run
mcp-task tools docs --json
mcp-task call docs search --args '{"query":"setup","limit":3}'
```

Replace `search` and its arguments with a tool from your server's listing.

## Command reference

| Command | Behavior |
| --- | --- |
| `init` | Create a private catalog with the demo server. |
| `list [--json]` | Read server names offline, grouped by client. |
| `tools SERVER` | Fetch tool schemas as JSON. Use `--brief` for names only. |
| `call SERVER TOOL` | Run a tool. Prefer `--args` or `--args-file` for typed JSON. Short `key=value` arguments are strings. |
| `--help` | Show the available options, even before setup. |

For both `tools` and `call`:

- `--dry-run` checks the catalog selection and workspace offline. It does not check server availability or tool schemas.
- `--client NAME` selects one catalog section. With duplicate server names the default order is `codex`, `claude`, `opencode`, then remaining sections in file order.
- `--root DIR` sets the workspace for this invocation. The default is the current directory. A server's relative `cwd` resolves from this directory.
- `--timeout MS` sets the MCP request timeout, default 60000 ms. Server startup can take additional time.

For calls, the default output is JSON. Use `--output raw` for the MCP envelope or `--output text` or `--output markdown` for readable content. Tool errors produce a nonzero exit code.

Local entries accept a command string with a separate `args` array, or an array such as `["node", "/path/to/server.js"]`. HTTP entries accept `url` and optional `headers`. Interactive OAuth is disabled. To limit tools per server, set either `enabled_tools` or `disabled_tools` to an array of exact names.

## Coding agents

The optional [agent skill](skills/mcp-task/SKILL.md) describes the same shell workflow. Place its folder in your agent's skills directory if you want to use it. The CLI also works directly from a terminal.

## Development

```sh
git clone https://github.com/Palguna1121/mcp-task.git
cd mcp-task
npm ci
npm test
node bin/mcp-task.js call demo echo message=hello --catalog catalog.example.json
```

Tests run against temporary catalogs, local stdio processes and a loopback HTTP server.

[MIT license](LICENSE)
