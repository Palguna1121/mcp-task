import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/mcp-task.js', import.meta.url));

async function workspace(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'mcp-task test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalog = join(dir, 'catalog.json');
  const env = { ...process.env, MCP_TASK_CATALOG: catalog, XDG_STATE_HOME: dir };
  async function run(...args) {
    const result = await execute(process.execPath, [cli, ...args], { cwd: dir, env, timeout: 10000 });
    return result.stdout.trim();
  }
  return { dir, catalog, run };
}

test('help works before setup and init never overwrites an existing file', async t => {
  const { catalog, run } = await workspace(t);
  assert.match(await run('--help'), /mcp-task init/);
  await assert.rejects(run('list'), /Run mcp-task init/);
  assert.equal(existsSync(catalog), false);
  await run('init');
  if (process.platform !== 'win32') assert.equal((await stat(catalog)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await run('list', '--json')), { local: ['demo'] });
  await writeFile(catalog, '{}');
  await assert.rejects(run('init'), /already exists/);
  assert.equal(await readFile(catalog, 'utf8'), '{}');
});

test('demo supports tool discovery, literal arguments, root and output formats', async t => {
  const { dir, run } = await workspace(t);
  await run('init');
  assert.equal(await run('tools', 'demo', '--brief'), 'echo');
  const listing = JSON.parse(await run('tools', 'demo', '--json'));
  assert.equal(listing.tools[0].inputSchema.properties.message.type, 'string');
  const message = 'hello = $USER; "quotes" 🎉';
  const result = JSON.parse(await run('call', 'demo', 'echo', 'message=' + message));
  assert.deepEqual(result, { message, cwd: dir });
  const root = await realpath(tmpdir());
  await writeFile(join(dir, 'args.json'), JSON.stringify({ message }));
  const other = await run('call', 'demo', 'echo', '--root', root, '--args-file', 'args.json');
  assert.equal(JSON.parse(other).cwd, root);
  assert.equal(await run('call', 'demo', 'echo', '--args', JSON.stringify({ message }), '--output', 'text'), message);
  await assert.rejects(run('call', 'demo', 'echo'), error => JSON.parse(error.stdout).isError === true);
});

test('invalid inputs fail before connecting', async t => {
  const { run } = await workspace(t);
  await run('init');
  await assert.rejects(run('tools', 'unknown'), /Unknown server/);
  await assert.rejects(run('call', 'demo', 'echo', '--args', '[]'), /JSON object/);
  await assert.rejects(run('call', 'demo', 'echo', '--args', 'bad'), /Invalid JSON/);
  await assert.rejects(run('call', 'demo', 'echo', '--timeout', '0'), /Invalid timeout/);
  await assert.rejects(run('call', 'demo', 'echo', '--stdio', 'unexpected'), /Unknown option/);
});

test('list and dry-run stay offline, only the chosen stdio server starts and exits', async t => {
  const { dir, catalog, run } = await workspace(t);
  const log = join(dir, 'pids');
  await writeFile(join(dir, 'fixture.cjs'), `
    const fs = require('node:fs');
    fs.appendFileSync('pids', process.pid + '\\n');
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      let result;
      if (method === 'initialize') {
        result = {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture', version: '1' }
        };
      } else if (method === 'tools/call') {
        if (params.name === 'hang') return;
        result = { content: [{ type: 'text', text: process.env.MARKER }] };
      } else {
        result = { tools: [] };
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  `);
  const entry = { command: [process.execPath, 'fixture.cjs'], env: { MARKER: 'selected' } };
  const data = {
    codex: { servers: { probe: { ...entry, env: { MARKER: 'other' } } } },
    local: { servers: { probe: entry, spare: entry } },
  };
  await writeFile(catalog, JSON.stringify(data));
  assert.doesNotMatch(await run('list'), /selected/);
  const dry = await run('tools', 'probe', '--client', 'local', '--dry-run');
  assert.equal(JSON.parse(dry).client, 'local');
  assert.equal(existsSync(log), false);
  assert.equal(await run('call', 'probe', 'read', '--client', 'local', '--output', 'text'), 'selected');
  assert.equal(await run('call', 'probe', 'read', '--output', 'text'), 'other');
  await assert.rejects(run('call', 'probe', 'hang', '--timeout', '200'), /timeout|timed out/i);
  const pids = (await readFile(log, 'utf8')).trim().split('\n');
  assert.equal(pids.length, 3);
  for (const pid of pids) assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' });
});

test('HTTP discovery uses the configured URL and respects tool restrictions', async t => {
  const { catalog, run } = await workspace(t);
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end();
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return response.writeHead(202).end();
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http', version: '1' } }
      : { tools: ['read', 'write'].map(name => ({ name, inputSchema: { type: 'object' } })) };
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const entry = { url: 'http://127.0.0.1:' + server.address().port + '/mcp', enabled_tools: ['read'] };
  await writeFile(catalog, JSON.stringify({ local: { servers: { remote: entry } } }));
  assert.equal(await run('tools', 'remote', '--brief'), 'read');
  await assert.rejects(run('call', 'remote', 'write'), /blocked by configuration/);
});

test('keep-alive shares a server, isolates workspaces and expires idle sessions', async t => {
  const { catalog, dir, run } = await workspace(t);
  const script = join(dir, 'counter.cjs');
  await writeFile(script, `
    let count = 0;
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      let result = { tools: [] };
      if (method === 'initialize') {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'counter', version: '1' } };
      } else if (method === 'tools/call') {
        result = { content: [], structuredContent: { pid: process.pid, count: ++count } };
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  `);
  const entry = { command: process.execPath, args: [script] };
  await writeFile(catalog, JSON.stringify({ local: { servers: { counter: entry } } }));
  const call = async (...options) => JSON.parse(await run('call', 'counter', 'increment', '--keep-alive', ...options));
  const status = async () => JSON.parse(await run('status', '--json'));
  const otherRoot = ['--root', tmpdir()];
  try {
    const [first, second] = await Promise.all([call(), call()]);
    assert.equal(first.pid, second.pid);
    assert.deepEqual([first.count, second.count].sort(), [1, 2]);
    const other = await call(...otherRoot);
    assert.notEqual(first.pid, other.pid);
    assert.equal((await status()).length, 2);
    await run('stop', 'counter', ...otherRoot);
    assert.equal((await status()).length, 1);
    const last = await call('--idle-seconds', '1');
    assert.deepEqual(last, { pid: first.pid, count: 3 });
    for (let i = 0; i < 30 && (await status()).length; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.deepEqual(await status(), []);
    for (const pid of [first.pid, other.pid]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  } finally {
    await run('stop', 'counter');
    await run('stop', 'counter', ...otherRoot);
  }
});
