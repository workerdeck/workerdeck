// What a custom panel imports by name, and the file under dist/panel that holds it.
export const PANEL_MODULES: Record<string, string> = {
  react: 'react',
  'react-dom': 'react-dom',
  'react-dom/client': 'react-dom-client',
  'react/jsx-runtime': 'jsx-runtime',
  'lucide-react': 'lucide-react',
  '@workerdeck/panel': 'workerdeck-panel',
  '@workerdeck/widget': 'workerdeck-widget',
  '@workerdeck/protocol': 'workerdeck-protocol',
  '@workerdeck/client': 'workerdeck-client',
  '@workerdeck/react': 'workerdeck-react',
  '@workerdeck/ui': 'workerdeck-ui',
}
