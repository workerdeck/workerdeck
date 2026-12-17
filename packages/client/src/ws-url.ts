export function sessionWsUrl(
  baseUrl: string,
  sessionId: string,
  afterSeq: number,
  truncateResults = false,
  imageRefs = false,
  conversation?: number,
  slim = false,
): string {
  const query =
    `afterSeq=${afterSeq}` +
    (truncateResults ? '&truncateResults=1' : '') +
    (imageRefs ? '&imageRefs=1' : '') +
    (slim ? '&slim=1' : '') +
    (conversation === undefined ? '' : `&conversation=${conversation}`)
  return `${baseUrl.replace(/^http/, 'ws')}/sessions/${encodeURIComponent(sessionId)}/ws?${query}`
}
