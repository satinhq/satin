// @vitest-environment happy-dom
import { act, StrictMode, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Image, AsyncImage } from './Image.tsx'
import { imageCapture, paintedImage } from './resource.ts'
import { ContentAdmission } from './ContentAdmission.tsx'
import { getGlassErrors } from '../glass/errors.ts'
import { rasterProductionSourceTiles } from '../glass/webgpu/capture.ts'
import { ScrollSurface } from '../scroll/ScrollSurface.tsx'
import { prepareClonedImages, prepareRevealedImages } from '../motion/transitionImages.ts'

it('reveals a zoom clone with its placeholder when the original artwork failed', async () => {
  const source = document.createElement('div')
  source.innerHTML =
    '<img src="https://example.test/unavailable.jpg" style="background: gray; width: 80px; height: 80px">'
  const clone = source.cloneNode(true) as HTMLElement
  const image = clone.querySelector('img')!
  image.decode = () => Promise.reject(new DOMException('Loading error', 'EncodingError'))
  await expect(prepareClonedImages(source, clone)).resolves.toBeUndefined()
  expect(image.src).not.toContain('unavailable.jpg')
  expect(image.style.background).toBe('gray')
  expect(image.style.width).toBe('80px')
})

it('commits a controlled middle insertion before the input event returns', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  function Form() {
    const [text, setText] = useState('abcd')
    return (
      <ContentAdmission>
        <input value={text} onInput={event => setText(event.currentTarget.value)} />
      </ContentAdmission>
    )
  }
  try {
    await act(() => root.render(<Form />))
    const input = host.querySelector('input')!
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'abXcd',
      )
      input.setSelectionRange(3, 3)
      flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })))
      expect(input.value).toBe('abXcd')
      expect(input.selectionStart).toBe(3)
    })
  } finally {
    await act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('commits a controlled checkbox and its selection label urgently under ScrollSurface', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  function Form() {
    const [selected, setSelected] = useState(false)
    return (
      <ScrollSurface id="urgent-checkbox">
        <input
          type="checkbox"
          checked={selected}
          onChange={event => setSelected(event.target.checked)}
        />
        <span>{selected ? 'Selected' : 'Unselected'}</span>
      </ScrollSurface>
    )
  }
  try {
    await act(() => root.render(<Form />))
    const input = host.querySelector('input')!
    await act(() => {
      flushSync(() => input.click())
      expect(input.checked).toBe(true)
      expect(host.textContent).toContain('Selected')
    })
  } finally {
    await act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('retains geometry, rejects stale source completion and paints repeat visits without a placeholder', async () => {
  const pending = new Map<string, { resolve: () => void; reject: () => void }>()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        return new Promise<void>((resolve, reject) =>
          pending.set(this.src, {
            resolve,
            reject: () => reject(Error('missing')),
          }),
        )
      }
    },
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const css = document.createElement('style')
  css.textContent = '.album-art { height: 100%; aspect-ratio: 1; }'
  document.head.append(css)
  const asset = {
    src: 'https://art.test/one.jpg',
    width: 80,
    height: 40,
    srcSet: '',
    placeholder: 'data:image/png;base64,placeholder',
  }
  try {
    await act(() => root.render(<Image src={asset} alt="Album" className="album-art" />))
    const image = host.querySelector('img')!
    expect(image.width).toBe(80)
    expect(image.height).toBe(40)
    expect(getComputedStyle(image).height).toBe('100%')
    expect(getComputedStyle(image).aspectRatio).toBe('1 / 1')
    expect(image.getAttribute('alt')).toBe('Album')
    expect(decodeURIComponent(image.src)).toContain(asset.placeholder)
    expect(image.getAttribute('decoding')).toBe('async')
    expect(imageCapture(image)?.source).toBe(asset.src)
    await act(() => root.render(<Image src="https://art.test/two.jpg" alt="Second" />))
    await act(() => pending.get(asset.src)!.resolve())
    expect(image.src).not.toBe(asset.src)
    await act(() => pending.get('https://art.test/two.jpg')!.resolve())
    expect(image.src).toBe('https://art.test/two.jpg')
    const elementDecode = vi
      .spyOn(HTMLImageElement.prototype, 'decode')
      .mockResolvedValue(undefined)
    await act(() => root.render(<Image key="repeat" src={asset} alt="Album" />))
    expect(host.querySelector('img')!.src).toBe(asset.src)
    // Its bytes are in memory: the first paint must not wait for an async decode (grey frames).
    expect(host.querySelector('img')!.getAttribute('decoding')).toBe('sync')
    // A repeat visit uses the cached resource, then verifies this displayed node.
    await expect(imageCapture(host.querySelector('img')!)!.ready).resolves.toBeDefined()
    elementDecode.mockRestore()
    await act(() =>
      root.render(
        <AsyncImage src="https://art.test/missing.jpg" alt="Remote" width={120} height={120} />,
      ),
    )
    expect(imageCapture(host.querySelector('img')!)).toBeUndefined()
    await act(() => pending.get('https://art.test/missing.jpg')!.reject())
    expect(host.querySelector('img')!.width).toBe(120)
    expect(host.querySelector('img')!.src).not.toContain('missing.jpg')
  } finally {
    await act(() => root.unmount())
    host.remove()
    css.remove()
    vi.unstubAllGlobals()
  }
})

it('selects a resized candidate without an app render and keeps the painted art until it decodes', async () => {
  const pending = new Map<string, () => void>()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('innerWidth', 320)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      srcset = ''
      currentSrc = ''
      naturalWidth = 320
      naturalHeight = 320
      decode() {
        this.currentSrc = `https://resize.test/${globalThis.innerWidth}.jpg`
        return new Promise<void>(resolve => pending.set(this.currentSrc, resolve))
      }
    },
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const asset = {
    src: 'https://resize.test/art.jpg',
    srcSet: 'small.jpg 320w, large.jpg 960w',
    width: 960,
    height: 960,
    placeholder: 'data:image/png;base64,placeholder',
  }
  try {
    await act(() =>
      root.render(
        <ContentAdmission>
          <Image src={asset} alt="Album" />
        </ContentAdmission>,
      ),
    )
    await act(() => pending.get('https://resize.test/320.jpg')!())
    expect(host.querySelector('img')!.src).toBe('https://resize.test/320.jpg')
    vi.stubGlobal('innerWidth', 960)
    await act(() => window.dispatchEvent(new Event('resize')))
    expect(host.querySelector('img')!.src).toBe('https://resize.test/320.jpg')
    expect(host.querySelector('img')!.style.display).not.toBe('none')
    await act(() => pending.get('https://resize.test/960.jpg')!())
    expect(host.querySelector('img')!.src).toBe('https://resize.test/960.jpg')
  } finally {
    await act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('waits for the displayed element on a cached priority destination, including repeat pushes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        return Promise.resolve()
      }
    },
  )
  const { retainDecodedImage, prepareDestinationImages } = await import('./resource.ts')
  const url = 'https://repeat-destination.test/album.jpg'
  const resource = retainDecodedImage(url)
  await resource.ready
  resource.release()
  let resolveElement!: () => void
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(
    () =>
      new Promise(resolve => {
        resolveElement = resolve
      }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(() =>
      root.render(
        <Image
          src={url}
          alt="Album"
          priority
          width={1000}
          height={1000}
          aspectRatio={1}
          style={{ height: 'auto' }}
        />,
      ),
    )
    const image = host.querySelector('img')!
    expect(image.src).toBe(url)
    // No layout in happy-dom and no fetchPriority IDL: declaration still selects it.
    expect(image.getAttribute('fetchpriority')).toBe('high')
    let prepared = false
    const preparation = prepareDestinationImages(host, new AbortController().signal, 1000).then(
      () => {
        prepared = true
      },
    )
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(displayedDecode).toHaveBeenCalledTimes(1)
    expect(image.dataset.satinImageState).toBe('pending')
    expect(prepared).toBe(false)
    await act(() => resolveElement())
    await preparation
    expect(image.dataset.satinImageState).toBe('ready')
    expect(prepared).toBe(true)
  } finally {
    await act(() => root.unmount())
    host.remove()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it.each(['fit', 'fill'] as const)(
  'reserves declared intrinsic geometry while pending in %s mode despite fluid app styles',
  async contentMode => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'Image',
      class {
        src = ''
        decode() {
          return new Promise<void>(() => {})
        }
      },
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(() =>
        root.render(
          <Image
            src={`https://reserved.test/${contentMode}.jpg`}
            alt="Album"
            width={320}
            height={160}
            aspectRatio={2}
            contentMode={contentMode}
            style={{
              width: '100%',
              height: 'auto',
              aspectRatio: 'auto',
              contain: 'none',
              containIntrinsicSize: '1px',
            }}
          />,
        ),
      )
      const image = host.querySelector('img')!
      expect(image.style.aspectRatio).toBe('2 / 1')
      expect(image.style.height).toBe('auto')
      expect(image.style.contain).toBe('size')
      expect(image.style.containIntrinsicSize).toBe('320px 160px')
      expect(image.style.objectFit).toBe(contentMode === 'fill' ? 'cover' : 'contain')
      // A first remote load shows nothing while it loads; size containment keeps the declared
      // intrinsic contribution whatever the unloaded image reports.
      expect(image.src).toBe(`https://reserved.test/${contentMode}.jpg`)
      expect(image.hasAttribute('data-satin-image-concealed')).toBe(true)
      expect(image.dataset.satinImageState).toBe('pending')
    } finally {
      await act(() => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  },
)

it('keeps a pushed bundled Image behind preparation when its decode misses the budget', async () => {
  const { prepareDestinationImages, registerImageCapture } = await import('./resource.ts')
  vi.useFakeTimers()
  const host = document.createElement('div')
  const image = document.createElement('img')
  image.setAttribute('fetchpriority', 'high')
  Object.defineProperty(image, 'fetchPriority', { value: 'high' })
  host.append(image)
  let resolve!: (value: HTMLImageElement) => void
  const unregister = registerImageCapture(image, {
    source: 'https://bundled.test/slow.jpg',
    ready: new Promise(value => {
      resolve = value
    }),
  })
  try {
    let revealed = false
    const preparation = prepareDestinationImages(host, new AbortController().signal, 100).then(
      () => {
        revealed = true
      },
    )
    await vi.advanceTimersByTimeAsync(101)
    expect(revealed).toBe(false)
    resolve(image)
    await preparation
    expect(revealed).toBe(true)
    const aborted = new AbortController()
    const retirePending = registerImageCapture(image, {
      source: 'https://bundled.test/cancelled.jpg',
      ready: new Promise(() => {}),
    })
    const cancelled = prepareDestinationImages(host, aborted.signal, 100)
    await vi.advanceTimersByTimeAsync(101)
    aborted.abort()
    await cancelled
    retirePending()
  } finally {
    unregister()
    vi.useRealTimers()
  }
})

it('waits for added destination artwork while ignoring a retired hidden prewarm on reveal', async () => {
  const { prepareDestinationImages, registerImageCapture } = await import('./resource.ts')
  const host = document.createElement('div')
  const first = document.createElement('img')
  const added = document.createElement('img')
  first.setAttribute('fetchpriority', 'high')
  added.setAttribute('fetchpriority', 'high')
  host.append(first)
  let resolveFirst!: (image: HTMLImageElement) => void
  let resolveAdded!: (image: HTMLImageElement) => void
  const retireFirst = registerImageCapture(first, {
    source: 'https://bundled.test/first.jpg',
    ready: new Promise(resolve => {
      resolveFirst = resolve
    }),
  })
  const retireAdded = registerImageCapture(added, {
    source: 'https://bundled.test/added.jpg',
    ready: new Promise(resolve => {
      resolveAdded = resolve
    }),
  })
  const controller = new AbortController()
  vi.useFakeTimers()
  try {
    let revealed = false
    const preparation = prepareDestinationImages(host, controller.signal).then(() => {
      revealed = true
    })
    host.append(added)
    const marker = document.createElement('img')
    marker.setAttribute('data-satin-content-pending', '')
    marker.setAttribute('fetchpriority', 'high')
    host.append(marker)
    const hidden = document.createElement('span')
    hidden.hidden = true
    hidden.innerHTML = '<img data-satin-content-pending="">'
    host.append(hidden)
    resolveFirst(first)
    await vi.advanceTimersByTimeAsync(0)
    expect(revealed).toBe(false)
    resolveAdded(added)
    await vi.advanceTimersByTimeAsync(0)
    expect(revealed).toBe(false)
    marker.remove()
    await preparation
    expect(revealed).toBe(true)
    const preview = document.createElement('span')
    preview.hidden = true
    const hiddenImage = document.createElement('img')
    preview.append(hiddenImage)
    host.append(preview)
    const retireHidden = registerImageCapture(hiddenImage, {
      source: 'https://bundled.test/hidden-prewarm.jpg',
      ready: new Promise(() => {}),
    })
    const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue()
    try {
      const revealing = prepareRevealedImages(host)
      preview.remove()
      retireHidden()
      await expect(revealing).resolves.toBeUndefined()
    } finally {
      retireHidden()
      displayedDecode.mockRestore()
    }
  } finally {
    controller.abort()
    retireFirst()
    retireAdded()
    vi.useRealTimers()
  }
})

it('commits the selected source once before displayed decode, so React cannot restart a ready image load', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let resolveResource!: () => void
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        return new Promise<void>(resolve => {
          resolveResource = resolve
        })
      }
    },
  )
  const assign = vi.spyOn(HTMLImageElement.prototype, 'setAttribute')
  const displayedDecode = vi
    .spyOn(HTMLImageElement.prototype, 'decode')
    .mockResolvedValue(undefined)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const url = 'https://single-source-owner.test/art.jpg'
  try {
    await act(() => root.render(<Image src={url} alt="Album" width={1000} height={1000} />))
    // The first load starts in the mount commit, beside the decoder (React assigns an img's src
    // again in that commit, while the load is in flight). Nothing may assign it after the decode.
    expect(host.querySelector('img')!.src).toBe(url)
    const assigned = () =>
      assign.mock.calls.filter(([name, source]) => name === 'src' && source === url).length
    const atMount = assigned()
    await act(() => resolveResource())
    expect(host.querySelector('img')!.src).toBe(url)
    expect(assigned()).toBe(atMount)
    expect(displayedDecode).toHaveBeenCalledTimes(1)
    expect(host.querySelector('img')!.dataset.satinImageState).toBe('ready')
  } finally {
    await act(() => root.unmount())
    host.remove()
    assign.mockRestore()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('loads first artwork with one request under no-store and shows it only after its node decodes', async () => {
  // WebKit's rule for a no-store image, measured on iPhone: a load that starts while another load
  // of the URL is in flight shares that request; a load that starts after it finished requests
  // the URL again. The detached decoder and the displayed node must start together.
  // A relative URL, as apps write them: the node must not switch to the decoder's absolute string.
  const url = '/media/no-store-cover.jpg'
  const absolute = new URL(url, document.baseURI).href
  const network = { requests: 0, inFlight: new Set<string>(), finished: new Set<string>() }
  const start = (source: string) => {
    if (source.startsWith('data:') || network.inFlight.has(source)) return
    network.requests++
    network.inFlight.add(source)
  }
  let respond!: () => void
  const response = new Promise<void>(resolve => {
    respond = () => {
      network.inFlight.delete(absolute)
      network.finished.add(absolute)
      resolve()
    }
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      #src = ''
      get src() {
        return this.#src
      }
      set src(value: string) {
        this.#src = new URL(value, document.baseURI).href
        start(this.#src)
      }
      decode() {
        return response
      }
    },
  )
  const sources: string[] = []
  const setAttribute = HTMLImageElement.prototype.setAttribute
  const assign = vi.spyOn(HTMLImageElement.prototype, 'setAttribute').mockImplementation(function (
    this: HTMLImageElement,
    name: string,
    value: string,
  ) {
    if (name === 'src') {
      sources.push(value)
      start(new URL(value, document.baseURI).href)
    }
    return setAttribute.call(this, name, value)
  })
  let decodeDisplayed!: () => void
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(
    () =>
      new Promise<void>(resolve => {
        decodeDisplayed = resolve
      }),
  )
  const phases: string[] = []
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (alt: string) =>
    act(() =>
      root.render(
        <StrictMode>
          <AsyncImage
            src={url}
            alt={alt}
            width={300}
            height={300}
            style={{ background: 'gray' }}
            onLoad={event =>
              phases.push(
                event.currentTarget.hasAttribute('data-satin-image-concealed')
                  ? 'load while concealed'
                  : 'load',
              )
            }
            onPhaseChange={phase => phases.push(phase.phase)}
          />
        </StrictMode>,
      ),
    )
  try {
    await render('Cover')
    const image = host.querySelector('img')!
    expect(image.src).toBe(absolute)
    expect(image.hasAttribute('data-satin-image-concealed')).toBe(true)
    expect(image.style.objectPosition).toBe('-99999px -99999px')
    // The node keeps the box an app styles as its placeholder.
    expect(image.style.background).toBe('gray')
    // Glass and transition clones see what the DOM shows: no image content yet, so nothing to wait
    // for and nothing that failed (a capture draws the grey box and reports no error).
    expect(paintedImage(image)).toBeUndefined()
    await act(async () => {
      respond()
      image.dispatchEvent(new Event('load'))
    })
    // The bytes arrived and the detached decoder holds them, but this node has not decoded them:
    // still nothing shows, also through a render that reads the now-filled shared cache.
    expect(image.hasAttribute('data-satin-image-concealed')).toBe(true)
    await render('New cover')
    expect(image.hasAttribute('data-satin-image-concealed')).toBe(true)
    expect(image.style.objectPosition).toBe('-99999px -99999px')
    expect(phases).toEqual(['empty'])
    await act(async () => decodeDisplayed())
    expect(image.hasAttribute('data-satin-image-concealed')).toBe(false)
    expect(image.style.objectPosition).toBe('')
    expect(image.getAttribute('decoding')).toBe('sync')
    expect(image.dataset.satinImageState).toBe('ready')
    expect(image.src).toBe(absolute)
    // One src string from the first commit on: any change would start a new load in WebKit.
    expect(new Set(sources)).toEqual(new Set([absolute]))
    // The app's onLoad arrives once, from the commit that shows the image.
    expect(phases).toEqual(['empty', 'load', 'success'])
    expect(displayedDecode).toHaveBeenCalledTimes(1)
    expect(network.requests).toBe(1)
  } finally {
    await act(() => root.unmount())
    host.remove()
    assign.mockRestore()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('reports one error per request, and shows a loaded image whose own decode rejects', async () => {
  // A broken first load fails twice over: the displayed node's native error, then the decoder's
  // rejection. The app hears it once per request, also after the source is replaced.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rejectDecoder = new Map<string, (error: Error) => void>()
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        if (!this.src.includes('/broken-')) return Promise.resolve()
        return new Promise<void>((_, reject) => rejectDecoder.set(this.src, reject))
      }
    },
  )
  // WebKit can reject decode() for an SVG it loaded and draws.
  let refuseDisplayedDecode!: () => void
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(
    () =>
      new Promise<void>((_, reject) => {
        refuseDisplayedDecode = () => reject(new DOMException('decode refused', 'EncodingError'))
      }),
  )
  const events: string[] = []
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (src: string) =>
    act(() =>
      root.render(
        <StrictMode>
          <AsyncImage
            src={src}
            alt="Cover"
            width={80}
            height={60}
            onLoad={() => events.push('load')}
            onError={() => events.push('error')}
            onPhaseChange={phase => events.push(phase.phase)}
          />
        </StrictMode>,
      ),
    )
  const fail = async (src: string) => {
    await render(src)
    const image = host.querySelector('img')!
    await act(async () => {
      image.dispatchEvent(new Event('error'))
      rejectDecoder.get(src)!(new Error('Artwork unavailable'))
    })
  }
  try {
    await fail('https://outcome.test/broken-a.jpg')
    expect(events).toEqual(['empty', 'failure', 'error'])
    await fail('https://outcome.test/broken-b.jpg')
    expect(events).toEqual(['empty', 'failure', 'error', 'empty', 'failure', 'error'])

    events.length = 0
    const valid = 'https://outcome.test/vector.svg#cover'
    await render(valid)
    const image = host.querySelector('img')!
    Object.defineProperty(image, 'complete', { configurable: true, value: true })
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 80 })
    await act(async () => {
      image.dispatchEvent(new Event('load'))
      refuseDisplayedDecode()
    })
    expect(image.src).toBe(valid)
    expect(image.dataset.satinImageState).toBe('ready')
    expect(events).toEqual(['empty', 'load', 'success'])

    // A loaded image whose own decode never settles is shown after a bound, not hidden forever.
    events.length = 0
    displayedDecode.mockImplementation(() => new Promise<void>(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    Object.defineProperty(image, 'complete', { configurable: true, value: false })
    await render('https://outcome.test/stalled.png')
    Object.defineProperty(image, 'complete', { configurable: true, value: true })
    await act(async () => image.dispatchEvent(new Event('load')))
    await act(() => vi.advanceTimersByTimeAsync(999))
    expect(image.hasAttribute('data-satin-image-concealed')).toBe(true)
    expect(events).toEqual(['empty'])
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(image.hasAttribute('data-satin-image-concealed')).toBe(false)
    expect(events).toEqual(['empty', 'load', 'success'])
  } finally {
    vi.useRealTimers()
    await act(() => root.unmount())
    host.remove()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('gives each request on a node its own load, after its own decode', async () => {
  // A → B → A on one node is three requests, and so is a request option change on a loaded URL.
  // Each load reaches the app once, and only after that request's own decode has revealed it.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        return this.src.includes('/b.') ? new Promise<void>(() => {}) : Promise.resolve()
      }
    },
  )
  let holdDecode = false
  let finishDecode = () => {}
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() =>
    holdDecode
      ? new Promise<void>(resolve => {
          finishDecode = resolve
        })
      : Promise.resolve(),
  )
  const loads: string[] = []
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (src: string, crossOrigin?: 'anonymous') =>
    act(() =>
      root.render(
        <StrictMode>
          <AsyncImage
            src={src}
            alt="Cover"
            width={80}
            height={60}
            crossOrigin={crossOrigin}
            onLoad={event => loads.push(event.currentTarget.src)}
          />
        </StrictMode>,
      ),
    )
  const a = 'https://generation.test/a.png'
  const b = 'https://generation.test/b.png'
  try {
    await render(a)
    const image = host.querySelector('img')!
    await act(async () => image.dispatchEvent(new Event('load')))
    expect(loads).toEqual([a])
    // B never loads before the node returns to A, whose new load is reported too.
    await render(b)
    await render(a)
    await act(async () => image.dispatchEvent(new Event('load')))
    expect(loads).toEqual([a, a])

    // New request options: the new load waits for the new request's decode.
    holdDecode = true
    await render(a, 'anonymous')
    await act(async () => image.dispatchEvent(new Event('load')))
    expect(loads).toEqual([a, a])
    await act(async () => finishDecode())
    expect(loads).toEqual([a, a, a])
  } finally {
    await act(() => root.unmount())
    host.remove()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('does not make a cached AsyncImage delay destination reveal while its displayed node decodes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        return Promise.resolve()
      }
    },
  )
  const { retainDecodedImage, prepareDestinationImages } = await import('./resource.ts')
  const url = 'https://async-destination.test/cached.jpg'
  const resource = retainDecodedImage(url)
  await resource.ready
  resource.release()
  let finishDisplayed!: () => void
  const phases: string[] = []
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockReturnValue(
    new Promise(resolve => {
      finishDisplayed = resolve
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(() =>
      root.render(
        <AsyncImage
          src={url}
          alt="Remote"
          priority
          width={100}
          height={100}
          onPhaseChange={phase => phases.push(phase.phase)}
        />,
      ),
    )
    let revealed = false
    void prepareDestinationImages(host, new AbortController().signal).then(() => {
      revealed = true
    })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(revealed).toBe(true)
    expect(imageCapture(host.querySelector('img')!)).toBeUndefined()
    expect(phases).toEqual(['empty'])
    await act(() => finishDisplayed())
    expect(phases).toEqual(['empty', 'success'])
  } finally {
    await act(() => root.unmount())
    host.remove()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('commits current labels while retaining decoded artwork and discards superseded sources', async () => {
  const pending = new Map<string, () => void>()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      naturalWidth = 80
      naturalHeight = 80
      decode() {
        return new Promise<void>(resolve => pending.set(this.src, resolve))
      }
    },
  )
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const replacement = (name: string) => (
    <ContentAdmission>
      <div>
        <span>{name}</span>
        <Image src={`https://admission.test/${name}.jpg`} alt={name} />
      </div>
    </ContentAdmission>
  )
  try {
    await act(() =>
      root.render(
        <ContentAdmission>
          <div>Categories</div>
        </ContentAdmission>,
      ),
    )
    await act(() => root.render(replacement('Ambient')))
    expect(host.textContent).toBe('Ambient')
    expect(host.querySelector('img')!.style.visibility).toBe('hidden')
    await act(() => pending.get('https://admission.test/Ambient.jpg')!())
    expect(host.querySelector('img')!.src).toBe('https://admission.test/Ambient.jpg')
    await act(() => root.render(replacement('Indie')))
    expect(host.textContent).toBe('Indie')
    expect(host.querySelector('img')!.src).toBe('https://admission.test/Ambient.jpg')
    await act(() => root.render(replacement('Jazz')))
    await act(() => pending.get('https://admission.test/Indie.jpg')!())
    expect(host.textContent).toBe('Jazz')
    expect(host.querySelector('img')!.src).toBe('https://admission.test/Ambient.jpg')
    await act(() => pending.get('https://admission.test/Jazz.jpg')!())
    expect(host.querySelector('img')!.src).toBe('https://admission.test/Jazz.jpg')
    expect(host.querySelector('img')!.getAttribute('decoding')).toBe('sync')
  } finally {
    await act(() => root.unmount())
    host.remove()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('settles failed local artwork as a placeholder without reporting a glass capture failure', async () => {
  let rejectAsset = () => {}
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      naturalWidth = 80
      naturalHeight = 80
      decode() {
        if (this.src.startsWith('data:')) return Promise.resolve()
        return new Promise<void>((_, reject) => {
          rejectAsset = () => reject(Error('Loading error'))
        })
      }
    },
  )
  const displayedDecode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const errors = getGlassErrors().length
  try {
    await act(() =>
      root.render(
        <Image src="https://failure.test/missing.jpg" alt="Missing" width={80} height={80} />,
      ),
    )
    const captured = imageCapture(host.querySelector('img')!)!
    const capture = rasterProductionSourceTiles({
      scratch: {} as HTMLCanvasElement,
      measured: {
        top: 0,
        left: 0,
        layout: {
          width: 80,
          height: 80,
          contentHeight: 80,
          nodes: [
            {
              kind: 'image',
              id: 'failed-artwork',
              x: 0,
              y: 0,
              width: 80,
              height: 80,
              color: 'transparent',
              imageSource: captured.source,
              imageReady: captured.ready,
            },
          ],
        },
      } as never,
      width: 80,
      height: 80,
      resolution: 1,
      dark: false,
      readback: false,
    }).catch(() => {})
    await act(async () => {
      rejectAsset()
      await capture
    })
    expect(host.querySelector('img')!.dataset.satinImageState).toBe('error')
    expect(host.querySelector('img')!.src).toMatch(/^data:image/)
    const failurePixels = new DOMParser().parseFromString(
      decodeURIComponent(host.querySelector('img')!.src.split(',')[1]!),
      'image/svg+xml',
    )
    expect(failurePixels.documentElement.getAttribute('viewBox')).toBe('0 0 80 80')
    expect(failurePixels.querySelector('[stroke] path')).not.toBeNull()
    expect(host.querySelector('img')!.alt).toBe('Missing')
    expect(getGlassErrors()).toHaveLength(errors)
    await act(() =>
      root.render(
        <ContentAdmission>
          <div>
            Failed results
            <Image src="https://failure.test/admitted.jpg" alt="Failed" />
          </div>
        </ContentAdmission>,
      ),
    )
    await act(() => rejectAsset())
    expect(host.textContent).toBe('Failed results')
    expect(host.querySelector('img')!.dataset.satinImageState).toBe('error')
    expect(decodeURIComponent(host.querySelector('img')!.src)).toContain('stroke=')
    expect(host.querySelector('[data-satin-content-pending]')).toBeNull()
  } finally {
    await act(() => root.unmount())
    host.remove()
    displayedDecode.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('commits over-budget first mounts and releases abandoned simultaneous admissions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const pending = new Map<string, () => void>()
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      naturalWidth = 4096
      naturalHeight = 4096
      decode() {
        return new Promise<void>(resolve => pending.set(this.src, resolve))
      }
    },
  )
  const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue()
  const { peekDecodedImage } = await import('./resource.ts')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const first = 'https://retention.test/first.jpg'
  const abandoned = 'https://retention.test/abandoned.jpg'
  try {
    await act(() =>
      root.render(
        <ContentAdmission>
          <Image key="first" src={first} alt="First" />
          <Image key="abandoned" src={abandoned} alt="Abandoned" />
        </ContentAdmission>,
      ),
    )
    await act(() => pending.get(first)!())
    expect(host.querySelector('img[alt="First"]')!.getAttribute('data-satin-image-state')).toBe(
      'ready',
    )
    expect(host.querySelectorAll('[data-satin-content-pending]')).toHaveLength(1)
    await act(() =>
      root.render(
        <ContentAdmission>
          <Image key="first" src={first} alt="First" />
        </ContentAdmission>,
      ),
    )
    await act(() => pending.get(abandoned)!())
    expect(peekDecodedImage(abandoned)).toBeUndefined()
    expect(host.querySelector('[data-satin-content-pending]')).toBeNull()
    expect(peekDecodedImage(first)).toBeDefined()
  } finally {
    await act(() => root.unmount())
    host.remove()
    decode.mockRestore()
    vi.unstubAllGlobals()
  }
  expect(peekDecodedImage(first)).toBeUndefined()
})

it('preserves successful AsyncImage phases when reachability recovers', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response()),
  )
  let failedOnce = false
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      naturalWidth = 80
      naturalHeight = 80
      decode() {
        if (this.src.endsWith('/retry.jpg') && !failedOnce) {
          failedOnce = true
          return Promise.reject(new Error('Artwork unavailable'))
        }
        return Promise.resolve()
      }
    },
  )
  Object.defineProperty(document, 'images', {
    configurable: true,
    get: () => document.querySelectorAll('img'),
  })
  const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue()
  const { ReachabilityProvider } = await import('../reachability/react.tsx')
  const phases: string[] = []
  const retryPhases: string[] = []
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(() =>
      root.render(
        <ReachabilityProvider
          profile={{
            connectivity: 'server',
            reachability: {
              probe: { url: '/health', method: 'HEAD', timeoutMs: 1000 },
              defaultRoutePolicy: 'local-first',
              routes: {},
              surfaces: { localFirst: 'banner', requiresServer: 'full-screen' },
            },
          }}
        >
          <AsyncImage
            src="https://recovery.test/healthy.jpg"
            alt="Healthy"
            onPhaseChange={phase => phases.push(phase.phase)}
          />
          <AsyncImage
            src="https://recovery.test/retry.jpg"
            alt="Retry"
            width={80}
            height={80}
            onError={() => retryPhases.push('error')}
            onPhaseChange={phase => retryPhases.push(phase.phase)}
          />
        </ReachabilityProvider>,
      ),
    )
    expect(phases).toEqual(['empty', 'success'])
    expect(retryPhases).toEqual(['empty', 'failure', 'error'])
    await act(() => window.dispatchEvent(new Event('offline')))
    await act(() => window.dispatchEvent(new Event('online')))
    expect(phases).toEqual(['empty', 'success'])
    expect(retryPhases).toEqual(['empty', 'failure', 'error', 'empty', 'success'])
    expect(
      [...host.querySelectorAll('img')].every(image => image.dataset.satinImageState === 'ready'),
    ).toBe(true)
  } finally {
    await act(() => root.unmount())
    host.remove()
    decode.mockRestore()
    vi.unstubAllGlobals()
  }
})
