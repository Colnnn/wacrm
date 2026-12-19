import { createHash, timingSafeEqual } from 'node:crypto'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { referenceIntake } from '@/lib/ai/inbound-reference'
import { parseMediaUrl } from '@/lib/storage/media-ref'

export const runtime = 'nodejs'

const LIMIT = 10 * 1024 * 1024
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])

function failure(status: number) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}

// Next.js can supply a stream even for a zero-byte POST. Reject actual
// content without buffering an upload or consuming the one-use claim.
async function hasEmptyBody(request: Request) {
  if (!request.body) return true
  const reader = request.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return true
      if (value.byteLength) {
        await reader.cancel()
        return false
      }
    }
  } catch {
    return false
  } finally {
    reader.releaseLock()
  }
}

async function readOriginal(stream: ReadableStream<Uint8Array>, expected: string) {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  const hash = createHash('sha256')
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > LIMIT) {
      await reader.cancel()
      return failure(413)
    }
    hash.update(value)
    chunks.push(value)
  }
  if (!size || hash.digest('hex') !== expected) return failure(409)
  return new Response(new Uint8Array(Buffer.concat(chunks)), {
    headers: {
      'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream',
      'Content-Length': String(size), 'X-Content-Type-Options': 'nosniff',
    },
  })
}

// The only input is a short-lived, one-use claim. The client cannot choose
// an account, bucket, path or remote URL. Never forward a storage credential.
export async function POST(request: Request) {
  const account = process.env.INBOUND_REFERENCE_ACCOUNT_ID ?? ''
  const key = process.env.INBOUND_REFERENCE_READ_KEY ?? ''
  if (!referenceIntake(account) || !UUID.test(account) || !/^\S{32,}$/.test(key) ||
      key === process.env.SUPABASE_SERVICE_ROLE_KEY) return failure(404)

  const supplied = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? ''
  if (Buffer.byteLength(key) !== Buffer.byteLength(supplied) ||
      !timingSafeEqual(Buffer.from(key), Buffer.from(supplied))) return failure(401)
  const ticket = request.headers.get('x-inbound-claim') ?? ''
  if (!UUID.test(ticket) || new URL(request.url).search || !(await hasEmptyBody(request))) return failure(400)

  try {
    const db = supabaseAdmin()
    const { data, error } = await db.rpc('take_inbound_file', { p_account: account, p_claim: ticket })
    if (error) return failure(503)
    if (!data) return failure(403)
    const ref = parseMediaUrl(data.path)
    if (!ref || !data.path.startsWith('/api/media/chat-media/') || ref.bucket !== 'chat-media' ||
        ref.owner.kind !== 'account' || ref.owner.id !== account ||
        !ref.path.startsWith('account-' + account + '/inbound/') ||
        ref.path.split('/').length !== 3 || !/^[a-f0-9]{64}$/.test(data.sha256) ||
        !TYPES.has(data.mime)) return failure(422)
    const download = await db.storage.from(ref.bucket).download(ref.path, {}, {
      signal: AbortSignal.timeout(10000), cache: 'no-store',
    }).asStream()
    if (download.error || !download.data) return failure(503)
    return await readOriginal(download.data, data.sha256)
  } catch {
    return failure(503)
  }
}
