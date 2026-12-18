import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'next-intl';
import { inboxBrand } from '@/lib/inbox-brand';
import { InboxBrandProvider, InboxIdentity } from './inbox-brand';
import en from '../../messages/en.json';
import es from '../../messages/es.json';
import pt from '../../messages/pt.json';
import ko from '../../messages/ko.json';

const logo = 'https://assets.example.com/mark.png';
const name = 'Example & Co';
function render(brand: ReturnType<typeof inboxBrand>, sidebarTitle?: string) {
  return renderToStaticMarkup(
    <InboxBrandProvider brand={brand}>
      <InboxIdentity sidebarTitle={sidebarTitle}>
        <span>default icon</span>
      </InboxIdentity>
    </InboxBrandProvider>
  );
}

describe('deployment branding', () => {
  it('keeps the localized sidebar and original auth icon when unconfigured', () => {
    expect(inboxBrand('  ', '')).toBeNull();
    expect(render(null, es.Sidebar.title)).toContain(es.Sidebar.title);
    expect(render(null)).toBe('<span>default icon</span>');
  });

  it('uses the deployment label even without a logo', () => {
    const html = render(inboxBrand('  Example Inbox  '), 'Original');
    expect(html).toContain('Example Inbox');
    expect(html).toContain('default icon');
    expect(html).not.toContain('Original');
  });

  it.each(['Original', undefined])(
    'renders a display-only identity with fallback title %s',
    (title) => {
      const html = render(inboxBrand(name, logo), title);
      expect(html).toContain('Example &amp; Co');
      expect(html).toContain('src="' + logo + '"');
      expect(html).toContain('no-referrer');
      expect(html).not.toMatch(/default icon|Original|<input|<button|INBOX_/);
    }
  );

  it.each([
    'http://foo.test/x',
    'https://user:pass@foo.test/x',
    'https://foo.test/x?q=secret',
    'https://foo.test/#token',
    'data:image/png;base64,AAA',
    '/bad',
  ])('rejects private or invalid URLs without echoing them', (input) => {
    expect(() => inboxBrand(name, input)).toThrow(/HTTPS/);
    expect(() => inboxBrand(name, input)).not.toThrow(/secret|token|pass@/);
  });

  it.each(['', 'x'.repeat(49), 'Line\nbreak', '%s'])(
    'requires a valid display name for a logo',
    (title) => {
      expect(() => inboxBrand(title, logo)).toThrow(/INBOX_NAME/);
    }
  );

  for (const [locale, messages] of Object.entries({ en, es, pt, ko })) {
    it('formats invitations in ' + locale, () => {
      const t = createTranslator({
        locale,
        messages,
        namespace: 'Settings.invite',
      });
      const accountName = t('fallbackAccountName', { appName: name });
      const text = t('whatsappMessage', {
        appName: name,
        accountName,
        expiresInDays: 7,
        url: 'https://example.com/join',
      });
      expect(text).toContain(name);
      expect(text).toContain('https://example.com/join');
      expect(text).not.toContain('wacrm');
    });
  }
});
