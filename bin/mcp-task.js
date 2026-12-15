#!/usr/bin/env node
import { readFile, realpath, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { catalogPath, initialize, isObject, readCatalog, selectServer, serverDefinition } from '../src/catalog.js';

import pkg from '../package.json' with { type: 'json' };
import { invoke, sessionCall, sessionStatus, stopSession, startHost } from '../src/session.js';

const help = `Usage:
  mcp-task init                            Create a catalog with a local demo
  mcp-task list [--json]                   List configured names offline
  mcp-task tools SERVER [--brief | --json] Show the selected server's tools
  mcp-task call SERVER TOOL [key=value...] Run one tool
  mcp-task status [--json]                 List active sessions in this catalog
  mcp-task stop SERVER                     Close one session in this workspace

Options:
  --catalog FILE       Override MCP_TASK_CATALOG and the default catalog path
  --client NAME        Select a catalog section
  --root DIR           Set the workspace (default: current directory)
  --keep-alive         Reuse a session for this server, client and workspace
  --idle-seconds N     Close an idle session after N seconds (default: 300)
  --version            Print the CLI version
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
      'keep-alive': { type: 'boolean' },
      'idle-seconds': { type: 'string' },
      version: { type: 'boolean', short: 'v' },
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
  if (values.version) return { action: 'version' };
  if (values.help || action === 'help' || !process.argv.slice(2).length) return { action: 'help' };
  const shared = ['client', 'root', 'timeout', 'dry-run', 'keep-alive', 'idle-seconds'];
  const allowed = new Map([
    ['init', []],
    ['status', ['json']],
    ['stop', ['client', 'root', 'dry-run']],
    ['list', ['json']],
    ['tools', [...shared, 'brief', 'json']],
    ['call', [...shared, 'args', 'args-file', 'output']],
  ]);
  if (!allowed.has(action)) throw new Error('Unknown command. See mcp-task --help.');
  for (const key of Object.keys(values)) {
    if (key !== 'catalog' && !allowed.get(action).includes(key)) throw new Error('Unexpected --' + key + ' for ' + action);
  }
  if (['init', 'list', 'status'].includes(action) && positionals.length > 1) throw new Error('Unexpected argument for ' + action);
  if (['tools', 'stop'].includes(action) && (!server || positionals.length !== 2)) throw new Error('Expected ' + action + ' SERVER');
  if (action === 'call' && (!server || !tool)) throw new Error('Expected call SERVER TOOL');
  if (values.brief && values.json) throw new Error('Choose --brief or --json');
  const timeoutMs = Number(values.timeout ?? 60000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new Error('Invalid timeout');
  if (values['idle-seconds'] !== undefined) {
    if (!values['keep-alive']) throw new Error('--idle-seconds requires --keep-alive');
    const seconds = Number(values['idle-seconds']);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 2147483) throw new Error('Invalid idle timeout');
    values.idleMs = seconds * 1000;
  }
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
  if (action === 'version') return print(pkg.version);
  if (action === 'help') return print(help);
  const path = catalogPath(options.catalog);
  if (action === 'init') {
    await initialize(path);
    return print('Created ' + path + '\nTry: mcp-task call demo echo message=hello');
  }
  if (action === 'status') {
    const sessions = await sessionStatus(path);
    if (options.json) return print(sessions);
    if (!sessions.length) return print('No active sessions.');
    for (const item of sessions) print(item.server + ' (' + item.client + ') ' + item.root + ' pid=' + item.pid);
    return;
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
  const session = { path, server, root, client: source };
  if (action === 'stop') {
    if (options['dry-run']) return print({ action, server, root, client: source });
    return print(await stopSession(session) ? 'Stopped ' + server : 'No active session for ' + server);
  }
  const definition = await serverDefinition(server, entry, root);
  const args = action === 'call' ? await toolArguments(options, pairs) : undefined;
  const output = options.output ?? 'json';
  if (!['json', 'raw', 'text', 'markdown'].includes(output)) throw new Error('Unknown output format');
  if (options['dry-run']) return print({ action, server, tool, client: source, root, transport: definition.command.kind });

  const request = { action, tool, args, timeoutMs, brief: options.brief, idleMs: options.idleMs };
  const raw = options['keep-alive']
    ? await sessionCall(session, definition, request)
    : await invoke(definition, root, request);

  if (action === 'tools') {
    if (options.brief) return print(raw.map(item => item.name).join('\n'));
    return print({ server, tools: raw });
  }
  if (raw?.isError) process.exitCode = 1;
  if (output === 'raw') return print(raw);
  const { createCallResult } = await import('mcporter');
  const result = createCallResult(raw);
  if (output === 'text' || output === 'markdown') return print(result[output]() ?? raw);
  console.log(JSON.stringify(result.structuredContent() ?? result.json() ?? raw, null, 2));
}

async function dispatch() {
  if (process.argv[2] === '--internal-demo') return import('../src/demo.js');
  if (process.argv[2] === '--internal-host') return startHost(JSON.parse(process.argv[3]));
  await main();
}

dispatch().catch(error => {
  const message = error.code === 'EEXIST' ? 'Catalog already exists. Choose another --catalog path.' : error.message;
  console.error('mcp-task: ' + message);
  process.exitCode = 1;
});
