#!/usr/bin/env node
import { readFile, realpath, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { catalogPath, initialize, isObject, readCatalog, selectServer, serverDefinition } from '../src/catalog.js';

const help = `Usage:
  mcp-task init                            Create a catalog with a local demo
  mcp-task list [--json]                   List configured names offline
  mcp-task tools SERVER [--brief | --json] Show the selected server's tools
  mcp-task call SERVER TOOL [key=value...] Run one tool and close the connection

Options:
  --catalog FILE       Override MCP_TASK_CATALOG and the default catalog path
  --client NAME        Select a catalog section
  --root DIR           Set the workspace (default: current directory)
  --timeout MS         Request timeout in milliseconds (default: 60000)
  --dry-run            Validate the selection without connecting
  --args JSON          Tool arguments as a JSON object
  --args-file FILE     Read tool arguments from a JSON file
  --output FORMAT      json (default), raw, text or markdown
  -h, --help           Show this help

Example:
  mcp-task call demo echo message=hello`;

function parseCommand() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      catalog: { type: 'string' },
      client: { type: 'string' },
      root: { type: 'string' },
      timeout: { type: 'string' },
      'dry-run': { type: 'boolean' },
      json: { type: 'boolean' },
      brief: { type: 'boolean' },
      args: { type: 'string' },
      'args-file': { type: 'string' },
      output: { type: 'string' },
    },
  });
  const [action, server, tool, ...pairs] = positionals;
  if (values.help || action === 'help' || !process.argv.slice(2).length) return { action: 'help' };
  const shared = ['client', 'root', 'timeout', 'dry-run'];
  const allowed = new Map([
    ['init', []],
    ['list', ['json']],
    ['tools', [...shared, 'brief', 'json']],
    ['call', [...shared, 'args', 'args-file', 'output']],
  ]);
  if (!allowed.has(action)) throw new Error('Expected init, list, tools or call. See mcp-task --help.');
  for (const key of Object.keys(values)) {
    if (key !== 'catalog' && !allowed.get(action).includes(key)) throw new Error('Unexpected --' + key + ' for ' + action);
  }
  if (['init', 'list'].includes(action) && positionals.length > 1) throw new Error('Unexpected argument for ' + action);
  if (action === 'tools' && (!server || positionals.length !== 2)) throw new Error('Expected tools SERVER');
  if (action === 'call' && (!server || !tool)) throw new Error('Expected call SERVER TOOL');
  if (values.brief && values.json) throw new Error('Choose --brief or --json');
  const timeoutMs = Number(values.timeout ?? 60000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new Error('Invalid timeout');
  return { action, server, tool, pairs, options: values, timeoutMs };
}

async function toolArguments(options, pairs) {
  if (options.args !== undefined && options['args-file'] !== undefined) {
    throw new Error('Choose --args or --args-file');
  }
  const text = options['args-file'] === undefined ? options.args : await readFile(options['args-file'], 'utf8');
  let args;
  try {
    args = JSON.parse(text ?? '{}');
  } catch {
    throw new Error('Invalid JSON arguments');
  }
  if (!isObject(args)) throw new Error('Tool arguments must be a JSON object');
  for (const pair of pairs) {
    const split = pair.indexOf('=');
    if (split < 1) throw new Error('Expected key=value');
    const key = pair.slice(0, split);
    if (Object.hasOwn(args, key)) throw new Error('Repeated argument: ' + key);
    Object.defineProperty(args, key, { value: pair.slice(split + 1), enumerable: true });
  }
  return args;
}

function print(value) {
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

async function main() {
  const { action, server, tool, pairs, options, timeoutMs } = parseCommand();
  if (action === 'help') return print(help);
  const path = catalogPath(options.catalog);
  if (action === 'init') {
    await initialize(path);
    return print('Created ' + path + '\nTry: mcp-task call demo echo message=hello');
  }
  const catalog = await readCatalog(path);
  if (action === 'list') {
    const names = Object.entries(catalog).map(([client, config]) => [client, Object.keys(config.servers)]);
    if (options.json) return print(Object.fromEntries(names));
    for (const [client, servers] of names) print(client + ': ' + servers.join(', '));
    return;
  }

  const root = await realpath(options.root ?? process.cwd());
  if (!(await stat(root)).isDirectory()) throw new Error('--root must be a directory');
  const { source, entry } = selectServer(catalog, server, options.client);
  const definition = await serverDefinition(server, entry, root);
  const args = action === 'call' ? await toolArguments(options, pairs) : undefined;
  const output = options.output ?? 'json';
  if (!['json', 'raw', 'text', 'markdown'].includes(output)) throw new Error('Unknown output format');
  if (options['dry-run']) return print({ action, server, tool, client: source, root, transport: definition.command.kind });

  // Pass only the selected definition, without loading editor or workspace configs.
  const { createRuntime, createCallResult } = await import('mcporter');
  const runtime = await createRuntime({ servers: [definition], rootDir: root });
  const request = { timeoutMs, disableOAuth: true };
  try {
    if (action === 'tools') {
      const tools = await runtime.listTools(server, { ...request, includeSchema: !options.brief });
      if (options.brief) return print(tools.map(item => item.name).join('\n'));
      return print({ server, tools });
    }
    const raw = await runtime.callTool(server, tool, { ...request, args });
    const result = createCallResult(raw);
    if (raw?.isError) process.exitCode = 1;
    if (output === 'raw') return print(raw);
    if (output === 'text' || output === 'markdown') return print(result[output]() ?? raw);
    console.log(JSON.stringify(result.structuredContent() ?? result.json() ?? raw, null, 2));
  } finally {
    await runtime.close();
  }
}

main().catch(error => {
  const message = error.code === 'EEXIST' ? 'Catalog already exists. Choose another --catalog path.' : error.message;
  console.error('mcp-task: ' + message);
  process.exitCode = 1;
});
