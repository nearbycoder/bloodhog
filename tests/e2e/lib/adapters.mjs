// The ways to ask bloodhog something. Each takes an operation and JSON arguments and gives the text or
// the JSON answer.
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as HttpV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport as StdioV1 } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Client as ClientV2, StreamableHTTPClientTransport as HttpV2 } from '@modelcontextprotocol/client'
import { StdioClientTransport as StdioV2 } from '@modelcontextprotocol/client/stdio'
import { BIN, plainEnv } from './server.mjs'

const POSITIONAL = { query: ['kind'], events: ['site'], sites: ['site'], sites_write: ['action', 'site'], flags: ['flag'], flags_write: ['action', 'flag'], issues_write: ['site', 'fingerprint'], trace: ['site', 'fingerprint'], sourcemaps: ['site'], sourcemaps_write: ['action', 'site'] }
/** Lists that hold commas inside one item, so the option is repeated. */
const REPEATED = new Set(['where', 'goals'])

/** The same arguments as a command line. */
export function commandLine(op, args) {
  const out = [op.replaceAll('_', '-')]
  for (const name of POSITIONAL[op] ?? []) if (args[name] !== undefined) out.push(args[name])
  for (const [name, value] of Object.entries(args)) {
    if ((POSITIONAL[op] ?? []).includes(name)) continue
    const flag = `--${name.replaceAll('_', '-')}`
    if (REPEATED.has(name)) for (const v of value) out.push(flag, v)
    else if (value === true) out.push(flag)
    else out.push(flag, Array.isArray(value) ? value.join(',') : String(value))
  }
  return out
}

const V2_MODES = { 'mcp http 2026-07-28': '2026-07-28', 'mcp http v2 legacy': null }

/** Opens every adapter. `text` ones all give the same bytes, and so do the `json` ones. */
export async function openAdapters(server, token = server.token) {
  const auth = { authorization: `Bearer ${token}` }
  const env = plainEnv({ BLOODHOG_URL: server.url, BLOODHOG_TOKEN: token })
  const clients = {}
  const open = async (name, client, transport) => { await client.connect(transport); clients[name] = client }

  await open('mcp http v1', new ClientV1({ name: 'e2e', version: '1' }), new HttpV1(new URL(`${server.url}/mcp`), { requestInit: { headers: auth } }))
  for (const [name, pin] of Object.entries(V2_MODES)) {
    await open(name, new ClientV2({ name: 'e2e', version: '1' }, pin ? { versionNegotiation: { mode: { pin } } } : {}), new HttpV2(new URL(`${server.url}/mcp`), { requestInit: { headers: auth } }))
  }
  await open('mcp stdio v1', new ClientV1({ name: 'e2e', version: '1' }), new StdioV1({ command: BIN, args: ['mcp'], env }))
  await open('mcp stdio v2', new ClientV2({ name: 'e2e', version: '1' }, { versionNegotiation: { mode: 'auto' } }), new StdioV2({ command: BIN, args: ['mcp'], env }))

  const text = {
    'rest text': async (op, args) => {
      const r = await server.post(`/api/v1/${op}`, args, { ...auth, accept: 'text/plain' })
      return { ok: r.status === 200, said: await r.text() }
    },
    cli: async (op, args) => {
      const r = await server.cli(commandLine(op, args), { env: { BLOODHOG_URL: server.url, BLOODHOG_TOKEN: token } })
      return { ok: r.code === 0, said: (r.code === 0 ? r.out : r.err).replace(/\n$/, '') }
    },
  }
  for (const [name, client] of Object.entries(clients)) {
    text[name] = async (op, args) => {
      const r = await client.callTool({ name: op, arguments: args })
      return { ok: !r.isError, said: r.content[0].text }
    }
  }
  const json = {
    rest: (op, args) => server.op(op, args, token),
    'cli --json': async (op, args) => {
      const r = await server.cli(['--json', ...commandLine(op, args)], { env: { BLOODHOG_URL: server.url, BLOODHOG_TOKEN: token } })
      if (r.code !== 0) throw new Error(r.err)
      return JSON.parse(r.out)
    },
  }
  return { text, json, clients, close: () => Promise.all(Object.values(clients).map(c => c.close())) }
}

/** The rows of a text answer, unescaped, without the notes and the line about more rows. */
export function parseText(said) {
  const lines = said.split('\n').slice(1).filter(l => !l.startsWith('> ') && l !== '(no rows)')
  if (/cursor=\S+$/.test(lines.at(-1))) lines.pop()
  return lines.slice(1).map(l => l.split(/(?<!\\)\|/).map(c => c.replace(/\\([\\|n])/g, (_, x) => (x === 'n' ? '\n' : x))))
}
