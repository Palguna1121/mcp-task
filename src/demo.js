// A small stdio MCP server for the quickstart and integration tests.
import { createInterface } from 'node:readline';

const echo = {
  name: 'echo',
  description: 'Return a message and the current working directory.',
  inputSchema: {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
  },
};

function respond({ id, method, params }) {
  const response = { jsonrpc: '2.0', id };
  switch (method) {
    case 'initialize':
      response.result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'mcp-task-demo', version: '1.0.0' },
      };
      break;
    case 'ping':
      response.result = {};
      break;
    case 'tools/list':
      response.result = { tools: [echo] };
      break;
    case 'tools/call': {
      const message = params.arguments?.message;
      if (params.name !== 'echo' || typeof message !== 'string') {
        response.result = { isError: true, content: [{ type: 'text', text: 'Expected echo with a string message' }] };
      } else {
        response.result = {
          content: [{ type: 'text', text: message }],
          structuredContent: { message, cwd: process.cwd() },
        };
      }
      break;
    }
    default:
      response.error = { code: -32601, message: 'Method not found' };
  }
  return response;
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id !== undefined) console.log(JSON.stringify(respond(request)));
}
