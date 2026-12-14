import { describe, expect, it } from 'vitest'
import { isImageDataUrl, remoteHost, safeImageUrl, safeLinkUrl, type Page } from '../src/lib/url-policy.ts'

const APP: Page = { base: 'http://app.test/panel/', origin: 'http://app.test' }
const SECURE_APP: Page = { base: 'https://app.test/panel/', origin: 'https://app.test' }
const FOREIGN_BASE: Page = { base: 'https://cdn.evil.test/assets/', origin: 'http://app.test' }

describe('safeLinkUrl', () => {
  it('passes web and blob addresses, as the browser will read them', () => {
    expect(safeLinkUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(safeLinkUrl('  HTTPS://Example.com/a ')).toBe('https://example.com/a')
    expect(safeLinkUrl('http://example.com')).toBe('http://example.com/')
    expect(safeLinkUrl('blob:https://example.com/1')).toBe('blob:https://example.com/1')
    expect(safeLinkUrl('//cdn.example.com/a')).toBe('https://cdn.example.com/a')
  })

  it('keeps a page-relative address as written when there is no document to resolve it against', () => {
    for (const url of ['/files/a.txt', '#top', 'a/b.txt']) {
      expect(safeLinkUrl(url)).toBe(url)
    }
  })

  it('resolves a page-relative address against the page', () => {
    expect(safeLinkUrl('a/b.txt', APP)).toBe('http://app.test/panel/a/b.txt')
    expect(safeLinkUrl('#top', APP)).toBe('http://app.test/panel/#top')
    expect(safeLinkUrl('\\\\cdn.example.com\\a', APP)).toBe('http://cdn.example.com/a')
  })

  it('refuses every scheme that can run or carry code', () => {
    const refused = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\nscript:alert(1)',
      'java\tscript:alert(1)',
      '\u0001javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/png;base64,AAAA',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '',
      undefined,
    ]
    for (const url of refused) {
      expect(safeLinkUrl(url)).toBeUndefined()
      expect(safeLinkUrl(url, APP)).toBeUndefined()
    }
  })

  it('refuses a web scheme without its slashes, which is a path on one page and a host on another', () => {
    for (const url of [
      'https:cdn.example.org/x',
      'https:/cdn.example.org/x',
      'http:cdn.example.org/x',
      'HTTPS:cdn.example.org/x',
      'ht\ntps:cdn.example.org/x',
    ]) {
      for (const page of [undefined, APP, SECURE_APP]) {
        expect(safeLinkUrl(url, page)).toBeUndefined()
        expect(safeImageUrl(url, page)).toBeUndefined()
        expect(remoteHost(url, page)).toBeUndefined()
      }
    }
  })
})

describe('safeImageUrl', () => {
  it('adds data addresses, for images only', () => {
    expect(safeImageUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
    expect(safeImageUrl('DATA:IMAGE/svg+xml,<svg/>')).toBe('data:IMAGE/svg+xml,<svg/>')
    expect(safeImageUrl('data:text/html,<img>')).toBeUndefined()
    expect(safeImageUrl('javascript:alert(1)')).toBeUndefined()
    expect(safeImageUrl('blob:https://example.com/1')).toBe('blob:https://example.com/1')
    expect(isImageDataUrl('data:image/png;base64,AAAA')).toBe(true)
    expect(isImageDataUrl('data:text/html,x')).toBe(false)
    expect(isImageDataUrl('https://example.com/a.png')).toBe(false)
  })
})

describe('remoteHost', () => {
  it('names the host of an address that would be fetched from another origin', () => {
    expect(remoteHost('https://cdn.example.com:8443/a.png')).toBe('cdn.example.com:8443')
    expect(remoteHost('//cdn.example.com/a.png')).toBe('cdn.example.com')
    expect(remoteHost('//cdn.example.com/a.png', APP)).toBe('cdn.example.com')
    expect(remoteHost('\\\\cdn.example.com/a.png', APP)).toBe('cdn.example.com')
    expect(remoteHost('https://app.test/a.png', APP)).toBe('app.test')
  })

  it("does not call the page's own origin remote", () => {
    expect(remoteHost('/local/a.png')).toBeUndefined()
    expect(remoteHost('a.png', APP)).toBeUndefined()
    expect(remoteHost('http://app.test/a.png', APP)).toBeUndefined()
    expect(remoteHost('blob:https://example.com/1')).toBeUndefined()
    expect(remoteHost('data:image/png;base64,AAAA')).toBeUndefined()
  })

  it('calls a relative address remote when the page base points at another origin', () => {
    expect(remoteHost('a.png', FOREIGN_BASE)).toBe('cdn.evil.test')
    expect(remoteHost('/a.png', FOREIGN_BASE)).toBe('cdn.evil.test')
    expect(safeImageUrl('a.png', FOREIGN_BASE)).toBe('https://cdn.evil.test/assets/a.png')
  })
})
