// Optional, operator-supplied public WOFF assets. Keep visitor requests on
// the same origin and keep licensed font binaries out of source control.
import { mkdir, writeFile } from 'node:fs/promises';

async function prepareFonts() {
  const raw = process.env.INBOX_PRIVACY_NOTICE;
  if (!raw) return;
  const { fonts } = JSON.parse(raw);
  if (!fonts?.regular || !fonts.bold) return;

  const files = await Promise.all(['regular', 'bold'].map(async (weight) => {
    const url = new URL(fonts[weight]);
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.search || url.hash || !url.pathname.endsWith('.woff')) {
      throw new Error('Expected a public HTTPS WOFF asset');
    }
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok || Number(response.headers.get('content-length')) > 2_000_000) {
      throw new Error('Unavailable font');
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > 2_000_000 || data.toString('ascii', 0, 4) !== 'wOFF') {
      throw new Error('Invalid font');
    }
    return { weight, data };
  }));

  await mkdir('public/notice-fonts', { recursive: true });
  for (const { weight, data } of files) {
    await writeFile(`public/notice-fonts/${weight}.woff`, data);
  }
}

prepareFonts().catch(() => {
  console.warn('Optional notice fonts unavailable. Check INBOX_PRIVACY_NOTICE or use system fonts.');
});
