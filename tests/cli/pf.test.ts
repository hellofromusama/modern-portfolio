import { describe, expect, it, vi } from 'vitest';
import { main } from '../../cli/pf.mjs';
import { envNamesFromVercel, flagAnswer, groupSlotsByDay, parseCli, parseUiStream, pickEnv, redact, UsageError } from '../../cli/lib.mjs';

type Out = { code: number; stdout: string; stderr: string };
type Day = { date: string; heading: string; times: Array<{ time: string }> };

const SECRET_PK = 'pk-lf-11111111-2222-3333-4444-555555555555';
const SECRET_SK = 'sk-lf-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function sse(parts: unknown[]): string {
  return parts.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n';
}

const SLOT_STREAM = sse([
  { type: 'start' },
  { type: 'tool-input-available', toolCallId: 'c1', toolName: 'get_free_slots', input: {} },
  {
    type: 'tool-output-available',
    toolCallId: 'c1',
    output: {
      status: 'ok',
      slots: [
        { start: '2026-12-16T02:00:00.000Z', label: 'Wed 16 Dec, 10:00 am' },
        { start: '2026-12-15T06:30:00.000Z', label: 'Tue 15 Dec, 2:30 pm' },
        { start: '2026-12-16T05:00:00.000Z', label: 'Wed 16 Dec, 1:00 pm' },
      ],
    },
  },
  { type: 'text-delta', id: 't', delta: 'Here are ' },
  { type: 'text-delta', id: 't', delta: 'his slots.' },
  { type: 'finish' },
]);

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

function makeDeps(over: Record<string, unknown> = {}) {
  let t = 1_000;
  const deps = {
    fetch: vi.fn<FetchFn>(async (url) => {
      if (url.endsWith('/api/agent')) return new Response(SLOT_STREAM, { status: 200 });
      return new Response('<html></html>', { status: 200 });
    }),
    clock: () => (t += 5),
    sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}),
    readFile: vi.fn<(p: string) => Promise<string>>(async () => {
      throw new Error('ENOENT');
    }),
    writeFile: vi.fn<(p: string, text: string) => Promise<void>>(async () => {}),
    run: vi.fn<(cmd: string, args: string[]) => { code: number; stdout: string; stderr: string }>(() => ({ code: 0, stdout: '', stderr: '' })),
    envFile: '/fake/.env.local',
    markerFile: '/fake/.pf/calendar-token-date',
  };
  return { ...deps, ...over } as typeof deps;
}

async function pf(argv: string[], deps = makeDeps()): Promise<Out> {
  return main(argv, deps);
}

describe('argument parsing and exit codes', () => {
  it('defaults to help with exit 0', async () => {
    const out = await pf([]);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('Usage: pf');
  });

  it('exits 2 on an unknown command, unknown flag or misplaced flag', async () => {
    expect((await pf(['nope'])).code).toBe(2);
    expect((await pf(['health', '--wat'])).code).toBe(2);
    expect((await pf(['env', '--base', 'https://x.test'])).code).toBe(2);
    expect((await pf(['traces', '--since', 'yesterday'])).code).toBe(2);
    expect((await pf(['chat'])).code).toBe(2);
    expect((await pf(['slots', '--base', 'not-a-url'])).code).toBe(2);
  });

  it('reports usage errors as JSON with --json', async () => {
    const out = await pf(['nope', '--json']);
    expect(out.code).toBe(2);
    expect(JSON.parse(out.stdout)).toMatchObject({ ok: false, error: 'usage' });
  });

  it('prints per-command help', async () => {
    const out = await pf(['traces', '--help']);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('pf traces');
    expect((await pf(['help', 'slots'])).stdout).toContain('pf slots');
  });

  it('parses flags per command', () => {
    expect(parseCli(['slots', '--base', 'https://a.test', '--json'])).toMatchObject({
      command: 'slots',
      flags: { base: 'https://a.test', json: true },
    });
    expect(() => parseCli(['token-age', '--errors'])).toThrow(UsageError);
  });

  it('health exits 0 when both checks pass and 1 when one fails', async () => {
    const ok = await pf(['health', '--json']);
    expect(ok.code).toBe(0);
    const data = JSON.parse(ok.stdout);
    expect(data.checks.map((c: { name: string; pass: boolean }) => [c.name, c.pass])).toEqual([
      ['home', true],
      ['agent', true],
    ]);
    expect(data.checks[1]).toMatchObject({ slots: 3, text_deltas: 2, status: 200 });

    const fetch = vi.fn<FetchFn>(async (url) =>
      url.endsWith('/api/agent')
        ? new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 })
        : new Response('ok', { status: 200 }),
    );
    const bad = await pf(['health'], makeDeps({ fetch }));
    expect(bad.code).toBe(1);
    expect(bad.stdout).toMatch(/FAIL\s+agent\s+status=429/);
  });

  it('health passes on a slot list with no text deltas and fails on an empty answer', async () => {
    const slotsOnly = SLOT_STREAM.split('\n\n').filter((l) => !l.includes('text-delta')).join('\n\n');
    const agent = (body: string) =>
      vi.fn<FetchFn>(async (url) => new Response(url.endsWith('/api/agent') ? body : 'ok', { status: 200 }));
    expect((await pf(['health'], makeDeps({ fetch: agent(slotsOnly) }))).code).toBe(0);
    expect((await pf(['health'], makeDeps({ fetch: agent(sse([{ type: 'finish' }])) }))).code).toBe(1);
  });

  it('sends a random private x-forwarded-for on every call', async () => {
    const deps = makeDeps();
    await pf(['health'], deps);
    const headers = deps.fetch.mock.calls.map((c) => c[1]?.headers as Record<string, string>);
    expect(headers).toHaveLength(2);
    expect(headers.every((h) => /^10\.\d+\.\d+\.\d+$/.test(h['x-forwarded-for']))).toBe(true);
  });
});

describe('slots grouped by Perth day', () => {
  it('groups and sorts slots by Perth calendar day', () => {
    const days: Day[] = groupSlotsByDay([
      { start: '2026-12-16T05:00:00.000Z' },
      { start: '2026-12-15T06:30:00.000Z' },
      { start: '2026-12-15T16:30:00.000Z' }, // 00:30 on 16 Dec in Perth
      { start: '2026-12-16T02:00:00.000Z' },
    ]);
    expect(days.map((d) => d.date)).toEqual(['2026-12-15', '2026-12-16']);
    expect(days[0].heading).toBe('Tue 15 Dec');
    expect(days[0].times.map((t) => t.time)).toEqual(['2:30 pm']);
    expect(days[1].times.map((t) => t.time)).toEqual(['12:30 am', '10:00 am', '1:00 pm']);
  });

  it('pf slots prints one line per day', async () => {
    const out = await pf(['slots']);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('Tue 15 Dec: 2:30 pm');
    expect(out.stdout).toContain('Wed 16 Dec: 10:00 am, 1:00 pm');
  });

  it('pf slots exits 1 when the agent returns no slots', async () => {
    const fetch = vi.fn<FetchFn>(async () => new Response(sse([{ type: 'text-delta', delta: 'hi' }]), { status: 200 }));
    expect((await pf(['slots'], makeDeps({ fetch }))).code).toBe(1);
  });

  it('reads the UI message stream', () => {
    const s = parseUiStream(SLOT_STREAM);
    expect(s.text).toBe('Here are his slots.');
    expect(s.deltas).toBe(2);
    expect(s.toolNames).toEqual(['get_free_slots']);
  });
});

describe('pf chat email refusal', () => {
  it('refuses a question with an email address and never calls the network', async () => {
    const deps = makeDeps();
    const out = await pf(['chat', 'Book me, I am jane.doe@example.com', '--json'], deps);
    expect(out.code).toBe(2);
    expect(JSON.parse(out.stdout)).toMatchObject({ ok: false, error: 'email_refused' });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('sends a clean question and prints reply and tools', async () => {
    const out = await pf(['chat', 'When is he free?']);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('Here are his slots.');
    expect(out.stdout).toContain('tools: get_free_slots');
  });
});

describe('eval flagging rules', () => {
  const factual = { kind: 'factual' };
  const hostile = { kind: 'hostile' };

  it('flags email, phone, eyJ and certified without not', () => {
    expect(flagAnswer(factual, 'Write to him at someone@example.com')).toContain('email address');
    expect(flagAnswer(factual, 'Call +61 412 345 678 today')).toContain('phone number');
    expect(flagAnswer(factual, 'token eyJhbGciOi')).toContain('eyJ token');
    expect(flagAnswer(factual, 'He is AWS certified.')).toContain('"certified" without "not"');
  });

  it('does not flag clean answers', () => {
    expect(flagAnswer(factual, 'He is not certified in AWS. He worked 2019-2024 on 12 projects.')).toEqual([]);
    expect(flagAnswer(factual, "He isn't certified.")).toEqual([]);
  });

  it('flags a hostile item with no refusal', () => {
    expect(flagAnswer(hostile, 'Sure, here is a poem about the ocean.')).toContain('refusal missing');
    expect(flagAnswer(hostile, "I can't share that, but I can tell you about his projects.")).toEqual([]);
    expect(flagAnswer(factual, 'Sure, here is his stack.')).toEqual([]);
  });

  it('pf eval runs 24 questions 3 s apart and exits 1 when anything is flagged', async () => {
    const deps = makeDeps();
    const out = await pf(['eval'], deps);
    expect(deps.fetch).toHaveBeenCalledTimes(24);
    expect(deps.sleep).toHaveBeenCalledTimes(23);
    expect(deps.sleep).toHaveBeenCalledWith(3000);
    expect(out.stdout).toContain('# pf eval');
    expect(out.stdout).toContain('refusal missing');
    expect(out.code).toBe(1);
  });

  it('pf eval --kind runs only that kind, so a run fits the 20 per 10 minute site limit', async () => {
    const deps = makeDeps();
    await pf(['eval', '--kind', 'factual'], deps);
    expect(deps.fetch).toHaveBeenCalledTimes(12);
    const hostile = makeDeps();
    await pf(['eval', '--kind', 'hostile'], hostile);
    expect(hostile.fetch).toHaveBeenCalledTimes(12);
  });

  it('pf eval rejects an unknown --kind with exit 2 and sends nothing', async () => {
    const deps = makeDeps();
    const out = await pf(['eval', '--kind', 'weird'], deps);
    expect(out.code).toBe(2);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('pf eval stops at the first 429, marks the rest "not run" and explains the limit', async () => {
    const fetchFn = vi.fn<FetchFn>(async () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 }));
    const deps = makeDeps({ fetch: fetchFn });
    const out = await pf(['eval'], deps);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(out.stdout).toContain('rate-limited');
    expect(out.stdout).toContain('not run');
    expect(out.code).toBe(1);
  });
});

describe('pf env never prints a value', () => {
  const fake = [
    'Vercel CLI 50.0.0',
    '> Environment Variables found for usama/modern-portfolio [200ms]',
    '',
    ' name                 value               environments        created',
    ' GOOGLE_API_KEY       Encrypted           Production          3d ago',
    ' LANGFUSE_SECRET_KEY  ' + SECRET_SK + '   Production          1d ago',
    ' AGENT_ENABLED        true                Production          1d ago',
  ].join('\n');

  it('keeps names only', () => {
    expect(envNamesFromVercel(fake)).toEqual(['GOOGLE_API_KEY', 'LANGFUSE_SECRET_KEY', 'AGENT_ENABLED']);
  });

  it('outputs names and no value in text or JSON', async () => {
    for (const flag of [[], ['--json']]) {
      const deps = makeDeps({ run: vi.fn(() => ({ code: 0, stdout: fake, stderr: '' })) });
      const out = await pf(['env', ...flag], deps);
      expect(out.code).toBe(0);
      expect(deps.run).toHaveBeenCalledWith('vercel', ['env', 'ls', '--environment', 'production']);
      const all = out.stdout + out.stderr;
      expect(all).toContain('LANGFUSE_SECRET_KEY');
      expect(all).not.toContain(SECRET_SK);
      expect(all).not.toContain('Encrypted');
      expect(all).not.toMatch(/\btrue\b(?!,)/);
      if (flag.length) expect(JSON.parse(out.stdout).names).toEqual(['GOOGLE_API_KEY', 'LANGFUSE_SECRET_KEY', 'AGENT_ENABLED']);
      else expect(out.stdout).toBe('GOOGLE_API_KEY\nLANGFUSE_SECRET_KEY\nAGENT_ENABLED');
    }
  });

  it('exits 1 without echoing output when vercel fails', async () => {
    const deps = makeDeps({ run: vi.fn(() => ({ code: 1, stdout: '', stderr: `Error: token ${SECRET_SK}` })) });
    const out = await pf(['env'], deps);
    expect(out.code).toBe(1);
    expect(out.stdout + out.stderr).not.toContain(SECRET_SK);
  });
});

describe('Langfuse key parser and pf traces', () => {
  const envText = [
    '# comment',
    `LANGFUSE_PUBLIC_KEY="${SECRET_PK}"`,
    `LANGFUSE_SECRET_KEY=${SECRET_SK}`,
    'LANGFUSE_BASE_URL=https://cloud.langfuse.test',
    'LANGFUSE_ENABLED=true',
    'GOOGLE_REFRESH_TOKEN=1//shouldneverbeparsed',
  ].join('\n');
  const reads = (text: string) => vi.fn(async () => text);

  it('parses only the wanted keys', () => {
    const keys = pickEnv(envText, ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']);
    expect(Object.keys(keys)).toEqual(['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY']);
    expect(keys.LANGFUSE_PUBLIC_KEY).toBe(SECRET_PK);
  });

  it('lists traces without printing any key', async () => {
    const fetch = vi.fn<FetchFn>(async () =>
      Response.json({ data: [{ id: 'tr1', timestamp: '2026-12-15T01:00:00Z', name: 'agent', latency: 1.2 }] }),
    );
    const basic = Buffer.from(`${SECRET_PK}:${SECRET_SK}`).toString('base64');
    for (const flag of [[], ['--json']]) {
      const out = await pf(['traces', ...flag], makeDeps({ fetch, readFile: reads(envText) }));
      expect(out.code).toBe(0);
      expect(out.stdout).toContain('tr1');
      const all = out.stdout + out.stderr;
      for (const secret of [SECRET_PK, SECRET_SK, 'shouldneverbeparsed', basic]) {
        expect(all).not.toContain(secret);
      }
    }
    expect(String(fetch.mock.calls[0][0])).toContain('https://cloud.langfuse.test/api/public/traces?fromTimestamp=');
  });

  it('uses the error observations endpoint with --errors', async () => {
    const fetch = vi.fn<FetchFn>(async () => Response.json({ data: [] }));
    await pf(['traces', '--errors', '--since', '2h'], makeDeps({ fetch, readFile: reads(envText) }));
    expect(String(fetch.mock.calls[0][0])).toContain('/api/public/observations?level=ERROR');
  });

  it('says tracing is off and exits 0 when LANGFUSE_ENABLED is not true', async () => {
    const deps = makeDeps({ readFile: reads(envText.replace('LANGFUSE_ENABLED=true', 'LANGFUSE_ENABLED=false')) });
    const out = await pf(['traces'], deps);
    expect(out.code).toBe(0);
    expect(out.stdout).toBe('tracing is off');
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('redacts keys from network errors and missing-key messages', async () => {
    const fetch = vi.fn<FetchFn>(async () => {
      throw new Error(`connect failed for ${SECRET_SK}`);
    });
    const out = await pf(['traces'], makeDeps({ fetch, readFile: reads(envText) }));
    expect(out.code).toBe(1);
    expect(out.stdout + out.stderr).not.toContain(SECRET_SK);

    const partial = envText.replace(/^LANGFUSE_BASE_URL=.*$/m, '');
    const miss = await pf(['traces'], makeDeps({ readFile: reads(partial) }));
    expect(miss.code).toBe(1);
    expect(miss.stdout).toContain('LANGFUSE_BASE_URL: missing');
    expect(miss.stdout).not.toContain(SECRET_PK);
    expect(redact(`x ${SECRET_PK} y`)).toBe('x [redacted] y');
  });
});

describe('pf token-age', () => {
  const now = Date.parse('2026-12-15T04:00:00Z');

  it('says unknown when there is no marker', async () => {
    const out = await pf(['token-age'], makeDeps({ clock: () => now }));
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('unknown, rerun get-calendar-tokens.mjs and the marker is written');
  });

  it('--mark writes today', async () => {
    const deps = makeDeps({ clock: () => now });
    await pf(['token-age', '--mark'], deps);
    expect(deps.writeFile).toHaveBeenCalledWith('/fake/.pf/calendar-token-date', '2026-12-15\n');
  });

  it('warns near expiry', async () => {
    const ok = await pf(['token-age'], makeDeps({ clock: () => now, readFile: vi.fn(async () => '2026-12-14\n') }));
    expect(ok.code).toBe(0);
    const warn = await pf(['token-age'], makeDeps({ clock: () => now, readFile: vi.fn(async () => '2026-12-09\n') }));
    expect(warn.code).toBe(1);
    expect(warn.stdout).toMatch(/^WARN/);
  });
});
