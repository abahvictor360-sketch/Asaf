/** Read a server-sent event stream, yielding the data of each event. */
export async function* sse(res: Response): AsyncGenerator<string> {
  if (!res.body) return
  const reader = res.body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader()
  let buf = ''
  let data: string[] = []
  const take = (line: string): string | undefined => {
    if (line === '') {
      if (!data.length) return
      const out = data.join('\n')
      data = []
      return out
    }
    if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5))
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buf += value ?? ''
      const lines = buf.split(/\r\n|\n|\r(?!$)/)
      buf = lines.pop()!
      for (const l of lines) {
        const ev = take(l)
        if (ev !== undefined) yield ev
      }
      if (done) break
    }
    if (buf) take(buf.replace(/\r$/, ''))
    const last = take('')
    if (last !== undefined) yield last
  } finally {
    reader.cancel().catch(() => {})
  }
}
