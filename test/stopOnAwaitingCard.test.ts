import { describe, expect, it } from 'vitest'
import { createAssistantMessageEventStream, Type } from '@earendil-works/pi-ai'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { createAgent, turnMessages } from '../src/server/createAgentRoute'

const usage = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

function assistant(content: unknown[], stopReason: string) {
  return { role: 'assistant', content, api: 'x', provider: 'x', model: 'x', usage, stopReason, timestamp: 0 }
}

function scriptedStream(responses: unknown[][]) {
  let calls = 0
  const streamFn = () => {
    const content = responses[Math.min(calls, responses.length - 1)]
    calls++
    const stream = createAssistantMessageEventStream()
    const message = assistant(content, content.some((c: any) => c.type === 'toolCall') ? 'toolUse' : 'stop')
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: message } as never)
      stream.push({ type: 'done', reason: message.stopReason, message } as never)
    })
    return stream
  }
  return { streamFn, calls: () => calls }
}

const call = (id: string, name: string) => ({ type: 'toolCall', id, name, arguments: {} })

const record: AgentTool<any> = {
  name: 'record', label: 'record', description: 'record', parameters: Type.Object({}),
  execute: async () => ({ content: [{ type: 'text', text: 'recorded' }], details: {} }),
}
const card: AgentTool<any> = {
  name: 'card', label: 'card', description: 'card', parameters: Type.Object({}),
  execute: async (id: string) => ({
    content: [{ type: 'text', text: 'Awaiting' }], details: { __awaiting: id }, terminate: true,
  }),
}

async function run(tools: AgentTool<any>[], responses: unknown[][]) {
  const { streamFn, calls } = scriptedStream(responses)
  const agent = createAgent({
    initialState: { model: { api: 'x', provider: 'x', id: 'x' } as never, systemPrompt: '', tools, messages: [] },
    streamFn: streamFn as never,
  })
  await agent.prompt({ role: 'user', content: 'hi', timestamp: 0 } as never)
  const results = agent.state.messages.filter((m: any) => m.role === 'toolResult') as any[]
  return { calls: calls(), results, messages: agent.state.messages }
}

describe('createAgent', () => {
  it('ends the loop after one model call when a batch holds a non-terminating tool and an awaiting card', async () => {
    const { calls, results } = await run(
      [record, card],
      [[call('a', 'record'), call('b', 'card')], [{ type: 'text', text: 'unexpected' }]],
    )
    expect(calls).toBe(1)
    expect(results.map(r => r.toolCallId)).toEqual(['a', 'b'])
    expect(results[1].details.__awaiting).toBe('b')
  })

  it('continues after a batch of non-terminating tools only', async () => {
    const { calls } = await run([record, card], [[call('a', 'record')], [{ type: 'text', text: 'done' }]])
    expect(calls).toBe(2)
  })

  it('stops after a batch holding only an awaiting card', async () => {
    const { calls, results } = await run([record, card], [[call('b', 'card')], [{ type: 'text', text: 'unexpected' }]])
    expect(calls).toBe(1)
    expect(results).toHaveLength(1)
  })

  it('keeps the result of a tool that follows the awaiting card when saving the paused turn', async () => {
    const { messages } = await run([record, card], [[call('b', 'card'), call('a', 'record')]])
    const saved = turnMessages(messages as never) as any[]
    const ids = saved.filter(m => m.role === 'toolResult').map(m => m.toolCallId)
    expect(ids).toEqual(['a'])
  })
})
