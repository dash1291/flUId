// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useAgent } from '../src/hooks/useAgent'
import type { AgentConfig } from '../src/types'

function sseResponse(events: Record<string, unknown>[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n`))
      controller.close()
    },
  })
  return new Response(body, { status: 200 })
}

const doneEvents = () => [{ type: 'done', messages: [] }]

function baseConfig(extra: Partial<AgentConfig> = {}): AgentConfig {
  return {
    endpoint: '/api/agent',
    getRequestParams: () => ({}),
    serverHistory: true,
    ...extra,
  }
}

describe('useAgent request', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn(async () => sseResponse(doneEvents()))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('sends POST with only the Content-Type header when no getRequestHeaders is set', async () => {
    const { result } = renderHook(() => useAgent(baseConfig()))
    await act(async () => {
      result.current.sendUserMessage('hi')
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
  })

  it('merges headers returned by getRequestHeaders', async () => {
    const { result } = renderHook(() =>
      useAgent(baseConfig({ getRequestHeaders: () => ({ Authorization: 'Bearer a' }) })),
    )
    await act(async () => {
      result.current.sendUserMessage('hi')
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer a',
    })
  })

  it('calls the getter on every send without a remount', async () => {
    let token = 'a'
    const { result } = renderHook(() =>
      useAgent(baseConfig({ getRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) })),
    )
    await act(async () => {
      result.current.sendUserMessage('one')
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    token = 'b'
    await act(async () => {
      result.current.sendUserMessage('two')
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer a')
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer b')
  })

  it('awaits an async getter', async () => {
    const { result } = renderHook(() =>
      useAgent(
        baseConfig({
          getRequestHeaders: async () => {
            await new Promise(r => setTimeout(r, 10))
            return { Authorization: 'Bearer async' }
          },
        }),
      ),
    )
    await act(async () => {
      result.current.sendUserMessage('hi')
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer async')
  })

  it('ends the turn with an error item when the getter throws, then a later send works', async () => {
    let fail = true
    const { result } = renderHook(() =>
      useAgent(
        baseConfig({
          getRequestHeaders: () => {
            if (fail) throw new Error('no token')
            return { Authorization: 'Bearer ok' }
          },
        }),
      ),
    )
    await act(async () => {
      result.current.sendUserMessage('hi')
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(fetchMock).not.toHaveBeenCalled()
    const errorItem = result.current.displayItems.find(i => i.kind === 'error')
    expect(errorItem).toBeDefined()
    expect(errorItem && 'details' in errorItem && errorItem.details).toContain('no token')

    fail = false
    await act(async () => {
      result.current.sendUserMessage('again')
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer ok')
  })

  it('turns a text_delta then done stream into the assistant text item', async () => {
    fetchMock.mockImplementation(async () =>
      sseResponse([
        { type: 'text_delta', delta: 'Hel' },
        { type: 'text_delta', delta: 'lo' },
        { type: 'done', messages: [] },
      ]),
    )
    const { result } = renderHook(() => useAgent(baseConfig()))
    await act(async () => {
      result.current.sendUserMessage('hi')
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    const text = result.current.displayItems.find(i => i.kind === 'assistant_text')
    expect(text).toMatchObject({ kind: 'assistant_text', text: 'Hello', isStreaming: false })
  })
})
