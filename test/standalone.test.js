import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import pkg from '../package.json' with { type: 'json' };

const execute = promisify(execFile);
const binary = resolve('dist', process.platform === 'win32' ? 'mcp-task.exe' : 'mcp-task');

test('standalone CLI runs the embedded demo and controls a session', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'standalone test-'));
  const env = { ...process.env, MCP_TASK_CATALOG: join(cwd, 'catalog.json'), XDG_STATE_HOME: cwd };
  if (process.platform !== 'win32') env.PATH = cwd;
  async function run(...args) {
    const result = await execute(binary, args, { cwd, env, timeout: 20000 });
    return result.stdout.trim();
  }
  t.after(async () => {
    await run('stop', 'demo').catch(() => {});
    await rm(cwd, { recursive: true, force: true });
  });
  assert.equal(await run('--version'), pkg.version);
  await run('init');
  assert.deepEqual(JSON.parse(await run('list', '--json')), { local: ['demo'] });
  assert.equal(await run('tools', 'demo', '--brief', '--keep-alive', '--idle-seconds', '20'), 'echo');
  const first = JSON.parse(await run('status', '--json'));
  assert.equal(first.length, 1);
  const data = JSON.parse(await run('call', 'demo', 'echo', 'message=hello', '--keep-alive'));
  assert.equal(data.message, 'hello');
  assert.deepEqual(JSON.parse(await run('status', '--json')), first);
  await run('stop', 'demo');
  assert.deepEqual(JSON.parse(await run('status', '--json')), []);
});
