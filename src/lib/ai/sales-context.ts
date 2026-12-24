import type { SupabaseClient } from '@supabase/supabase-js'
import { aiContextMessageLimit } from './defaults'
import { referenceText, scope } from './inbound-reference'
import type { SalesDecision, SalesTurn } from './sales-projects'
import type { ChatMessage } from './types'

export interface SalesClaim {
  p_revision: string
  p_limit: number
  p_decisions: SalesDecision[]
}

export async function salesContext(db: SupabaseClient, args: Parameters<typeof scope>[0]) {
  if (!args.inboundMessageId) return null
  const limit = Math.min(100, aiContextMessageLimit())
  const { data, error } = await db.rpc('inbound_project_context', { ...scope(args), p_limit: limit })
  if (error) throw new Error('Sales context unavailable')
  if (!data || !Array.isArray(data.history) || data.history.at(-1)?.message_id !== args.inboundMessageId)
    return null
  const turn: SalesTurn = { active: data.active, clarifying: data.clarifying, quotes: data.quotes }
  if (
    typeof turn.active !== 'boolean' ||
    typeof turn.clarifying !== 'boolean' ||
    !Array.isArray(turn.quotes) ||
    !turn.quotes.length ||
    turn.quotes.length > 12 ||
    !turn.quotes.every((q) => ['active', 'older', 'unresolved', 'none'].includes(q)) ||
    typeof data.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.revision)
  )
    throw new Error('Invalid sales context')

  const messages: ChatMessage[] = []
  for (const [index, row] of data.history.entries()) {
    const content = referenceText(row.content)
    if (index >= data.history.length - turn.quotes.length && (!content || row.sender_type !== 'customer'))
      return null
    if (content) messages.push({ role: row.sender_type === 'customer' ? 'user' : 'assistant', content })
  }
  if (messages.length < turn.quotes.length) return null
  return { messages, turn, p_revision: data.revision as string, p_limit: limit }
}

export async function claimSalesReply(
  db: SupabaseClient,
  args: Parameters<typeof scope>[0],
  claim: SalesClaim,
) {
  const { data, error } = await db.rpc('claim_project_reply', { ...scope(args), ...claim })
  if (error) throw new Error('Sales claim unavailable')
  return data === true
}

// The outbound already exists in WhatsApp. A failed association needs review,
// never an automatic resend.
export async function recordSalesReply(
  db: SupabaseClient,
  args: Parameters<typeof scope>[0],
  outbound: string,
) {
  const { data, error } = await db.rpc('record_project_reply', { ...scope(args), p_outbound: outbound })
  if (error || data !== true) console.error('[ai auto-reply] verify the project reply in Inbox')
}
