// Prefix marking a synthetic message that holds a compaction summary of
// earlier turns. Shared by the server (which writes it) and the client (which
// detects it to render a summary note instead of a user bubble).
export const SUMMARY_PREFIX = 'Summary of earlier conversation:\n\n'

// UI display items

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DisplayItem =
  | { kind: 'user_message'; id: string; text: string }
  | { kind: 'assistant_text'; id: string; text: string; isStreaming: boolean }
  | { kind: 'summary'; id: string; text: string }
  | { kind: 'error'; id: string; details: string }
  | {
      kind: 'exercise'
      id: string
      toolCallId: string
      toolName: string
      input: Record<string, unknown>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      result?: any
      submitted: boolean
    }

// Component registry — maps tool names to React components

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface ExerciseComponentProps<TInput = any, TResult = any> {
  input: TInput
  submitted: boolean
  result?: TResult
  /** Id of the tool call this card renders. */
  toolCallId?: string
  onSubmit: (result: TResult) => void
}

export type ExerciseComponent = React.ComponentType<ExerciseComponentProps>

export type ComponentRegistry = Record<string, ExerciseComponent>

export function isSkipped(result?: unknown): boolean {
  return typeof result === 'object' && result !== null && (result as Record<string, unknown>).skipped === true
}

// Agent config passed to useAgent

export interface AgentConfig {
  endpoint: string
  getRequestParams: () => Record<string, unknown>
  startTrigger?: string
  /**
   * Extra headers for each request, read at send time so a refreshed token is
   * picked up. Merged over the default Content-Type header.
   */
  getRequestHeaders?: () => Record<string, string> | Promise<Record<string, string>>
  persistKey?: string
  /**
   * When true, the server holds the conversation history: requests send only
   * the new delta (`newMessage` / `toolResult`), and local persistence
   * (`persistKey`, `onConversationSave`) is skipped.
   */
  serverHistory?: boolean
  /**
   * Initial conversation used to rebuild the display on mount when
   * `serverHistory` is true. Ignored otherwise (localStorage is used instead).
   */
  initialMessages?: unknown[]
  onExerciseResult?: (
    toolName: string,
    input: Record<string, unknown>,
    result: unknown,
  ) => void
  /**
   * Writes the text the model reads as a widget's tool result. Return
   * undefined to fall back to the built-in text for that tool.
   */
  formatResult?: (toolName: string, result: unknown) => string | undefined
  /** Called when the agent shows a widget, including ones that need no answer. */
  onToolCall?: (toolName: string, input: Record<string, unknown>) => void
  /**
   * When set, items added during a turn that sends an exercise result are
   * hidden until an item for which this returns true arrives, or the turn
   * ends; then all of them show, in arrival order. Turns started by a user
   * message or `startTrigger` are never held. `onToolCall` still fires when
   * the event arrives.
   */
  holdReplyUntil?: (item: DisplayItem) => boolean
  onTurnComplete?: (newMessages: unknown[]) => void
  onConversationSave?: (fullMessages: unknown[]) => void
  onSessionEnd?: () => void
}
