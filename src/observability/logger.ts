import { pino, type Logger } from 'pino';

export type { Logger };

/** JSON lines on stderr: stdout belongs to CLI output and to the MCP protocol. */
export function createLogger(level: string): Logger {
  return pino({ level }, pino.destination(2));
}
