export const REMOTE_IMAGE_NOTICE = 'remote image, not loaded'

// Where addresses resolve: the document's base, and the origin that counts as this page's own.
export type Page = { base: string; origin?: string }

const DETACHED: Page = { base: 'https://relative.invalid/' }

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const WEB_SCHEME = /^https?:/i
const WEB_ABSOLUTE = /^https?:[\\/]{2}/i

function currentPage(): Page {
  return typeof document === 'undefined' ? DETACHED : { base: document.baseURI, origin: location.origin }
}

// What the URL parser drops before it reads an address: tabs and newlines anywhere, controls and spaces at the ends.
function cleaned(url: string): string {
  // eslint-disable-next-line no-control-regex -- the control range is the point
  return url.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+|[\u0000- ]+$/g, '')
}

type Resolved = { target: URL; text: string; page: Page }

function resolved(url: string | undefined, page: Page): Resolved | undefined {
  const text = url === undefined ? '' : cleaned(url)
  // `https:host/x` and `https:/host/x` are a path on an https page and another host on an http one: refused, not guessed.
  if (!text || (WEB_SCHEME.test(text) && !WEB_ABSOLUTE.test(text))) {
    return undefined
  }
  try {
    return { target: new URL(text, page.base), text, page }
  } catch {
    return undefined
  }
}

function localOrigin(page: Page): string {
  return page.origin ?? new URL(page.base).origin
}

// The address as the browser will read it. Without a document a page-relative address stays as written, because
// what it resolves against is not known yet.
function written({ target, text, page }: Resolved): string {
  const relative = !SCHEME.test(text) && target.origin === new URL(page.base).origin
  return page === DETACHED && relative ? text : target.href
}

function isWeb(target: URL): boolean {
  return target.protocol === 'http:' || target.protocol === 'https:' || target.protocol === 'blob:'
}

// What a link or a download may point at: http(s), blob, or a path relative to the page. Anything else is text.
export function safeLinkUrl(url: string | undefined, page: Page = currentPage()): string | undefined {
  const address = resolved(url, page)
  return address && isWeb(address.target) ? written(address) : undefined
}

// A link's targets plus `data:` when it carries an image.
export function safeImageUrl(url: string | undefined, page: Page = currentPage()): string | undefined {
  const address = resolved(url, page)
  if (!address) {
    return undefined
  }
  return isWeb(address.target) || isImageData(address.target) ? written(address) : undefined
}

function isImageData(target: URL): boolean {
  return target.protocol === 'data:' && /^data:image\//i.test(target.href)
}

export function isImageDataUrl(url: string | undefined, page: Page = currentPage()): boolean {
  const address = resolved(url, page)
  return address !== undefined && isImageData(address.target)
}

// The host an address would be fetched from when that is not this page's own origin, judged on what it resolves
// to: a protocol-relative address, or a relative one under a foreign `<base>`, is as remote as a full one.
export function remoteHost(url: string | undefined, page: Page = currentPage()): string | undefined {
  const address = resolved(url, page)
  if (!address || (address.target.protocol !== 'http:' && address.target.protocol !== 'https:')) {
    return undefined
  }
  return address.target.origin === localOrigin(page) ? undefined : address.target.host
}
