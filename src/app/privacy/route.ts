// A public, deployment-wide notice. Never infer its owner from a session,
// the request host, or the first workspace in the database.
export const dynamic = 'force-dynamic';

function readNotice(raw?: string) {
  if (!raw) return null;
  try {
    const { company, email, updated, fonts } = JSON.parse(raw);
    const fields = [company, email, updated];
    if (
      !fields.every((s) => typeof s === 'string' && s.trim() && !/[\r\n]/.test(s)) ||
      !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)
    ) return null;
    return { company, email, updated, hasFonts: !!fonts?.regular };
  } catch {
    return null;
  }
}

// Only used for text nodes. The mail link uses the validated address above.
function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function GET() {
  const notice = readNotice(process.env.INBOX_PRIVACY_NOTICE);
  if (!notice) return new Response('Not found', { status: 404 });

  const { email } = notice;
  const company = escapeText(notice.company);
  const updated = escapeText(notice.updated);
  const fonts = notice.hasFonts ? `
    @font-face {
      font-family: Notice; font-weight: 400; font-display: swap;
      src: url("/notice-fonts/regular.woff") format("woff");
    }
    @font-face {
      font-family: Notice; font-weight: 700; font-display: swap;
      src: url("/notice-fonts/bold.woff") format("woff");
    }` : '';
  const contents = `<nav class="links" aria-label="Policy sections">
        <a href="#privacy-policy">Your privacy</a>
        <a href="#usage">How we support your project</a>
        <a href="#collection">What you share with us</a>
        <a href="#assistance">How AI helps you</a>
        <a href="#sharing">Who can see your information</a>
        <a href="#transfers">International transfers</a>
        <a href="#retention">How long we keep your data</a>
        <a href="#data-deletion">Your rights</a>
        <a href="#changes">Changes to this policy</a>
        <a href="#contact">Contact us</a>
      </nav>`;
  const html = `<!doctype html>
<html lang="en-SG">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Privacy Policy | ${company}</title>
  <style>${fonts}
    @font-face {
      font-family: Inter; font-weight: 100 900; font-display: swap;
      src: url("/policy-type/inter-latin-wght-normal.woff2") format("woff2");
    }
    @font-face {
      font-family: "IBM Plex Mono"; font-weight: 400; font-display: swap;
      src: url("/policy-type/ibm-plex-mono-latin-400-normal.woff2") format("woff2");
    }
    * { box-sizing: border-box }
    html {
      --accent: #2c479e;
      --accent-hover: #1c3379;
      --ink: #211f26;
      --body-text: #65636d;
      --rule: #dce1ed;
      scroll-padding-top: 2rem;
    }
    body {
      margin: 0; color: var(--ink); background: #fdfcfd;
      font: 400 1rem/1.65 Inter, "Segoe UI", system-ui, sans-serif;
      overflow-wrap: anywhere;
    }
    a { color: var(--accent); text-underline-offset: .2em }
    a:hover { color: var(--accent-hover) }
    a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px }
    .brand, .masthead, .layout, footer { width: min(70rem, 100% - 3rem); margin-inline: auto }
    .bar, .masthead-wrap { border-bottom: 1px solid var(--rule) }
    .brand {
      display: block; padding-block: 1.15rem; color: var(--accent);
      font: 700 1.45rem/1.15 Notice, Inter, system-ui, sans-serif; letter-spacing: -.04em;
    }
    .masthead { padding-block: 5rem 4rem }
    .summary {
      display: flex; justify-content: space-between; align-items: flex-end;
      gap: 2rem; margin-top: 2rem;
    }
    .layout {
      display: grid; grid-template-columns: minmax(14rem, 1fr) minmax(0, 42.875rem);
      align-items: start; gap: clamp(3rem, 7vw, 8rem); padding-block: 5rem;
    }
    aside { position: sticky; top: 2rem; font-size: .94rem }
    aside strong { display: block; margin-bottom: .6rem }
    .links { border-left: 1px solid var(--rule); font-size: .88rem }
    .links a {
      display: block; color: var(--body-text); text-decoration: none;
      border-left: 2px solid transparent; margin-left: -1px; padding: .45rem .8rem;
    }
    .links a:hover, .links a:focus-visible { color: var(--accent); border-color: currentColor }
    details { display: none }
    footer, article, .intro { color: var(--body-text) }
    article { counter-reset: topic }
    h1, h2, h3, strong { color: var(--ink) }
    h1 { font-size: 3.25rem; font-weight: 600; line-height: 1.08; letter-spacing: -.05em; margin: 1rem 0 0 }
    .intro { max-width: 47.3125rem; font-size: 1.25rem; line-height: 1.75 }
    .category, small, h2::before {
      font: 400 .6875rem/1.5 "IBM Plex Mono", ui-monospace, monospace;
      letter-spacing: .14em; text-transform: uppercase; color: #686571;
    }
    .category { display: flex; align-items: center; gap: .6rem; color: var(--accent); font-size: .65625rem }
    .category::before { content: ""; width: 1.5rem; height: 1px; background: currentColor }
    small { flex: none }
    .scope { color: var(--ink); line-height: 1.5 }
    h2 {
      display: flex; align-items: baseline; gap: .75rem; margin: 3rem 0 1.25rem;
      font-size: 2.125rem; line-height: 1.1; font-weight: 500;
      letter-spacing: -.05em; text-wrap: balance; counter-increment: topic;
    }
    h2::before { content: counter(topic, decimal-leading-zero); flex: none; white-space: nowrap }
    h3 { font-size: 1.25rem; font-weight: 500; line-height: 1.4; letter-spacing: -.05em; margin: 1.5rem 0 .75rem }
    h2:target::before, section:target h2::before { color: var(--accent) }
    p, ol { margin: 0 }
    p + p, ol + p { margin-top: 1rem }
    ol { padding-left: 1.4rem }
    li + li { margin-top: .75rem }
    strong { font-weight: 600 }
    footer {
      display: flex; justify-content: space-between; gap: 1rem; flex-wrap: wrap;
      font-size: .875rem; padding: 2rem 0; border-top: 1px solid var(--rule);
    }
    @media (max-width: 56rem) {
      .summary { flex-direction: column; align-items: start; gap: 1.5rem }
    }
    @media (max-width: 48rem) {
      .brand { font-size: 1.17rem; padding-block: 1rem }
      .masthead { padding-block: 3.5rem 3rem }
      h1 { font-size: 1.75rem }
      .layout { display: block; padding-block: 2rem 3rem }
      aside { display: none }
      details { display: block; margin-bottom: 1.6rem; border-bottom: 1px solid var(--rule); padding-bottom: .85rem }
      summary { cursor: pointer; font-weight: 600; font-size: .92rem; color: var(--accent) }
      .links { margin-top: .5rem }
      .links a { padding-block: .65rem }
      .intro { font-size: 1rem }
      h2 { font-size: 1.375rem }
      h3 { font-size: 1.125rem }
    }
    @media print {
      body, main { font-size: 11pt; background: white }
      .layout { display: block; padding: 0 }
      aside, details, footer { display: none }
      .brand, .masthead, .layout { width: auto }
      .masthead { padding-block: 1.5rem }
      .summary { display: block; margin-top: 1rem }
      small { display: block; margin-top: 1rem }
      h2, h3 { break-after: avoid }
      section { break-inside: avoid }
    }
  </style>
</head>
<body id="top">
<header class="bar">
  <span class="brand">${company}</span>
</header>
<main>
  <header class="masthead-wrap">
    <div class="masthead">
      <p class="category">Legal · Privacy</p>
      <h1 id="privacy-policy">Privacy Policy</h1>
      <div class="summary">
        <p class="intro">When you contact us, we treat your information as confidential.
          This policy explains how we use it, how we protect it and what rights you have.</p>
        <small>Last updated · ${updated}</small>
      </div>
    </div>
  </header>
  <div class="layout">
    <aside>
      <strong>On this page</strong>
      ${contents}
    </aside>
    <article>
      <details>
        <summary>On this page</summary>
        ${contents}
      </details>
      <p class="scope">This policy covers your conversations with ${company} on WhatsApp.<br>Our team manages your messages through our business inbox.</p>

      <h2 id="usage">How we support your project</h2>
      <p>We use your information only to handle your enquiry, deliver and
        support the services you request, and meet our legal obligations.</p>
      <p>A photo of your premises can help us assess an installation. Your
        measurements and artwork help us prepare a quotation that reflects
        your requirements. We use your contact details to clarify anything
        that is missing and keep you informed as the work progresses.</p>
      <p>We keep relevant files, notes and contact details together in your
        project record so our team can follow up without asking you to repeat
        the same details. Sharing artwork for a quotation does not give us
        permission to use it in our marketing.</p>

      <h2 id="collection">What you share with us and what we receive</h2>
      <p>WhatsApp provides your number, profile name and the messages you send,
        including quoted replies, captions, photographs and documents. We
        receive message identifiers, timestamps and delivery updates to help
        us follow the conversation and resolve delivery issues.</p>
      <p>If you start a chat from an ad or post, WhatsApp may also tell us
        which one brought you to us. We may keep that reference with your
        enquiry to understand how you found our services.</p>
      <p>You choose which project details to share, such as a site address,
        budget or preferred completion date. Please leave out unrelated personal
        details and check that you have permission to share information about others.</p>

      <h2 id="assistance">How AI helps you and when our team steps in</h2>
      <p>Our AI assistant uses message text, captions and relevant chat history
        to answer initial questions and prepare a brief for our team.
        Our staff handle the review of artwork and photographs and confirm
        prices and project commitments.</p>
      <p>If the assistant misses a detail, you can correct it in the chat.
        You can also ask to speak with a member of our team at any time.</p>

      <h2 id="sharing">Who can see your information</h2>
      <p>We limit access to your information to authorised staff and service
        providers who need it to handle your request or support the systems
        we use. Staff sign in to our business inbox, and we store project
        attachments in private storage.</p>
      <p>Our messaging provider delivers your messages. Our AI provider
        processes the text our assistant needs to respond to your enquiry
        and prepare a brief. We also rely on providers of hosting, storage,
        customer management and technical support to keep your project records
        available to our team. We may disclose information when required by law.</p>

      <h2 id="transfers">International transfers</h2>
      <p>Some service providers may process your information outside Singapore.
        Singapore’s Personal Data Protection Act requires transferred personal
        data to receive protection comparable to that in Singapore, subject to
        applicable exceptions.</p>

      <h2 id="retention">How long we keep your data</h2>
      <p>We keep your information for as long as we need it to handle your
        enquiry, complete the work, provide follow-up support or meet related
        business and legal record-keeping obligations. Once those needs end,
        we delete or anonymise the information. Backup copies may remain until
        the backups expire.</p>

      <section id="data-deletion" tabindex="-1">
        <h2>Your rights</h2>
        <p>You can ask to see the personal information we hold about you,
          correct a mistake or request deletion. You can also withdraw your
          consent to our use of your information. If that affects our ability
          to complete your project, we will explain how.</p>
        <h3>How to request deletion of your data</h3>
        <ol>
          <li>Email <a href="mailto:${email}?subject=WhatsApp%20data%20deletion">${email}</a>
            with the subject <strong>WhatsApp data deletion</strong>.</li>
          <li>Tell us which WhatsApp number you used, including the country code,
            and which messages, files or records you would like us to delete.
            An approximate date helps us find the right conversation.</li>
          <li>To protect your privacy, we may ask you to confirm that the number
            belongs to you. Please keep passwords, verification codes and
            identity documents out of your email.</li>
        </ol>
        <p>We will review your request and explain what we have deleted, what
          we need to keep and why. This covers our inbox and related customer
          records. Messages on your device and records WhatsApp holds independently
          remain outside our control.</p>
      </section>

      <h2 id="changes">Changes to this policy</h2>
      <p>We may update this policy as our services or the way we handle your
        information change. We will publish the latest version on this page
        and update the date at the top. For significant changes to how we
        use or share your information, we will include a summary of what
        changed and how it affects you.</p>

      <h2 id="contact">Contact us</h2>
      <p>If you have a privacy question, want to exercise your rights or
        would like to raise a concern, email our team at
        <a href="mailto:${email}">${email}</a>. Please include only the
        details we need to understand your request.</p>
    </article>
  </div>
</main>
<footer>
  <span>${company} &middot; Singapore</span>
  <a href="#top">Back to top ↑</a>
</footer>
</body>
</html>`;

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
