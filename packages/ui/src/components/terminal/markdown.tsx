import { memo, type ReactNode } from 'react'
import { Streamdown, type Components } from 'streamdown'
import { cn } from '../../lib/utils.ts'
import { parseFileLink } from '../../lib/file-link.ts'
import { nearbyText } from '../../lib/nearby-text.ts'
import { findUrls } from '../../lib/terminal-links.ts'
import { CopyAction, WithActions } from './affordances.tsx'
import { useFileLinks } from './file-link.tsx'
import { Band } from './row.tsx'
import { MARKDOWN_REHYPE_PLUGINS, MarkdownImage, localLinkTarget } from '../agent/markdown-image.tsx'

function codeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return ''
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(codeText).join('')
  }
  const element = node as { props?: { children?: ReactNode } }
  return element.props ? codeText(element.props.children) : ''
}

function fenceLanguage(node: ReactNode): string | undefined {
  const child = Array.isArray(node) ? node.find(Boolean) : node
  const className = (child as { props?: { className?: string } } | undefined)?.props?.className
  const match = /language-([\w-]+)/.exec(className ?? '')
  return match?.[1]
}

function CodeBand({ code, language }: { code: string; language?: string }) {
  return (
    <WithActions className="term-block" placement="inline" actions={<CopyAction text={code} label="Copy code" />}>
      <Band className="term-code" data-language={language}>
        <pre className="term-pre">{code}</pre>
      </Band>
    </WithActions>
  )
}

function heading(tone: 'bright' | 'fg'): Components['h1'] {
  return function Heading({ children }) {
    return (
      <div className="term-block" data-tone={tone} data-weight="bold">
        {children}
      </div>
    )
  }
}

// An agent writes a file as a markdown link far more often than it writes a URL, and the link text is
// its name, not its path: an anchor to a scheme-less href resolves against the host page and leads nowhere.
function CodeUrls({ text }: { text: string }) {
  const urls = findUrls(text)
  if (urls.length === 0) {
    return text
  }
  const parts: ReactNode[] = []
  let at = 0
  for (const { url, start, end } of urls) {
    parts.push(
      text.slice(at, start),
      <Link key={start} href={url}>
        {url}
      </Link>,
    )
    at = end
  }
  parts.push(text.slice(at))
  return parts
}

function Link({ href, children }: { href?: string; children: ReactNode }) {
  const links = useFileLinks()
  const local = localLinkTarget(href)
  const file = links ? parseFileLink(local ?? href, links.cwd) : undefined
  if (file) {
    return (
      <button
        type="button"
        className="term-link"
        data-link-target
        data-tone="blue"
        title={file.line === undefined ? file.path : `${file.path}:${file.line}`}
        onClick={(event) => {
          event.stopPropagation()
          links?.open(file.path, file.line, nearbyText(event.currentTarget))
        }}
      >
        {children}
      </button>
    )
  }
  if (local !== undefined) {
    return (
      <span data-tone="blue" title={local}>
        {children}
      </span>
    )
  }
  return (
    <a className="term-link" data-link-target data-tone="blue" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

const TERMINAL_COMPONENTS: Components = {
  p: ({ children }) => <div className="term-block">{children}</div>,

  h1: heading('bright'),
  h2: heading('bright'),
  h3: heading('bright'),
  h4: heading('fg'),
  h5: heading('fg'),
  h6: heading('fg'),

  ul: ({ children }) => <ul className="term-block term-list">{children}</ul>,
  ol: ({ children }) => <ol className="term-block term-list term-list-ordered">{children}</ol>,
  li: ({ children }) => (
    <li className="term-row term-li">
      <span className="term-gutter" aria-hidden />
      <div className="term-body">{children}</div>
    </li>
  ),

  blockquote: ({ children }) => (
    <blockquote className="term-block term-quote" data-tone="dim">
      {children}
    </blockquote>
  ),

  hr: () => <div className="term-block term-rule" aria-hidden />,

  pre: ({ children }) => <CodeBand code={codeText(children)} language={fenceLanguage(children)} />,
  code: ({ children }) => (
    <code className="term-inline-code" data-tone="blue">
      {typeof children === 'string' ? <CodeUrls text={children} /> : children}
    </code>
  ),

  strong: ({ children }) => (
    <strong data-tone="bright" data-weight="bold">
      {children}
    </strong>
  ),
  em: ({ children }) => <em className="term-em">{children}</em>,
  a: ({ children, href }) => <Link href={href}>{children}</Link>,
  img: ({ src, alt }) => <MarkdownImage src={src} alt={alt} />,

  table: ({ children }) => (
    <div className="term-block term-table-wrap">
      <table className="term-table">{children}</table>
    </div>
  ),
  // Every table element must be mapped: an unmapped `td` keeps its `py-2` and puts rows off the line grid (23px in an 18px theme).
  thead: ({ children }) => <thead className="term-thead">{children}</thead>,
  tbody: ({ children }) => <tbody>{children}</tbody>,
  tr: ({ children }) => <tr>{children}</tr>,
  th: ({ children }) => (
    <th data-tone="bright" data-weight="bold">
      {children}
    </th>
  ),
  td: ({ children }) => <td>{children}</td>,
}

export interface TerminalMarkdownProps {
  children: string
  streaming?: boolean
  className?: string
}

export const TerminalMarkdown = memo(
  function TerminalMarkdown({ children, streaming, className }: TerminalMarkdownProps) {
    return (
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        parseIncompleteMarkdown={streaming}
        controls={false}
        components={TERMINAL_COMPONENTS}
        rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
        className={cn('term-md', className)}
      >
        {children}
      </Streamdown>
    )
  },
  (prev, next) => prev.children === next.children && prev.streaming === next.streaming && prev.className === next.className,
)
