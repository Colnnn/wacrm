import { afterEach, expect, it, vi } from 'vitest';
import { GET } from './route';

const notice = {
  company: 'Example & Co',
  email: 'privacy@example.com',
  updated: '1 January 2026',
};

afterEach(() => vi.unstubAllEnvs());

it.each([
  undefined,
  'invalid JSON',
  'null',
  '{}',
  JSON.stringify({ ...notice, company: '  ' }),
  JSON.stringify({ ...notice, email: 'missing-address' }),
  JSON.stringify({ ...notice, updated: '' }),
])('does not serve an incomplete notice (%s)', (raw) => {
  vi.stubEnv('INBOX_PRIVACY_NOTICE', raw);
  expect(GET().status).toBe(404);
});

it('serves the policy, deletion target and email link in one public document', async () => {
  vi.stubEnv('INBOX_PRIVACY_NOTICE', JSON.stringify(notice));
  const response = GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/html');
  const html = await response.text();
  expect(html).toContain('Example &amp; Co');
  expect(html).toContain(
    'This policy covers your conversations with Example &amp; Co on WhatsApp.<br>Our team manages your messages through our business inbox.'
  );
  expect(html).toContain(notice.updated);
  expect(html).toContain('href="#data-deletion"');
  expect(html).toContain('id="data-deletion"');
  expect(html).toContain('href="mailto:privacy@example.com?subject=WhatsApp%20data%20deletion"');
  expect(html).not.toContain('/notice-fonts/');
  expect(html).toContain('/policy-type/inter-latin-wght-normal.woff2');
  expect(html).toContain('/policy-type/ibm-plex-mono-latin-400-normal.woff2');
});

it('ignores the internal app name and business number from older settings', async () => {
  const app = 'Internal Example Pilot';
  const number = '+65 6000 0000';
  vi.stubEnv('INBOX_PRIVACY_NOTICE', JSON.stringify({ ...notice, app, number }));
  const response = GET();
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).not.toContain(app);
  expect(html).not.toContain(number);
});

it('shows one policy title above the sidebar and keeps contact links out of the header', async () => {
  vi.stubEnv('INBOX_PRIVACY_NOTICE', JSON.stringify(notice));
  const html = await GET().text();
  const header = html.split('<aside>')[0];
  expect(html.match(/<h1\b/g)).toHaveLength(1);
  expect(header).toContain('<h1 id="privacy-policy">Privacy Policy</h1>');
  expect(header).toContain('Legal · Privacy');
  expect(header).not.toContain('WhatsApp');
  expect(header).toContain('treat your information as confidential');
  expect(header).toContain(`Last updated · ${notice.updated}`);
  expect(header).not.toContain('mailto:');
  expect(html).not.toContain('Legal Centre');
  expect(html).toContain('href="#contact">Contact us</a>');
  expect(html).toContain(`href="mailto:${notice.email}"`);
});

it('describes provider roles and keeps the deletion instructions under Your rights', async () => {
  vi.stubEnv('INBOX_PRIVACY_NOTICE', JSON.stringify(notice));
  const html = await GET().text();
  expect(html).toContain('Our AI provider');
  expect(html).not.toMatch(/\b(?:OpenAI|Meta)\b/);
  expect(html).toContain('href="#transfers">International transfers</a>');
  expect(html).toContain('href="#changes">Changes to this policy</a>');
  expect(html).toContain('href="#data-deletion">Your rights</a>');
  const rights = html.match(/<section id="data-deletion"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  expect(rights).toContain('<h2>Your rights</h2>');
  expect(rights).toContain('How to request deletion of your data');
  expect(rights).toContain('mailto:privacy@example.com?subject=WhatsApp%20data%20deletion');
});

it('uses only same-origin font paths in the public document', async () => {
  const fonts = {
    regular: 'https://assets.example.com/book.woff',
    bold: 'https://assets.example.com/bold.woff',
  };
  vi.stubEnv('INBOX_PRIVACY_NOTICE', JSON.stringify({ ...notice, fonts }));
  const response = GET();
  const html = await response.text();
  expect(response.headers.get('content-security-policy')).toContain("font-src 'self'");
  expect(html).toContain('/notice-fonts/regular.woff');
  expect(html).toContain('/notice-fonts/bold.woff');
  expect(html).not.toContain('assets.example.com');
});

it('links each desktop and mobile contents entry to a unique section', async () => {
  vi.stubEnv('INBOX_PRIVACY_NOTICE', JSON.stringify(notice));
  const html = await GET().text();
  const menus = [...html.matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav>/g)];
  expect(menus).toHaveLength(2);
  expect(menus[0][1]).toEqual(menus[1][1]);
  const targets = [...menus[0][1].matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  expect(targets).toContain('data-deletion');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  expect(new Set(ids).size).toBe(ids.length);
  expect(targets).toEqual(ids.filter((id) => id !== 'top'));
});
