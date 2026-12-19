import { describe, expect, it } from 'vitest'
import { buildDisplayItems } from '../src/hooks/useAgent'

const text = (t: string) => ({ type: 'text' as const, text: t })
const call = (id: string) => ({ type: 'toolCall' as const, id, name: 'show_fill_blank', arguments: {} })
const kinds = (items: { kind: string }[]) => items.map(i => i.kind)

describe('buildDisplayItems ordering', () => {
  it('puts the text before the exercise when the model emits the tool call first', () => {
    const items = buildDisplayItems([{ role: 'assistant', content: [call('a'), text('Welcome back')] }])
    expect(kinds(items)).toEqual(['assistant_text', 'exercise'])
  })

  it('keeps text then tool call as is', () => {
    const items = buildDisplayItems([{ role: 'assistant', content: [text('Welcome back'), call('a')] }])
    expect(kinds(items)).toEqual(['assistant_text', 'exercise'])
  })

  it('does not reorder across messages', () => {
    const items = buildDisplayItems([
      { role: 'assistant', content: [call('a'), text('one')] },
      { role: 'assistant', content: [call('b'), text('two')] },
    ])
    expect(items.map(i => (i.kind === 'assistant_text' ? i.text : i.kind === 'exercise' ? i.toolCallId : ''))).toEqual(['one', 'a', 'two', 'b'])
  })
})
