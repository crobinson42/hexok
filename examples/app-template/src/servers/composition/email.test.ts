import { NoopLogger } from '@hexok/logger';
import { MemoryQuarantine } from '@hexok/quarantine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmailService } from './email.js';

const deps = {
  logger: new NoopLogger(),
  quarantine: new MemoryQuarantine(),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createEmailService', () => {
  it('builds Resend from config, including the sandbox flag', async () => {
    vi.stubEnv('RESEND_API_KEY', 'rk_from_env');
    vi.stubEnv('FROM_EMAIL', 'env@example.com');
    const constructed: string[] = [];
    const sent: string[][] = [];
    const { email, from } = await createEmailService(
      {
        provider: 'resend',
        apiKey: 'rk_config',
        fromEmail: 'ada@example.com',
        sandbox: true,
      },
      {
        ...deps,
        load: async (name) => {
          expect(name).toBe('resend');
          return {
            Resend: class {
              constructor(key: string) {
                constructed.push(key);
              }

              emails = {
                send: async (payload: { to: string[] }) => {
                  sent.push(payload.to);
                  return { data: { id: 'email_1' }, error: null };
                },
              };
            },
          };
        },
      },
    );
    await email.send({
      from,
      to: ['reader@example.com'],
      subject: 'Hello',
      text: 'Hi',
    });
    expect(from).toEqual({ email: 'ada@example.com', name: 'Blog' });
    expect(constructed).toEqual(['rk_config']);
    expect(sent).toEqual([['delivered@resend.dev']]);
  });

  it('builds Mailgun from config', async () => {
    vi.stubEnv('MAILGUN_API_KEY', 'key_from_env');
    const names: string[] = [];
    const keys: string[] = [];
    const domains: string[] = [];
    const { email, from } = await createEmailService(
      {
        provider: 'mailgun',
        apiKey: 'key_config',
        domain: 'mg.example.com',
        fromEmail: 'ada@example.com',
      },
      {
        ...deps,
        load: async (name) => {
          names.push(name);
          if (name === 'form-data') return { default: class Form {} };
          return {
            default: class Mailgun {
              client(options: { username: string; key: string }) {
                keys.push(options.key);
                return {
                  messages: {
                    create: async (domain: string) => {
                      domains.push(domain);
                      return { id: '<msg>' };
                    },
                  },
                };
              }
            },
          };
        },
      },
    );
    await email.send({
      from,
      to: ['reader@example.com'],
      subject: 'Hello',
      text: 'Hi',
    });
    expect(names).toEqual(['mailgun.js', 'form-data']);
    expect(keys).toEqual(['key_config']);
    expect(domains).toEqual(['mg.example.com']);
  });
});
