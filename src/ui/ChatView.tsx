import { Plus, RotateCcw } from 'lucide-react'
import { useChats } from '../store/chats'
import { resolveChat, useSettings } from '../store/settings'
import { MenuButton } from './App'
import { Composer, ConnectFirst, CopyButton, Message, ModelPicker, useStickToEnd } from './bits'
import { findProvider } from '../store/settings'

export function ChatView() {
  const s = useSettings()
  const { list, current, running, send, retry, stop, open } = useChats()
  const convo = list.find((c) => c.id === current)
  const model = resolveChat(s, s.chatModel)
  const busy = !!current && !!running[current]
  const last = convo?.messages.at(-1)
  const stick = useStickToEnd(convo?.messages, current)

  return (
    <div className="page">
      <header className="top">
        <MenuButton />
        <h1>{convo?.title ?? 'New chat'}</h1>
        {convo && <button className="icon" aria-label="New chat" title="New chat" onClick={() => open(null)}><Plus size={20} /></button>}
      </header>
      {!model && !convo ? (
        <ConnectFirst what="Asaf talks to AI services with your own key. Add one from OpenAI, Anthropic, Google, DeepSeek, OpenRouter or others, and every model it unlocks appears here." />
      ) : (
        <>
          <div className="scroller" {...stick}>
            <div className="thread">
              {!convo && <div className="hello"><h2>What would you like to know?</h2><p>Ask a question, or attach pictures, PDFs and text files.</p></div>}
              {convo?.messages.filter((m) => m.role !== 'tool' && !m.auto && (m === last || m.role === 'user' || m.text || m.error)).map((m) => (
                <Message key={m.id} m={m} live={busy && m === last}>
                  {!(busy && m === last) && m.role === 'assistant' && (
                    <footer>
                      <span>{m.model}{m.provider && ` · ${findProvider(m.provider)?.name ?? m.provider}`}</span>
                      {m.text && <CopyButton text={m.text} />}
                      {m === last && model && <button className="text" onClick={() => void retry(model)}><RotateCcw size={14} /> Try again</button>}
                    </footer>
                  )}
                </Message>
              ))}
            </div>
          </div>
          {model ? (
            <Composer placeholder="Ask anything" busy={busy} onStop={() => current && stop(current)} onSend={(t, f) => void send(t, f, model)}>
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
