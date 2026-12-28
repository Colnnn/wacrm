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
        <a href="#privacy-policy">Overview</a>
        <a href="#collection">What we collect</a>
        <a href="#usage">How we use your information</a>
        <a href="#sharing">Who receives your data</a>
        <a href="#transfers">International transfers</a>
        <a href="#retention">How long we keep records</a>
        <a href="#data-deletion">Request data deletion</a>
        <a href="#contact">Privacy questions</a>
      </nav>`;
  const html = `<!doctype html>
<html lang="en-SG">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>WhatsApp privacy policy | ${company}</title>
  <style>${fonts}
    * { box-sizing: border-box }
    html { scroll-padding-top: 2rem }
    body {
      margin: 0; color: #23201e; background: #fff7f4;
      font: 400 1.25rem/1.5 Notice, "Segoe UI", system-ui, sans-serif;
      overflow-wrap: anywhere;
    }
    a { color: #963420; text-underline-offset: .2em }
    a:hover { color: #671d10 }
    a:focus-visible, summary:focus-visible { outline: 2px solid #983925; outline-offset: 4px }
    .bar, footer {
      display: flex; align-items: center; justify-content: space-between;
      gap: 1.25rem; padding: 1.15rem 0; width: 89%; max-width: 84rem; margin: auto;
    }
    .brand { font-size: 1.45rem; line-height: 1.15; font-weight: 700; letter-spacing: -.04em }
    .contact {
      background: linear-gradient(#c04730, #b83d27); color: white;
      font-weight: 600; font-size: .92rem; white-space: nowrap;
      text-decoration: none; padding: .66rem 1.2rem; border-radius: .5rem;
    }
    .contact:hover { background: #9e3321; color: white }
    main { max-width: 94rem; margin: auto; background: #faf8f5 }
    .banner, h1, h2 { font-weight: 700; letter-spacing: -.035em; line-height: 1.2 }
    .banner { background: #fcfbf8; font-size: clamp(2rem, 4vw, 3.125rem); padding: 2.6rem 5.5% }
    .layout {
      display: grid; grid-template-columns: minmax(13rem, 22%) minmax(0, 50rem);
      align-items: start; gap: 5%; padding: 3rem 5.5% 5rem;
    }
    aside { position: sticky; top: 2rem; font-size: .94rem; padding-left: .8rem }
    aside strong { display: block; margin: 1.1rem 0 .45rem }
    .links { border-left: 1px solid #dfdcd7; font-size: .88rem }
    .links a {
      display: block; color: #67615b; text-decoration: none;
      border-left: 2px solid transparent; margin-left: -1px; padding: .45rem .8rem;
    }
    .links a:hover, .links a:focus-visible { color: #241f1b; border-color: #c94930 }
    details { display: none }
    small, aside span, footer { color: #6a635d }
    h1 { font-size: clamp(2rem, 3.4vw, 2.4rem); margin: 0 0 .8rem }
    small { display: block; font-size: .875rem; margin-bottom: 1.1rem }
    h2 { font-size: 1.875rem; margin: 2.1rem 0 1rem; text-wrap: balance }
    h2:target, section:target h2 { color: #963420 }
    p, ol { margin: .75rem 0 }
    ol { padding-left: 1.4rem }
    li + li { margin-top: .55rem }
    footer { font-size: .875rem; flex-wrap: wrap; padding: 2rem 0 }
    @media (max-width: 48rem) {
      .brand { font-size: 1.17rem }
      .contact { padding: .6rem .9rem; font-size: .85rem }
      .banner { padding-block: 1.5rem }
      .layout { display: block; padding-block: 1.5rem 3rem }
      aside { display: none }
      details { display: block; margin-bottom: 1.6rem; border-bottom: 1px solid #dfdcd7; padding-bottom: .85rem }
      summary { cursor: pointer; font-weight: 600; font-size: .92rem }
      .links { margin-top: .5rem }
      .links a { padding-block: .65rem }
      h2 { font-size: 1.6875rem }
    }
    @media print {
      body, main { font-size: 11pt; background: white }
      .layout { display: block; padding: 0 }
      .banner, .contact, aside, details, footer { display: none }
      .bar { width: auto }
      h2 { break-after: avoid }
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
      <small>Last updated ${updated}</small>
      <p>This policy explains how ${company} handles your personal data when you
        contact us on WhatsApp at <strong>${number}</strong>. We use the Meta app
        <strong>${app}</strong> to manage enquiries through our business inbox.</p>

      <h2 id="collection">1. What we collect</h2>
      <p>We receive your WhatsApp number, profile name, messages, quoted replies,
        captions and files you send, including photos, artwork and documents.
        We also receive message identifiers, timestamps and delivery information.</p>
      <p>We may record contact details, project locations, measurements, deadlines,
        budgets and other information you share. Please send only what we need for
        your enquiry and check that you can share any details about other people.</p>

      <h2 id="usage">2. How we use your information</h2>
      <p>We use this information to answer questions, prepare quotations, arrange
        follow-up, manage projects and resolve service issues. We may save the
        conversation summary, contact details and relevant files in our customer
        records so our team can work on your request.</p>
      <p>Our AI assistant may use message text, captions and conversation history to
        ask questions, reply and summarise your requirements. Our team can review
        your messages and attachments. If a summary is wrong or you would like a
        person to help, tell us in the chat or email us.</p>

      <h2 id="sharing">3. Who may receive your data</h2>
      <p>Our authorised staff and service providers may process data to handle your
        enquiry and operate the service. These include Meta for WhatsApp messaging,
        OpenAI for AI processing, and providers of hosting, storage, customer
        management and technical support. We may also disclose information when
        required by law.</p>

      <h2 id="transfers">4. International transfers</h2>
      <p>Providers may process data outside Singapore. Singapore’s Personal Data
        Protection Act requires comparable protection for personal data transferred
        overseas, subject to applicable exceptions.</p>

      <h2 id="retention">5. How long we keep records</h2>
      <p>We keep personal data for as long as needed for your enquiry, project,
        follow-up or legal and business record-keeping. When these purposes no
        longer apply, we delete or anonymise the data. Copies in backups may
        remain until those backups expire.</p>

      <section id="data-deletion" tabindex="-1">
        <h2>6. How to request data deletion</h2>
        <ol>
          <li>Email <a href="mailto:${email}?subject=WhatsApp%20data%20deletion">${email}</a>
            with the subject <strong>WhatsApp data deletion</strong>.</li>
          <li>Include the WhatsApp number you used, with country code, and describe
            what you want deleted. An approximate enquiry date helps us locate it.
            Please leave out passwords, verification codes and identity documents.</li>
          <li>We may ask you to verify that you control the number. We will review
            the request, tell you what we deleted and explain any records we need
            to keep and why.</li>
        </ol>
        <p>This covers our inbox and related customer records. It does not remove
          messages from your device or data held independently by WhatsApp.</p>
      </section>

      <h2 id="contact">7. Access, corrections and privacy questions</h2>
      <p>Email <a href="mailto:${email}">${email}</a> for our data protection
        contact, to ask about our use of your information, request access or a
        correction, withdraw consent or raise a concern. Withdrawing consent may
        limit our ability to complete your enquiry. We will explain how it affects
        your request.</p>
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
