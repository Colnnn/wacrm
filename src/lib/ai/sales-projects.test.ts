import { describe, it, expect } from 'vitest'
import { parseSalesReply, salesInstructions, type SalesTurn } from './sales-projects'

const turn: SalesTurn = { active: true, clarifying: false, quotes: ['none'] }
const messages = [{ role: 'user' as const, content: 'Put under Kai Lin' }]
const decision = { at: 1, action: 'continue_project', name: 'Kai Lin' }
const answer = { reply: 'Thank you!', handoff: false, resolves: false, turns: [decision] }
const parse = (data: unknown, target = turn) => parseSalesReply(JSON.stringify(data), messages, target, null)

describe('managed sales response', () => {
  it('gives the server a name span and returns only the visible text for delivery', () => {
    expect(parse(answer)).toEqual({
      text: 'Thank you!',
      handoff: false,
      usage: null,
      decisions: [{ action: 'continue_project', nameStart: 10, nameLength: 7 }],
    })
    expect(salesInstructions(turn)).not.toContain(messages[0].content)
  })

  it('preserves the original name span across capitalisation and rejects ambiguous repeats', () => {
    const read = (content: string) =>
      parseSalesReply(JSON.stringify(answer), [{ role: 'user', content }], turn, null).decisions
    expect(read('put under Kai lin')).toEqual([{ action: 'continue_project', nameStart: 10, nameLength: 7 }])
    expect(read('Kai Lin or Kai lin')).toEqual([{ action: 'continue_project' }])
    expect(read('put under Kài Lin')).toEqual([{ action: 'continue_project' }])
  })

  it.each(['someone else', 'Kai L', ' ', null])('discards invented names or partial words', (name) => {
    expect(parse({ ...answer, turns: [{ ...decision, name }] }).decisions).toEqual([
      { action: 'continue_project' },
    ])
  })

  it('only resolves a pending clarification with an explicit decision and no quote', () => {
    const confirm = { ...answer, resolves: true, turns: [{ at: 1, action: 'new_project', name: null }] }
    expect(parse(confirm, { ...turn, clarifying: true }).decisions).toEqual([
      { action: 'new_project', resolve: true },
    ])
    expect(parse(confirm).decisions).toEqual([{ action: 'new_project' }])
    expect(parse(confirm, { ...turn, clarifying: true, quotes: ['older'] }).decisions).toEqual([
      { action: 'new_project' },
    ])
  })

  it('never sends partial content with a handoff', () => {
    expect(parse({ ...answer, handoff: true })).toMatchObject({ text: '', handoff: true })
    expect(parse({ ...answer, reply: 'Preview [[HANDOFF]]' })).toMatchObject({ text: '', handoff: true })
  })

  it.each([
    { turns: [] },
    { turns: [decision, decision] },
    { turns: [{ ...decision, at: 2 }] },
    { turns: [{ ...decision, project: 'invented' }] },
    { turns: [{ ...decision, action: 'create_deal' }] },
    { reply: '' },
    { handoff: 'true' },
    { reply: '{"turns":[]}' },
    { reply: 'Here it is {"action":"new_project"}' },
    { resolves: null },
  ])('rejects incomplete or unsolicited control fields', (changes) => {
    expect(() => parse({ ...answer, ...changes })).toThrow('Invalid sales response')
  })

  it('does not return malformed model output or leak it in errors', () => {
    expect(() => parseSalesReply('partial data', messages, turn, null)).toThrow(/^Invalid sales response$/)
  })
})
