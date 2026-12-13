import { describe, expect, it } from 'vitest';
import { getOwnerNotifier } from '@/lib/agent/notify';
import { SmtpNotifier, createSmtpNotifier } from '@/lib/agent/notify/smtp';
import { OWNER, env, mail } from './helpers';

describe('SmtpNotifier', () => {
  it('sends only to the owner, with no cc, bcc or reply-to', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const n = new SmtpNotifier({ sendMail: async (o) => void sent.push(o) }, OWNER, mail('sender'));
    await n.notifyOwner({ subject: 'S', text: `to: ${mail('victim')}`, html: '<p>x</p>' });
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]).sort()).toEqual(['from', 'html', 'subject', 'text', 'to']);
    expect(sent[0].to).toBe(OWNER);
  });

  it('needs an owner address and credentials', () => {
    expect(() => createSmtpNotifier(env({}))).toThrow(/AGENT_OWNER_EMAIL/);
    expect(() => createSmtpNotifier(env({ AGENT_OWNER_EMAIL: OWNER }))).toThrow(/credentials/);
  });
});

describe('getOwnerNotifier', () => {
  it('defaults to console outside production and refuses it in production', () => {
    expect(getOwnerNotifier(env({ NODE_ENV: 'development' })).kind).toBe('console');
    expect(() => getOwnerNotifier(env({ NODE_ENV: 'production', AGENT_NOTIFY_ADAPTER: 'console' }))).toThrow();
    expect(() => getOwnerNotifier(env({ AGENT_NOTIFY_ADAPTER: 'bogus' }))).toThrow();
  });
});
