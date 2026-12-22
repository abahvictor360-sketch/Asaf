import { FolderOpen, Play, Plus, RotateCcw, X, Zap } from 'lucide-react'
import { useState } from 'react'
import { isNative, platform } from '../lib/platform'
import { errorText } from '../lib/util'
import type { ChatMessage, ToolCall } from '../providers/types'
import { useChats } from '../store/chats'
import { findProvider, resolveChat, useSettings } from '../store/settings'
import { taskDoing } from '../tasks/tasks'
import { canPickFolder, pickFolder, type FolderRef } from '../workspace/folder'
import { MenuButton } from './App'
import { Asking, Composer, ConnectFirst, CopyButton, Message, ModelPicker, Ran, Spinner, useStickToEnd } from './bits'

const IDEAS =
  platform === 'desktop'
    ? ['Sort my Downloads folder by type', 'Find the ten largest files in my home folder', 'Rename my screenshots by the date they were taken', 'Tell me what is slowing this computer down']
    : platform === 'android'
      ? ['Wake me at 6:30 on weekdays', 'Add lunch with Ada on Friday at 1 to my calendar', 'Write a WhatsApp message to say I am running late', 'Sort the files in my folder by type']
      : platform === 'ios'
        ? ['Remind me to call the bank tomorrow at 9', 'Add lunch with Ada on Friday at 1 to my calendar', 'Write a message to say I am running late', 'Sort the files in my folder by type']
        : ['Sort the files in my folder by type', 'Summarise the documents in my folder', 'Write an email to say I am running late']

export function ChatView() {
  const s = useSettings()
  const { list, current, running, activity, asking, send, resume, retry, stop, open, setFree } = useChats()
  const [task, setTask] = useState(false)
  const [folder, setFolder] = useState<FolderRef>()
  const [error, setError] = useState('')
  const convo = list.find((c) => c.id === current)
  const model = resolveChat(s, s.chatModel)
  const busy = !!current && !!running[current]
  const question = current ? asking[current] : undefined
  const last = convo?.messages.at(-1)
  const stick = useStickToEnd(question ?? convo?.messages, current)
  const doing = !!convo?.task || (!convo && task)
  const paused = !busy && !!last && (last.role === 'tool' || last.auto)

  const attempt = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const go = (text: string, files: Parameters<typeof send>[1]) => void attempt(() => send(text, files, model!, task ? { folder } : undefined))
  const shown = (m: ChatMessage) => m.role !== 'tool' && !m.auto && (m === last || m.role === 'user' || m.text || m.error || (convo?.task && !!m.toolCalls?.length))

  return (
    <div className="page">
      <header className="top">
        <MenuButton />
        <h1>{convo?.title ?? (task ? 'New task' : 'New chat')}</h1>
        {convo && <button className="icon" aria-label="New chat" title="New chat" onClick={() => (setError(''), open(null))}><Plus size={20} /></button>}
      </header>
      {!model && !convo ? (
        <ConnectFirst offline what="Asaf talks to AI services with your own key. Add one from OpenAI, Anthropic, Google, DeepSeek, OpenRouter or others, and every model it unlocks appears here." />
      ) : (
        <>
          <div className="scroller" {...stick}>
            <div className="thread">
              {!convo && (
                <div className="hello">
                  <div className="seg left" role="group" aria-label="What to start">
                    <button aria-pressed={!task} onClick={() => setTask(false)}>Chat</button>
                    <button aria-pressed={task} onClick={() => setTask(true)}>Task</button>
                  </div>
                  {task ? (
                    <>
                      <h2>What should I do?</h2>
                      <p>{platform === 'desktop' ? 'Give Asaf a job on this computer. It works with your files and runs commands, and asks you before anything that makes a change.' : isNative ? 'Give Asaf a job on this device. It can work on files in a folder you choose, open apps and links, and prepare messages, events and alarms.' : 'Give Asaf a job. In a browser it can work on files in a folder you choose, open links and prepare messages. The desktop and phone apps can do more.'}{isNative && ' You can leave the app while it works.'}</p>
                      <div className="where">
                        {folder ? <><span><FolderOpen size={17} /> {folder.path ?? folder.name}</span><button className="icon" aria-label="Do not use this folder" title="Do not use this folder" onClick={() => setFolder(undefined)}><X size={16} /></button></> : canPickFolder && <button className="secondary" onClick={() => void attempt(async () => setFolder((await pickFolder('Choose a folder for this task')) ?? undefined))}><FolderOpen size={17} /> {platform === 'desktop' ? 'Work in one folder only' : 'Choose a folder'}</button>}
                      </div>
                      <div className="ideas">{IDEAS.map((t) => <button key={t} onClick={() => go(t, [])}>{t}</button>)}</div>
                    </>
                  ) : (
                    <><h2>What would you like to know?</h2><p>Ask a question, or attach pictures, PDFs and text files.</p></>
                  )}
                </div>
              )}
              {convo?.messages.filter(shown).map((m) => (
                <Message key={m.id} m={m} live={busy && m === last}>
                  {convo.task && m.toolCalls?.map((c) => <Ran key={c.id} command={step(c)} result={convo.messages[convo.messages.indexOf(m) + 1]?.toolResults?.find((r) => r.callId === c.id)} />)}
                  {!(busy && m === last) && m.role === 'assistant' && !m.toolCalls?.length && (
                    <footer>
                      <span>{m.provider === 'local' ? (s.local.find((x) => x.id === m.model)?.name ?? 'Offline model') : m.model}{m.provider && ` · ${findProvider(m.provider)?.name ?? m.provider}`}</span>
                      {m.text && <CopyButton text={m.text} />}
                      {/* Doing a task again would repeat what it already did. */}
                      {m === last && model && !convo.task && <button className="text" onClick={() => void retry(model)}><RotateCcw size={14} /> Try again</button>}
                    </footer>
                  )}
                </Message>
              ))}
              {question ? <Asking a={question} /> : busy && (convo?.task || last?.role === 'tool' || last?.toolCalls) && <p className="activity" aria-live="polite"><Spinner /> {(current && activity[current]) || 'Working'}</p>}
              {(paused || (convo?.task && !busy && last?.error)) && model && <button className="secondary" onClick={() => void resume(model)}><Play size={15} /> Continue</button>}
              {error && <p className="err" role="alert">{error}</p>}
            </div>
          </div>
          {convo?.free && <p className="auto"><Zap size={15} /> This task runs without asking. <button className="text" onClick={() => setFree(convo.id, false)}>Ask me again</button></p>}
          {model ? (
            <Composer placeholder={doing ? 'Say what to do' : 'Ask anything'} busy={busy} onStop={() => current && stop(current)} onSend={go}>
              <ModelPicker value={model} onChange={(chatModel) => s.update({ chatModel })} />
            </Composer>
          ) : (
            <p className="note">Add an API key in Settings to continue this chat.</p>
          )}
        </>
      )}
    </div>
  )
}

const step = (c: ToolCall) => (c.name === 'run_command' ? String(c.args.command) : taskDoing(c.name, c.args))
