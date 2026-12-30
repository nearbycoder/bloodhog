// Starts the built program with made-up data and leaves it running, to look at the pages by hand:
//   BLOODHOG_BIN=... node tests/ui/start.mjs [days] [WORLD] [scale]
// Without a world there are the eight sites of `seed.mjs`. `crowd.mjs` says which others there are.
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { seedWorld } from './crowd.mjs'
import { COUNTRY, seed } from './seed.mjs'

const s = await Server.start({ env: COUNTRY })
await s.login()
const t = Date.now()
const [days = '90', world, scale = '1'] = process.argv.slice(2)
const { sent, keys } = world ? await seedWorld(s.url, s.token, world, { days: Number(days), scale: Number(scale) }) : await seed(s.url, s.token, { days: Number(days) })
console.log(JSON.stringify({ url: s.url, email: OWNER, password: PASSWORD, token: s.token, sent, ms: Date.now() - t, keys }))
for (const end of ['SIGINT', 'SIGTERM']) process.on(end, async () => { await s.remove(); process.exit(0) })
await s.ended
