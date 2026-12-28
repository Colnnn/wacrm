# Optional WhatsApp privacy policy

The public route `/privacy` serves one English notice for the entire deployment.
It returns 404 by default. It does not read the signed-in user, workspace or
customer data. The link `/privacy#data-deletion` opens the deletion instructions.

Review the full text in [the route](../src/app/privacy/route.ts) with the
organisation responsible for the data. The template assumes a single Singapore
business and number, OpenAI text processing, staff follow-up, customer records,
overseas processing and email handling of privacy requests. Check the actual
providers, retention and deletion practices before enabling. For deployments
with different practices, adapt the wording first or provide a separate policy.

Set the server environment variable `INBOX_PRIVACY_NOTICE` to a single JSON
object containing only public information. In a hosting dashboard paste the
raw JSON without wrapping quotes.

```json
{"company":"Example Co","app":"Example Enquiries","number":"+65 6000 0000","email":"privacy@example.com","updated":"1 January 2026"}
```

Use the legal company name, Meta app display name, public business number,
monitored privacy email and notice revision date. Redeploy or restart with
the new setting. Check both URLs in a signed-out window and verify the email
link before submitting them in Meta. Removing the variable disables the page
after restart. Keep the policy publicly available while the app uses it.

### Optional typography

To use your own web fonts, add a `fonts` property to the same JSON object,
for example `"fonts":{"regular":"https://assets.example.com/book.woff","bold":"https://assets.example.com/bold.woff"}`.
Only use public HTTPS WOFF files you are licensed to serve on this domain.
Supply the setting at build time and runtime. The `npm run build` prebuild
step copies both files into the ignored `public/notice-fonts/` directory.
With no fonts configured the page uses system fonts. Use a clean build when
changing or removing the fonts so previous files are no longer served.
