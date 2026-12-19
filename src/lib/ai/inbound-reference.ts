import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { aiContextMessageLimit } from './defaults'
import { managedIntake } from './intake-policy'
import type { ChatMessage } from './types'

interface Source {
  type: string
  text?: { body: string }
  image?: { caption?: string }
  document?: { caption?: string; filename?: string }
  context?: { id?: string }
}

export function referenceIntake(accountId: string): boolean {
  return managedIntake(accountId) && process.env.INBOUND_REFERENCE_ACCOUNT_ID === accountId
}

export const referenceInstructions = [
  'You only receive text, including any captions the customer wrote.',
  'Never claim to have seen, read, checked or opened a file, image or link.',
  'Ask for missing details in words. Never infer specifications or measurements from an attachment.',
  'For an ordinary quote request, gather the requirements one question at a time.',
  'Never give a price, estimate or quotation. A person prepares the quote.',
].join(' ')

// Links stay in Inbox. Only the surrounding customer wording is useful to a model.
export function referenceText(input: string | null | undefined): string {
  return (input ?? '')
    .replace(/(?:[a-z][a-z0-9+.-]{0,31}:\/\/|www\.|(?:[\p{L}\d-]{1,63}\.)+[\p{L}]{2,24}[/?#])\S*/giu, ' ')
    // Omit short bracketed attribution tags from the customer wording.
    .replace(/\[[A-Z]{2,3}:[^\]\r\n]*(?:\]|$)/gim, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

export function inboundReference(message: Source, checksum?: string) {
  const kind = message.type
  const caption = kind === 'document' ? message.document?.caption : kind === 'image' ? message.image?.caption : null
  const filename = kind === 'document' ? message.document?.filename : null
  const text = kind === 'text' ? message.text?.body : caption
  return {
    kind,
    caption: caption || null,
    filename: filename?.split(/[\\/]/).pop()?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() || null,
    sha256: checksum ?? null,
    reply_hash: message.context?.id ? createHash('sha256').update(message.context.id).digest('hex') : null,
    silent: ['text', 'document', 'image', 'sticker'].includes(kind) && !referenceText(text),
  }
}

interface InboundTurn {
  accountId: string
  conversationId: string
  contactId: string
  inboundMessageId?: string
}

function scope(args: InboundTurn) {
  return {
    p_account: args.accountId, p_conversation: args.conversationId,
    p_contact: args.contactId, p_inbound: args.inboundMessageId,
  }
}

export async function referenceContext(db: SupabaseClient, args: InboundTurn): Promise<ChatMessage[]> {
  if (!args.inboundMessageId) return []
  const { data, error } = await db.rpc('inbound_turn_context', {
    ...scope(args), p_limit: aiContextMessageLimit(),
  })
  if (error || !Array.isArray(data) || data.at(-1)?.message_id !== args.inboundMessageId) return []
  const messages: ChatMessage[] = []
  for (const row of data) {
    const content = referenceText(row.content)
    if (content) messages.push({ role: row.sender_type === 'customer' ? 'user' : 'assistant', content })
  }
  // A link-only turn must never answer an earlier question.
  if (!referenceText(data.at(-1)?.content) || messages.at(-1)?.role !== 'user') return []
  return messages
}

export async function claimReferenceReply(db: SupabaseClient, args: InboundTurn): Promise<boolean> {
  if (!args.inboundMessageId) return false
  const { data, error } = await db.rpc('claim_inbound_turn', scope(args))
  return !error && data === true
}
