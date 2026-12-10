// Reads give up after READ_TIMEOUT_MS: after a network change a request can hang on a dead keep-alive socket for
// minutes, and the sidebar's poll queues behind its own unsettled read, so the list would stay empty until a reload.
// Writes keep no limit; creating an agent or a sign-in may take longer.
export const READ_TIMEOUT_MS = 15_000

export const boundedFetch: typeof fetch = (input, init) => {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    return fetch(input, init)
  }
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS)
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  return fetch(input, { ...init, signal })
}
