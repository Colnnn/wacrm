export type InboxBrand = Readonly<{ name: string; logoUrl: string | null }>;

// The layout passes only these two public display values to React. Never pass
// environment variables, account settings or authenticated asset URLs through.
export function inboxBrand(name?: string, logoUrl?: string): InboxBrand | null {
  const label = name?.trim();
  const logo = logoUrl?.trim();
  if (!label && !logo) return null;
  if (
    !label ||
    label.length > 48 ||
    label.includes('%s') ||
    /[\r\n]/.test(label)
  ) {
    throw new Error(
      'Set INBOX_NAME to a single line of 1–48 characters without %s.'
    );
  }
  if (!logo) return { name: label, logoUrl: null };

  let url: URL;
  try {
    url = new URL(logo);
  } catch {
    throw new Error('INBOX_LOGO_URL must be a public HTTPS image URL.');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Use a public HTTPS logo without credentials, query or fragment.'
    );
  }
  return { name: label, logoUrl: url.href };
}
