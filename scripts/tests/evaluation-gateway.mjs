// Run from the repository root with Docker Compose v2.24.4+, OpenSSL and
// web's Playwright Chromium. --render-only does not need a daemon or browser.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'

const ci = process.argv.includes('--ci')
const renderOnly = process.argv.includes('--render-only')
const dir = mkdtempSync(join(tmpdir(), 'parley-trial-'))
const project = 'trial-' + randomBytes(6).toString('hex')
const secret = () => randomBytes(24).toString('hex')
const first = secret()
const next = secret()
const baseURL = 'https://localhost:18443'
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST,
  EVALUATION_HOST: new URL(baseURL).host, EVALUATION_BIND: '127.0.0.1:18443',
  EVALUATION_PEM: join(dir, 'server.pem'), POSTGRES_PASSWORD: secret(),
}
const hash = password => execFileSync('openssl', ['passwd', '-6', '-stdin'], {
  input: password + '\n', encoding: 'utf8',
}).trim()
env.EVALUATION_PASSWORD_HASH = hash(first)

function compose(...args) {
  try {
    return execFileSync('docker', ['compose', '--env-file', '/dev/null', '-p', project,
      '-f', 'docker-compose.yml', ...(ci ? ['-f', 'docker-compose.ci.yml'] : []),
      '-f', 'docker-compose.evaluation.yml', ...args],
    { env, encoding: 'utf8', timeout: 150_000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    throw Error('Compose failed during ' + (args[0] === '-f' ? 'receiver setup' : args[0]))
  }
}

function status(path, password, headers = {}) {
  if (password) headers.Authorization = 'Basic ' + Buffer.from('team:' + password).toString('base64')
  return new Promise((resolve, reject) => {
    const req = request(baseURL + path, {
      ca: readFileSync(env.EVALUATION_PEM), headers, servername: 'localhost', agent: false, family: 4, timeout: 3000,
    }, res => {
      res.resume()
      if (res.statusCode === 401 && !/^Basic /i.test(res.headers['www-authenticate'] ?? '')) {
        reject(Error('missing Basic authentication challenge'))
      } else {
        resolve(res.statusCode)
      }
    })
    req.on('timeout', () => req.destroy())
    req.on('error', reject)
    req.end()
  })
}

async function ready(password) {
  for (let attempts = 0; attempts < 40; attempts++) {
    if (await status('/readyz', password).catch(() => 0) === 200) return
    await delay(250)
  }
  throw Error('authenticated readiness failed')
}

async function checkBrowser() {
  const { chromium, request } = await import('../../web/node_modules/playwright/index.mjs')
  const httpCredentials = { username: 'team', password: first }
  const api = await request.newContext({
    baseURL, ignoreHTTPSErrors: true, httpCredentials: { ...httpCredentials, send: 'always' },
  })
  async function post(path, data) {
    const r = await api.post(path, { data, headers: { Origin: baseURL } })
    assert.ok(r.ok(), 'failed to seed trial')
    return r.json()
  }
  await post('/api/me', { name: 'Host' })
  const space = await post('/api/spaces', { name: project })
  const session = await post('/api/orgs/' + space.orgSlug + '/spaces/' + space.slug + '/sessions',
    { kind: 'poker', title: 'Gateway trial' })
  const { token } = await post('/api/sessions/' + session.id + '/links', {})
  await api.dispose()

  const failures = new Set()
  let protocol = 'unknown'
  let stage = 'cold invitation'
  const browser = await chromium.launch({ args: ['--renderer-process-limit=2'] })
  try {
    const page = await browser.newPage({ baseURL, ignoreHTTPSErrors: true, httpCredentials })
    page.setDefaultTimeout(20_000)
    // A restart can refuse several handshakes before the next room frame.
    function live() {
      return page.waitForEvent('websocket', async socket => {
        try {
          await socket.waitForEvent('framereceived', {
            predicate: frame => JSON.parse(frame.payload).id === session.id,
            timeout: 10_000,
          })
          return true
        } catch {
          return false
        }
      })
    }
    // URLs and raw browser errors can carry invitation tokens.
    function resource(req) {
      if (req.resourceType() !== 'script') return req.resourceType()
      const path = new URL(req.url()).pathname
      if (path.startsWith('/assets/index-')) return 'bootstrap script'
      if (path.startsWith('/assets/LinkPage-')) return 'invitation script'
      return 'other script'
    }
    page.on('response', response => {
      if (response.status() >= 400) failures.add(resource(response.request()) + ' ' + response.status())
    })
    page.on('requestfailed', req => {
      const code = req.failure()?.errorText ?? ''
      failures.add(resource(req) + ' ' + (/^net::ERR_[A-Z0-9_]{1,64}$/.test(code) ? code : 'failed'))
    })
    page.on('pageerror', () => failures.add('script error'))
    const invitation = await page.goto('/link#t=' + encodeURIComponent(token))
    const version = await invitation.httpVersion()
    if (/^HTTP\/[12](?:\.[01])?$/.test(version)) protocol = version
    assert.equal(protocol, 'HTTP/1.1')
    assert.equal(invitation.status(), 200)
    await page.getByLabel('Your name').fill('Guest')
    stage = 'guest redemption and first room frame'
    const [socket] = await Promise.all([
      live(),
      page.waitForURL('**/session/' + session.id),
      page.getByRole('button', { name: 'Take a seat' }).click(),
    ])
    stage = 'poker room render'
    // The session socket can open before the lazy-loaded poker UI has arrived.
    await page.getByText('No story on the table', { exact: true }).waitFor({ state: 'visible' })
    stage = 'gateway restart'
    const [reconnected] = await Promise.all([
      live(),
      socket.waitForEvent('close'),
      Promise.resolve().then(() => compose('restart', 'gateway')),
    ])
    stage = 'password rotation'
    env.EVALUATION_PASSWORD_HASH = hash(next)
    await Promise.all([
      reconnected.waitForEvent('close'),
      Promise.resolve().then(() => compose('up', '-d', '--no-deps', '--force-recreate', 'gateway')),
    ])
    await ready(next)
    assert.equal(await status('/version', first), 401)
  } catch (err) {
    console.error('Trial failed during', stage, protocol, [...failures])
    throw err
  } finally {
    await browser.close()
  }
}

// Replace only the upstream with a private receiver from the pinned gateway
// image. Reject either credential header without ever echoing its value.
async function checkForwarding(image) {
  const config = join(dir, 'receiver.cfg')
  const overlay = join(dir, 'receiver.json')
  writeFileSync(config, `listen receiver
    bind :8080
    mode http
    timeout client 5s
    timeout server 5s
    timeout connect 5s
    http-request deny if { req.hdr_cnt(authorization) gt 0 } or { req.hdr_cnt(proxy-authorization) gt 0 }
    http-request return status 204
`)
  writeFileSync(overlay, JSON.stringify({ services: { app: {
    image, healthcheck: { disable: true },
    volumes: [config + ':/usr/local/etc/haproxy/haproxy.cfg:ro'],
  } } }))
  compose('stop', 'gateway')
  compose('-f', overlay, 'up', '-d', '--no-deps', '--force-recreate', 'app')
  compose('up', '-d', '--no-deps', '--force-recreate', 'gateway')
  for (let i = 0; i < 40; i++) {
    const code = await status('/probe', next, { 'Proxy-Authorization': 'Basic dGVzdDp0ZXN0' }).catch(() => 0)
    if (code && code < 500) {
      assert.equal(code, 204)
      return
    }
    await delay(250)
  }
  throw Error('header receiver unavailable')
}

let started = false
try {
  const config = () => JSON.parse(compose('config', '--format', 'json')).services
  const { app, db, gateway } = config()
  assert.ok(!app.ports && !db.ports && gateway.ports.length === 1)
  if (ci) assert.equal(app.image, 'parley:ci')
  assert.equal(app.environment.BASE_URL, baseURL)
  assert.equal(app.environment.METRICS_ENABLED, 'false')
  assert.equal(gateway.user, '99:99')
  assert.ok(gateway.read_only && gateway.volumes.every(v => v.read_only && !v.source.endsWith('.sock')))
  for (const key of ['EVALUATION_HOST', 'EVALUATION_PASSWORD_HASH', 'EVALUATION_PEM']) {
    const value = env[key]
    env[key] = ''
    assert.throws(config, /Compose failed/)
    env[key] = value
  }
  if (!renderOnly) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
      '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], { stdio: 'ignore' })
    writeFileSync(env.EVALUATION_PEM, readFileSync(join(dir, 'cert')) + readFileSync(join(dir, 'key')))
    chmodSync(env.EVALUATION_PEM, 0o444)
    started = true
    compose('up', '--wait', '--wait-timeout', '120')
    await ready(first)
    for (const path of ['/', '/invite', '/link', '/api/auth', '/metrics', '/version', '/readyz']) {
      assert.equal(await status(path), 401)
    }
    assert.equal(await status('/ws', '', { Connection: 'Upgrade', Upgrade: 'websocket',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13' }), 401)
    assert.equal(await status('/api/auth', first), 200)
    assert.equal(await status('/metrics', first), 403)
    assert.equal(await status('/', first, { Host: 'other.invalid' }), 403)
    await checkBrowser()
    await checkForwarding(gateway.image)
  }
  console.log('Protected trial checks passed' + (renderOnly ? ' (render only)' : ''))
} catch (err) {
  // Browser exception text can include the complete invitation.
  console.error('Trial check failed', err.message.startsWith('Compose failed') ? err.message : err.code ?? err.name,
    err.stack?.split('\n').filter(s => s.includes('evaluation-gateway.mjs')).join('\n'))
  process.exitCode = 1
} finally {
  if (started) {
    try { compose('down', '--volumes', '--remove-orphans') }
    catch { console.error('Cleanup failed for', project); process.exitCode = 1 }
  }
  rmSync(dir, { recursive: true, force: true })
}
