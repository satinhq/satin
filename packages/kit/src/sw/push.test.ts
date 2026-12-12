import { expect, it, vi } from 'vitest'
import { worker } from '../../test/pushHarness.ts'
import { encodePushRoute } from '../push/routes.ts'
const target = (id = 'one') =>
  encodePushRoute(
    'https://app.test/app/',
    { screen: 'detail', params: { id } },
    { detail: { params: ['id'] } },
    id,
  )
const windowClient = (id = 'client') => ({
  id,
  url: 'https://app.test/app/',
  postMessage: vi.fn(),
  focus: vi.fn(),
  navigate: vi.fn(),
})
it('classic delivery always displays without an OS navigation URL', async () => {
  const { dispatch, registration, navigator } = worker()
  await dispatch('push', {
    data: {
      json: () => {
        throw new Error('bad JSON')
      },
    },
  })
  await dispatch('push', {
    data: {
      json: () => ({
        satin_push: 1,
        routeURL: target(),
        notification: { title: 'Hello', body: 'Read me' },
        app_badge: '3',
      }),
    },
  })
  expect(registration.showNotification).toHaveBeenNthCalledWith(
    1,
    'New notification',
    expect.objectContaining({ data: { url: null } }),
  )
  expect(registration.showNotification).toHaveBeenLastCalledWith('Hello', {
    body: 'Read me',
    data: { url: target() },
  })
  expect(navigator.setAppBadge).toHaveBeenCalledWith(3)
  // Old/external declarative messages must use the platform fallback. WebKit
  // rejects re-show without navigate, so never pretend this converts them.
  await dispatch('push', {
    notification: { title: 'Mutable', body: 'Fallback input', navigate: target() },
    appBadge: 2,
  })
  expect(registration.showNotification).toHaveBeenCalledTimes(2)
})
it('a suspended/uncontrolled warm client claims the persisted tap after worker restart, without navigation', async () => {
  const first = worker(),
    client = windowClient()
  first.clients.matchAll.mockResolvedValue([client])
  await first.dispatch('notificationclick', {
    notification: { close: vi.fn(), data: { url: target() } },
  })
  expect(client.focus).toHaveBeenCalledTimes(1)
  expect(client.navigate).not.toHaveBeenCalled()
  expect(first.clients.openWindow).not.toHaveBeenCalled()
  expect(first.clients.matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true })
  const resumed = worker(first.caches)
  resumed.clients.matchAll.mockResolvedValue([client])
  await resumed.dispatch('message', { source: client, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(client.postMessage).toHaveBeenLastCalledWith({
    type: 'SATIN_PUSH_ROUTE',
    id: 'one',
    url: target(),
  })
  // Missing/negative page acceptance leaves it in the inbox, not a navigation timeout.
  await resumed.dispatch('message', { source: client, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(client.navigate).not.toHaveBeenCalled()
  await resumed.dispatch('message', {
    source: client,
    data: { type: 'SATIN_PUSH_ACK', id: 'one', result: 'accepted' },
  })
  client.postMessage.mockClear()
  await resumed.dispatch('message', { source: client, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(client.postMessage).not.toHaveBeenCalled()
})
it('only a cold tap opens a window, retaining its route for the launching document', async () => {
  const { dispatch, clients } = worker()
  await dispatch('notificationclick', { notification: { close: vi.fn(), data: { url: target() } } })
  expect(clients.openWindow).toHaveBeenCalledWith(target())
  const client = windowClient()
  clients.matchAll.mockResolvedValue([client])
  await dispatch('message', { source: client, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(client.postMessage).toHaveBeenCalledWith({
    type: 'SATIN_PUSH_ROUTE',
    id: 'one',
    url: target(),
  })
})
it.each([
  'https://evil.test/app/',
  'https://app.test/outside/',
  'not a URL',
  'https://app.test/app/',
  'https://app.test/app/?satin-push=x&satin-delivery=x',
  'https://u:p@localhost/app/',
])('rejects invalid click URL %s: warm focus only, cold opens only shell', async url => {
  const { dispatch, clients, caches } = worker(),
    client = windowClient()
  clients.matchAll.mockResolvedValue([client])
  await dispatch('notificationclick', { notification: { close: vi.fn(), data: { url } } })
  expect(client.focus).toHaveBeenCalledTimes(1)
  expect(client.postMessage).toHaveBeenCalledWith({ type: 'SATIN_PUSH_PENDING' })
  await dispatch('message', { source: client, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(client.postMessage).toHaveBeenLastCalledWith({
    type: 'SATIN_PUSH_ROUTE',
    id: expect.any(String),
    url: '',
  })
  expect(client.navigate).not.toHaveBeenCalled()
  expect(clients.openWindow).not.toHaveBeenCalled()
  for (const store of caches.stores.values())
    for (const response of store.values())
      expect(await response.clone().json()).toMatchObject({ url: '' })
  clients.matchAll.mockResolvedValue([])
  await dispatch('notificationclick', { notification: { close: vi.fn(), data: { url } } })
  expect(clients.openWindow).toHaveBeenCalledWith('https://app.test/app/')
})
it('a different window cannot consume a pending tap assigned to a live window', async () => {
  const { dispatch, clients } = worker(),
    owner = windowClient('owner'),
    other = windowClient('other')
  clients.matchAll.mockResolvedValue([owner, other])
  await dispatch('notificationclick', { notification: { close: vi.fn(), data: { url: target() } } })
  await dispatch('message', {
    source: other,
    data: { type: 'SATIN_PUSH_ACK', id: 'one', result: 'accepted' },
  })
  await dispatch('message', { source: other, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(other.postMessage).not.toHaveBeenCalled()
  await dispatch('message', { source: owner, data: { type: 'SATIN_PUSH_CLAIM' } })
  expect(owner.postMessage).toHaveBeenLastCalledWith({
    type: 'SATIN_PUSH_ROUTE',
    id: 'one',
    url: target(),
  })
})
it('treats a live document below the app scope as existing, including uncontrolled documents', async () => {
  const { dispatch, clients } = worker(),
    client = windowClient()
  client.url = 'https://app.test/app/another-screen'
  clients.matchAll.mockResolvedValue([client])
  await dispatch('notificationclick', { notification: { close: vi.fn(), data: { url: target() } } })
  expect(client.focus).toHaveBeenCalledOnce()
  expect(client.navigate).not.toHaveBeenCalled()
  expect(clients.openWindow).not.toHaveBeenCalled()
})

it.each(['running', 'background', 'cold'])(
  'delivers while %s window activation is still pending',
  async mode => {
    const { dispatch, clients } = worker()
    const client = { ...windowClient(), focused: mode === 'running' }
    let started!: () => void, finish!: () => void
    const activating = new Promise<void>(resolve => {
      started = resolve
    })
    const activation = new Promise<void>(resolve => {
      finish = resolve
    })
    const activate = () => {
      started()
      return activation
    }
    if (mode === 'cold') clients.openWindow.mockImplementation(activate)
    else {
      clients.matchAll.mockResolvedValue([client])
      client.focus.mockImplementation(activate)
    }
    const click = dispatch('notificationclick', {
      notification: { close: vi.fn(), data: { url: target() } },
    })
    await activating
    clients.matchAll.mockResolvedValue([client])
    const claim = dispatch('message', { source: client, data: { type: 'SATIN_PUSH_CLAIM' } })
    try {
      // Flush pending promise work, without resolving the OS operation.
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(client.postMessage).toHaveBeenCalledWith({
        type: 'SATIN_PUSH_ROUTE',
        id: 'one',
        url: target(),
      })
    } finally {
      finish()
      await Promise.all([click, claim])
    }
  },
)

it.each(['warm', 'cold'])('still hands off a %s tap when the inbox write fails', async mode => {
  const { dispatch, clients, caches } = worker()
  const client = windowClient()
  if (mode === 'warm') clients.matchAll.mockResolvedValue([client])
  vi.spyOn(caches, 'open').mockRejectedValueOnce(new Error('quota'))
  await dispatch('notificationclick', { notification: { close: vi.fn(), data: { url: target() } } })
  if (mode === 'cold') expect(clients.openWindow).toHaveBeenCalledWith(target())
  else {
    expect(client.focus).toHaveBeenCalledOnce()
    expect(client.postMessage).toHaveBeenCalledWith({
      type: 'SATIN_PUSH_ROUTE',
      id: 'one',
      url: target(),
    })
    expect(client.navigate).not.toHaveBeenCalled()
  }
})

it('keeps schema-owned numeric and boolean route parameters through display and click', async () => {
  const { dispatch, registration, clients } = worker()
  const url = encodePushRoute(
    'https://app.test/app/',
    {
      screen: 'detail',
      params: { id: 42, unread: false },
      version: 1,
    },
    { detail: { schemaOwned: true, params: ['id', 'unread'], version: 1 } },
    'typed',
  )
  await dispatch('push', {
    data: { json: () => ({ satin_push: 1, routeURL: url, notification: { title: 'Test' } }) },
  })
  const notification = registration.showNotification.mock.calls[0]![1]
  await dispatch('notificationclick', { notification: { ...notification, close: vi.fn() } })
  expect(clients.openWindow).toHaveBeenCalledWith(url)
})
