// `BashOutput`/`KillShell` are excluded on purpose: they manage a background shell rather than run one.
export function isShellTool(toolName: string): boolean {
  return toolName === 'Bash' || toolName === 'CodexCommand'
}

export function isMutatingTool(toolName: string): boolean {
  switch (toolName) {
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'Update':
    case 'CodexFileChange': {
      return true
    }
    default: {
      return false
    }
  }
}
