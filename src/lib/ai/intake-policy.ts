import type { ChatMessage } from './types'

export function managedIntake(accountId: string): boolean {
  return Boolean(accountId) && process.env.AI_MANAGED_INTAKE_ACCOUNT_ID === accountId
}

const price =
  /\b(?:price|estimate|rate|cost|quote|quotation|total|ballpark) (?:is|would be|will be|starts? (?:at|from)) (?:about |around )?(?:[\s$]*\d|(?:one|two|three|four|five|six|seven|eight|nine|ten) )|\b\d+(?:\.\d+)?\s*(?:psf|per (?:foot|sq|panel|piece))\b/i
const promise =
  /\b(?:(?:we|i) (?:can|will) (?:do (?:it|that) for|guarantee|promise|match your budget|offer (?:you )?a discount)|(?:we|i|our team)(?:['’]ll| will) (?:send|prepare|issue) (?:you )?(?:a |the |your )?(?:quote|quotation)|\d+% (?:off|discount))\b|(?:报价为|价格是|保证完成|保证交付|给您打折)/iu
const offer =
  /\b(?:price|estimate|ballpark|quotation|costs?|rate|we (?:charge|quote)|i (?:charge|quote))\s*(?::|=|of|from|about|around|roughly|at|would be|starts? (?:at|from))?\s*\d|\b(?:we|i)(?:['’]ll| (?:can|will)) (?:meet|work within|accept) your budget\b|\d+\s*%\s*(?:off|discount)|\b(?:discount|discounted rate) of \d/iu
const quoteCommitment =
  /\b(?:we|i|they|our team)(?:['’]ll| (?:can|will))\b(?!['’]t| not\b)[^.!?\n]{0,80}\b(?:send|prepare|issue) (?:you )?(?:a |the |your )?(?:quote|quotation)\b/iu
const numbers = /(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*(k)\b)?/gi
const moneyPrefix = /(?:s?\$|\bsgd)\s*$/i
const moneySuffix = /^\s*(?:dollars?\b|sgd\b|新币|元)/i
const budgetBefore = /(?:\bbudget\b|预算)\s*(?:(?:of|is|was|up to|around|under|below|about|limit|ceiling|roughly|不超过|最多|是|为|[:=])\s*){0,3}$/i
const ceilingBefore = /(?:\b(?:below|under|ceiling|up to|maximum|limit)\b|最多|不超过)\s*$/i

function amounts(text: string) {
  return Array.from(text.matchAll(numbers), m => {
    const before = text.slice(0, m.index)
    const after = text.slice(m.index + m[0].length)
    const prefix = before.replace(moneyPrefix, '')
    const suffix = after.replace(moneySuffix, '')
    return {
      value: Number(m[1].replaceAll(',', '')) * (m[2] ? 1000 : 1),
      currency: prefix !== before || suffix !== after || !!m[2],
      attributed: budgetBefore.test(prefix) || /^\s*(?:total )?budget\b/i.test(suffix),
      ceiling: ceilingBefore.test(prefix),
      direct: /^\s*(?:about|around|roughly)?\s*$/i.test(prefix),
      measurement: /^\s*(?:(?:mm|cm|m|ft|pcs?|units?|signs?|feet|inches?)\b|[x×]\s*\d|米|厘米)/i.test(after),
    }
  })
}

// Additional output check for the opt-in intake account. Allow only
// attributed customer budgets, never a new monetary suggestion.
export function needsPriceReview(text: string, messages: ChatMessage[]): boolean {
  if (price.test(text) || promise.test(text) || offer.test(text) || quoteCommitment.test(text)) return true
  if (/(?:usd\s*\d|[£€¥]\s*\d)/i.test(text)) return true
  const budgets = new Set<number>()
  for (const [i, message] of messages.entries()) {
    if (message.role !== 'user') continue
    const previous = messages[i - 1]
    const asked = previous?.role === 'assistant' && /budget|预算/i.test(previous.content)
    for (const n of amounts(message.content)) {
      if (!n.measurement && (n.attributed || n.ceiling || (n.direct && asked))) budgets.add(n.value)
    }
  }
  for (const n of amounts(text)) {
    if ((n.currency || n.attributed) && (!n.attributed || !budgets.has(n.value))) return true
  }
  return false
}
