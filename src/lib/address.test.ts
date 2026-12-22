import { expect, it } from 'vitest'
import { toAddress } from './address'

it('reads what people type in an address bar', () => {
  const cases: [string, string][] = [
    ['3000', 'http://localhost:3000/'],
    [':5173/about', 'http://localhost:5173/about'],
    ['localhost:8080/a?b=1', 'http://localhost:8080/a?b=1'],
    ['192.168.1.20:5173', 'http://192.168.1.20:5173/'],
    ['my-mac.local:3000', 'http://my-mac.local:3000/'],
    ['10.example.com', 'https://10.example.com/'],
    ['example.com', 'https://example.com/'],
    ['example.com:8443/x', 'https://example.com:8443/x'],
    ['http://example.com', 'http://example.com/'],
    ['cat pictures', 'https://duckduckgo.com/?q=cat%20pictures'],
    ['bakery', 'https://duckduckgo.com/?q=bakery'],
    ['file:///etc/passwd', 'https://duckduckgo.com/?q=file%3A%2F%2F%2Fetc%2Fpasswd'],
    ['javascript:alert(1)', 'https://duckduckgo.com/?q=javascript%3Aalert(1)'],
  ]
  for (const [typed, want] of cases) expect(toAddress(typed), typed).toBe(want)
})
