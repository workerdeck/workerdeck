import { createContext, useContext, type ReactNode } from 'react'
import type { TranscriptItem } from '@workerdeck/react'
import type { ToolCallItem } from './blocks.ts'

export type ToolDrawing = {
  title?: string
  summary?: string
  note?: string
  // `undefined` keeps the row's own output block, `null` draws none.
  body?: (open: boolean) => ReactNode
}

export type HostRender = {
  item?: (item: TranscriptItem) => ReactNode | undefined
  tool?: (item: ToolCallItem) => ToolDrawing | undefined
}

const HostRenderContext = createContext<HostRender | undefined>(undefined)

export function HostRenderProvider({ value, children }: { value: HostRender | undefined; children: ReactNode }) {
  return <HostRenderContext.Provider value={value}>{children}</HostRenderContext.Provider>
}

export function useHostItem(item: TranscriptItem): ReactNode | undefined {
  return useContext(HostRenderContext)?.item?.(item)
}

export function useToolDrawing(item: ToolCallItem): ToolDrawing | undefined {
  return useContext(HostRenderContext)?.tool?.(item)
}
