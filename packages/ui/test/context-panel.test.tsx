import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ContextPanel } from '../src/components/agent/ContextDialog.tsx'

it('opens a row to its items and lists deferred content apart from the window', () => {
  const html = renderToStaticMarkup(
    <ContextPanel
      usage={{
        totalTokens: 100,
        maxTokens: 1000,
        percentage: 10,
        estimated: true,
        categories: [
          { name: 'Skills', tokens: 60, color: 'inactive', items: [{ name: 'dataviz', tokens: 40 }] },
          { name: 'MCP tools (deferred)', tokens: 5000, color: 'inactive', kind: 'deferred' },
        ],
      }}
    />,
  )
  expect(html).toContain('Breakdown (estimated)')
  expect(html).toMatch(/<details[^>]*>.*Skills.*dataviz.*<\/details>.*not in the window.*MCP tools \(deferred\)/)
})
