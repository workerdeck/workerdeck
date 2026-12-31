#!/usr/bin/env node
// The docs moved to www.workerdeck.io (repo workerdeck/website). GitHub Pages cannot send a 301, and published npm
// READMEs link to the old addresses for good, so docs.yml publishes one redirect page per address that ever existed.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const OUT = process.argv[2] ?? 'dist-docs-redirects'
const SITE = 'https://www.workerdeck.io'
const START = '/docs/getting-started/introduction'
const PAGES = `
getting-started/introduction
getting-started/quickstart
getting-started/run-an-instance
guides/agents-and-teams
guides/auth
guides/deployment
guides/embed-in-your-app
guides/embedding
guides/job-queue
guides/notifications
guides/paired-gateways
guides/permissions
guides/profiles
guides/projects
guides/remote-access
guides/render-any-transcript
guides/terminal-theme
guides/theming
guides/worktrees
reference/engines-and-executors
reference/packages
reference/protocol
reference/server
reference/writing-tools
`
  .trim()
  .split('\n')

// The script keeps the #anchor, which a meta refresh drops.
function page(target, script = `location.replace(${JSON.stringify(target)} + location.hash)`) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>WorkerDeck has moved</title>
<link rel="canonical" href="${target}">
<script>${script}</script>
<noscript><meta http-equiv="refresh" content="0; url=${target}"></noscript>
<p>This page moved to <a href="${target}">${target}</a>.</p>
</html>
`
}

function write(file, html) {
  const path = join(OUT, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, html)
}

write('index.html', page(`${SITE}/`))
write('docs/index.html', page(SITE + START))
for (const slug of PAGES) {
  write(`docs/${slug}/index.html`, page(`${SITE}/docs/${slug}`))
}
write('404.html', page(`${SITE}/`))
console.log(`${PAGES.length + 3} redirect pages in ${OUT}`)
