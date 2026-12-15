import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import example from '../catalog.example.json' with { type: 'json' };

export const cliArgs = typeof MCP_TASK_COMPILED !== 'undefined' ? [] : [process.argv[1]];

export function catalogPath(path) {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return resolve(path || process.env.MCP_TASK_CATALOG || join(config, 'mcp-task', 'catalog.json'));
}

export async function initialize(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(example, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function readCatalog(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Missing catalog at ' + path + '. Run mcp-task init.');
    throw error;
  }
  let catalog;
  try {
    catalog = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON in ' + path);
  }
  if (!isObject(catalog)) throw new Error('Expected a JSON object in ' + path);
  for (const [client, config] of Object.entries(catalog)) {
    if (!isObject(config?.servers)) throw new Error('Expected a servers object for ' + client);
  }
  return catalog;
}

export function selectServer(catalog, name, client) {
  const clients = client ? [client] : new Set(['codex', 'claude', 'opencode', ...Object.keys(catalog)]);
  for (const source of clients) {
    const servers = catalog[source]?.servers;
    if (!servers || !Object.hasOwn(servers, name)) continue;
    const entry = servers[name];
    if (!isObject(entry)) throw new Error('Invalid server entry for ' + name);
    return { source, entry };
  }
  throw new Error('Unknown server ' + name + '. Run mcp-task list.');
}

function stringList(value, field) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(field + ' must be an array of strings');
  }
  return value;
}

function stringMap(value, field) {
  if (!isObject(value) || Object.values(value).some(item => typeof item !== 'string')) {
    throw new Error(field + ' must be an object with string values');
  }
  return value;
}

export async function serverDefinition(name, entry, root) {
  const definition = { name, lifecycle: { mode: 'ephemeral' } };
  if (entry.enabled_tools !== undefined && entry.disabled_tools !== undefined) {
    throw new Error('Use only one of enabled_tools and disabled_tools');
  }
  if (entry.enabled_tools !== undefined) definition.allowedTools = stringList(entry.enabled_tools, 'enabled_tools');
  if (entry.disabled_tools !== undefined) definition.blockedTools = stringList(entry.disabled_tools, 'disabled_tools');

  const url = entry.url ?? entry.httpUrl;
  const transports = [entry.builtin, url, entry.command].filter(value => value !== undefined);
  if (transports.length !== 1) throw new Error('Specify exactly one command, url or builtin for ' + name);
  if (url !== undefined) {
    const endpoint = new URL(url);
    if (!['https:', 'http:'].includes(endpoint.protocol)) throw new Error('Expected an HTTP(S) URL');
    const headers = stringMap(entry.headers ?? entry.http_headers ?? {}, 'headers');
    definition.command = { kind: 'http', url: endpoint, headers };
    return definition;
  }

  const cwd = await realpath(resolve(root, entry.cwd ?? '.'));
  if (!(await stat(cwd)).isDirectory()) throw new Error('Expected a directory for cwd');
  if (entry.builtin !== undefined) {
    if (entry.builtin !== 'demo') throw new Error('Unknown builtin server');
    definition.command = { kind: 'stdio', command: process.execPath, args: [...cliArgs, '--internal-demo'], cwd };
  } else {
    const parts = Array.isArray(entry.command) ? entry.command : [entry.command];
    const [command, ...prefix] = stringList(parts, 'command');
    if (!command?.trim()) throw new Error('Missing command for ' + name);
    const args = prefix.concat(stringList(entry.args ?? [], 'args'));
    definition.command = { kind: 'stdio', command, args, cwd };
  }
  definition.env = stringMap(entry.env ?? {}, 'env');
  return definition;
}
