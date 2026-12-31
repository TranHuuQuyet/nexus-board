import { Command } from 'commander';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MCP_SERVER_VERSION } from '../mcp/server.js';
import {
  executeCallCommand,
  executeCleanCommand,
  executeInitCommand,
  executeMcpCommand,
  executeServeCommand,
  executeStartCommand,
  runHookStop,
} from './commands.js';

export function createCliProgram(): Command {
  const program = new Command();

  program
    .name('nexus-board')
    .description('Local-first Living Architecture & 2-Way Control Plane for AI Coding Agents')
    .version(MCP_SERVER_VERSION);

  program
    .command('init')
    .description('Initialize .agent-roadmap/ and configure IDE adapters (Claude Code, Cursor, Antigravity)')
    .option(
      '--agents <list>',
      'Comma-separated IDE adapters to configure (claude,cursor,antigravity)',
    )
    .option('--dry-run', 'Preview planned file changes without writing to disk', false)
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .action((opts: { agents?: string; dryRun?: boolean; dir?: string }) => {
      executeInitCommand({
        agents: opts.agents,
        dryRun: opts.dryRun,
        dir: opts.dir,
      });
    });

  program
    .command('start')
    .description('Start (or reuse) the local Web Dashboard on 127.0.0.1 and open it')
    .option('--port <port>', 'Preferred localhost port (default: 4321)')
    .option('--ide', 'Print IDE Simple Browser Split-View instructions instead of opening Chrome', false)
    .option('--no-open', 'Do not launch external browser automatically')
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .action(
      async (opts: { port?: string; ide?: boolean; open?: boolean; dir?: string }) => {
        await executeStartCommand({
          port: opts.port,
          ide: opts.ide,
          open: opts.open,
          dir: opts.dir,
        });
      },
    );

  program
    .command('clean')
    .description('Stop daemon, cleanly restore IDE configs, and remove .agent-roadmap/')
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .action(async (opts: { dir?: string }) => {
      await executeCleanCommand({ dir: opts.dir });
    });

  program
    .command('mcp')
    .description('Run the Lazy-Handshake stdio MCP Server (auto-starts Web Daemon on first tool call)')
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .action(async (opts: { dir?: string }) => {
      await executeMcpCommand({ dir: opts.dir });
    });

  program
    .command('call <tool> [json]')
    .description(
      'Invoke a Nexus Board tool directly via CLI (zero-restart fallback when MCP is not loaded)',
    )
    .option('--stdin', 'Read JSON object payload from stdin (recommended for multiline Mermaid)', false)
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .action(
      async (
        tool: string,
        json: string | undefined,
        opts: { stdin?: boolean; dir?: string },
      ) => {
        await executeCallCommand({
          tool,
          jsonArg: json,
          stdin: opts.stdin,
          dir: opts.dir,
        });
      },
    );

  program
    .command('serve')
    .description('Run the local 127.0.0.1 HTTP/SSE Web Server in the foreground')
    .option('--port <port>', 'Preferred localhost port (default: 4321)')
    .option('--idle-minutes <min>', 'Idle auto-shutdown timeout in minutes (default: 30)')
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .action(async (opts: { port?: string; idleMinutes?: string; dir?: string }) => {
      await executeServeCommand({
        port: opts.port,
        idleMinutes: opts.idleMinutes,
        dir: opts.dir,
      });
    });

  program
    .command('hook-stop')
    .description('Non-blocking Claude Code Stop hook to mark active agent idle immediately')
    .option('--dir <path>', 'Target repository directory (defaults to cwd)')
    .option('--agent-id <id>', 'Specific agent ID to mark idle')
    .action(async (opts: { dir?: string; agentId?: string }) => {
      try {
        await runHookStop({
          repoDir: opts.dir ?? process.cwd(),
          agentId: opts.agentId,
        });
      } catch {
        // Never block Claude Code Stop hook
      }
    });

  return program;
}

export async function runCli(argv: readonly string[] = process.argv): Promise<void> {
  const program = createCliProgram();
  try {
    await program.parseAsync([...argv]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[nexus-board] Error: ${message}\n`);
    process.exitCode = 1;
  }
}

function isDirectExecution(): boolean {
  const argvPath = process.argv[1];
  if (!argvPath) {
    return false;
  }
  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  void runCli(process.argv);
}
