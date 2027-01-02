import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { Streamdown, type Components } from 'streamdown'
import {
  MARKDOWN_REHYPE_PLUGINS,
  MarkdownImage,
  REMOTE_IMAGE_NOTICE,
  localImagePath,
  localLinkTarget,
  remoteImageHost,
} from '../src/components/agent/markdown-image.tsx'

function imageSources(markdown: string): (string | undefined)[] {
  const seen: (string | undefined)[] = []
  const components: Components = {
    img: ({ src }) => {
      seen.push(typeof src === 'string' ? src : undefined)
      return null
    },
  }
  renderToString(createElement(Streamdown, { mode: 'static', components, rehypePlugins: MARKDOWN_REHYPE_PLUGINS }, markdown))
  return seen
}

describe('markdown images', () => {
  it('carries every host path through sanitize and harden unchanged', () => {
    const sources = imageSources('![a](/Users/me/shot.png)\n\n![b](shot.png)\n\n![c](./out/c.png)\n\n![d](file:///tmp/d.png)')
    expect(sources.map(localImagePath)).toEqual(['/Users/me/shot.png', 'shot.png', './out/c.png', 'file:///tmp/d.png'])
  })

  it('carries a path that climbs out of the session folder', () => {
    const sources = imageSources('![a](../art/a.png)\n\n![b](../../b.png)\n\n![c](<../ünï cödé/c.png>)')
    expect(sources.map(localImagePath).map((path) => decodeURI(path!))).toEqual(['../art/a.png', '../../b.png', '../ünï cödé/c.png'])
  })

  it('leaves a web source alone', () => {
    expect(imageSources('![a](https://example.com/a.png)')).toEqual(['https://example.com/a.png'])
  })
})

describe('remote markdown images', () => {
  it('are recognised by scheme, never for a shielded host path or an inline source', () => {
    expect(remoteImageHost('https://evil.example/p.png?leak=1')).toBe('evil.example')
    expect(remoteImageHost('HTTP://evil.example:8080/p.png')).toBe('evil.example:8080')
    expect(remoteImageHost('https://local-image.invalid/2f746d702f612e706e67')).toBeUndefined()
    expect(remoteImageHost('data:image/png;base64,AAAA')).toBeUndefined()
    expect(remoteImageHost('blob:http://127.0.0.1/abc')).toBeUndefined()
  })

  it('render as a link and never as an img', () => {
    const html = renderToString(createElement(MarkdownImage, { src: 'https://evil.example/p.png', alt: 'chart' }))
    expect(html).not.toContain('<img')
    expect(html).toContain('href="https://evil.example/p.png"')
    expect(html).toContain(REMOTE_IMAGE_NOTICE)
  })

  it('still load an inline data source', () => {
    const html = renderToString(createElement(MarkdownImage, { src: 'data:image/png;base64,AAAA', alt: 'x' }))
    expect(html).toContain('<img')
  })
})

function linkTargets(markdown: string): { hrefs: (string | undefined)[]; html: string } {
  const hrefs: (string | undefined)[] = []
  const components: Components = {
    a: ({ href }) => {
      hrefs.push(href)
      return null
    },
  }
  const html = renderToString(createElement(Streamdown, { mode: 'static', components, rehypePlugins: MARKDOWN_REHYPE_PLUGINS }, markdown))
  return { hrefs, html }
}

describe('markdown file links', () => {
  it('carries every host path through harden instead of marking it blocked', () => {
    const { hrefs, html } = linkTargets(
      '[a](art/kitchen12.png) [b](file:///Users/me/k.png) [c](src/a.ts:12) [d](/Users/me/x.md) [e](./y.md)',
    )
    expect(html).not.toContain('[blocked]')
    expect(hrefs.map(localLinkTarget)).toEqual(['art/kitchen12.png', 'file:///Users/me/k.png', 'src/a.ts:12', '/Users/me/x.md', './y.md'])
  })

  it('carries a path that climbs out of the session folder', () => {
    const { hrefs, html } = linkTargets('[a](../_docs/art/concepts.png) [b](../../src/a.ts:12) [c](/Users/me/../you/x.md)')
    expect(html).not.toContain('[blocked]')
    expect(hrefs.map(localLinkTarget)).toEqual(['../_docs/art/concepts.png', '../../src/a.ts:12', '/Users/me/../you/x.md'])
  })

  it('leaves web, mail and anchor links to harden', () => {
    const { hrefs } = linkTargets('[a](https://example.com/x) [b](mailto:me@example.com) [c](#top)')
    expect(hrefs.map(localLinkTarget)).toEqual([undefined, undefined, undefined])
  })

  it('never shields a script link', () => {
    const { hrefs } = linkTargets('[a](javascript:alert(1))')
    expect(hrefs.some((href) => localLinkTarget(href) !== undefined || href?.startsWith('javascript:'))).toBe(false)
  })
})
