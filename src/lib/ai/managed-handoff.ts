import type { SupabaseClient } from '@supabase/supabase-js'
import type { SalesClaim } from './sales-context'
import type { ChatMessage } from './types'
import { buildHandoffSummary } from './handoff'
import { engineSendText } from '@/lib/flows/meta-send'

export const acknowledgement =
  'Thanks for your message. Someone from our team will get back to you.'

export type HandoffReason =
  | 'assistant'
  | 'reply_limit'
  | 'provider_error'
  | 'rate_limit'
  | 'quote_guard'
  | 'no_output'

type Inbound = {
  accountId: string
  conversationId: string
  contactId: string
  configOwnerUserId: string
  inboundMessageId?: string
}

export async function routeManagedHandoff(
  db: SupabaseClient,
  args: Inbound,
  reason: HandoffReason,
  replyCount: number,
  messages: ChatMessage[],
  claim?: SalesClaim,
): Promise<void> {
  if (!args.inboundMessageId) {
    console.error('[ai handoff] missing inbound reference')
    return
  }
  const scope = { p_account: args.accountId, p_conversation: args.conversationId }
  const { data, error } = await db.rpc(claim ? 'route_project_handoff' : 'route_ai_handoff', {
    ...scope,
    ...claim,
    p_contact: args.contactId,
    p_inbound: args.inboundMessageId,
    p_reason: reason,
    p_summary: buildHandoffSummary({ messages, replyCount }),
  })
  if (error) {
    console.error('[ai handoff] route failed, check manager queue')
    return
  }
  if (!data) return // stale, already answered, paused or assigned
  if (!data.assigned || !data.source_id) {
    console.error('[ai handoff] paused without an available duty manager')
    return
  }

  const event = { ...scope, p_source: data.source_id }
  let claimed = false
  let outbound: string | null = null
  try {
    const sent = await engineSendText({
      accountId: args.accountId,
      userId: args.configOwnerUserId,
      contactId: args.contactId,
      conversationId: args.conversationId,
      text: acknowledgement,
      aiGenerated: true,
      beforeSend: async () => {
        const claim = await db.rpc('claim_ai_handoff_ack', event)
        if (claim.error) throw new Error('Unable to verify handoff')
        claimed = claim.data === true
        return claimed
      },
    })
    outbound = sent.whatsapp_message_id
  } catch {
    // A concurrent manager response is an expected suppression. Never
    // retry an ambiguous outbound result or log credentials/message text.
    if (!claimed) console.warn('[ai handoff] acknowledgement withheld')
  }
  if (!claimed) return
  const finished = await db.rpc('finish_ai_handoff_ack', { ...event, p_outbound: outbound })
  if (finished.error || finished.data !== true)
    console.error('[ai handoff] verify acknowledgement in Inbox before replying')
}
