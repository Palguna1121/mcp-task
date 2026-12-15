# mcp-task

Run a single MCP tool from your terminal or an existing coding-agent session. Keep a catalog of servers and connect only to the one you select. Commands close their connections by default. Use `--keep-alive` to keep a browser tab, device session or other server state across commands.

## Install

On Linux or macOS (x64 and ARM64), install the standalone binary:

```sh
curl -fsSL https://raw.githubusercontent.com/Palguna1121/mcp-task/v0.2.0/install.sh | sh
```

The installer downloads the matching [GitHub release](https://github.com/Palguna1121/mcp-task/releases/tag/v0.2.0), checks SHA256 and the CLI version, and installs into `~/.local/bin`. Add that directory to your PATH if needed. Set `MCP_TASK_INSTALL_DIR` to choose another directory. To replace an existing regular file, set `MCP_TASK_FORCE=1` on the `sh` side of the pipe.

On Windows, download the matching `.exe` from the release, verify it against `SHA256SUMS`, rename it to `mcp-task.exe`, and place it on your PATH.

The standalone build includes Bun and [mcporter](https://github.com/openclaw/mcporter). External MCP servers still need their own dependencies. For npm installations with Node.js 24+ and Git, run `npm install -g github:Palguna1121/mcp-task#v0.2.0`.

## Try it

```sh
mcp-task --version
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

## Keep a session open

```sh
mcp-task tools demo --keep-alive --idle-seconds 60
mcp-task call demo echo message=first --keep-alive
mcp-task status --json
mcp-task call demo echo message=second --keep-alive
mcp-task stop demo
```

Repeat `--keep-alive` on each command that needs the same connection. The session key includes the catalog path, client, server and resolved workspace. Use the same `--client` and `--root` when stopping it. A regular call opens its own connection.

A session closes after 300 seconds without a request by default. Set `--idle-seconds` on any persistent call to change the interval. Active requests delay shutdown. Status checks leave the idle timer alone. Stop a session before changing its server configuration or credentials.

Each session runs a background process on loopback. Its private connection file is stored under `$XDG_STATE_HOME/mcp-task` (default `~/.local/state/mcp-task`). Keep this directory private. The file contains the local access token and session metadata.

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
| `status [--json]` | Show sessions for this catalog across workspaces. |
| `stop SERVER` | Close the selected session and remove its connection file. |
| `--version` | Print the CLI version. |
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

Build the standalone executable with Bun 1.4.2 using `npm run build`, then run `node --test test/standalone.test.js`.

Tests run against temporary catalogs, local stdio processes and a loopback HTTP server.

[MIT license](LICENSE)
