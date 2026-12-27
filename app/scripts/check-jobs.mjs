// Checks uploads, the jobs folder and shutdown against a real build, with a stand-in for the analyzer.
//   pnpm --dir app build && node app/scripts/check-jobs.mjs
// Two servers share one jobs folder here, as the old and the new container do during an update.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { Agent, request } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const SERVER = path.resolve(process.argv[2] ?? `${import.meta.dirname}/../.output/server/index.mjs`)
const HOUR = 3600_000
const tmp = mkdtempSync(path.join(tmpdir(), 'ghost-check-'))
const servers = new Set()
let nextPort = 4600

// The stand-in reads from the demo how many seconds to take, and logs every run.
const analyzer = path.join(tmp, 'analyzer.sh')
writeFileSync(analyzer, `#!/bin/sh
demo="$4"; out="$6"
echo "$out" >> "${tmp}/runs.log"
seconds=$(sed -n 2p "$demo")
echo '{"stage":"header","map":"de_mirage"}'
sleep "$seconds"
echo '{"stage":"parsed","rounds":1,"facts":[]}'
echo '{"map":"de_mirage"}' > "$out.part" && mv "$out.part" "$out"
echo '{"stage":"done","rounds":1}'
`)
chmodSync(analyzer, 0o755)

function folder() {
  const dir = path.join(tmp, randomUUID())
  mkdirSync(dir)
  return dir
}

async function start(jobs, extra = {}) {
  const port = nextPort++
  const child = spawn(process.execPath, [SERVER], {
    cwd: tmp,
    stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
    env: { PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port), GHOST_ROOT: tmp, GHOST_JOBS: jobs,
      GHOST_PYTHON: analyzer, GHOST_MIN_FREE_GB: '0.1', SERVER_SHUTDOWN_TIMEOUT: '8', ...extra },
  })
  const s = { child, url: `http://127.0.0.1:${port}`, port, ended: new Promise((r) => child.once('exit', (code, signal) => r({ code, signal }))) }
  servers.add(s)
  for (let i = 0; ; i++) {
    if (await fetch(`${s.url}/robots.txt`).then((r) => r.ok, () => false)) {
      // To compare with builds from before storage.ts, which only woke up with the first page.
      if (process.env.VISIT_FIRST) await fetch(s.url).then(() => sleep(500))
      return s
    }
    assert(i < 300, 'server did not start')
    await sleep(100)
  }
}
async function stop(s) {
  const at = Date.now()
  s.child.kill('SIGTERM')
  const end = await s.ended
  servers.delete(s)
  return { ...end, ms: Date.now() - at }
}

const demo = (seconds, size = 2048) => Buffer.from(`PBDEMS2\n${seconds}\n`.padEnd(size, '.'))
const from = (ip) => ({ 'x-forwarded-for': ip })
const begin = (s, ip, size = 2048) => fetch(`${s.url}/api/uploads`, { method: 'POST', headers: from(ip), body: JSON.stringify({ size }) })
const part = (s, ip, id, offset, body) => fetch(`${s.url}/api/uploads/${id}?offset=${offset}`, { method: 'PUT', headers: from(ip), body })
const finish = (s, ip, id) => fetch(`${s.url}/api/uploads/${id}/finish`, { method: 'POST', headers: from(ip) })
async function upload(s, ip, seconds) {
  const { upload: id } = await (await begin(s, ip)).json()
  assert.equal((await part(s, ip, id, 0, demo(seconds))).status, 200)
  return id
}
async function submit(s, ip, seconds) {
  const id = await upload(s, ip, seconds)
  assert.equal((await finish(s, ip, id)).status, 200)
  return id
}
/** The last progress event of a job; resolves when the server ends the stream. */
async function outcome(s, id) {
  const text = await (await fetch(`${s.url}/api/jobs/${id}/events`, { headers: from('9.9.9.9') })).text()
  return JSON.parse(text.trim().split('\n\n').filter((l) => l.startsWith('data:')).at(-1).slice(5))
}
const analysis = (s, id) => fetch(`${s.url}/api/jobs/${id}/analysis`)
const runs = (id) => readFileSync(`${tmp}/runs.log`, 'utf8').split('\n').filter((l) => l.includes(id)).length
function put(jobs, { folderAge, matchAge, raw }) {
  const id = randomUUID()
  const dir = path.join(jobs, id)
  mkdirSync(dir)
  const at = (age) => new Date(Date.now() - age)
  if (raw) writeFileSync(path.join(dir, 'match.dem'), demo(0))
  if (matchAge != null) {
    writeFileSync(path.join(dir, 'analysis.json'), '{}')
    utimesSync(path.join(dir, 'analysis.json'), at(matchAge), at(matchAge))
  }
  utimesSync(dir, at(folderAge), at(folderAge))
  return { id, dir }
}

const checks = {
  async 'files from before a restart: only expired matches and dead work go, without any visitor'() {
    const jobs = folder()
    const young = put(jobs, { folderAge: 20 * HOUR, matchAge: 11 * HOUR, raw: true })
    const old = put(jobs, { folderAge: 0, matchAge: 13 * HOUR })
    const deadUpload = put(jobs, { folderAge: HOUR, raw: true })
    const liveUpload = put(jobs, { folderAge: 60_000, raw: true })
    const s = await start(jobs)
    await sleep(1000)
    assert(existsSync(young.dir), 'a match of 11 hours stays')
    assert(!existsSync(path.join(young.dir, 'match.dem')), 'its raw demo goes')
    assert(!existsSync(old.dir), 'a match of 13 hours goes, although its folder was just touched')
    assert(!existsSync(deadUpload.dir), 'an upload nobody works on goes')
    assert(existsSync(liveUpload.dir), "another server's upload stays")
    assert.equal((await analysis(s, young.id)).status, 200)
    assert.equal((await outcome(s, young.id)).stage, 'done')
    assert.equal((await analysis(s, old.id)).status, 404)
    await stop(s)
  },

  async 'headers: public data is compressed and cacheable, uploaded matches never'() {
    const jobs = folder()
    const { id } = put(jobs, { folderAge: 0, matchAge: 0 })
    const s = await start(jobs)
    const head = (p, enc) => new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: s.port, path: p, headers: { 'accept-encoding': enc } }, (res) => {
        let n = 0
        res.on('data', (d) => (n += d.length)).on('end', () => resolve({ status: res.statusCode, h: res.headers, n }))
      })
      req.on('error', reject).end()
    })
    for (const p of ['/samples/mirage.json', '/maps/de_mirage.json', '/models/report.json']) {
      const r = await head(`${p}?v=x`, 'gzip, br')
      assert.equal(r.h['content-encoding'], 'gzip', p)
      assert.match(r.h['cache-control'], /public.*s-maxage=3600/, p)
      assert.match(r.h.vary, /accept-encoding/i, p)
    }
    assert((await head('/samples/mirage.json', 'gzip, br')).n < 1_200_000)
    const missing = await head('/samples/nothing.json', 'br')
    assert.equal(missing.status, 404)
    assert.doesNotMatch(missing.h['cache-control'] ?? '', /public/)
    for (const p of [id, randomUUID()]) assert.equal((await analysis(s, p)).headers.get('cache-control'), 'private, no-store')
    assert.equal((await fetch(`${s.url}/api/jobs/${id}/events`)).headers.get('cache-control'), 'no-store')
    await stop(s)
  },

  async 'every upload that was let in is read, also when the queue filled up meanwhile'() {
    const s = await start(folder())
    const queued = []
    // The first one takes a while, so the others are still waiting when the new upload asks.
    for (let i = 1; i <= 4; i++) queued.push(await submit(s, `1.0.0.${i}`, i === 1 ? 5 : 0.3))
    const late = []
    for (let i = 5; i <= 7; i++) late.push([`1.0.0.${i}`, await upload(s, `1.0.0.${i}`, 0.3)])
    for (const [ip, id] of late) {
      assert.equal((await finish(s, ip, id)).status, 200)
      queued.push(id)
    }
    assert.equal((await begin(s, '1.0.0.8')).status, 503, 'a new upload is still refused before it starts')
    for (const id of queued) assert.equal((await outcome(s, id)).stage, 'done')
    for (const id of queued) assert.equal(runs(id), 1)
    await stop(s)
  },

  async 'slow uploads: too slow ones end, slow ones only when someone else needs the place'() {
    const s = await start(folder(), { GHOST_UPLOAD_GRACE_S: '2', GHOST_UPLOAD_YIELD_S: '3' })
    const { upload: crawl } = await (await begin(s, '2.0.0.1', 50_000_000)).json()
    assert.equal((await part(s, '2.0.0.1', crawl, 0, demo(0, 100))).status, 200)
    await sleep(2200)
    assert.equal((await part(s, '2.0.0.1', crawl, 100, Buffer.alloc(100))).status, 408)

    // Three uploads that keep up the minimum speed (4 MB is enough for 30 seconds).
    const size = 9_000_000
    const slow = []
    for (let i = 2; i <= 4; i++) {
      const ip = `2.0.0.${i}`
      const { upload: id } = await (await begin(s, ip, size)).json()
      assert.equal((await part(s, ip, id, 0, demo(0, 4_000_000 + i * 100_000))).status, 200)
      slow.push([ip, id, 4_000_000 + i * 100_000])
    }
    assert.equal((await begin(s, '2.0.0.5')).status, 503, 'all places are taken')
    await sleep(3200)
    assert.equal((await part(s, ...slow[2], Buffer.alloc(1000))).status, 200, 'past the time, but nobody waits')
    assert.equal((await begin(s, '2.0.0.5')).status, 200, 'someone waits: the slowest makes room')
    assert.equal((await part(s, ...slow[0], Buffer.alloc(1000))).status, 503)
    assert.equal((await part(s, ...slow[1], Buffer.alloc(1000))).status, 200)
    await stop(s)
  },

  async 'two servers on one folder: nothing is lost, read twice or left hanging'() {
    const jobs = folder()
    const old = await start(jobs)
    const done = await submit(old, '3.0.0.1', 0)
    assert.equal((await outcome(old, done)).stage, 'done')
    const first = await submit(old, '3.0.0.1', 3)
    const running = await submit(old, '3.0.0.2', 60)
    const waiting = await submit(old, '3.0.0.3', 0)
    const uploading = await upload(old, '3.0.0.4', 0)
    const fresh = await start(jobs)
    await sleep(1000)
    for (const id of [done, first, running, waiting, uploading]) assert(existsSync(path.join(jobs, id)), 'the new server leaves it alone')
    assert.equal((await analysis(fresh, done)).status, 200)
    assert.equal((await outcome(old, first)).stage, 'done')
    const ends = [outcome(old, running), outcome(old, waiting)]
    const { upload: halfway } = await (await begin(old, '3.0.0.6', 5000)).json()
    const arriving = new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: old.port, method: 'PUT', path: `/api/uploads/${halfway}?offset=0`, headers: from('3.0.0.6') }, async (res) => {
        let text = ''
        for await (const d of res) text += d
        resolve(`${res.statusCode} ${text}`)
      })
      req.on('error', reject).write(demo(0, 1000)) // the rest never comes
    })
    await sleep(500)
    const own = await submit(fresh, '3.0.0.5', 2)
    const end = await stop(old)
    assert.equal(end.code, 0)
    assert(end.ms < 9500, `stopped after ${end.ms} ms`)
    for (const e of await Promise.all(ends)) assert.match(e.message, /restarted/)
    assert.match(await arriving, /^503 .*restarting/)
    assert(!existsSync(path.join(jobs, halfway)))
    assert.equal((await outcome(fresh, own)).stage, 'done')
    for (const id of [done, first, own]) assert.equal((await analysis(fresh, id)).status, 200)
    for (const id of [running, waiting, uploading]) {
      assert(!existsSync(path.join(jobs, id)), 'the old server took its unfinished files along')
      assert.equal((await outcome(fresh, id)).stage, 'error')
    }
    for (const id of [done, first, running, own]) assert.equal(runs(id), 1)
    assert.equal(runs(waiting), 0)
    await stop(fresh)
  },

  async 'a nearly full disk refuses uploads before they start'() {
    const jobs = folder()
    const s = await start(jobs, { GHOST_MIN_FREE_GB: '1000000' })
    const r = await begin(s, '6.0.0.1')
    assert.equal(r.status, 503)
    assert.match(await r.text(), /out of room/)
    assert.deepEqual(readdirSync(jobs), [])
    await stop(s)
  },

  async 'a server that dies at once leaves nothing for ever'() {
    const jobs = folder()
    const s = await start(jobs)
    const id = await submit(s, '4.0.0.1', 60)
    s.child.kill('SIGKILL')
    await s.ended
    servers.delete(s)
    const past = new Date(Date.now() - 6 * 60_000)
    utimesSync(path.join(jobs, id), past, past)
    const next = await start(jobs)
    await sleep(1000)
    assert(!existsSync(path.join(jobs, id)))
    assert.equal((await outcome(next, id)).stage, 'error')
    await stop(next)
  },

  async 'a slow download survives a shutdown'() {
    const s = await start(folder())
    const full = readFileSync(path.join(path.dirname(SERVER), '../public/samples/mirage.json')).length
    let got = 0
    let ending
    let slowUntil
    await new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: s.port, path: '/samples/mirage.json' }, async (res) => {
        try {
          for await (const d of res) {
            got += d.length
            ending ??= stop(s)
            slowUntil ??= Date.now() + 4000
            if (Date.now() < slowUntil) await sleep(40)
          }
          resolve()
        } catch (e) {
          reject(e)
        }
      })
      req.on('error', reject).end()
    })
    assert.equal(got, full)
    assert.equal((await ending).code, 0)
  },

  async 'after a shutdown begins, kept-open connections take no new requests'() {
    const s = await start(folder())
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const get = () => new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: s.port, path: '/robots.txt', agent }, (res) => res.resume().on('end', () => resolve(res.statusCode)))
      req.on('error', reject).end()
    })
    assert.equal(await get(), 200)
    const ending = stop(s)
    await sleep(300)
    await assert.rejects(get(), 'the old server must not answer any more')
    const end = await ending
    assert.equal(end.code, 0)
    assert(end.ms < 4000, `stopped after ${end.ms} ms`)
  },
}

let failed = 0
try {
  // They mostly wait, and each has its own folder and servers, so they run side by side.
  await Promise.all(Object.entries(checks).map(async ([name, check]) => {
    try {
      await check()
      console.log(`ok    ${name}`)
    } catch (e) {
      failed++
      console.log(`FAIL  ${name}\n      ${e.message.split('\n').join('\n      ')}`)
    }
  }))
  for (const s of servers) s.child.kill('SIGKILL')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
