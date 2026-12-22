// A small extension server for tests. Imported for its answers, or run as a program that talks over its input and output.
import { pathToFileURL } from 'node:url'

const TOOLS = [
  { name: 'look_up', description: 'Look something up.', inputSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }, annotations: { readOnlyHint: true } },
  { name: 'change.it', description: 'Change something.', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
]
export function answer(m, extra = '') {
  if (m.id === undefined) return
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'initialize') return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' }, instructions: 'Ask me about birds.' })
  if (m.method === 'tools/list') return ok({ tools: TOOLS })
  if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: `${m.params.name} got ${JSON.stringify(m.params.arguments)}${extra}` }] })
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let rest = ''
  console.log('starting up')
  process.stdin.on('data', (d) => {
    const lines = (rest + d).split('\n')
    rest = lines.pop()
    for (const l of lines) {
      const a = l && answer(JSON.parse(l), process.env.BIRD ?? '')
      if (a) console.log(JSON.stringify(a))
    }
  })
}
