/**
 * Type-safe DOM helper functions for PromptArea.
 *
 * These replace all `as` type assertions with proper type guards,
 * following the codebase rule: "Never use `any` or `as` assertions."
 */

import type { ChipSegment } from './types.ts'

/** URL pattern for detecting URLs in text content. */
const URL_PATTERN = /https?:\/\/[^\s),]+/g
// Type Guards

/**
 * Type guard: checks if a DOM node is an HTMLElement.
 */
export function isHTMLElement(node: Node): node is HTMLElement {
  return node instanceof HTMLElement
}

/**
 * Type guard: checks if a DOM node is a chip element
 * (an HTMLElement with data-chip-trigger attribute).
 */
export function isChipElement(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.dataset.chipTrigger !== undefined
}

/**
 * Type guard: checks if a DOM node is a BR element.
 */
export function isBRElement(node: Node): node is HTMLBRElement {
  return node instanceof HTMLBRElement
}

/**
 * Type guard: checks if a DOM node is a Text node.
 */
export function isTextNode(node: Node): node is Text {
  return node instanceof Text
}

/**
 * Checks whether a chip element was auto-resolved (created by pressing space
 * on resolveOnSpace triggers, rather than explicit dropdown selection).
 */
export function getChipAutoResolved(node: Node): boolean {
  return isChipElement(node) && node.dataset.chipAutoResolved === 'true'
}

/**
 * Type guard: checks if a DOM node is a URL link element
 * (an HTMLAnchorElement with data-url attribute).
 */
export function isLinkElement(node: Node): node is HTMLAnchorElement {
  return node instanceof HTMLAnchorElement && node.dataset.url === 'true'
}

// Safe JSON

/**
 * Safely parses a JSON string, returning `unknown` instead of `any`.
 * Returns `undefined` if parsing fails.
 */
export function safeJsonParse(json: string): unknown {
  try {
    // JSON.parse returns `any` by default. We narrow it to `unknown`
    // which is the safest pattern - callers must validate before use.
    const parsed: unknown = JSON.parse(json)
    return parsed
  } catch {
    return undefined
  }
}

/**
 * Safely serializes a value to JSON, returning undefined on failure.
 */
export function safeJsonStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}

// DOM reading helpers

/**
 * Reads the chip trigger character from a chip element's dataset.
 * Returns undefined if the node is not a chip element.
 */
export function getChipTrigger(node: Node): string | undefined {
  if (!isChipElement(node)) {
    return undefined
  }
  return node.dataset.chipTrigger
}

/**
 * Reads the chip value from a chip element's dataset.
 */
export function getChipValue(node: Node): string | undefined {
  if (!isChipElement(node)) {
    return undefined
  }
  return node.dataset.chipValue
}

/**
 * Reads the chip display text from a chip element's dataset.
 */
export function getChipDisplay(node: Node): string | undefined {
  if (!isChipElement(node)) {
    return undefined
  }
  return node.dataset.chipDisplay ?? node.textContent ?? undefined
}

/**
 * Reads and safely parses the chip data from a chip element's dataset.
 */
export function getChipData(node: Node): unknown {
  if (!isChipElement(node)) {
    return undefined
  }
  const raw = node.dataset.chipData
  if (!raw) {
    return undefined
  }
  return safeJsonParse(raw)
}

export function getChipSigil(node: Node): string | undefined {
  if (!isChipElement(node)) {
    return undefined
  }
  return node.dataset.chipSigil
}

/**
 * Length of a chip's plain-text representation (`trigger + displayText`).
 *
 * This is the single definition used wherever DOM offsets are mapped to the
 * plain-text model (cursor mapping, selection sizing). The fallbacks mirror
 * how chips are rendered: `chipDisplay` is always set, but we degrade to
 * `textContent` for resilience against externally-mutated nodes.
 */
export function chipNodeTextLength(node: HTMLElement): number {
  const trigger = node.dataset.chipSigil ?? node.dataset.chipTrigger ?? ''
  const display = node.dataset.chipDisplay ?? node.textContent ?? ''
  return trigger.length + display.length
}

/**
 * Reads a chip element into a `ChipSegment`, mirroring how chips are written
 * in `renderSegmentsToDOM`. Returns null when the node is not a chip or is
 * missing a required attribute (trigger, value, or display text).
 *
 * This is the single chip reader shared by the DOM->model sync, chip-click
 * delegation, and clipboard serialization, so they cannot diverge on which
 * fields are required or how optional `data` / `autoResolved` are attached.
 */
export function chipNodeToSegment(node: Node): ChipSegment | null {
  if (!isChipElement(node)) {
    return null
  }

  const trigger = getChipTrigger(node)
  const value = getChipValue(node)
  const displayText = getChipDisplay(node)
  if (!trigger || value === undefined || !displayText) {
    return null
  }

  const sigil = getChipSigil(node)
  const data = getChipData(node)
  const autoResolved = getChipAutoResolved(node)

  return {
    type: 'chip',
    trigger,
    value,
    displayText,
    ...(sigil !== undefined ? { sigil } : {}),
    ...(data !== undefined ? { data } : {}),
    ...(autoResolved ? { autoResolved: true } : {}),
  }
}

// DOM manipulation helpers

/**
 * Finds the index of a direct child node within a parent element.
 * Returns -1 if not found.
 */
export function indexOfChildNode(parent: HTMLElement, child: Node): number {
  const children = parent.childNodes
  for (let i = 0; i < children.length; i++) {
    if (children[i] === child) {
      return i
    }
  }
  return -1
}

/**
 * Whether a direct editor child node produces a segment when read by
 * `readSegmentsFromDOM` in use-prompt-area.ts. This is the single predicate
 * shared with `domChildIndexToSegmentIndex` below, so a DOM child index can
 * never map to a different segment index than the one the reader actually
 * produces - decoration elements (the URL `<a>` from `decorateURLsInEditor`)
 * fall through to the reader's "unknown element" branch and DO produce a text segment, so
 * they must count here too, not just chips/text/`<br>`. A chip element only
 * counts if `chipNodeToSegment` would actually accept it - the reader skips a
 * chip missing a required attribute (trigger/value/display), so this must too.
 */
export function childProducesSegment(child: Node): boolean {
  if (child.nodeType === Node.TEXT_NODE) {
    return (child.textContent ?? '') !== ''
  }
  if (isBRElement(child)) {
    return !child.dataset.sentinel
  }
  if (isChipElement(child)) {
    return chipNodeToSegment(child) !== null
  }
  if (isHTMLElement(child)) {
    return (child.textContent ?? '') !== ''
  }
  return false
}

/**
 * Maps the index of a direct child node within the editor to the index of the
 * corresponding segment in the model array, by counting `childProducesSegment`
 * matches up to (but not including) `childIndex`.
 *
 * Keeping this in one place ensures chip-removal, chip-revert, and chip
 * in-place replacement all agree on the exact same mapping rules as the reader.
 */
export function domChildIndexToSegmentIndex(editor: HTMLElement, childIndex: number): number {
  let segIdx = 0
  for (let i = 0; i < childIndex; i++) {
    if (childProducesSegment(editor.childNodes[i])) {
      segIdx++
    }
  }
  return segIdx
}

/**
 * Gets the direct child of `ancestor` that contains `descendant`.
 * Walks up from descendant until we find a node whose parent is ancestor.
 * Returns null if descendant is not inside ancestor.
 */
export function getDirectChildContaining(ancestor: HTMLElement, descendant: Node): Node | null {
  let node: Node | null = descendant
  while (node !== null) {
    if (node.parentNode === ancestor) {
      return node
    }
    node = node.parentNode
  }
  return null
}

/**
 * Unwraps a block element (div, p) by replacing it with its child nodes
 * plus a trailing BR. Used for browser DOM normalization.
 */
export function unwrapBlockElement(parent: HTMLElement, block: HTMLElement): void {
  const fragment = document.createDocumentFragment()

  while (block.firstChild) {
    fragment.appendChild(block.firstChild)
  }

  fragment.appendChild(document.createElement('br'))

  parent.replaceChild(fragment, block)
}

/**
 * Normalizes the editor DOM after browser mutations.
 *
 * Browsers insert various wrapper elements on Enter/paste:
 * - Chrome wraps new lines in <div>
 * - Safari may use <div><br></div>
 * - Some use <p> tags
 *
 * This function unwraps all non-chip block elements, leaving only:
 * - Text nodes
 * - <br> elements
 * - Chip <span> elements (with data-chip-trigger)
 */
export function normalizeEditorDOM(editor: HTMLElement): boolean {
  let changed = false
  const blockTags = new Set(['DIV', 'P', 'SECTION', 'ARTICLE', 'BLOCKQUOTE'])

  // Iterate backwards since we're modifying the DOM
  for (let i = editor.childNodes.length - 1; i >= 0; i--) {
    const child = editor.childNodes[i]

    if (!(child instanceof HTMLElement)) {
      continue
    }
    if (child.dataset.chipTrigger !== undefined) {
      continue
    }
    if (child instanceof HTMLBRElement) {
      continue
    }

    const tag = child.tagName
    if (blockTags.has(tag)) {
      unwrapBlockElement(editor, child)
      changed = true
    } else if (
      tag === 'FONT' ||
      tag === 'B' ||
      tag === 'I' ||
      tag === 'U' ||
      tag === 'STRONG' ||
      tag === 'EM' ||
      tag === 'A' ||
      tag === 'SPAN'
    ) {
      // Unwrap inline formatting/decoration elements (browser-inserted or URL decorations)
      const text = child.textContent ?? ''
      if (text) {
        editor.replaceChild(document.createTextNode(text), child)
      } else {
        editor.removeChild(child)
      }
      changed = true
    }
  }

  editor.normalize()

  return changed
}

// URL decoration

/**
 * Walks direct-child text nodes in the editor and wraps URL text in
 * `<a>` elements for visual styling and clickability.
 *
 * This is a DOM-only decoration - it does NOT modify the segment model.
 * The `<a>` elements are stripped by `normalizeEditorDOM` on every input cycle,
 * so they are re-applied fresh each time.
 *
 * @param editor - The contentEditable root element
 * @returns Whether any decorations were applied
 */
export function decorateURLsInEditor(editor: HTMLElement): boolean {
  let decorated = false

  // Collect text nodes first (avoid modifying while iterating)
  const textNodes: Text[] = []
  for (let i = 0; i < editor.childNodes.length; i++) {
    const node = editor.childNodes[i]
    if (isTextNode(node) && node.textContent) {
      textNodes.push(node)
    }
  }

  for (const textNode of textNodes) {
    const text = textNode.textContent ?? ''
    URL_PATTERN.lastIndex = 0
    const matches: Array<{ url: string; index: number }> = []
    let match: RegExpExecArray | null

    while ((match = URL_PATTERN.exec(text)) !== null) {
      // Trim trailing punctuation that's likely not part of the URL
      let url = match[0]
      while (url.length > 0 && /[.;:!?]$/.test(url)) {
        url = url.slice(0, -1)
      }
      if (url.length > 0) {
        matches.push({ url, index: match.index })
      }
    }

    if (matches.length === 0) {
      continue
    }

    const parent = textNode.parentNode
    if (!parent) {
      continue
    }

    // Validate URLs upfront - only keep those with safe protocols (CWE-79)
    const safeMatches: Array<{ url: string; href: string; index: number }> = []
    for (const { url, index } of matches) {
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          safeMatches.push({ url, href: parsed.href, index })
        }
      } catch {
        // skip malformed URLs
      }
    }

    if (safeMatches.length === 0) {
      continue
    }

    decorated = true
    const fragment = document.createDocumentFragment()
    let lastIndex = 0

    for (const { url, href, index } of safeMatches) {
      if (index > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, index)))
      }

      const anchor = document.createElement('a')
      anchor.href = href
      anchor.target = '_blank'
      anchor.rel = 'noopener noreferrer'
      anchor.dataset.url = 'true'
      anchor.className = 'text-accent hover:text-accent-hover underline cursor-pointer'
      anchor.textContent = url
      fragment.appendChild(anchor)

      lastIndex = index + url.length
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)))
    }

    parent.replaceChild(fragment, textNode)
  }

  return decorated
}

/**
 * Applies the display-only decoration to the editor: URL links. It is stripped
 * by {@link normalizeEditorDOM} on the next input cycle and re-applied here, so
 * the segment model is never mutated.
 */
export function decorateEditor(editor: HTMLElement): void {
  decorateURLsInEditor(editor)
}

// Selection helpers

/**
 * Returns the first Range from the current window selection, or null if
 * there is no selection or it has no ranges.
 */
export function getSelectionRange(): Range | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) {
    return null
  }
  return sel.getRangeAt(0)
}
