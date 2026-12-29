import { errorMessage } from '@workerdeck/protocol'
import { z } from 'zod'

export type GatewayToolShape = { readonly description: string; readonly shape: z.ZodRawShape; readonly strict?: boolean }

export type GatewayToolOutput = { text: string; isError: boolean }

export type GatewayToolSpec<N extends string = string> = { name: N; description: string; inputSchema: Record<string, unknown> }

export type GatewayToolHandlers<S extends Record<string, GatewayToolShape>, D> = {
  [K in keyof S]: (directory: D, from: string, input: z.infer<z.ZodObject<S[K]['shape']>>) => Promise<GatewayToolOutput>
}

export type GatewayToolFamily<S extends Record<string, GatewayToolShape>, D> = {
  readonly names: (keyof S & string)[]
  is(name: string): name is keyof S & string
  specs(names?: readonly (keyof S & string)[]): GatewayToolSpec<keyof S & string>[]
  run(directory: D, from: string, name: keyof S & string, args: unknown): Promise<GatewayToolOutput>
}

export function gatewayToolSchema(tool: GatewayToolShape) {
  return tool.strict ? z.strictObject(tool.shape) : z.object(tool.shape)
}

export function defineToolFamily<S extends Record<string, GatewayToolShape>, D>(
  shapes: S,
  handlers: GatewayToolHandlers<S, D>,
): GatewayToolFamily<S, D> {
  const names = Object.keys(shapes) as (keyof S & string)[]
  return {
    names,
    is: (name): name is keyof S & string => Object.hasOwn(shapes, name),
    specs: (subset = names) => subset.map((name) => gatewayToolSpec(name, shapes[name]!)),
    run: async (directory, from, name, args) => {
      try {
        const tool = shapes[name]!
        if (Object.keys(tool.shape).length === 0) {
          return await handlers[name](directory, from, {} as never)
        }
        const input = gatewayToolSchema(tool).safeParse(tool.strict && args === null ? null : (args ?? {}))
        if (!input.success) {
          return invalidArguments(
            name,
            input.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '),
          )
        }
        return await handlers[name](directory, from, input.data as never)
      } catch (error) {
        return { text: errorMessage(error), isError: true }
      }
    },
  }
}

export function gatewayToolSpec<N extends string>(name: N, tool: GatewayToolShape): GatewayToolSpec<N> {
  return { name, description: tool.description, inputSchema: z.toJSONSchema(gatewayToolSchema(tool)) as Record<string, unknown> }
}

export function invalidArguments(name: string, detail: string): GatewayToolOutput {
  return { text: `invalid arguments for ${name}: ${detail}`, isError: true }
}

// Resolved per call, so a closed server's directory answers `unavailable` instead of a stale one.
export function lateBoundDirectory<T extends object>(
  methods: readonly (keyof T & string)[],
  own: () => T | undefined,
  unavailable: string,
): T {
  const resolve = (): T => {
    const directory = own()
    if (!directory) {
      throw new Error(unavailable)
    }
    return directory
  }
  const handle: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const method of methods) {
    handle[method] = async (...args) => {
      const directory = resolve()
      const fn = directory[method]
      return typeof fn === 'function' ? (fn as (...args: unknown[]) => unknown).apply(directory, args) : undefined
    }
  }
  return handle as T
}
