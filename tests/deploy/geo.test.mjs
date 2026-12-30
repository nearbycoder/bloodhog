// scripts/build-geo.mjs without the network: what it refuses, how it joins ranges, and whether the table in the
// repository is what it writes.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { changes, checkKnown, checkOrder, checkReserved, networks, number, pack, parse, source } from '../../scripts/build-geo.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')

test('a file that is not ranges in order is refused', () => {
  assert.deepEqual(parse('1,5,DE\n6,9,FR\n', 'x'), [[1n, 5n, 'DE'], [6n, 9n, 'FR']])
  for (const bad of ['<html>', '1,5', '1,5,de', '1,5,DEU', '-1,5,DE', '1,5,DE,x']) assert.throws(() => parse(bad, 'x'), /not a range/, bad)
  checkOrder([[1n, 5n, 'DE'], [6n, 9n, 'FR']], 32, 'x')
  for (const bad of [[[1n, 5n], [5n, 9n]], [[6n, 9n], [1n, 5n]]]) assert.throws(() => checkOrder(bad, 32, 'x'), /overlap/)
  for (const bad of [[[5n, 1n]], [[1n, 1n << 32n]]]) assert.throws(() => checkOrder(bad, 32, 'x'), /ends wrongly/)
})

test('a table that gives a private address a country, or moves a known one, is refused', () => {
  const at = (ip, country) => [number(ip), number(ip) + 5n, country]
  checkReserved([at('9.9.9.9', 'US')], 32, 'x')
  for (const ip of ['10.200.0.1', '192.168.0.0', '255.255.255.0']) assert.throws(() => checkReserved([at(ip, 'US')], 32, 'x'), /nobody has/, ip)
  assert.throws(() => checkReserved([at('fd00::1', 'US')], 128, 'x'), /nobody has/)
  assert.throws(() => checkReserved([[0n, (1n << 32n) - 1n, 'US']], 32, 'x'), /nobody has/)
  assert.throws(() => checkKnown([at('8.8.8.8', 'DE')], []), /8\.8\.8\.8 is in US, but the table says DE/)
})

test('addresses are read as numbers', () => {
  assert.equal(number('1.2.3.4'), 0x01020304n)
  assert.equal(number('2001:db8::1'), 0x20010db8000000000000000000000001n)
  assert.equal(number('::'), 0n)
  assert.equal(number('1:2:3:4:5:6:7:8'), 0x00010002000300040005000600070008n)
})

test('only whole networks of IPv6 are kept, and a split one belongs to whoever has most of it', () => {
  const net = 1n << 64n
  assert.deepEqual(networks([[net, 3n * net - 1n, 'DE']]), [[1n, 2n, 'DE']])
  // One address of network 1 is in FR, the rest and network 2 are in DE.
  assert.deepEqual(networks([[net, net + 4n, 'DE'], [net + 5n, net + 5n, 'FR'], [net + 6n, 3n * net - 1n, 'DE']]), [[1n, 1n, 'DE'], [2n, 2n, 'DE']])
  // The last piece of a network ends where the network does.
  assert.deepEqual(networks([[net, net + 4n, 'DE'], [net + 5n, 2n * net - 1n, 'FR'], [2n * net, 3n * net - 1n, 'DE']]), [[1n, 1n, 'FR'], [2n, 2n, 'DE']])
  assert.deepEqual(networks([[net + 7n, 2n * net + 7n, 'DE'], [5n * net, 5n * net, 'FR']]), [[1n, 1n, 'DE'], [2n, 2n, 'DE'], [5n, 5n, 'FR']])
})

test('neighbours in one country become one, and a gap belongs to nobody', () => {
  assert.deepEqual(changes([[1n, 5n, 'DE'], [6n, 9n, 'DE'], [10n, 12n, 'FR'], [20n, 21n, 'FR']]), [[1n, 'DE'], [10n, 'FR'], [13n, ''], [20n, 'FR'], [22n, '']])
})

test('the packed form is the one pkg/geo reads', () => {
  // The same bytes stand in pkg/geo/geo_tests.blood.
  const bytes = pack([[10n, 'DE'], [20n, 'FR'], [30n, ''], [0xffffffffn, 'AT']], [[1n, 'DE'], [4n, '']])
  assert.equal(bytes.toString('hex'), '03' + Buffer.from('ATDEFR').toString('hex') + '04000000' + '0a0a0ae1ffffff0f' + '02030001' + '02000000' + '0103' + '0200')
})

test('the table in the repository is whole, and names its source and day', () => {
  const text = fs.readFileSync(path.join(ROOT, 'pkg/geo/table.blood'), 'utf8')
  const bytes = gunzipSync(Buffer.from([...text.matchAll(/^    "(.*)",$/gm)].map(m => m[1]).join(''), 'base64'))
  const date = /DATE: str = "(\d{4}-\d\d-\d\d)"/.exec(text)[1]
  const sizes = /Do not edit\. (.*)\n/.exec(text)[1]
  // What packs it may differ between versions of Node, so everything else is compared.
  const frame = t => t.replace(/^    ".*",$/gm, '').replace(/\[str; \d+\]/, '')
  assert.equal(frame(source(bytes, date, sizes)).replace(/\n+/g, '\n'), frame(text).replace(/\n+/g, '\n'))
  assert.match(text, /ip-location-db, dedicated to the public domain/)
})
