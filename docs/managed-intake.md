# Managed AI handoff

Local P5C candidate, 19 December 2026. The feature is disabled by default.

## Scope and configuration

The account system prompt and knowledge documents describe the business policy. The shared prompt scaffold is unchanged. Configure the existing AI handoff target as the duty manager. The target must be a current responding member of the same workspace. Roles eligible to reply are owner, admin and agent. A viewer cannot receive this handoff. The business designates the manager. Role eligibility alone does not confer that duty.

Only an exact match of the server-side `AI_MANAGED_INTAKE_ACCOUNT_ID` to the workspace ID opts in. A blank value preserves normal behaviour. Use the workspace ID, never a contact, profile, phone number or auth user ID. The local checkouts include no live value. There is one duty manager per configured workspace. This change does not introduce rosters, round robin, CRM owner changes or outbound messages to staff phones.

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

- Migration 070 adds row-level security, revokes direct client access to `ai_handoff_events` and grants the three RPCs to the service role. The primary key is the internal UUID of the initiating customer message.
- Migration 071 retains the invitation redemption safeguard and adds this workspace-owned table to its data check. Compare any later edits to that function before integrating.
- The restricted Nexus reader can receive only the scoped event’s source ID, reason and acknowledgement ID from this table. The triggering customer message must be in the pinned source. Manager identity, staff prose and the internal summary stay out of extraction. Legacy handoff presence can still trigger review.
- Apply and verify both schema changes in a disposable test environment before enabling any account. Check `supabase/ci/verify-schema.sql` and `supabase/ci/tenant-write-checks.sql`. Run `npm run typecheck`, `npm run lint`, `npm test -- --maxWorkers=3` and the CI build.

## Future controlled rehearsal and rollback

Use one approved test account, manager and handset. Check a normal price request, explicit request for staff, agent reply during generation, lost target, reply cap, provider error, duplicate webhook, second inbound and ambiguous send. Verify exactly one in-app alert on assignment, no acknowledgement after prior human service and no automated follow-up while assigned. Confirm the actual phone display, delivery status and CRM coordination. Production readiness needs a separate review.

To stop a rehearsal, pause the sender first and turn off account auto-reply. Reconcile pending acknowledgements and CRM receipts. Remove the opt-in and restore the previous account instructions and knowledge before considering any normal auto-reply restart. Keep existing assignments and evidence. Removing the opt-in alone returns the account to standard bot behaviour. Do not drop history or restart old and new senders together.
