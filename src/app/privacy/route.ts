// A public, deployment-wide notice. Never infer its owner from a session,
// the request host, or the first workspace in the database.
export const dynamic = 'force-dynamic';

function readNotice(raw?: string) {
  if (!raw) return null;
  try {
    const { company, app, number, email, updated } = JSON.parse(raw);
    const fields = [company, app, number, email, updated];
    if (
      !fields.every((s) => typeof s === 'string' && s.trim() && !/[\r\n]/.test(s)) ||
      !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email) ||
      !/^\+?[0-9][0-9 ()-]{5,20}$/.test(number)
    ) return null;
    return { company, app, number, email, updated };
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
  const html = `<!doctype html>
<html lang="en-SG">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>WhatsApp privacy policy | ${company}</title>
  <style>
    * { box-sizing: border-box }
    body { margin: 0; background: #f8faf9; color: #203331; font: 1.06rem/1.65 system-ui, sans-serif }
    main { max-width: 48rem; margin: auto; padding: clamp(1.2rem, 5vw, 3.5rem) 1.3rem 4rem; overflow-wrap: anywhere }
    header { border-top: .3rem solid #087262; padding-top: 1.2rem }
    header, footer { color: #496360; font-size: .94rem }
    strong, h1, h2 { color: #103934 }
    h1, h2 { letter-spacing: -.035em; line-height: 1.16; text-wrap: balance }
    h1 { font-size: clamp(2.1rem, 6.5vw, 3.25rem); margin: 1.25rem 0 .5rem }
    h2 { margin: 2.1rem 0 .65rem; font-size: 1.42rem }
    p, ol { margin: .65rem 0 }
    ol { padding-left: 1.3rem }
    li + li { margin-top: .55rem }
    a { color: #006455; text-underline-offset: .18em }
    a:focus-visible { outline: 2px solid currentColor; outline-offset: 3px }
    nav { margin-top: 1.35rem; font-weight: 600 }
    section { background: #e7f3ef; margin: 2rem 0; padding: 1.35rem; border-radius: .55rem; scroll-margin: 1rem }
    section h2 { margin-top: 0 }
    footer { margin-top: 2rem; padding-top: 1rem; border-top: 1px solid #bed1cd }
    @media print {
      body { font-size: 11pt; background: white }
      main { padding: 0 }
      nav { display: none }
      h2 { break-after: avoid }
      section { break-inside: avoid }
    }
  </style>
</head>
<body>
<main>
  <header>
    <strong>${company}</strong>
    <h1>WhatsApp privacy policy</h1>
    Last updated ${updated}
  </header>
  <p>This policy explains how ${company} handles your personal data when you
    contact us on WhatsApp at <strong>${number}</strong>. We use the Meta app
    <strong>${app}</strong> to manage enquiries through our business inbox.</p>
  <nav><a href="#data-deletion">How to request deletion of your data</a></nav>

  <h2>What we collect</h2>
  <p>We receive your WhatsApp number, profile name, messages, quoted replies,
    captions and files you send, including photos, artwork and documents.
    We also receive message identifiers, timestamps and delivery information.</p>
  <p>We may record contact details, project locations, measurements, deadlines,
    budgets and other information you share. Please send only what we need for
    your enquiry and check that you can share any details about other people.</p>

  <h2>How we use your information</h2>
  <p>We use this information to answer questions, prepare quotations, arrange
    follow-up, manage projects and resolve service issues. We may save the
    conversation summary, contact details and relevant files in our customer
    records so our team can work on your request.</p>
  <p>Our AI assistant may use message text, captions and conversation history to
    ask questions, reply and summarise your requirements. Our team can review
    your messages and attachments. If a summary is wrong or you would like a
    person to help, tell us in the chat or email us.</p>

  <h2>Who may receive your data</h2>
  <p>Our authorised staff and service providers may process data to handle your
    enquiry and operate the service. These include Meta for WhatsApp messaging,
    OpenAI for AI processing, and providers of hosting, storage, customer
    management and technical support. We may also disclose information when
    required by law.</p>
  <p>Providers may process data outside Singapore. Singapore’s Personal Data
    Protection Act requires comparable protection for personal data transferred
    overseas, subject to applicable exceptions.</p>

  <h2>How long we keep records</h2>
  <p>We keep personal data for as long as needed for your enquiry, project,
    follow-up or legal and business record-keeping. When these purposes no
    longer apply, we delete or anonymise the data. Copies in backups may
    remain until those backups expire.</p>

  <section id="data-deletion" tabindex="-1">
    <h2>How to request data deletion</h2>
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

  <h2>Access, corrections and privacy questions</h2>
  <p>Email <a href="mailto:${email}">${email}</a> for our data protection
    contact, to ask about our use of your information, request access or a
    correction, withdraw consent or raise a concern. Withdrawing consent may
    limit our ability to complete your enquiry. We will explain how it affects
    your request.</p>
  <footer>${company} &middot; Singapore</footer>
</main>
</body>
</html>`;

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
