import { describe, expect, it } from 'vitest'
import { remoteHost, safeImageUrl, safeLinkUrl } from '../src/lib/url-policy.ts'

describe('safeLinkUrl', () => {
  it('passes web, blob and page-relative addresses', () => {
    for (const url of ['https://example.com/a', 'http://example.com', 'blob:https://example.com/1', '/files/a.txt', '#top', 'a/b.txt']) {
      expect(safeLinkUrl(url)).toBe(url)
    }
    expect(safeLinkUrl('  https://example.com/a ')).toBe('https://example.com/a')
  })

  it('refuses every scheme that can run or carry code', () => {
    const refused = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\nscript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/png;base64,AAAA',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '',
      undefined,
    ]
    for (const url of refused) {
      expect(safeLinkUrl(url)).toBeUndefined()
    }
  })
})

describe('safeImageUrl', () => {
  it('adds data addresses, for images only', () => {
    expect(safeImageUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
    expect(safeImageUrl('DATA:IMAGE/svg+xml,<svg/>')).toBe('DATA:IMAGE/svg+xml,<svg/>')
    expect(safeImageUrl('data:text/html,<img>')).toBeUndefined()
    expect(safeImageUrl('javascript:alert(1)')).toBeUndefined()
    expect(safeImageUrl('blob:https://example.com/1')).toBe('blob:https://example.com/1')
  })
})

describe('remoteHost', () => {
  it('names the host of an address that would be fetched over the network', () => {
    expect(remoteHost('https://cdn.example.com:8443/a.png')).toBe('cdn.example.com:8443')
    expect(remoteHost('//cdn.example.com/a.png')).toBe('cdn.example.com')
    expect(remoteHost('/local/a.png')).toBeUndefined()
    expect(remoteHost('blob:https://example.com/1')).toBeUndefined()
    expect(remoteHost('data:image/png;base64,AAAA')).toBeUndefined()
  })
})
