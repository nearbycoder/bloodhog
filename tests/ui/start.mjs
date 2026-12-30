// Starts the built program with made-up data and leaves it running, to look at the pages by hand:
//   BLOODHOG_BIN=... node tests/ui/start.mjs [days]
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { COUNTRY, seed } from './seed.mjs'

const s = await Server.start({ env: COUNTRY })
await s.login()
const t = Date.now()
const { sent, keys } = await seed(s.url, s.token, { days: Number(process.argv[2] ?? 90) })
console.log(JSON.stringify({ url: s.url, email: OWNER, password: PASSWORD, token: s.token, sent, ms: Date.now() - t, keys }))
for (const end of ['SIGINT', 'SIGTERM']) process.on(end, async () => { await s.remove(); process.exit(0) })
await s.ended
