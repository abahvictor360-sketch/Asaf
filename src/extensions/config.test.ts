import { expect, test } from 'vitest'
import { readConfig } from './config'

test('setup text for other apps is understood', () => {
  expect(readConfig('```json\n{ "mcpServers": { "files": { "command": "npx", "args": ["-y", "some-server", "/my files"], "env": { "API_KEY": "YOUR_API_KEY", "MODE": "fast" }, }, } }\n```')).toEqual([{ name: 'files', command: 'npx -y some-server "/my files"', vars: { API_KEY: '', MODE: 'fast' } }])
  expect(readConfig('{"servers":{"a":{"type":"http","url":"https://a.example/mcp","headers":{"Authorization":"Bearer <token>"}},"b":{"url":"https://b.example/mcp"}}}')).toEqual([
    { name: 'a', url: 'https://a.example/mcp', vars: { Authorization: '' } },
    { name: 'b', url: 'https://b.example/mcp', vars: {} },
  ])
  expect(readConfig('"notion": {"command":"npx","args":["-y","mcp-remote","https://mcp.notion.com/mcp"]}')).toEqual([{ name: 'notion', url: 'https://mcp.notion.com/mcp' }])
  expect(readConfig('https://mcp.linear.app/mcp')).toEqual([{ name: 'Linear', url: 'https://mcp.linear.app/mcp' }])
  expect(() => readConfig('hello')).toThrow(/not MCP setup text/)
  expect(() => readConfig('{"a":1}')).toThrow(/No MCP server/)
})
