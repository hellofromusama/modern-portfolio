import nodemailer from 'nodemailer';
import type { OwnerMessage, OwnerNotifier } from './types';

export interface MailTransport {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<unknown>;
}

/**
 * Sends one message to the owner through the repo's nodemailer.
 * Recipient comes only from AGENT_OWNER_EMAIL. There is no cc, bcc or
 * reply-to, and no visitor-controlled value reaches a header.
 */
export class SmtpNotifier implements OwnerNotifier {
  readonly kind = 'smtp' as const;

  constructor(
    private readonly transport: MailTransport,
    private readonly owner: string,
    private readonly from: string,
  ) {}

  async notifyOwner(message: OwnerMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.from,
      to: this.owner,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

export function createSmtpNotifier(env: NodeJS.ProcessEnv = process.env): SmtpNotifier {
  const owner = env.AGENT_OWNER_EMAIL;
  if (!owner) throw new Error('AGENT_OWNER_EMAIL is not set');
  const host = env.AGENT_SMTP_HOST;
  const user = env.AGENT_SMTP_USER || env.EMAIL_USER;
  const pass = env.AGENT_SMTP_PASS || env.EMAIL_PASS;
  if (!user || !pass) throw new Error('SMTP credentials are not set');

  // Same transport style as /api/send-email (Gmail service) unless a host is given.
  const transport = host
    ? nodemailer.createTransport({
        host,
        port: Number(env.AGENT_SMTP_PORT) || 587,
        secure: env.AGENT_SMTP_SECURE === 'true',
        auth: { user, pass },
      })
    : nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  return new SmtpNotifier(transport, owner, env.AGENT_MAIL_FROM || user);
}
