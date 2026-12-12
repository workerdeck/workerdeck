const HOST_REDUCED_MOTION = 'vscode-reduce-motion'

// The OS preference, or a VS Code webview's `workbench.reduceMotion`, which only reaches the page as a body class.
export function reducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains(HOST_REDUCED_MOTION)
}

export function identityColor(lightness: string, chroma: string, hue: number): string {
  return `oklch(${lightness.trim() || '0.78'} ${chroma.trim() || '0.16'} ${hue})`
}
