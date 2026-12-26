# Managed AI handoff

Managed handoff is disabled by default.

## Scope and configuration

The account system prompt and knowledge documents describe the business policy. The shared prompt includes the structured sales instructions only for the managed OpenAI path described below. Configure the existing AI handoff target as the duty manager. The target must be a current responding member of the same workspace. Roles eligible to reply are owner, admin and agent. A viewer cannot receive this handoff. The business designates the manager. Role eligibility alone does not confer that duty.

Only an exact match of the server-side `AI_MANAGED_INTAKE_ACCOUNT_ID` to the workspace ID opts in. A blank value preserves normal behaviour. Use the workspace ID, never a contact, profile, phone number or auth user ID. There is one duty manager per configured workspace. This change does not introduce rosters, round robin, CRM owner changes or outbound messages to staff phones.

The webhook passes the inbound provider message ID. The existing AI account toggle, active conversation ownership, automations and deterministic flow rules still take priority. Only eligible text turns reach this path. Draft and Playground use the commercial output check without creating assignments or sending messages. A blocked draft becomes a neutral suggestion. A Playground handoff is a signal.

## What happens on a real dispatch

1. The account reply cap, provider error, rate limit, handoff sentinel, empty text or probable commercial commitment can trigger a managed handoff. The output check compares attributed budgets with customer evidence. It is a second check alongside the instructions and cannot recognise every possible offer.
2. `route_ai_handoff` verifies the account, conversation, contact and current eligible customer message. It checks that no later non-failed message has superseded the inbound, checks the current AI configuration and rechecks the cap for a cap event. It locks the conversation, records a unique event for the inbound and pauses AI. An eligible manager becomes the assignee. The normal assignment trigger raises the in-app notification. A fallback insert covers a missing trigger alert in the same transaction. Another inbound while the thread is assigned stays with the person.
3. With no eligible manager the thread stays paused in the shared queue with state `unassigned`. No promise goes to the customer. Check manager availability before enabling intake and monitor the unassigned queue.
4. After recipient and credential lookup, `claim_ai_handoff_ack` rechecks the triggering message, account settings, membership, assignment, conversation status and absence of another reply. A lost or duplicate claim cannot send. A successful claim allows the single fixed acknowledgement below.
5. `finish_ai_handoff_ack` associates the persisted bot message with the original event. A failed response or persistence step needs human reconciliation. A database check and a provider delivery cannot be one atomic operation. A reply after the last check can still race an in-flight send.

> Thanks for your message. Someone from our team will get back to you.

### Operational checks

| Event state | Interpretation | Duty manager or operator action |
| --- | --- | --- |
| `pending` | Assigned, with no completed send claim. | If it persists, check recipient and provider configuration and inspect the thread. |
| `suppressed` | State changed before dispatch. | Check the latest activity and respond to the current need. |
| `sending` | The send was claimed. | If stale, reconcile provider evidence and Inbox before any further reply. |
| `sent` | An outbound AI message was recorded locally. | The manager still owns follow-up. A recorded message is no proof of delivery or read status. |
| `uncertain` | No trustworthy outbound record after a claim. | Check provider evidence and the Inbox. Never automatically resend. |
| `unassigned` | No eligible responding member. | Restore manager coverage and pick up the thread manually. |

The event reason is a dispatch category (`assistant`, `reply_limit`, `rate_limit`, `provider_error`, `no_output` or `quote_guard`). For an assistant handoff, read the linked inbound to understand the business reason. No automatic secondary classifier labels a complaint. The table is private. The shared queue and in-app notifications are existing surfaces. Monitoring of unresolved event states requires an operator with appropriate database access. No new administration dashboard is included.

## Database and integration

- Migration 071 adds row-level security, revokes direct client access to `ai_handoff_events` and grants the three RPCs to the service role. The primary key is the internal UUID of the initiating customer message.
- Migration 072 retains the invitation redemption safeguard and adds this workspace-owned table to its data check. Compare any later edits to that function before integrating.
- Downstream readers should use the source message ID to identify the triggering customer message. Keep staff messages and internal summaries out of customer records.
- Apply and verify both schema changes in a disposable test environment before enabling any account. Check `supabase/ci/verify-schema.sql` and `supabase/ci/tenant-write-checks.sql`. Run `npm run typecheck`, `npm run lint`, `npm test -- --maxWorkers=3` and the CI build.

## Verification and rollback

Use one approved test account, manager and handset. Check a normal price request, explicit request for staff, agent reply during generation, lost target, reply cap, provider error, duplicate webhook, second inbound and ambiguous send. Verify exactly one in-app alert on assignment, no acknowledgement after prior human service and no automated follow-up while assigned. Confirm the actual phone display, delivery status and CRM coordination. Verify the delivery status before rollout.

To stop a rehearsal, pause the sender first and turn off account auto-reply. Reconcile pending acknowledgements and CRM receipts. Remove the opt-in and restore the previous account instructions and knowledge before considering any normal auto-reply restart. Keep existing assignments and evidence. Removing the opt-in alone returns the account to standard bot behaviour. Do not drop history or restart old and new senders together.

## Optional customer references

Apply migrations 073 through 077 in order before setting `INBOUND_REFERENCE_ACCOUNT_ID` to the managed workspace ID. This is a server setting. Existing rows keep their original meaning. The webhook marks new customer messages with the original media type, actual caption, document name and a hash of any quoted provider message. A successful private media mirror supplies the content checksum.

- A genuine caption can ask for help or supply missing details. A filename, sticker, bare upload or link by itself does not start an automatic reply. Silent uploads leave an unanswered request eligible. Context and the final send claim use the same message order and human ownership checks.
- In automatic replies, keep raw links out of retrieval and generation. The assistant has text only. Ask for missing information and leave pricing and visual review to a person.
- A trusted server integration may request one mirrored JPEG, PNG, WebP or PDF of at most 10 MiB through `POST /api/internal/inbound-file`. Both workspace settings, media mirroring and a separate `INBOUND_REFERENCE_READ_KEY` of at least 32 non-whitespace characters are required. The request carries a bearer credential and an `X-Inbound-Claim` UUID, with no body or query. Never log either header.
- A claim must already exist in `inbound_file_grants` for the specific account, conversation, contact and customer message. Only a trusted, separately installed grant issuer may create it. Grants expire within 90 seconds and are consumed on use. The reader verifies the private object path and checksum. It returns bytes or an empty error. It does not fetch a caller-supplied URL or fall back to provider storage.
- The private review operation groups unresolved files in the existing notification list. A delayed copy error leaves the current assignee and customer replies alone. A clarification may assign an unanswered thread to the configured responder and pause automatic replies. Without a responder, an owner or admin can review the alert. The integration cannot send a customer message through this operation.

The migrations grant no direct client access to the claim and review tables. The invitation guard includes both tables. Exercise the normal schema and tenant checks, the webhook, automatic reply tests and file route tests in an isolated workspace. To stop reads, stop the issuer, revoke its outstanding claims and remove the independent read key. Keep the workspace opt-in in place if caption-aware intake should continue.

## Project links in a managed conversation

Apply migration 076 before releasing the new webhook. The existing managed intake
and reference settings must both select this account. Use the native OpenAI
provider and a chat model that supports strict JSON schema output. No additional
hosting setting or provider key is needed. Other providers keep their existing
reply paths. Drafts and the Playground cannot create links.

1. The webhook marks eligible incoming messages. `inbound_project_context` checks
   the workspace, participant, open conversation and latest unanswered message.
   It selects the relevant project history, a possible clarification and the
   unanswered customer turns. After Resume AI, the history includes a sent
   handoff acknowledgement only for the project that triggered it. An explicit
   quote may address an older project.
2. The existing automatic reply request returns visible text, a handoff flag
   and one decision for each new customer message. The model can start, continue,
   correct, confirm, ask for clarification or recognise a greeting. It supplies
   no project identifiers. The application uses only the visible text for
   ordinary delivery. An invalid or truncated response goes to the managed
   handoff path. The structured fields contribute to the same reply token usage.
3. `claim_project_reply` or `route_project_handoff` rechecks the conversation
   and history version under lock. It records the decisions in the same
   transaction as the reply slot or manager handoff. The opening customer row
   identifies the project. An unanswered clarification has no target. An
   explicit answer can resolve it once. A quote must stay in this conversation
   and never switches the active project. Unquoted replies use the active job
   within 24 hours. A burst of more than 12 unclaimed turns requires review.
4. After a successful send, `record_project_reply` associates the persisted
   bot response with its exact inbound message. A natural name answer stores
   a position in the customer message only when it follows a linked question
   on that job. Verify the name independently before using it downstream.
5. Silent uploads need no sales call. A verified WhatsApp **Reply** can
   identify either project. In a single-project chat, a linked customer turn
   within 24 hours remains sufficient.

The private `inbound_intake.links` table is unavailable to browser roles and
direct service-role writes. The four public RPCs are service-role only. Existing
messages retain their previous meaning. There is no bulk backfill. Coordinate
the external reader upgrade before enabling the new flow. The reader must
validate its own workspace, source, qualification rules and delivery receipts.

Exercise `supabase/ci/verify-schema.sql` and `supabase/ci/tenant-write-checks.sql`
in an isolated database. Include a handoff with an incomplete job, a resumed
chat with a distinct job, an explicit quote back to the first photo, a correction
and a repeated webhook. Verify that no customer reply contains control fields and
a manager taking over suppresses pending work. Keep historical links and
receipts if rolling back. Stop an incompatible reader until versions agree.

### Ordinary photos and documents in returning chats

Apply migration 077 after 076 to enable this behaviour for new uploads.
When a chat has several projects, the customer can send a batch of uncaptioned
photos and PDFs without using **Reply**. The latest customer turn must be
unquoted and linked to the same job as the assistant's recorded answer.
Each file must arrive within 30 minutes of that answer. Another plain file
does not extend the window.

An unanswered clarification, a quoted file, a staff message or an unrelated
bot reply interrupts the exchange. Paused, assigned and closed chats do not
auto-link uploads. Leave unmatched files in Inbox for review. Applying 077
preserves existing links and does not backfill earlier uploads.

For managed uploads the webhook skips an unquoted `unsupported` notification
only when `unsupported.type` is `album`. The individual photos and documents
still pass through the usual checks. The runtime log records the skipped
wrapper without message or customer details. Other unsupported messages
retain their reason and any valid subtype in Inbox. A generic error code
alone cannot identify an album.

## Optional enquiry extraction

The workspace owner can use the same encrypted OpenAI chat key for structured enquiry extraction. Save it in **AI Agents → Setup**. The active workspace must use the native OpenAI provider. The key needs access to the configured chat model and to `gpt-6.2-sol` via the Responses API. Extraction uses a separate, fixed model policy. Updating the chat key applies to the next request. The optional embeddings key is independent.

- Both workspace opt-ins above must match. An operator must also install a trusted issuer and the service-role-only `take_inbound_extraction(p_account uuid, p_claim uuid, p_sha256 text)` function. The standard migrations alone do not enable extraction. No additional hosting secret is needed.
- `POST /api/internal/enquiry-extraction` accepts only an application/json text projection up to 16,000 bytes and a one-use bearer token. The function must atomically check the workspace, live inspection, customer source and body digest, consume the token, and return the approved extraction template. Never log the token, request, response or key. Keep the separate file credential restricted to file reads.
- The server calls the fixed OpenAI endpoint with storage disabled. Only structured fields return to the caller. Errors have empty bodies. A missing or inactive configuration, unavailable issuer, provider failure or invalid result must go to operator review. Never fall back to a personal key.
- This operation sends no message, changes no assignment and leaves the automatic reply limit untouched. Check extraction charges in the provider project. The chat usage log covers drafts and replies. To stop extractions, pause the issuer and revoke outstanding grants.
