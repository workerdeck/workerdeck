import { workspaceTestConfig } from '../../vitest.shared.ts'

export default workspaceTestConfig({
  resolve: { alias: [{ find: '@workerdeck/ui/format', replacement: `${import.meta.dirname}/../../packages/ui/src/format.ts` }] },
})
