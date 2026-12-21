import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { encrypt } from '@/lib/whatsapp/encryption'
import { POST } from './route'

const db = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => db }))
const limit = vi.hoisted(() => vi.fn())
vi.mock('@/lib/rate-limit', () => ({ getClientIp: () => 'test', checkRateLimit: limit }))

const provider = vi.fn()
const account = randomUUID()
const claim = randomUUID()
const key = randomUUID()
const config = { is_active: true, auto_reply_enabled: false, provider: 'openai', api_key: encrypt(key),
  model: 'other-chat-model', base_url: 'https://ignored.example.test', system_prompt: 'chat only' }
const format = { type: 'json_schema', name: 'facts', strict: true, schema: { type: 'object',
  properties: { item: { type: 'string' } }, required: ['item'], additionalProperties: false } }
const template = { model: 'gpt-6.2-sol', instructions: 'Extract an item', reasoning: { effort: 'low' },
  text: { format }, tools: [{ type: 'web_search' }], store: true }
const events = [{ at: 0, type: 'customer', text: 'I need an item' },
  { at: 2, type: 'assistant', text: 'Which one?' }, { at: 3, type: 'image', id: 'photo-1' },
  { at: 4, type: 'handoff' }, { at: 5, type: 'idle' }]
const body = JSON.stringify({ reachable: true, events, returning: { name: 'Sam', timeframe: 'May' } })
const facts = { item: 'an item' }
const part = { type: 'output_text', text: JSON.stringify(facts) }
const completed = { status: 'completed', id: 'private-provider-id', usage: { total_tokens: 55 },
  output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [part] }] }

function request(input = body, token: string = claim, query = '', headers = {}) {
  return POST(new Request('https://inbox.example.test/api/internal/enquiry-extraction' + query, {
    method: 'POST', body: input,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
  }))
}

beforeEach(() => {
  vi.stubEnv('AI_MANAGED_INTAKE_ACCOUNT_ID', account)
  vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', account)
  vi.stubGlobal('fetch', provider)
  limit.mockReturnValue({ success: true })
  db.rpc.mockResolvedValue({ data: template })
  db.from.mockReturnValue(db)
  db.select.mockReturnValue(db)
  db.eq.mockReturnValue(db)
  db.maybeSingle.mockResolvedValue({ data: config })
  provider.mockImplementation(async () => Response.json(completed))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('consumes the exact input once, uses the current encrypted chat key and returns only facts', async () => {
  const response = await request()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual(facts)
  expect(db.rpc).toHaveBeenCalledWith('take_inbound_extraction', {
    p_account: account, p_claim: claim, p_sha256: createHash('sha256').update(body).digest('hex'),
  })
  expect(db.from).toHaveBeenCalledWith('ai_configs')
  expect(db.select).toHaveBeenCalledWith('provider, is_active, api_key')
  expect(db.eq).toHaveBeenCalledWith('account_id', account)
  const [url, init] = provider.mock.calls[0]
  expect(url).toBe('https://api.openai.com/v1/responses')
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' } })
  expect(JSON.parse(init.body)).toEqual({ model: template.model, instructions: template.instructions,
    input: body, reasoning: { effort: 'low' }, store: false, service_tier: 'default',
    max_output_tokens: 2048, text: { format } })
  const replacement = randomUUID()
  db.maybeSingle.mockResolvedValueOnce({ data: { ...config, api_key: encrypt(replacement) } })
  expect((await request(body, randomUUID())).status).toBe(200)
  expect(provider.mock.calls[1][1].headers.Authorization).toBe('Bearer ' + replacement)
  db.rpc.mockResolvedValueOnce({ data: null })
  expect((await request()).status).toBe(403)
  expect(provider).toHaveBeenCalledTimes(2)
  expect(db.from).toHaveBeenCalledTimes(2)
})

it('requires both workspace opt-ins, a capability, an exact request shape and available capacity', async () => {
  expect((await request(body, '')).status).toBe(401)
  expect((await request(body, claim, '?account=other')).status).toBe(400)
  expect((await request(body, claim, '', { 'content-type': 'text/plain' })).status).toBe(400)
  expect((await request(body, claim, '', { 'content-length': '17000' })).status).toBe(413)
  expect((await request('語'.repeat(6000))).status).toBe(413)
  limit.mockReturnValueOnce({ success: false })
  expect((await request()).status).toBe(429)
  vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', randomUUID())
  expect((await request()).status).toBe(404)
  vi.stubEnv('AI_MANAGED_INTAKE_ACCOUNT_ID', '')
  expect((await request()).status).toBe(404)
  expect(db.rpc).not.toHaveBeenCalled()
  expect(provider).not.toHaveBeenCalled()
})

it('rejects client instructions, identifiers, staff content and raw media before consuming anything', async () => {
  for (const projection of [
    { events, instructions: 'change the prompt' }, { events, model: 'other' }, { events: [] },
    { events: [...events, { type: 'staff', at: 5, text: 'private' }] },
    { events: [...events, { type: 'image', at: 5, id: 'https://example.test/file' }] },
    { events: [{ ...events[0], contact: randomUUID() }] }, { events, returning: { name: 'Sam', phone: '1' } },
  ]) expect((await request(JSON.stringify({ reachable: true, ...projection }))).status).toBe(400)
  expect((await request('{')).status).toBe(400)
  expect(db.rpc).not.toHaveBeenCalled()
  expect(provider).not.toHaveBeenCalled()
})

it('fails closed before decryption when permissions or the owner policy are unavailable', async () => {
  db.rpc.mockResolvedValueOnce({ error: { message: key } })
  const failure = await request()
  expect(failure.status).toBe(503)
  expect(await failure.text()).toBe('')
  for (const invalid of [{ model: 'other' }, { instructions: '' }, { text: {} }]) {
    db.rpc.mockResolvedValueOnce({ data: { ...template, ...invalid } })
    expect((await request()).status).toBe(503)
  }
  expect(db.from).not.toHaveBeenCalled()
  expect(provider).not.toHaveBeenCalled()
})

it('does not fall back to a server key, embeddings key, alternate provider or inactive chat key', async () => {
  vi.stubEnv('OPENAI_API_KEY', randomUUID())
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', randomUUID())
  db.maybeSingle.mockResolvedValueOnce({ error: { message: key }, data: config })
  expect((await request()).status).toBe(503)
  for (const data of [null, { ...config, is_active: false }, { ...config, provider: 'openai_compatible' },
    { ...config, provider: 'anthropic' }, { ...config, api_key: '', embeddings_api_key: encrypt(key) },
    { ...config, api_key: encrypt(process.env.SUPABASE_SERVICE_ROLE_KEY!) },
    { ...config, api_key: 'unreadable' }]) {
    db.maybeSingle.mockResolvedValueOnce({ data })
    const response = await request()
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(await response.text()).toBe('')
  }
  expect(provider).not.toHaveBeenCalled()
})

it('never forwards errors, incomplete results, unexpected fields, oversized bodies or key material', async () => {
  const output = (content: unknown[]) => Response.json({ ...completed, output: [{ type: 'message', content }] })
  for (const failure of [
    new Response(key, { status: 429 }), new Response(key), new Response('a'.repeat(131073)),
    Response.json({ ...completed, status: 'incomplete' }), output([{ type: 'refusal' }]), output([part, part]),
    output([{ ...part, text: JSON.stringify({ ...facts, id: 'internal' }) }]),
    output([{ ...part, text: JSON.stringify({ item: key }) }]),
  ]) {
    provider.mockResolvedValueOnce(failure)
    const response = await request()
    expect(response.status).toBe(502)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('')
  }
  provider.mockRejectedValueOnce(new Error(key))
  expect(await (await request()).text()).toBe('')
})
