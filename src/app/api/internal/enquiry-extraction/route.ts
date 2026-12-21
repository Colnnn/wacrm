import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { referenceIntake } from '@/lib/ai/inbound-reference'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'

export const runtime = 'nodejs'
export const maxDuration = 120

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const headers = { 'Cache-Control': 'no-store' }
const failure = (status: number) => new Response(null, { status, headers })

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function only(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).every(key => keys.includes(key))
}

// Accept just the limited text projection. The caller cannot supply provider
// options, contact identifiers, staff notes, URLs to fetch or file contents.
function validInput(value: unknown) {
  if (!record(value) || !only(value, ['reachable', 'events', 'returning']) ||
      value.reachable !== true || !Array.isArray(value.events)) return false
  const prior = value.returning
  if (prior !== undefined && (!record(prior) || !only(prior, ['name', 'timeframe']) ||
      typeof prior.name !== 'string' || (prior.timeframe !== undefined && typeof prior.timeframe !== 'string'))) return false
  let customer = false
  for (const event of value.events) {
    if (!record(event) || !Number.isSafeInteger(event.at)) return false
    switch (event.type) {
      case 'customer':
      case 'assistant':
        if (!only(event, ['type', 'at', 'text']) || typeof event.text !== 'string') return false
        if (event.type === 'customer' && event.text.trim()) customer = true
        break
      case 'image':
        if (!only(event, ['type', 'at', 'id']) || typeof event.id !== 'string' ||
            !/^photo-[1-9]\d*$/.test(event.id)) return false
        break
      case 'idle':
      case 'handoff':
        if (!only(event, ['type', 'at'])) return false
        break
      default: return false
    }
  }
  return customer
}

// The separately installed owner routine returns the reviewed template only
// when it atomically consumes a live, account- and body-bound inspection.
export async function POST(request: Request) {
  const account = process.env.AI_MANAGED_INTAKE_ACCOUNT_ID ?? ''
  if (!UUID.test(account) || !referenceIntake(account)) return failure(404)
  const claim = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? ''
  if (!UUID.test(claim)) return failure(401)
  if (new URL(request.url).search || request.headers.get('content-type') !== 'application/json') return failure(400)
  if (!checkRateLimit('enquiry-extraction:' + getClientIp(request), { limit: 30, windowMs: 60_000 }).success)
    return failure(429)

  let input: string | null
  try {
    input = await readCappedBody(request, 16_000)
    if (input === null) return failure(413)
    if (!validInput(JSON.parse(input))) return failure(400)
  } catch {
    return failure(400)
  }

  try {
    const db = supabaseAdmin()
    const { data: template, error } = await db.rpc('take_inbound_extraction', {
      p_account: account, p_claim: claim, p_sha256: createHash('sha256').update(input).digest('hex'),
    })
    if (error) return failure(503)
    if (!template) return failure(403)
    const format = template.text?.format
    if (template.model !== 'gpt-6.2-sol' || template.reasoning?.effort !== 'low' ||
        !template.instructions || typeof template.instructions !== 'string' ||
        format?.type !== 'json_schema' || format.strict !== true || format.schema?.type !== 'object' ||
        !Array.isArray(format.schema.required) || !format.schema.required.length) return failure(503)

    // Do not read the embeddings key, chat instructions or custom provider URL.
    // A handoff can pause replies without disabling the account's AI master switch.
    const { data: config, error: configError } = await db.from('ai_configs')
      .select('provider, is_active, api_key').eq('account_id', account).maybeSingle()
    if (configError || config?.is_active !== true || config.provider !== 'openai' || !config.api_key)
      return failure(503)
    const key = decrypt(config.api_key)
    if (!key || key === process.env.SUPABASE_SERVICE_ROLE_KEY) return failure(503)
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: template.model, instructions: template.instructions, input,
        reasoning: { effort: 'low' }, store: false, service_tier: 'default', max_output_tokens: 2048,
        text: { format: { type: 'json_schema', name: format.name, strict: true, schema: format.schema } },
      }),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(110_000)]),
    })
    if (!response.ok) return failure(502)
    const raw = await readCappedBody(response, 128 * 1024)
    if (!raw) return failure(502)
    const result: unknown = JSON.parse(raw)
    if (!record(result) || result.status !== 'completed' || !Array.isArray(result.output)) return failure(502)
    const parts = result.output.filter(item => item?.type === 'message').flatMap(item => item.content)
    if (parts.length !== 1 || parts[0]?.type !== 'output_text' || typeof parts[0].text !== 'string') return failure(502)
    const facts = JSON.parse(parts[0].text)
    if (!record(facts) || !only(facts, format.schema.required) ||
        Object.keys(facts).length !== format.schema.required.length || JSON.stringify(facts).includes(key))
      return failure(502)
    return Response.json(facts, { headers })
  } catch {
    // Neither provider diagnostics nor message text may leave this boundary.
    return failure(502)
  }
}
