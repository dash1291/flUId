'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { lsGet, lsSet } from '../memory/localStorage'
import type { AgentConfig, DisplayItem } from '../types'
import { SUMMARY_PREFIX } from '../types'

// Mirrors Pi message types (client-safe — not imported from the Pi server package)
interface PiTextContent { type: 'text'; text: string }
interface PiToolCall { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
interface PiUserMessage { role: 'user'; content: string | PiTextContent[] }
interface PiAssistantMessage { role: 'assistant'; content: (PiTextContent | { type: 'thinking' } | PiToolCall)[] }
interface PiToolResultMessage { role: 'toolResult'; toolCallId: string; toolName: string; content: unknown[]; isError: boolean; timestamp: number; details?: unknown }
type PiMessage = PiUserMessage | PiAssistantMessage | PiToolResultMessage

interface PersistedState {
  piMessages: PiMessage[]
}

// Used only for restoring from localStorage — not called during active streaming
export function buildDisplayItems(messages: PiMessage[], startTrigger?: string): DisplayItem[] {
  const toolResults = new Map<string, unknown>()
  for (const msg of messages) {
    if (msg.role === 'toolResult') {
      toolResults.set(msg.toolCallId, msg.details)
    }
  }

  const items: DisplayItem[] = []
  let msgIdx = 0

  for (const msg of messages) {
    if (msg.role === 'user') {
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : (msg.content as PiTextContent[])
              .filter(b => b.type === 'text')
              .map(b => b.text)
              .join('')
      if (text.startsWith(SUMMARY_PREFIX)) {
        items.push({ kind: 'summary', id: `msg-${msgIdx}-summary`, text: text.slice(SUMMARY_PREFIX.length) })
      } else if (text && text !== startTrigger) {
        items.push({ kind: 'user_message', id: `msg-${msgIdx}-user`, text })
      }
    } else if (msg.role === 'assistant') {
      let textIdx = 0
      const exercises: DisplayItem[] = []
      for (const block of msg.content) {
        if (block.type === 'text') {
          const text = (block as PiTextContent).text
          if (text) {
            items.push({
              kind: 'assistant_text',
              id: `msg-${msgIdx}-text-${textIdx++}`,
              text,
              isStreaming: false,
            })
          }
        } else if (block.type === 'toolCall') {
          const tc = block as PiToolCall
          const submitted = toolResults.has(tc.id)
          exercises.push({
            kind: 'exercise',
            id: `msg-${msgIdx}-tool-${tc.id}`,
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.arguments,
            submitted,
            result: submitted ? toolResults.get(tc.id) : undefined,
          })
        }
      }
      items.push(...exercises)
    }
    msgIdx++
  }

  return items
}

// Items from `holdStart` on are hidden while a reply is held; arrival order is kept.
export function visibleDisplayItems(items: DisplayItem[], holdStart: number | null): DisplayItem[] {
  return holdStart === null ? items : items.slice(0, holdStart)
}

type ItemsUpdate = DisplayItem[] | ((prev: DisplayItem[]) => DisplayItem[])

// Every item update goes through this so the ref holds the latest items, not the last rendered ones.
export function applyItemsUpdate(current: DisplayItem[], update: ItemsUpdate): DisplayItem[] {
  return typeof update === 'function' ? update(current) : update
}

function makeSkipResult(item: Extract<DisplayItem, { kind: 'exercise' }>): PiToolResultMessage {
  return { role: 'toolResult', toolCallId: item.toolCallId, toolName: item.toolName, content: [{ type: 'text', text: 'Exercise skipped.' }], isError: false, timestamp: Date.now(), details: { skipped: true } }
}

function isResolved(piMessages: PiMessage[], toolCallId: string): boolean {
  return piMessages.some(m => m.role === 'toolResult' && m.toolCallId === toolCallId)
}

// A result may only be appended for a tool call that actually made it into
// history — if a turn was interrupted after the exercise rendered but before
// its assistant message was saved, appending a result would orphan it and the
// API would reject the conversation.
function hasToolCall(piMessages: PiMessage[], toolCallId: string): boolean {
  return piMessages.some(
    m => m.role === 'assistant' && m.content.some(b => b.type === 'toolCall' && (b as PiToolCall).id === toolCallId),
  )
}

function buildResultContent(toolName: string, result: unknown): string {
  const r = result as Record<string, unknown>
  switch (toolName) {
    case 'show_fill_blank':
    case 'show_translation':
      return `User submitted: "${r.answer}"`
    case 'show_multiple_choice':
      return `User selected index: ${r.selected_index}`
    case 'show_arrange':
      return `User arranged: [${(r.order as string[]).join(', ')}]`
    case 'show_pronunciation_drill':
      return `Speech-to-text heard: "${r.spoken}"`
    case 'show_flashcard':
      return `User self-rating: ${r.rating}`
    default:
      return JSON.stringify(result)
  }
}

export function useAgent(config: AgentConfig) {
  const configRef = useRef(config)
  configRef.current = config

  const piMessagesRef = useRef<PiMessage[]>([])

  const [displayItems, setDisplayItemsState] = useState<DisplayItem[]>([])
  const displayItemsRef = useRef<DisplayItem[]>([])
  const setDisplayItems = useCallback((update: ItemsUpdate) => {
    displayItemsRef.current = applyItemsUpdate(displayItemsRef.current, update)
    setDisplayItemsState(displayItemsRef.current)
  }, [])

  const [holdStart, setHoldStart] = useState<number | null>(null)
  const holdActiveRef = useRef(false)

  function releaseHold() {
    holdActiveRef.current = false
    setHoldStart(null)
  }

  function releaseIfMatches(item: DisplayItem) {
    if (holdActiveRef.current && configRef.current.holdReplyUntil?.(item)) releaseHold()
  }

  const [isStreaming, setIsStreaming] = useState(false)
  const isStreamingRef = useRef(false)

  const streamingTextIdRef = useRef<string | null>(null)
  // Message queued to send after current agent turn completes (already shown in UI)
  const pendingUserMessageRef = useRef<string | null>(null)
  // Exercise result submitted while the turn was still streaming (e.g. a widget
  // that acknowledges itself on mount); sent once the turn's messages are in.
  const pendingToolResultRef = useRef<{ toolCallId: string; toolName: string; result: unknown } | null>(null)
  const sendToolResultRef = useRef<(toolCallId: string, toolName: string, result: unknown) => void>(() => {})

  function skipPendingExercises() {
    const pending = displayItemsRef.current.filter(
      (i): i is Extract<DisplayItem, { kind: 'exercise' }> => i.kind === 'exercise' && !i.submitted,
    )
    if (pending.length === 0) return

    for (const item of pending) {
      if (!isResolved(piMessagesRef.current, item.toolCallId) && hasToolCall(piMessagesRef.current, item.toolCallId)) {
        piMessagesRef.current = [...piMessagesRef.current, makeSkipResult(item)]
      }
    }
    setDisplayItems(prev =>
      prev.map(i =>
        i.kind === 'exercise' && !i.submitted
          ? { ...i, submitted: true, result: { skipped: true } }
          : i,
      ),
    )
  }

  function finalizeTurn(newMessages: PiMessage[], withTurnComplete?: boolean) {
    const fullMessages = [...piMessagesRef.current, ...newMessages]
    piMessagesRef.current = fullMessages
    setDisplayItems(prev =>
      prev.map(i =>
        i.kind === 'assistant_text' && i.isStreaming ? { ...i, isStreaming: false } : i,
      ),
    )
    if (!configRef.current.serverHistory) {
      const key = configRef.current.persistKey
      if (key) lsSet(key, { piMessages: fullMessages } satisfies PersistedState)
      try {
        configRef.current.onConversationSave?.(fullMessages)
      } catch (err) {
        console.error('onConversationSave error:', err)
      }
    }
    if (withTurnComplete) {
      try {
        configRef.current.onTurnComplete?.(newMessages)
      } catch (err) {
        console.error('onTurnComplete error:', err)
      }
    }
  }

  const sendMessage = useCallback(async (text: string, visible: boolean, toolResult?: PiToolResultMessage, holdReply?: boolean) => {
    if (isStreamingRef.current) return
    isStreamingRef.current = true
    setIsStreaming(true)
    streamingTextIdRef.current = null
    let followUp: string | null = null

    if (visible) {
      setDisplayItems(prev => [
        ...prev,
        { kind: 'user_message', id: `user-${Date.now()}`, text },
      ])
    }

    const { endpoint, getRequestParams, serverHistory, holdReplyUntil } = configRef.current
    if (holdReply && holdReplyUntil) {
      holdActiveRef.current = true
      setHoldStart(displayItemsRef.current.length)
    }
    const params = getRequestParams()

    try {
      const extraHeaders = await configRef.current.getRequestHeaders?.()
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...extraHeaders },
        body: JSON.stringify({
          ...(serverHistory ? { toolResult } : { messages: piMessagesRef.current }),
          newMessage: text || undefined,
          ...params,
        }),
      })

      if (!response.ok || !response.body) {
        releaseHold()
        setDisplayItems(prev => [
          ...prev,
          { kind: 'error', id: `error-${Date.now()}`, details: `Request failed (${response.status})` },
        ])
        return
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          let event: Record<string, unknown>
          try {
            event = JSON.parse(line.slice(6))
          } catch {
            continue
          }

          if (event.type === 'text_delta') {
            const delta = event.delta as string
            const existingId = streamingTextIdRef.current
            if (existingId) {
              setDisplayItems(prev =>
                prev.map(item =>
                  item.kind === 'assistant_text' && item.id === existingId
                    ? { ...item, text: item.text + delta }
                    : item,
                ),
              )
            } else {
              const newId = `stream-text-${Date.now()}`
              streamingTextIdRef.current = newId
              const textItem: DisplayItem = { kind: 'assistant_text', id: newId, text: delta, isStreaming: true }
              setDisplayItems(prev => [...prev, textItem])
              releaseIfMatches(textItem)
            }
          }

          if (event.type === 'tool_call') {
            streamingTextIdRef.current = null
            try {
              configRef.current.onToolCall?.(event.toolName as string, event.args as Record<string, unknown>)
            } catch (err) {
              console.error('onToolCall error:', err)
            }
            const exerciseItem: DisplayItem = {
              kind: 'exercise',
              id: `stream-tool-${event.toolCallId}`,
              toolCallId: event.toolCallId as string,
              toolName: event.toolName as string,
              input: event.args as Record<string, unknown>,
              submitted: false,
            }
            setDisplayItems(prev => [...prev, exerciseItem])
            releaseIfMatches(exerciseItem)
          }

          // Agent paused waiting for user input — tool result will come with the next request
          if (event.type === 'paused') {
            releaseHold()
            finalizeTurn(event.messages as PiMessage[])
            followUp = pendingUserMessageRef.current
            pendingUserMessageRef.current = null
          }

          if (event.type === 'done') {
            releaseHold()
            finalizeTurn(event.messages as PiMessage[], true)
            followUp = pendingUserMessageRef.current
            pendingUserMessageRef.current = null
          }

          if (event.type === 'error') {
            console.error('Agent error:', event.message)
            releaseHold()
            streamingTextIdRef.current = null
            setDisplayItems(prev => [
              ...prev,
              { kind: 'error', id: `error-${Date.now()}`, details: String(event.message) },
            ])
          }
        }
      }
    } catch (err) {
      console.error('Stream read error:', err)
      releaseHold()
      setDisplayItems(prev => [
        ...prev,
        { kind: 'error', id: `error-${Date.now()}`, details: String(err) },
      ])
    } finally {
      releaseHold()
      isStreamingRef.current = false
      setIsStreaming(false)
      const pendingResult = pendingToolResultRef.current
      if (pendingResult) {
        pendingToolResultRef.current = null
        if (followUp) pendingUserMessageRef.current = followUp
        sendToolResultRef.current(pendingResult.toolCallId, pendingResult.toolName, pendingResult.result)
      } else if (followUp) {
        skipPendingExercises()
        sendMessage(followUp, false)
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    let restored: PiMessage[] = []
    if (configRef.current.serverHistory) {
      restored = (configRef.current.initialMessages as PiMessage[] | undefined) ?? []
    } else {
      const key = configRef.current.persistKey
      if (key) {
        const saved = lsGet<PersistedState>(key)
        restored = saved?.piMessages ?? []
      }
    }

    if (restored.length > 0) {
      piMessagesRef.current = restored
      const items = buildDisplayItems(restored, configRef.current.startTrigger)
      setDisplayItems(items)
      displayItemsRef.current = items
    } else if (configRef.current.startTrigger) {
      sendMessage(configRef.current.startTrigger, false)
    }

    return () => {
      configRef.current.onSessionEnd?.()
    }
  // sendMessage is stable (useCallback with no deps)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const sendUserMessage = useCallback(
    (text: string) => {
      if (isStreamingRef.current) {
        // Agent is mid-run (streaming text) — show message and queue it
        setDisplayItems(prev => [
          ...prev,
          { kind: 'user_message', id: `user-${Date.now()}`, text },
        ])
        pendingUserMessageRef.current = text
        return
      }

      // Not streaming — skip any pending exercises by writing results directly to piMessages.
      skipPendingExercises()
      sendMessage(text, true)
    },
    [sendMessage],
  )

  const submitExerciseResult = useCallback((toolCallId: string, result: unknown) => {
    const item = displayItemsRef.current.find(
      i => i.kind === 'exercise' && i.toolCallId === toolCallId,
    )

    setDisplayItems(prev =>
      prev.map(i =>
        i.kind === 'exercise' && i.toolCallId === toolCallId
          ? { ...i, submitted: true, result }
          : i,
      ),
    )

    if (!item || item.kind !== 'exercise') return

    configRef.current.onExerciseResult?.(item.toolName, item.input, result)

    // The tool call only enters history when the turn's final event arrives, so
    // a result submitted mid-stream is held until then.
    if (isStreamingRef.current) {
      pendingToolResultRef.current = { toolCallId, toolName: item.toolName, result }
      return
    }
    sendToolResult(toolCallId, item.toolName, result)
  }, [sendMessage])

  const sendToolResult = useCallback((toolCallId: string, toolName: string, result: unknown) => {
    if (isResolved(piMessagesRef.current, toolCallId)) return

    if (!hasToolCall(piMessagesRef.current, toolCallId)) {
      console.warn('Discarding exercise result — tool call missing from history:', toolCallId)
      return
    }

    const toolResultMessage: PiToolResultMessage = {
      role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text: configRef.current.formatResult?.(toolName, result) ?? buildResultContent(toolName, result) }], isError: false, timestamp: Date.now(), details: result,
    }
    piMessagesRef.current = [...piMessagesRef.current, toolResultMessage]
    // Empty string is falsy — server calls agent.continue() instead of agent.prompt().
    // In server-history mode the result is sent as a delta; otherwise it rides in piMessages.
    sendMessage('', false, configRef.current.serverHistory ? toolResultMessage : undefined, true)
  }, [sendMessage])
  sendToolResultRef.current = sendToolResult

  return { displayItems: visibleDisplayItems(displayItems, holdStart), isStreaming, sendUserMessage, submitExerciseResult }
}
