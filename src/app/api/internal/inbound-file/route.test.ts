import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const db = vi.hoisted(() => ({ rpc: vi.fn(), stream: vi.fn(), download: vi.fn() }))
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({ rpc: db.rpc, storage: { from: () => ({ download: db.download }) } }),
}))

const account = randomUUID()
const key = randomUUID()
const claim = randomUUID()
const bytes = new Uint8Array([3, 18, 0, 255])
const metadata = {
  path: '/api/media/chat-media/account-' + account + '/inbound/123-image.jpg',
  mime: 'image/jpeg', sha256: createHash('sha256').update(bytes).digest('hex'),
}

function request(token: string = key, url = '', body?: string) {
  return POST(new Request('https://inbox.example.test/api/internal/inbound-file' + url, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'X-Inbound-Claim': claim },
    body,
  }))
}

beforeEach(() => {
  vi.stubEnv('AI_MANAGED_INTAKE_ACCOUNT_ID', account)
  vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', account)
  vi.stubEnv('INBOUND_REFERENCE_READ_KEY', key)
  db.rpc.mockResolvedValue({ data: metadata })
  db.download.mockReturnValue({ asStream: db.stream })
  db.stream.mockResolvedValue({ data: new Response(bytes).body })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

it('returns a single verified private original without a browser session', async () => {
  const response = await request()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  expect(db.rpc).toHaveBeenCalledWith('take_inbound_file', { p_account: account, p_claim: claim })
  expect(db.download.mock.calls[0][0]).toBe('account-' + account + '/inbound/123-image.jpg')
})

it('accepts an empty POST stream but rejects content before consuming a claim', async () => {
  expect((await request(key, '', 'x')).status).toBe(400)
  expect(db.rpc).not.toHaveBeenCalled()
  expect((await request(key, '', '')).status).toBe(200)
  expect(db.rpc).toHaveBeenCalledTimes(1)
})

it('fails closed without both opt-ins, authentication and the one-use claim', async () => {
  expect((await request('invalid')).status).toBe(401)
  expect((await request(key, '?path=other')).status).toBe(400)
  db.rpc.mockResolvedValueOnce({ data: null })
  expect((await request()).status).toBe(403)
  vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', randomUUID())
  expect((await request()).status).toBe(404)
  expect(db.download).not.toHaveBeenCalled()
})

it('rejects foreign storage, temporary media, mismatched bytes and oversized content', async () => {
  for (const path of [metadata.path.replace(account, randomUUID()), '/api/whatsapp/media/4',
    metadata.path.replace('/inbound/', '/outbound/'), metadata.path.replace('123-image.jpg', '%2e%2e')]) {
    db.rpc.mockResolvedValueOnce({ data: { ...metadata, path } })
    expect((await request()).status).toBe(422)
  }
  expect(db.download).not.toHaveBeenCalled()
  db.stream.mockResolvedValueOnce({ data: new Response('changed').body })
  expect((await request()).status).toBe(409)
  db.stream.mockResolvedValueOnce({ data: new Response(new Uint8Array(10 * 1024 * 1024 + 1)).body })
  expect((await request()).status).toBe(413)
})
