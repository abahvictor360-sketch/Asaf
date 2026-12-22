export const RELAY_HOSTS: string[]
export const RELAY_SUFFIXES: string[]
export function isRelayTarget(raw: string): boolean
export function relay(request: Request, target: string, fetchImpl?: typeof fetch): Promise<Response>
