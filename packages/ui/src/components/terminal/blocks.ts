import type { TranscriptItem } from '@workerdeck/react'
import { parkedTitle } from '../../lib/parked-questions.ts'
import { foldsTogether, isPeerSend } from './tool-run.ts'

export type ToolCallItem = Extract<TranscriptItem, { kind: 'tool_call' }>

// `user` items carry `parentToolUseId` only optionally (only a subagent's brief has the key); the other kinds carry it as `string | null`.
export function parentOf(item: TranscriptItem): string | undefined {
  const parent = 'parentToolUseId' in item ? item.parentToolUseId : undefined
  return parent ?? undefined
}

export function subagentItems(items: readonly TranscriptItem[], parentToolUseId: string): TranscriptItem[] {
  return items.filter((item) => parentOf(item) === parentToolUseId)
}

export function isRunCall(item: TranscriptItem): item is ToolCallItem {
  return item.kind === 'tool_call'
}

export type ItemBlock = { key: string; item: TranscriptItem; index: number }
export type RunBlock = {
  key: string
  run: ToolCallItem[]
  indices: number[]
  index: number
}
export type LeafBlock = ItemBlock | RunBlock

export type TaskBlock = {
  key: string
  task: ToolCallItem
  children: LeafBlock[]
  childIndices: number[]
  index: number
}

export type TerminalBlock = ItemBlock | RunBlock | TaskBlock

export function taskChildItems(block: TaskBlock): TranscriptItem[] {
  return block.children.flatMap((child) => ('run' in child ? child.run : [child.item]))
}

function pushLeaf(out: LeafBlock[], item: TranscriptItem, index: number, alone?: (item: ToolCallItem) => boolean): void {
  const previous = out.at(-1)
  if (isRunCall(item) && !isPeerSend(item) && !parkedTitle(item) && !alone?.(item)) {
    if (previous && 'run' in previous && foldsTogether(previous.run[0]!, item)) {
      previous.run.push(item)
      previous.indices.push(index)
    } else {
      out.push({ key: `run:${item.id}`, run: [item], indices: [index], index })
    }
    return
  }
  out.push({ key: `${item.kind}:${item.id}`, item, index })
}

export function isHiddenThinking(item: TranscriptItem): boolean {
  return item.kind === 'thinking' && !item.addressed
}

// `skip` drops an item before grouping, so a run of calls it sat between still folds into one; indices stay the item's own.
// `alone` names a call that never folds into a run.
export function terminalBlocks(
  items: readonly TranscriptItem[],
  offset = 0,
  skip?: (item: TranscriptItem) => boolean,
  alone?: (item: ToolCallItem) => boolean,
): TerminalBlock[] {
  const topLevelCalls = new Set<string>()
  for (const item of items) {
    if (item.kind === 'tool_call' && parentOf(item) === undefined) {
      topLevelCalls.add(item.id)
    }
  }
  const childrenOf = new Map<string, { item: TranscriptItem; index: number }[]>()
  items.forEach((item, position) => {
    const parent = parentOf(item)
    if (parent !== undefined && topLevelCalls.has(parent) && !skip?.(item)) {
      const list = childrenOf.get(parent)
      if (list) {
        list.push({ item, index: offset + position })
      } else {
        childrenOf.set(parent, [{ item, index: offset + position }])
      }
    }
  })

  const out: TerminalBlock[] = []
  for (const [position, item] of items.entries()) {
    const index = offset + position
    const parent = parentOf(item)
    if ((parent !== undefined && childrenOf.has(parent)) || skip?.(item)) {
      continue
    }
    if (item.kind === 'tool_call') {
      const children = childrenOf.get(item.id)
      if (children) {
        const folded: LeafBlock[] = []
        for (const child of children) {
          pushLeaf(folded, child.item, child.index, alone)
        }
        out.push({
          key: `task:${item.id}`,
          task: item,
          children: folded,
          childIndices: children.map((child) => child.index),
          index,
        })
        continue
      }
    }
    pushLeaf(out as LeafBlock[], item, index, alone)
  }
  return out
}

export function needsBlank(previous: TranscriptItem, next: TranscriptItem): boolean {
  if (isPeerSend(previous) || isPeerSend(next)) {
    return true
  }
  return !(previous.kind === 'tool_call' && next.kind === 'tool_call')
}

function blockKind(block: TerminalBlock): string {
  if (!('item' in block)) {
    return 'tool_call'
  }
  // A peer send is a tool call on the wire and a message on the page, so it takes the blank line
  // every other message gets rather than sitting flush against the run above it.
  return isPeerSend(block.item) ? 'peer_send' : block.item.kind
}

export function blockNeedsBlank(previous: TerminalBlock, next: TerminalBlock): boolean {
  return !(blockKind(previous) === 'tool_call' && blockKind(next) === 'tool_call')
}
