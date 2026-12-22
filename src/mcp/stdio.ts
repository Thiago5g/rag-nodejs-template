import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { startRuntime } from '../runtime.js';
import { createMcpServer } from './server.js';

const runtime = await startRuntime();
serveStdio(() => createMcpServer(runtime));
runtime.logger.info({ event: 'started' }, 'MCP server running on stdio');
