import { fail } from './http.ts'

const REMOVED_FIELDS = ['owner', 'sharing', 'crossOwner'] as const

export const OWNERS_REMOVED = 'owners and agent sharing were removed in WorkerDeck 5.0'

export const RELAY_REMOVED = 'the relay was removed in WorkerDeck 5.0; gateways pair directly instead (workerdeck mesh, coming in 5.0)'

export function refuseRemovedFields(body: unknown): void {
  if (typeof body !== 'object' || body === null) {
    return
  }
  const sent = REMOVED_FIELDS.filter((key) => key in body)
  if (sent.length > 0) {
    fail(400, `${sent.join(', ')}: ${OWNERS_REMOVED}; drop ${sent.length === 1 ? 'this field' : 'these fields'} from the request`)
  }
}
