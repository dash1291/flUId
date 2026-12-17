import { describe, expect, it } from 'vitest'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { answeredToolCallIdOf } from '../src/server/createAgentRoute'
import { ComponentHost } from '../src/ui/ComponentHost'

describe('answeredToolCallIdOf', () => {
  it('returns the id of the answered tool call', () => {
    const m = { role: 'toolResult', toolCallId: 'call_1', toolName: 'x', content: [] } as unknown as AgentMessage
    expect(answeredToolCallIdOf(m)).toBe('call_1')
  })

  it('is undefined when the learner typed a message', () => {
    expect(answeredToolCallIdOf(undefined)).toBeUndefined()
  })
})

describe('ComponentHost', () => {
  it('passes the tool call id to the component', () => {
    const Card = () => null
    const el = ComponentHost({
      item: { kind: 'exercise', toolCallId: 'call_7', toolName: 'card', input: {}, submitted: false } as never,
      registry: { card: Card } as never,
      onSubmit: () => {},
    }) as { props: { toolCallId?: string } }
    expect(el.props.toolCallId).toBe('call_7')
  })
})
