import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { cliArgs, readCatalog, selectServer, serverDefinition } from './catalog.js';

const state = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'mcp-task');
const host = '127.0.0.1';

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function descriptor(session) {
  return join(state, digest(session) + '.json');
}

async function openRuntime(definition, root) {
  const { createRuntime } = await import('mcporter');
  return createRuntime({ servers: [definition], rootDir: root });
}

async function execute(runtime, server, request) {
  const options = { timeoutMs: request.timeoutMs, disableOAuth: true };
  if (request.action === 'tools') {
    return runtime.listTools(server, { ...options, includeSchema: !request.brief });
  }
  if (request.action !== 'call') throw new Error('Unknown session request');
  return runtime.callTool(server, request.tool, { ...options, args: request.args });
}

export async function invoke(definition, root, request) {
  const runtime = await openRuntime(definition, root);
  try {
    return await execute(runtime, definition.name, request);
  } finally {
    await runtime.close();
  }
}

async function readHost(file) {
  try {
    const info = JSON.parse(await readFile(file, 'utf8'));
    process.kill(info.pid, 0);
    return info;
  } catch (error) {
    if (error.code === 'ESRCH') await rm(file, { force: true });
    else if (error.code !== 'ENOENT') throw error;
  }
}

// A request may already have changed server state. Never replay it on a transport error.
function send(info, payload) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host, port: info.port, method: 'POST', agent: false,
      headers: { Authorization: 'Bearer ' + info.token, 'Content-Type': 'application/json' },
    }, async response => {
      try {
        let body = '';
        response.setEncoding('utf8');
        for await (const chunk of response) body += chunk;
        const result = JSON.parse(body);
        if (result.error) throw new Error(result.error);
        resolve(result.value);
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.setTimeout((payload.timeoutMs ?? 10000) + 10000, () => req.destroy(new Error('Session timed out')));
    req.end(JSON.stringify(payload));
  });
}

export async function sessionStatus(path) {
  const files = await readdir(state).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const sessions = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const info = await readHost(join(state, file));
    if (info?.session.path === path) sessions.push({ ...info.session, pid: info.pid });
  }
  return sessions;
}

export async function stopSession(session) {
  const info = await readHost(descriptor(session));
  if (!info) return false;
  return send(info, { action: 'stop' });
}

export async function sessionCall(session, definition, request) {
  const file = descriptor(session);
  let info = await readHost(file);
  if (!info) {
    const child = spawn(process.execPath, [...cliArgs, '--internal-host', JSON.stringify(session)], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    const deadline = Date.now() + 10000;
    while (!info && Date.now() < deadline) {
      await delay(30);
      info = await readHost(file);
      if (!info && child.exitCode !== null) break;
    }
    if (!info) throw new Error('Session failed to start. Check the catalog and state directory.');
  }
  return send(info, { ...request, fingerprint: digest(definition) });
}

export async function startHost(session) {
  const { path, root, server, client } = session;
  const { entry } = selectServer(await readCatalog(path), server, client);
  const definition = await serverDefinition(server, entry, root);
  const runtime = await openRuntime(definition, root);
  const file = descriptor(session);
  const token = randomBytes(32).toString('hex');
  let idleMs = 300000;
  let timer;
  let active = 0;
  let closing = false;

  async function close() {
    if (closing) return;
    closing = true;
    clearTimeout(timer);
    listener.close();
    try {
      await runtime.close();
    } finally {
      await rm(file, { force: true });
    }
  }

  const listener = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end();
      return;
    }
    active++;
    clearTimeout(timer);
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      if (closing) throw new Error('Session is closing');
      if (request.action === 'stop') {
        if (active > 1) throw new Error('Session is busy. Retry after active calls finish.');
        await close();
        res.end(JSON.stringify({ value: true }));
        return;
      }
      if (request.fingerprint !== digest(definition)) {
        throw new Error('Server configuration changed. Stop this session before starting a new one.');
      }
      idleMs = request.idleMs ?? idleMs;
      const value = await execute(runtime, server, request);
      res.end(JSON.stringify({ value }));
    } catch (error) {
      res.end(JSON.stringify({ error: error.message }));
    } finally {
      active--;
      if (!closing && !active) timer = setTimeout(close, idleMs);
    }
  });

  await mkdir(state, { recursive: true, mode: 0o700 });
  listener.listen(0, host);
  await once(listener, 'listening');
  const info = { session, pid: process.pid, port: listener.address().port, token };
  const temporary = file + '.' + process.pid;
  try {
    // Publish the complete descriptor atomically. Only one concurrent starter wins.
    await writeFile(temporary, JSON.stringify(info), { mode: 0o600, flag: 'wx' });
    await link(temporary, file);
  } catch (error) {
    listener.close();
    await runtime.close();
    if (error.code === 'EEXIST') return;
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  timer = setTimeout(close, idleMs);
}
