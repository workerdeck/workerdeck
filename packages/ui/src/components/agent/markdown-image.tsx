import { defaultRehypePlugins, type StreamdownProps } from 'streamdown'
import { parseFileLink } from '../../lib/file-link.ts'
import { REMOTE_IMAGE_NOTICE } from '../../lib/url-policy.ts'
import { useFileLinks } from '../terminal/file-link.tsx'
import { IMAGE_BOX_LINES, IMAGE_UNAVAILABLE, baseName } from '../terminal/image-box.ts'
import { ViewableImage } from './image-viewer.tsx'
import { useHostImageSrc } from './tool-result-image.tsx'

// Streamdown's sanitize drops `file:` sources and its harden step blocks or re-roots relative ones, so
// a host path is carried through both as an address on a reserved, never-resolving host. It is hex because
// harden also rejects percent-encoded traversal (`..%2F`).
const LOCAL_PREFIX = 'https://local-image.invalid/'

const LOCAL_LINK_PREFIX = 'https://local-link.invalid/'

const WEB_SOURCE = /^(?:https?:|data:image\/|blob:)/i

const REMOTE_SOURCE = /^https?:/i

export { REMOTE_IMAGE_NOTICE }

type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }

function shieldLocalImages() {
  return (tree: HastNode) => {
    walk(tree)
  }
}

function walk(node: HastNode): void {
  if (node.type === 'element' && node.tagName === 'img' && node.properties) {
    const src = node.properties.src
    if (typeof src === 'string' && src.trim() && !WEB_SOURCE.test(src.trim())) {
      node.properties.src = LOCAL_PREFIX + toHex(src.trim())
    }
  }
  if (node.type === 'element' && node.tagName === 'a' && node.properties) {
    const href = node.properties.href
    if (typeof href === 'string' && parseFileLink(href, '/')) {
      node.properties.href = LOCAL_LINK_PREFIX + toHex(href.trim())
    }
  }
  for (const child of node.children ?? []) {
    walk(child)
  }
}

export const MARKDOWN_REHYPE_PLUGINS: NonNullable<StreamdownProps['rehypePlugins']> = [
  shieldLocalImages,
  ...Object.values(defaultRehypePlugins),
]

function toHex(text: string): string {
  return Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): string | undefined {
  if (!/^(?:[0-9a-f]{2})+$/.test(hex)) {
    return undefined
  }
  return new TextDecoder().decode(Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16)))
}

function unshield(value: string | undefined, prefix: string): string | undefined {
  if (!value?.startsWith(prefix)) {
    return undefined
  }
  return fromHex(value.slice(prefix.length))
}

export function localImagePath(src: string | undefined): string | undefined {
  return unshield(src, LOCAL_PREFIX)
}

export function localLinkTarget(href: string | undefined): string | undefined {
  return unshield(href, LOCAL_LINK_PREFIX)
}

// A remote image loads the moment it renders, so a transcript an agent was talked into writing could beacon out
// whatever it can read. It is shown as a link instead: opening it is the user's decision, and a navigation, not a load.
export function remoteImageHost(src: string | undefined): string | undefined {
  if (!src || !REMOTE_SOURCE.test(src.trim()) || localImagePath(src) !== undefined) {
    return undefined
  }
  try {
    return new URL(src.trim()).host
  } catch {
    return undefined
  }
}

export function MarkdownImage({ src, alt }: { src?: unknown; alt?: unknown }) {
  const raw = typeof src === 'string' ? src : undefined
  const remoteHost = remoteImageHost(raw)
  if (remoteHost !== undefined) {
    return <RemoteImageLink href={raw!.trim()} host={remoteHost} alt={alt} />
  }
  return <LoadedMarkdownImage raw={raw} alt={alt} />
}

function RemoteImageLink({ href, host, alt }: { href: string; host: string; alt?: unknown }) {
  const label = typeof alt === 'string' && alt ? `${alt} · ` : ''
  const text = `${label}${host} (${REMOTE_IMAGE_NOTICE})`
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" data-tone="faint" title={href}>
      {text}
    </a>
  )
}

function LoadedMarkdownImage({ raw, alt }: { raw?: string; alt?: unknown }) {
  const links = useFileLinks()
  const local = localImagePath(raw)
  const path = local === undefined ? undefined : parseFileLink(local, links?.cwd)?.path
  const host = useHostImageSrc(path)
  const resolved = local === undefined ? raw : host.src
  const label = typeof alt === 'string' && alt ? alt : undefined
  const name = path ? baseName(path) : (label ?? 'image')
  const failed = local !== undefined && (path === undefined || host.failed)

  return (
    <span
      className="term-image"
      data-state={resolved ? 'loaded' : failed ? 'failed' : 'pending'}
      style={{ height: `calc(var(--term-line) * ${IMAGE_BOX_LINES})` }}
    >
      {resolved ? (
        <ViewableImage image={{ src: resolved, name }}>
          <img src={resolved} alt={label ?? name} />
        </ViewableImage>
      ) : (
        <span data-tone="faint">{failed ? `${IMAGE_UNAVAILABLE} · ${local ?? name}` : name}</span>
      )}
    </span>
  )
}
