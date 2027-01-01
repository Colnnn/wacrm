import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AiConfig } from './types'
import * as limits from '@/lib/rate-limit'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  delay: vi.fn().mockResolvedValue(undefined),
  loadAiConfig: vi.fn(),
  buildConversationContext: vi.fn(),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  engineSendText: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
  sendTypingIndicator: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    autoResponders: [] as { id: string }[],
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    updates: [] as { payload: Record<string, unknown>; isNull: string[] }[],
    rpcCalls: [] as { name: string; args: unknown }[],
    contextRows: [] as { message_id: string; sender_type: string; content: string }[],
    waits: [] as (number | null)[],
    projectStates: [] as Record<string, unknown>[],
    staleHandoff: false,
    latestInbound: [] as { message_id: string }[],
  },
}))

vi.mock('node:timers/promises', () => ({ setTimeout: h.delay }))
vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('./context', () => ({ buildConversationContext: h.buildConversationContext }))
vi.mock('./knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTypingIndicator: h.sendTypingIndicator,
}))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'automations') {
        // .select().eq().eq().in().limit() → active auto-responders
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.autoResponders, error: null }),
        }
        return chain
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.latestInbound, error: null }),
        }
        return chain
      }
      // conversations
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: h.state.conv, error: null }),
          }),
        }),
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = { ...h.state.updatePayload, ...payload }
          const record = { payload, isNull: [] as string[] }
          h.state.updates.push(record)
          const result = Promise.resolve({ error: null })
          const filter = Object.assign(result, {
            is: (column: string) => {
              record.isNull.push(column)
              return result
            },
          })
          return { eq: () => filter }
        },
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      if (name === 'project_reply_window' && h.state.waits.length) {
        const ms = h.state.waits.shift()
        return Promise.resolve({ data: ms === null ? null : { wait_ms: ms }, error: null })
      }
      if (name === 'project_reply_window' || name === 'inbound_project_context') return Promise.resolve({ data: {
        history: h.state.contextRows, revision: 'b'.repeat(64), active: true, clarifying: false,
        quotes: h.state.contextRows.map(() => 'none'),
        ...h.state.projectStates.shift(),
      }, error: null })
      if (name === 'inbound_turn_context')
        return Promise.resolve({ data: h.state.contextRows, error: null })
      if (name === 'route_project_handoff' && h.state.staleHandoff)
        return Promise.resolve({ data: null, error: null })
      if (name === 'route_ai_handoff' || name === 'route_project_handoff')
        return Promise.resolve({ data: { assigned: true, source_id: 'src-1' }, error: null })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
  inboundMessageId: 'wamid.inbound-1',
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    baseUrl: null,
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

beforeEach(() => {
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
  }
  h.state.autoResponders = []
  h.state.claim = true
  h.state.updatePayload = null
  h.state.updates = []
  h.state.rpcCalls = []
  h.state.waits = [5000]
  h.state.projectStates = []
  h.state.staleHandoff = false
  h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  h.loadAccountMetaCredentials.mockResolvedValue({
    phoneNumberId: 'pn-1',
    accessToken: 'tok',
  })
  h.sendTypingIndicator.mockResolvedValue(undefined)
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('stands down when an active message-level automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the slot claim is refused after a human takeover', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('leaves the reply to the newer run when another inbound arrived', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies when the triggering inbound is still the latest', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })
})

describe('managed enquiry handoff', () => {
  it('leaves an extended batch to its newest owner without calling AI or sending', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.waits = [5000, 1300, null]
    await dispatchInboundToAiReply(ARGS)
    expect(h.delay.mock.calls).toEqual([[5000], [1300]])
    expect(h.state.rpcCalls.map(r => (r.args as { p_wake: boolean }).p_wake)).toEqual([false, true, true])
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('uses the shared deadline, then prepares one reply with both messages', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.waits = [1000]
    h.state.contextRows = [
      { message_id: 'first', sender_type: 'customer', content: 'A sign' },
      { message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'At the entrance' },
    ]
    h.generateReply.mockResolvedValueOnce({ text: 'Thanks', handoff: false,
      decisions: [{ action: 'new_project' }, { action: 'continue_project' }] })
    await dispatchInboundToAiReply(ARGS)
    expect(h.delay.mock.calls).toEqual([[1000]])
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(h.generateReply.mock.calls)).toContain('A sign')
    expect(JSON.stringify(h.generateReply.mock.calls)).toContain('At the entrance')
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('rechecks an in-flight send and only records decisions when it crossed the inbound', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.contextRows = [{ message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'One more detail' }]
    h.state.projectStates = [{ sending: true }, { capture_only: true }]
    h.state.conv!.ai_reply_count = 3
    h.generateReply.mockResolvedValueOnce({ text: 'Ignore', handoff: false, decisions: [{ action: 'continue_project' }] })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(r => r.name)).toEqual([
      'project_reply_window', 'project_reply_window', 'inbound_project_context', 'record_project_overlap',
    ])
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.retrieveKnowledge).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('can save the same decisions if the verified reply crossed during generation', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.contextRows = [{ message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'Additional detail' }]
    h.generateReply.mockResolvedValueOnce({ text: 'Thanks', handoff: false, decisions: [{ action: 'continue_project' }] })
    h.engineSendText.mockImplementationOnce(async args => {
      h.state.claim = false
      const allowed = await args.beforeSend()
      h.state.claim = true
      if (!allowed) throw new Error('Superseded')
      return { whatsapp_message_id: 'should-not-send' }
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(r => r.name)).toEqual([
      'project_reply_window', 'project_reply_window', 'claim_project_reply', 'record_project_overlap',
    ])
    expect(h.state.rpcCalls[3].args).toEqual(h.state.rpcCalls[2].args)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
  })

  it('uses the real caption without a design link and claims at send time', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.generateReply.mockResolvedValueOnce({ text: 'Where?', handoff: false,
      decisions: [{ action: 'new_project' }, { action: 'continue_project' }] })
    h.state.contextRows = [
      { message_id: 'first', sender_type: 'customer', content: 'Can quote?' },
      { message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'For entrance https://design.example.test/a?token=private' },
    ]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply.mock.calls[0][0].salesTurn).toEqual({ active: true, clarifying: false, quotes: ['none', 'none'] })
    expect(h.generateReply.mock.calls[0][0].messages).toEqual([
      { role: 'user', content: 'Can quote?' }, { role: 'user', content: 'For entrance' },
    ])
    expect(h.retrieveKnowledge.mock.calls[0].at(-1)).toBe('For entrance')
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt
    expect(prompt).toContain('Never claim to have seen')
    expect(prompt).toContain('Never give a price')
    expect(h.state.rpcCalls.map(item => item.name)).toEqual(['project_reply_window', 'project_reply_window', 'claim_project_reply', 'record_project_reply'])
    expect(h.state.rpcCalls[3].args).toMatchObject({ p_inbound: ARGS.inboundMessageId, p_outbound: 'ack-id' })
    expect(h.state.rpcCalls[2].args).toMatchObject({ p_revision: 'b'.repeat(64),
      p_decisions: [{ action: 'new_project' }, { action: 'continue_project' }] })
    expect(h.engineSendText.mock.calls[0][0].text).toBe('Where?')
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('routes a caption asking for a person once without forwarding the design link', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.contextRows = [{
      message_id: ARGS.inboundMessageId, sender_type: 'customer',
      content: 'Can a manager call me? design.example.test/file?key=private',
    }]
    h.generateReply.mockResolvedValueOnce({ handoff: true, text: '', decisions: [{ action:'continue_project' }] })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(item => item.name)).toEqual([
      'project_reply_window', 'project_reply_window', 'route_project_handoff', 'claim_ai_handoff_ack', 'finish_ai_handoff_ack',
    ])
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([h.state.rpcCalls, h.generateReply.mock.calls, h.retrieveKnowledge.mock.calls]))
      .not.toContain('key=private')
  })

  it('withholds unstructured sales output and hands over without creating a guessed link', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.contextRows = [{ message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'Hello' }]
    h.generateReply.mockResolvedValueOnce({ text: 'Unverified response', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledOnce()
    expect(h.state.rpcCalls.map(item => item.name)).toEqual([
      'project_reply_window', 'project_reply_window', 'route_ai_handoff', 'claim_ai_handoff_ack', 'finish_ai_handoff_ack',
    ])
    expect(h.state.rpcCalls[2].args).toMatchObject({ p_reason: 'provider_error' })
    expect(h.engineSendText.mock.calls[0][0].text).not.toContain('Unverified response')
  })

  it('does not record a reply when the project claim was superseded', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.contextRows = [{ message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'Hello' }]
    h.state.claim = false
    h.generateReply.mockResolvedValueOnce({ text: 'Where?', handoff: false, decisions: [{ action: 'greeting' }] })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(item => item.name)).not.toContain('record_project_reply')
    expect(h.generateReply).toHaveBeenCalledOnce()
  })

  describe('late out-of-order inputs', () => {
    const args = { ...ARGS, accountId: 'late-arrival-tests' }
    const last = { message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'At the lobby' }
    const earlier = { message_id: 'caption', sender_type: 'customer', content: 'Replace this bracket' }
    const first = { handoff: false, text: 'Old draft', decisions: [{ action: 'new_project' }] }
    const second = { handoff: false, text: 'Updated draft', decisions: [
      { action: 'new_project' }, { action: 'continue_project' },
    ] }
    beforeEach(() => {
      vi.stubEnv('AI_MANAGED_INTAKE_ACCOUNT_ID', args.accountId)
      vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', args.accountId)
      h.state.claim = false
      h.state.contextRows = [last]
      h.state.projectStates = [{}, {
        revision: 'c'.repeat(64), history: [earlier, last], quotes: ['none', 'none'],
      }]
    })

    it.each(['reply', 'handoff'])('refreshes a rejected %s once without starting a new wait', async kind => {
      h.state.staleHandoff = kind === 'handoff'
      h.generateReply.mockResolvedValueOnce({ ...first, handoff: h.state.staleHandoff })
        .mockImplementationOnce(async () => {
          h.state.claim = true
          return second
        })
      await dispatchInboundToAiReply(args)
      expect(h.delay.mock.calls).toEqual([[5000]])
      expect(h.generateReply).toHaveBeenCalledTimes(2)
      expect(h.generateReply.mock.calls[1][0].messages.map((m: { content: string }) => m.content))
        .toEqual([earlier.content, last.content])
      const calls = h.state.rpcCalls
      expect(calls.filter(r => r.name === 'claim_project_reply').at(-1)?.args)
        .toMatchObject({ p_revision: 'c'.repeat(64), p_decisions: second.decisions })
      expect(calls.filter(r => r.name === 'record_project_reply')).toHaveLength(1)
      expect(calls.some(r => r.name === 'claim_ai_handoff_ack')).toBe(false)
      expect(h.engineSendText.mock.calls.at(-1)?.[0].text).toBe(second.text)
    })

    it.each(['human', 'newer', 'crossed'])('leaves ownership alone after %s', async reason => {
      h.generateReply.mockImplementationOnce(async () => {
        if (reason === 'human') h.state.conv!.assigned_agent_id = 'staff'
        if (reason === 'newer') h.state.projectStates[0].history = [{ ...last, message_id: 'newer' }]
        if (reason === 'crossed') h.state.projectStates[0].capture_only = true
        return first
      })
      await dispatchInboundToAiReply(args)
      expect(h.generateReply).toHaveBeenCalledOnce()
      expect(h.state.rpcCalls.some(r => r.name === 'record_project_reply' || r.name.includes('handoff'))).toBe(false)
    })

    it('hands off after a second invalidation instead of drafting forever', async () => {
      h.generateReply.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
      h.state.projectStates.push({
        revision: 'd'.repeat(64), history: [{ ...earlier, message_id: 'older' }, earlier, last],
        quotes: ['none', 'none', 'none'],
      })
      await dispatchInboundToAiReply(args)
      expect(h.generateReply).toHaveBeenCalledTimes(2)
      expect(h.state.rpcCalls.filter(r => r.name === 'route_ai_handoff')).toHaveLength(1)
      expect(h.state.rpcCalls.some(r => r.name === 'record_project_reply')).toBe(false)
    })

    it('never regenerates after an ambiguous send failure', async () => {
      h.state.claim = true
      h.generateReply.mockResolvedValueOnce(first)
      const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
      h.engineSendText.mockImplementationOnce(async args => {
        expect(await args.beforeSend()).toBe(true)
        throw new Error('Transport timed out')
      })
      await dispatchInboundToAiReply(args)
      expect(warn).toHaveBeenCalled()
      expect(h.generateReply).toHaveBeenCalledOnce()
      expect(h.engineSendText).toHaveBeenCalledOnce()
      expect(h.state.rpcCalls.some(r => r.name === 'inbound_project_context')).toBe(false)
    })
  })

  it('keeps the caption path for other providers without requesting project decisions', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.contextRows = [{ message_id: ARGS.inboundMessageId, sender_type: 'customer', content: 'A photo' }]
    h.loadAiConfig.mockResolvedValueOnce(aiConfig({ provider: 'anthropic' }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(item => item.name)).toEqual(['inbound_turn_context', 'claim_inbound_turn'])
    expect(h.generateReply.mock.calls[0][0].salesTurn).toBeUndefined()
  })

  it('does not escalate or answer stale text for an empty turn at the cap', async () => {
    vi.stubEnv('INBOUND_REFERENCE_ACCOUNT_ID', ARGS.accountId)
    h.state.conv!.ai_reply_count = 3
    h.state.contextRows = [{ message_id: 'earlier', sender_type: 'customer', content: 'Old question' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(item => item.name)).toEqual(['project_reply_window', 'project_reply_window'])
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })
  beforeEach(() => {
    vi.stubEnv('AI_MANAGED_INTAKE_ACCOUNT_ID', ARGS.accountId)
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'manager' }))
    h.engineSendText.mockImplementation(async (args) => {
      if (args.beforeSend && !(await args.beforeSend())) throw new Error('Superseded')
      return { whatsapp_message_id: 'ack-id' }
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each(['assistant', 'no_output', 'quote_guard', 'provider_error', 'reply_limit', 'rate_limit'])(
    'routes %s once and acknowledges only after assignment',
    async (reason) => {
      if (reason === 'reply_limit') h.state.conv!.ai_reply_count = 3
      if (reason === 'rate_limit') {
        vi.spyOn(limits, 'checkRateLimit').mockReturnValueOnce({
          success: false, remaining: 0, limit: 30, reset: Date.now() + 1000,
        })
      }
      if (reason === 'provider_error') h.generateReply.mockRejectedValueOnce(new Error('Timeout'))
      if (reason === 'assistant') h.generateReply.mockResolvedValueOnce({ handoff: true, text: 'unsafe partial' })
      if (reason === 'no_output') h.generateReply.mockResolvedValueOnce({ handoff: false, text: '' })
      if (reason === 'quote_guard') h.generateReply.mockResolvedValueOnce({ handoff: false, text: 'I can quote $420.' })
      await dispatchInboundToAiReply(ARGS)
      expect(h.state.rpcCalls.map(r => r.name)).toEqual([
        'route_ai_handoff', 'claim_ai_handoff_ack', 'finish_ai_handoff_ack',
      ])
      expect(h.state.rpcCalls[0].args).toMatchObject({
        p_account: ARGS.accountId, p_conversation: ARGS.conversationId,
        p_contact: ARGS.contactId, p_inbound: ARGS.inboundMessageId, p_reason: reason,
      })
      expect(h.engineSendText).toHaveBeenCalledTimes(1)
      expect(h.engineSendText.mock.calls[0][0].text).toBe(
        'Thanks for your message. Someone from our team will get back to you.',
      )
      expect(h.state.rpcCalls[2].args).toMatchObject({ p_source: 'src-1', p_outbound: 'ack-id' })
      if (reason === 'reply_limit' || reason === 'rate_limit') expect(h.generateReply).not.toHaveBeenCalled()
    },
  )

  it('suppresses an acknowledgement when a person wins the race', async () => {
    h.state.claim = false
    h.generateReply.mockResolvedValueOnce({ handoff: true, text: '' })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(r => r.name)).toEqual(['route_ai_handoff', 'claim_ai_handoff_ack'])
  })

  it('keeps ordinary quote requests and a customer ceiling in intake', async () => {
    h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'Can quote? Below 1k?' }])
    h.generateReply.mockResolvedValue({ handoff: false, text: 'Your budget is under S$1,000. What size?' })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls.map(r => r.name)).toEqual(['claim_ai_reply_slot'])
    expect(h.engineSendText).toHaveBeenCalledOnce()
    expect(h.engineSendText.mock.calls[0][0].text).toContain('under S$1,000')
  })

  it('does not route a different workspace at the limit', async () => {
    h.state.conv!.ai_reply_count = 3
    await dispatchInboundToAiReply({ ...ARGS, accountId: 'other' })
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — typing indicator (#527)', () => {
  it('shows "typing…" on the inbound wamid before calling the LLM', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
    )
    expect(h.sendTypingIndicator).toHaveBeenCalledTimes(1)
    expect(h.sendTypingIndicator).toHaveBeenCalledWith({
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      messageId: 'wamid.inbound-1',
    })
    // Ordering: the indicator goes out while the customer waits on the
    // model, not after the reply is already generated.
    const typingOrder = h.sendTypingIndicator.mock.invocationCallOrder[0]
    const llmOrder = h.generateReply.mock.invocationCallOrder[0]
    expect(typingOrder).toBeLessThan(llmOrder)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('still sends the reply when the indicator request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.sendTypingIndicator.mockRejectedValue(new Error('Meta API error: 400'))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('typing indicator failed'),
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('still sends the reply when the WhatsApp credentials cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.loadAccountMetaCredentials.mockRejectedValue(
      new Error('WhatsApp not configured for this account'),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('skips the indicator when no inbound wamid is supplied', async () => {
    const { inboundMessageId: _omit, ...legacyArgs } = ARGS
    void _omit
    await dispatchInboundToAiReply(legacyArgs)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('does not fire when a gate short-circuits before the LLM', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('disables auto-reply, writes a summary, and does not send on handoff', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'AI agent handed off',
    )
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'agent-7',
    })
  })

  it('assigns the handoff agent only while the thread is still unassigned', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    const pause = h.state.updates.find((u) => 'ai_autoreply_disabled' in u.payload)
    const assign = h.state.updates.find((u) => 'assigned_agent_id' in u.payload)
    expect(pause?.payload).not.toHaveProperty('assigned_agent_id')
    expect(pause?.isNull).toEqual([])
    expect(assign?.payload).toEqual({ assigned_agent_id: 'agent-7' })
    expect(assign?.isNull).toEqual(['assigned_agent_id'])
  })
})
