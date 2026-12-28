// A public, deployment-wide notice. Never infer its owner from a session,
// the request host, or the first workspace in the database.
export const dynamic = 'force-dynamic';

function readNotice(raw?: string) {
  if (!raw) return null;
  try {
    const { company, app, number, email, updated, fonts } = JSON.parse(raw);
    const fields = [company, app, number, email, updated];
    if (
      !fields.every((s) => typeof s === 'string' && s.trim() && !/[\r\n]/.test(s)) ||
      !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email) ||
      !/^\+?[0-9][0-9 ()-]{5,20}$/.test(number)
    ) return null;
    return { company, app, number, email, updated, hasFonts: !!fonts?.regular };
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

  const { email, number } = notice;
  const company = escapeText(notice.company);
  const app = escapeText(notice.app);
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
  <title>WhatsApp privacy policy | ${company}</title>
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
      margin: 0; color: var(--ink); background: #f3f6fc;
      font: 400 1rem/1.65 Inter, "Segoe UI", system-ui, sans-serif;
      overflow-wrap: anywhere;
    }
    a { color: var(--accent); text-underline-offset: .2em }
    a:hover { color: var(--accent-hover) }
    a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px }
    .bar, footer {
      display: flex; align-items: center; justify-content: space-between;
      gap: 1.25rem; padding: 1.15rem 0; width: 89%; max-width: 84rem; margin: auto;
    }
    .brand, .banner, h1 { font-family: Notice, Inter, system-ui, sans-serif; text-wrap: balance }
    .brand { font-size: 1.45rem; line-height: 1.15; font-weight: 700; letter-spacing: -.04em }
    .contact {
      background: var(--accent); color: white;
      font-weight: 600; font-size: .92rem; white-space: nowrap;
      text-decoration: none; padding: .66rem 1.2rem; border-radius: .5rem;
    }
    .contact:hover { background: var(--accent-hover); color: white }
    main { max-width: 94rem; margin: auto; background: #fdfcfd }
    .banner, h1 { font-weight: 700; letter-spacing: -.035em; line-height: 1.2 }
    .banner { background: #f8faff; font-size: clamp(2rem, 4vw, 3.125rem); padding: 2.6rem 5.5% }
    .layout {
      display: grid; grid-template-columns: minmax(13rem, 22%) minmax(0, 42.875rem);
      align-items: start; gap: 5%; padding: 3rem 5.5% 5rem;
    }
    aside { position: sticky; top: 2rem; font-size: .94rem; padding-left: .8rem }
    aside strong { display: block; margin: 1.1rem 0 .45rem }
    .links { border-left: 1px solid var(--rule); font-size: .88rem }
    .links a {
      display: block; color: var(--body-text); text-decoration: none;
      border-left: 2px solid transparent; margin-left: -1px; padding: .45rem .8rem;
    }
    .links a:hover, .links a:focus-visible { color: var(--accent); border-color: currentColor }
    details { display: none }
    aside span, footer, article { color: var(--body-text) }
    article { counter-reset: topic }
    h1, h2, h3, strong { color: var(--ink) }
    h1 { font-size: clamp(2rem, 3.4vw, 2.4rem); margin: 0 0 1rem }
    .intro { font-size: 1.25rem; line-height: 1.75 }
    small, h2::before {
      font: 400 .6875rem/1.5 "IBM Plex Mono", ui-monospace, monospace;
      letter-spacing: .14em; text-transform: uppercase; color: #686571;
    }
    small { display: block; margin: 1.5rem 0; padding-bottom: 2rem; border-bottom: 1px solid var(--rule) }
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
    footer { font-size: .875rem; flex-wrap: wrap; padding: 2rem 0 }
    @media (max-width: 48rem) {
      .brand { font-size: 1.17rem }
      .contact { padding: .6rem .9rem; font-size: .85rem }
      .banner { padding-block: 1.5rem }
      .layout { display: block; padding-block: 1.5rem 3rem }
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
      .banner, .contact, aside, details, footer { display: none }
      .bar { width: auto }
      h2, h3 { break-after: avoid }
      section { break-inside: avoid }
    }
  </style>
</head>
<body id="top">
<header class="bar">
  <span class="brand">${company}</span>
  <a class="contact" href="mailto:${email}">Contact us</a>
</header>
<main>
  <div class="banner">Legal Centre</div>
  <div class="layout">
    <aside>
      <span>Legal</span>
      <strong>WhatsApp privacy policy</strong>
      ${contents}
    </aside>
    <article>
      <details>
        <summary>On this page</summary>
        ${contents}
      </details>
      <h1 id="privacy-policy">WhatsApp Privacy Policy</h1>
      <p class="intro">When you share a project brief, a photograph or an early design
        with ${company}, we treat it as confidential. We use your information only
        to handle your enquiry, deliver and support the services you request,
        and meet our legal obligations.</p>
      <small>Last updated · ${updated}</small>
      <p class="scope">This policy applies when you contact us on WhatsApp at
        <strong>${number}</strong>. Our team manages your messages through
        our business inbox using <strong>${app}</strong>.</p>

      <h2 id="usage">How we support your project</h2>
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
