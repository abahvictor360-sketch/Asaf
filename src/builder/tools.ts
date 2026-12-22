import type { ToolCall, ToolDef, ToolResult } from '../providers/types'
import type { Files } from '../store/projects'
import { checkPreview } from './runner'

export const BUILDER_SYSTEM = `You are the app builder inside Asaf. You build complete, working web apps for the user by writing files, and the user watches them run in a live preview.

How the preview works:
- It opens index.html. Local .js, .jsx, .ts, .tsx, .css and .json files are compiled in the browser. There is no Node.js server, terminal, or package install step.
- Import npm packages by name (for example: import { useState } from 'react'). They load from the esm.sh CDN. Add a package.json with a "dependencies" section when a specific version matters.
- CDN script tags work in index.html.
- localStorage works while the preview is open but is cleared when it reloads. In the exported app it persists normally.
- No server-side code runs. When a request needs a backend, build the front end with realistic sample data and say plainly what a real backend would have to do.
- Never write real API keys or passwords into files.

How to work:
- Choose the simplest structure that fits. A small app can be index.html, styles.css and app.js. Use React with .jsx or .tsx files when the interface has real state.
- Make every button, form and link work. Do not leave placeholders, TODOs or "coming soon" sections.
- Design for phones, tablets and desktops at once: fluid layouts, touch targets of at least 44px, readable type. Give each app a look that suits its subject.
- Read a file before you edit it if you have not seen its current contents. Use edit_file for small changes and write_file for new files or rewrites.
- After changing code, call check_preview and fix any errors it reports before you finish.
- Finish with one to three plain sentences: what you built or changed, and anything the user should know. Do not paste code into the chat.`

const str = (description: string) => ({ type: 'string', description })
const def = (name: string, description: string, properties: ToolDef['parameters']['properties'] = {}): ToolDef => ({
  name,
  description,
  parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
})

export const TOOLS: ToolDef[] = [
  def('list_files', 'List every file in the project with its size.'),
  def('read_file', 'Read one file.', { path: str('File path, e.g. src/App.jsx') }),
  def('write_file', 'Create a file, or replace all of its contents.', { path: str('File path, e.g. src/App.jsx'), content: str('The complete file contents') }),
  def('edit_file', 'Replace one exact piece of text in a file. The text must appear exactly once.', { path: str('File path'), old_text: str('Exact text to find, with enough surrounding lines to be unique'), new_text: str('Text to put in its place') }),
  def('delete_file', 'Delete a file.', { path: str('File path') }),
  def('check_preview', 'Run the app and report errors, console output, and the text visible on the page.'),
]

export function cleanPath(raw: string): string {
  const parts: string[] = []
  for (const p of raw.trim().replace(/\\/g, '/').split('/')) {
    if (!p || p === '.') continue
    if (p === '..') throw new Error('Paths cannot leave the project folder.')
    parts.push(p)
  }
  if (!parts.length) throw new Error('A file path is required.')
  return parts.join('/')
}

export async function runTool(call: ToolCall, files: Files): Promise<{ result: ToolResult; files?: Files; path?: string }> {
  const ok = (output: string, more: { files?: Files; path?: string } = {}) => ({ result: { callId: call.id, name: call.name, output }, ...more })
  try {
    if ('__invalid' in call.args) throw new Error('The tool input was not valid JSON. Send the call again.')
    const tool = TOOLS.find((t) => t.name === call.name)
    if (!tool) throw new Error(`There is no tool called ${call.name}.`)
    for (const k of tool.parameters.required) if (typeof call.args[k] !== 'string') throw new Error(`"${k}" is missing or is not text.`)
    const a = call.args as Record<string, string>
    const path = 'path' in tool.parameters.properties ? cleanPath(a.path) : ''
    const existing = path && Object.hasOwn(files, path) ? files[path] : undefined
    switch (call.name) {
      case 'list_files':
        return ok(Object.entries(files).map(([p, c]) => `${p} (${c.length} characters)`).join('\n') || 'The project is empty.')
      case 'read_file':
        if (existing === undefined) throw new Error(`${path} does not exist.`)
        return ok(existing.startsWith('data:') ? '(binary file)' : existing || '(empty file)')
      case 'write_file':
        return ok(`Saved ${path}.`, { files: { ...files, [path]: a.content }, path })
      case 'edit_file': {
        if (existing === undefined) throw new Error(`${path} does not exist.`)
        const n = a.old_text ? existing.split(a.old_text).length - 1 : 0
        if (n !== 1) throw new Error(n === 0 ? 'old_text was not found. Read the file and copy the text exactly.' : `old_text appears ${n} times. Include more surrounding text so it is unique.`)
        return ok(`Edited ${path}.`, { files: { ...files, [path]: existing.replace(a.old_text, () => a.new_text) }, path })
      }
      case 'delete_file': {
        if (existing === undefined) throw new Error(`${path} does not exist.`)
        const { [path]: _, ...rest } = files
        return ok(`Deleted ${path}.`, { files: rest, path })
      }
      default:
        return ok(await checkPreview(files))
    }
  } catch (e) {
    return { result: { callId: call.id, name: call.name, output: e instanceof Error ? e.message : String(e), isError: true } }
  }
}
