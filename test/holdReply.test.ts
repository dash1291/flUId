import { describe, expect, it } from 'vitest'
import { applyItemsUpdate, visibleDisplayItems } from '../src/hooks/useAgent'
import type { DisplayItem } from '../src/types'

const prev: DisplayItem = { kind: 'assistant_text', id: 'prev', text: 'earlier', isStreaming: false }
const text: DisplayItem = { kind: 'assistant_text', id: 'text', text: 'comment', isStreaming: true }
const card: DisplayItem = {
  kind: 'exercise', id: 'card', toolCallId: 'c', toolName: 'show_x', input: {}, submitted: false,
}
const verdict: DisplayItem = {
  kind: 'exercise', id: 'verdict', toolCallId: 'v', toolName: 'record', input: {}, submitted: false,
}
const isVerdict = (i: DisplayItem) => i.kind === 'exercise' && i.toolName === 'record'

// Mirrors the hook: a hold is a start index, cleared when an appended item matches.
function run(arrivals: DisplayItem[], holdStart: number | null) {
  let items: DisplayItem[] = [prev]
  let hold = holdStart
  for (const item of arrivals) {
    items = [...items, item]
    if (hold !== null && isVerdict(item)) hold = null
  }
  return { items, hold }
}

describe('visibleDisplayItems', () => {
  it('shows everything when no hold is set', () => {
    expect(visibleDisplayItems([prev, text, card], null)).toEqual([prev, text, card])
  })

  it('hides items from the hold start on and keeps earlier ones', () => {
    expect(visibleDisplayItems([prev, text, card], 1)).toEqual([prev])
  })

  it('releases all in arrival order when a match arrives after text and a card', () => {
    const { items, hold } = run([text, card, verdict], 1)
    expect(visibleDisplayItems(items, hold).map(i => i.id)).toEqual(['prev', 'text', 'card', 'verdict'])
  })

  it('releases when the match arrives before the text, keeping order', () => {
    const { items, hold } = run([verdict, text], 1)
    expect(visibleDisplayItems(items, hold).map(i => i.id)).toEqual(['prev', 'verdict', 'text'])
  })

  it('stays hidden with no match until the turn ends', () => {
    const { items, hold } = run([text, card], 1)
    expect(visibleDisplayItems(items, hold).map(i => i.id)).toEqual(['prev'])
    expect(visibleDisplayItems(items, null).map(i => i.id)).toEqual(['prev', 'text', 'card'])
  })
})

describe('applyItemsUpdate', () => {
  it('applies queued updaters in order so the hold start counts items not yet rendered', () => {
    let latest: DisplayItem[] = [prev]
    latest = applyItemsUpdate(latest, items => [...items, text])
    latest = applyItemsUpdate(latest, items => [...items, card])
    expect(latest.length).toBe(3)
    expect(visibleDisplayItems([...latest, verdict], latest.length)).toEqual([prev, text, card])
  })

  it('replaces the items when given an array', () => {
    expect(applyItemsUpdate([prev], [card])).toEqual([card])
  })
})
