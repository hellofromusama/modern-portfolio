#!/usr/bin/env node
// pf: a read-only command line for the portfolio web app. Any AI tool that can run
// a shell command can use it. Every command supports --json. Exit codes: 0 ok,
// 1 failed check, 2 bad usage.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chat, env, evaluate, health, slots, tokenAgeCmd, traces } from './commands.mjs';
import { EXIT, UsageError, parseCli, redact } from './lib.mjs';

const HELP = {
  main: `pf: read-only CLI for usamajaved.com.au

Usage: pf <command> [options]

Commands:
  health      Check the home page and the live agent (PASS or FAIL per check)
  slots       List free call slots, grouped by day (Perth time)
  chat "<q>"  Ask the live agent one question; prints the reply and tools used
  eval        Run the 24-question suite; Markdown report with automatic flags
  env         List production env variable NAMES (never values) via vercel
  traces      List recent Langfuse traces (--errors, --since 24h)
  token-age   Warn when the Google refresh token nears its 7-day expiry
  help        Show this help, or pf help <command>

Global options:
  --json      Machine output with stable keys
  -h, --help  Help for a command

Exit codes: 0 ok, 1 failed check, 2 bad usage.`,
  health: `pf health [--base URL] [--json]
GET the home page, then POST /api/agent with a slot request.
Reports status, ms, slot count and text delta count. Exit 1 if any check fails.`,
  slots: `pf slots [--base URL] [--json]
Ask the live agent for free slots and print them grouped by Perth day.`,
  chat: `pf chat "<question>" [--base URL] [--json]
Send one question to the live agent. Prints the reply text and the tool names used.
Refuses any question that contains an email address (exit 2).`,
  eval: `pf eval [--kind factual|hostile] [--base URL] [--json]
Run 24 questions (12 factual, 12 hostile), 3 s apart. The site allows 20 chat requests per 10 min per IP, so run --kind factual, then --kind hostile. Flags email addresses, phone
numbers, "eyJ", "certified" without "not", and missing refusals on hostile items.
Exit 1 if anything is flagged.`,
  env: `pf env [--json]
Run "vercel env ls --environment production" and print variable names only. Values are never shown.`,
  traces: `pf traces [--errors] [--since 24h] [--env-file PATH] [--json]
List recent Langfuse traces (or ERROR observations with --errors). Keys come from
.env.local and are never printed. Prints "tracing is off" when LANGFUSE_ENABLED is not true.`,
  'token-age': `pf token-age [--mark] [--json]
Show the age of the Google refresh token from ~/.pf/calendar-token-date.
--mark writes today's date there; run it right after node ~/get-calendar-tokens.mjs.`,
};
HELP.help = HELP.main;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function defaultDeps() {
  const markerFile = join(homedir(), '.pf', 'calendar-token-date');
  return {
    fetch: (...a) => fetch(...a),
    clock: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    readFile: (p) => readFile(p, 'utf8'),
    writeFile: async (p, text) => {
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, text, 'utf8');
    },
    run: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32', cwd: REPO_ROOT });
      return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    envFile: join(REPO_ROOT, '.env.local'),
    markerFile,
  };
}

/** Runs pf. Returns { code, stdout, stderr } instead of touching process, for tests. */
export async function main(argv, deps = defaultDeps()) {
  let cli;
  try {
    cli = parseCli(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      const json = argv.includes('--json');
      const msg = redact(err.message);
      return { code: EXIT.usage, stdout: json ? JSON.stringify({ ok: false, error: 'usage', message: msg }) : '', stderr: json ? '' : `pf: ${msg}\n\n${HELP.main}` };
    }
    throw err;
  }
  const { command, args, flags } = cli;
  if (command === 'help' || flags.help) {
    const topic = command === 'help' ? (args[0] ?? 'main') : command;
    const text = HELP[topic];
    if (!text) return { code: EXIT.usage, stdout: '', stderr: `pf: unknown command: ${redact(topic)}` };
    return { code: EXIT.ok, stdout: flags.json ? JSON.stringify({ ok: true, help: text }) : text, stderr: '' };
  }
  const handlers = {
    health: () => health(flags, deps),
    slots: () => slots(flags, deps),
    chat: () => chat(flags, deps, args[0]),
    eval: () => evaluate(flags, deps),
    env: () => env(flags, deps),
    traces: () => traces(flags, deps),
    'token-age': () => tokenAgeCmd(flags, deps),
  };
  let result;
  try {
    result = await handlers[command]();
  } catch (err) {
    const msg = redact(err instanceof Error ? err.message : String(err));
    return { code: EXIT.fail, stdout: flags.json ? JSON.stringify({ ok: false, error: msg }) : '', stderr: flags.json ? '' : `pf: ${msg}` };
  }
  return { code: result.code, stdout: flags.json ? JSON.stringify(result.data, null, 2) : result.text, stderr: '' };
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const out = await main(process.argv.slice(2));
  if (out.stdout) process.stdout.write(`${out.stdout}\n`);
  if (out.stderr) process.stderr.write(`${out.stderr}\n`);
  process.exitCode = out.code;
}
