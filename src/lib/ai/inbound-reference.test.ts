import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { inboundReference, referenceText } from './inbound-reference'

describe('customer reference metadata', () => {
  it('keeps a genuine caption distinct from the name and protects the quoted identifier', () => {
    const quoted = randomUUID()
    const meta = inboundReference({
      type: 'document',
      document: { filename: 'folder/drawing.pdf', caption: 'Please call me' },
      context: { id: quoted },
    })
    expect(meta).toMatchObject({
      filename: 'drawing.pdf', caption: 'Please call me', silent: false, sha256: null,
    })
    expect(meta.reply_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(meta)).not.toContain(quoted)
  })

  it('filters attribution tags and links without losing customer details', () => {
    expect(referenceText('[AD:test] 3 m, Jo at jo@example.test https://files.example.test/design'))
      .toBe('3 m, Jo at jo@example.test')
    expect(referenceText('Call me [TAG:private')).toBe('Call me')
    expect(referenceText('Size [width: 2 m]')).toBe('Size [width: 2 m]')
    expect(inboundReference({ type: 'image', image: { caption: 'files.example.test/show?key=hidden' } }).silent)
      .toBe(true)
  })
})
