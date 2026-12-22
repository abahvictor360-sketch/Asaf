import { HttpError } from '../lib/transport'
import { errorText, isAbort } from '../lib/util'
import { runChat } from '../providers'
import type { ChatMessage, ChatRequest, ChatResult } from '../providers/types'
import { findProvider, useSettings } from '../store/settings'

/** Turns that failed with nothing to show are kept on screen but not sent back. */
export const sendable = (m: ChatMessage) => m.role !== 'assistant' || !!m.text || !!m.toolCalls?.length || !!m.raw

const STOP_NOTE: Partial<Record<ChatResult['stop'], string>> = {
  length: 'The reply hit the model’s length limit and was cut short. Ask it to continue.',
  refusal: 'The model declined to answer this.',
}

/** Run one model turn, painting it into `msg` as it streams. Never throws: failures land in msg.error. */
export async function streamTurn(
  req: Omit<ChatRequest, 'onText' | 'onReasoning' | 'onTool'> & Partial<Pick<ChatRequest, 'onTool'>>,
  msg: ChatMessage,
  update: (m: ChatMessage) => void,
): Promise<{ msg: ChatMessage; result?: ChatResult; /** The connection was lost, rather than refused. */ dropped?: boolean }> {
  const def = findProvider(req.model.provider)
  let frame = 0
  const paint = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0
      update({ ...msg })
    })
  }
  try {
    if (!def) throw new Error('This provider is no longer connected.')
    const result = await runChat(def, useSettings.getState().keys[def.id] ?? '', {
      ...req,
      onText: (d) => ((msg.text += d), paint()),
      onReasoning: (d) => ((msg.reasoning = (msg.reasoning ?? '') + d), paint()),
      onTool: req.onTool ?? (() => {}),
    })
    cancelAnimationFrame(frame)
    // A declined turn has no usable provider record to replay.
    const keepRaw = result.raw && result.stop !== 'refusal' && result.stop !== 'length'
    msg = { ...msg, text: result.text, reasoning: result.reasoning || msg.reasoning, ...(result.toolCalls.length ? { toolCalls: result.toolCalls } : {}), ...(keepRaw ? { raw: { format: def.chat!, provider: def.id, data: result.raw } } : {}), error: STOP_NOTE[result.stop] ?? (result.text || result.toolCalls.length ? undefined : 'The model sent an empty reply.') }
    update(msg)
    return { msg, result }
  } catch (e) {
    cancelAnimationFrame(frame)
    msg = { ...msg, error: isAbort(e) || req.signal.aborted ? 'Stopped.' : errorText(e) }
    update(msg)
    return { msg, dropped: !!def && !isAbort(e) && !req.signal.aborted && !(e instanceof HttpError) }
  }
}
