import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

async function json(api, path, data) {
  const response = data === undefined
    ? await api.get(path, { maxRedirects: 0 })
    : await api.post(path, { data, maxRedirects: 0 })
  assert.ok(response.ok())
  return response.json()
}

export async function invite(api, name) {
  await json(api, '/api/me', { name: 'Host' })
  const space = await json(api, '/api/spaces', { name })
  const session = await json(api, '/api/orgs/' + space.orgSlug + '/spaces/' + space.slug + '/sessions',
    { kind: 'poker', title: name })
  const { token } = await json(api, '/api/sessions/' + session.id + '/links', {})
  return { session, token }
}

// Only accept frames from the requested meeting. A cached UI or a successful
// write response cannot demonstrate delivery to the other browser.
function observe(page, id) {
  let latest, malformed
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    try {
      const frame = JSON.parse(payload)
      if (frame.id === id) latest = { socket, frame }
    } catch {
      malformed = true
    }
  }))
  return async predicate => {
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (malformed) throw Error('invalid room update')
      if (latest && !latest.socket.isClosed() && predicate(latest)) return latest
      await delay(100)
    }
    throw Error('expected room update missing')
  }
}

async function round(browser, options, name, replace, stage) {
  const host = await browser.newPage(options)
  const guest = await browser.newPage(options)
  const foreign = await host.request.post('/api/me', {
    data: { name: 'Rejected' }, headers: { Origin: 'https://cross-site.invalid' }, maxRedirects: 0,
  })
  assert.equal(foreign.status(), 403)
  const { session, token } = await invite(host.request, name)
  const path = '/api/sessions/' + session.id
  const pages = [host, guest]
  const observers = pages.map(page => observe(page, session.id))
  const both = predicate => Promise.all(observers.map(wait => wait(predicate)))
  const room = '/session/' + session.id
  stage('join')
  // Two cold starts on one source IP can exceed the trial gateway's 60
  // requests per second. Separate asset bursts by its rate window.
  const nextWindow = () => delay(1_000)
  await nextWindow()
  await host.goto(room)
  await host.getByText('No story on the table', { exact: true }).waitFor()
  await nextWindow()
  await guest.goto('/link#t=' + encodeURIComponent(token))
  await guest.getByLabel('Your name').fill('Guest')
  await guest.getByRole('button', { name: 'Take a seat' }).click()
  await guest.waitForURL(options.baseURL + room)
  await both(() => true)
  await guest.getByText('No story on the table', { exact: true }).waitFor()
  await nextWindow()
  const identities = async () => Promise.all(pages.map(page => json(page.request, '/api/me')))
  const [owner, participant] = await identities()
  assert.ok(owner.id && participant.id && owner.id !== participant.id)
  assert.equal(participant.linkSessionId, session.id)
  assert.equal(participant.name, 'Guest')
  assert.equal(owner.name, 'Host')

  stage('deal')
  async function action(key, data) {
    const response = await host.request.post(path + '/actions/' + key, { data, maxRedirects: 0 })
    assert.equal(response.status(), 204)
  }
  await action('stories', { title: name })
  const { state } = await json(host.request, path)
  const [story] = state.stories
  assert.equal(story.title, name)
  await action('select', { storyId: story.id, expectedCurrentStoryId: '', expectedRoundVersion: state.roundVersion })

  stage('vote')
  const values = ['3', '5']
  for (const [i, page] of pages.entries()) {
    await page.getByRole('group', { name: 'Your vote' }).getByRole('button', { name: values[i], exact: true }).click()
  }
  const current = frame => frame.state.stories.find(item => item.id === frame.state.currentStoryId)
  const hidden = await both(({ frame }) => current(frame)?.votedUserIds.length === 2)
  for (const { frame } of hidden) {
    assert.equal(frame.revealed, false)
    assert.equal(current(frame).votes, undefined)
    assert.deepEqual(current(frame).votedUserIds.sort(), [owner.id, participant.id].sort())
  }
  stage('reveal')
  await host.getByRole('button', { name: 'Reveal', exact: true }).click()
  function verify(frame) {
    assert.equal(frame.id, session.id)
    assert.equal(frame.revealed, true)
    assert.equal(current(frame).id, story.id)
    assert.equal(current(frame).title, name)
    assert.deepEqual(Object.fromEntries(current(frame).votes.map(vote => [vote.userId, vote.value])),
      { [owner.id]: values[0], [participant.id]: values[1] })
  }
  const original = await both(({ frame }) => frame.revealed)
  for (const { frame } of original) verify(frame)

  const visibleVotes = (page, i) => page.getByRole('status').filter({
    hasText: 'You played ' + values[i] + ' · votes revealed',
  }).waitFor()
  await Promise.all(pages.map(visibleVotes))
  stage('replace')
  await replace()
  stage('reconnect')
  for (const [i, wait] of observers.entries()) {
    const { frame } = await wait(({ socket }) => socket !== original[i].socket && original[i].socket.isClosed())
    verify(frame)
  }
  stage('readback')
  const [afterOwner, afterGuest] = await identities()
  assert.equal(afterOwner.id, owner.id)
  assert.equal(afterGuest.id, participant.id)
  assert.equal(afterGuest.linkSessionId, session.id)
  for (const [i, page] of pages.entries()) {
    verify(await json(page.request, path))
    await nextWindow()
    await page.reload()
    await visibleVotes(page, i)
  }
}

// The operator supplies a disposable deployment. Callbacks must scope all
// writes, including cleanup after partial installation, to this run's name.
export async function acceptDeployment({ version, digest, install, inspect, replace, cleanup }) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
      typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw Error('Expected a release version and verified SHA-256 image digest')
  }
  const { chromium, request } = await import('../../web/node_modules/playwright/index.mjs')
  const name = 'test-' + randomUUID()
  let stage = 'install'
  let failed
  let browser
  const errors = []
  try {
    const { origin, password } = await install(name)
    const url = new URL(origin)
    assert.equal(url.protocol, 'https:')
    assert.equal(url.origin, origin)
    assert.equal(typeof password, 'string')
    assert.ok(password.length)
    const options = { baseURL: origin, ignoreHTTPSErrors: url.hostname === 'localhost', timeout: 15_000 }
    const auth = { username: 'team', password, origin, send: 'always' }
    async function check() {
      const actual = await inspect(name)
      assert.equal(actual.origin, origin)
      assert.equal(actual.digest, digest)
      assert.equal(typeof actual.instance, 'string')
      assert.ok(actual.instance.trim())
      const anon = await request.newContext(options)
      const api = await request.newContext({ ...options, httpCredentials: auth })
      try {
        const upgrade = {
          Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Origin: origin,
        }
        const wrong = 'Basic ' + Buffer.from('team:' + randomUUID()).toString('base64')
        for (const [path, headers] of [['/'], ['/link'], ['/api/auth'], ['/ws', upgrade], ['/api/auth', { Authorization: wrong }]]) {
          const denied = await anon.get(path, { headers, maxRedirects: 0 })
          assert.equal(denied.status(), 401)
          assert.match(denied.headers()['www-authenticate'], /^Basic /i)
        }
        assert.equal((await api.get('/readyz', { maxRedirects: 0 })).status(), 200)
        assert.equal((await json(api, '/version')).version, version)
        assert.equal((await json(api, '/api/auth')).mode, 'open')
      } finally {
        await Promise.all([anon.dispose(), api.dispose()])
      }
      return actual.instance
    }
    stage = 'preflight'
    const before = await check()
    stage = 'seed'
    browser = await chromium.launch({ args: ['--renderer-process-limit=2'] })
    await round(browser, { ...options, httpCredentials: auth }, name, async () => {
      await replace(name)
      assert.notEqual(await check(), before)
    }, value => { stage = value })
  } catch {
    failed = stage
  } finally {
    try { await browser?.close() } catch { errors.push('browser cleanup') }
    try { await cleanup(name) } catch { errors.push('deployment cleanup ' + name) }
  }
  if (failed) errors.unshift(failed)
  if (errors.length) throw Error('Deployment acceptance failed: ' + errors.join(', '))
  return { run: name, profile: 'protected-evaluation', version, digest, checkedAt: new Date().toISOString(), result: 'passed' }
}
