import { afterEach, expect, it, vi } from 'vitest';
import { GET } from './route';

const notice = {
  company: 'Example & Co',
  app: 'Example Enquiries',
  number: '+65 6000 0000',
  email: 'privacy@example.com',
  updated: '1 January 2026',
};

afterEach(() => vi.unstubAllEnvs());

it.each([
  undefined,
  'invalid JSON',
  'null',
  '{}',
  JSON.stringify({ ...notice, app: '  ' }),
  JSON.stringify({ ...notice, email: 'missing-address' }),
  JSON.stringify({ ...notice, number: 'missing-number' }),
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
  expect(html).toContain(notice.app);
  expect(html).toContain(notice.number);
  expect(html).toContain(notice.updated);
  expect(html).toContain('href="#data-deletion"');
  expect(html).toContain('id="data-deletion"');
  expect(html).toContain('href="mailto:privacy@example.com?subject=WhatsApp%20data%20deletion"');
});
