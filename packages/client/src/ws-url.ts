// The replay filters and framing a session socket asks for; every one is opt-in, and a gateway that predates one ignores it.
export type SessionSocketOptions = {
  truncateResults?: boolean
  imageRefs?: boolean
  slim?: boolean
  batch?: boolean
  conversation?: number
}

export function sessionWsUrl(baseUrl: string, sessionId: string, afterSeq: number, options: SessionSocketOptions = {}): string {
  const query =
    `afterSeq=${afterSeq}` +
    (options.truncateResults ? '&truncateResults=1' : '') +
    (options.imageRefs ? '&imageRefs=1' : '') +
    (options.slim ? '&slim=1' : '') +
    (options.batch ? '&batch=1' : '') +
    (options.conversation === undefined ? '' : `&conversation=${options.conversation}`)
  return `${baseUrl.replace(/^http/, 'ws')}/sessions/${encodeURIComponent(sessionId)}/ws?${query}`
}
