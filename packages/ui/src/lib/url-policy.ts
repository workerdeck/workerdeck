const RELATIVE_BASE = 'https://relative.invalid/'

export const REMOTE_IMAGE_NOTICE = 'remote image, not loaded'

// Parsed the way a browser would, so `java\nscript:` and friends are read as what they resolve to.
function parsed(url: string | undefined): URL | undefined {
  if (!url?.trim()) {
    return undefined
  }
  try {
    return new URL(url.trim(), RELATIVE_BASE)
  } catch {
    return undefined
  }
}

function isWeb(target: URL): boolean {
  return target.protocol === 'http:' || target.protocol === 'https:' || target.protocol === 'blob:'
}

// What a link or a download may point at: http(s), blob, or a path relative to the page. Anything else is text.
export function safeLinkUrl(url: string | undefined): string | undefined {
  const target = parsed(url)
  return target && isWeb(target) ? url!.trim() : undefined
}

// A link's targets plus `data:` when it carries an image.
export function safeImageUrl(url: string | undefined): string | undefined {
  const target = parsed(url)
  if (!target) {
    return undefined
  }
  return isWeb(target) || (target.protocol === 'data:' && /^data:image\//i.test(target.href)) ? url!.trim() : undefined
}

// The host a URL would be fetched from over the network; `undefined` for blob, data and page-relative URLs.
export function remoteHost(url: string | undefined): string | undefined {
  const target = parsed(url)
  if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:') || target.origin === new URL(RELATIVE_BASE).origin) {
    return undefined
  }
  return target.host
}
