import type { WorkerDeckClient } from '@workerdeck/client'
import { PanelPictures } from './person-picture.tsx'
import type { ReactNode } from 'react'
import { AttachmentImageProvider, type AttachmentImageLoader } from './attachment-image.tsx'
import { FileLinkProvider, type FileLinkHandle } from '../terminal/file-link.tsx'
import { ShellActionsProvider, type ShellActions } from './shell-actions.tsx'
import { ToolResultFetchProvider, type ToolResultFetcher } from './tool-result-fetch.tsx'
import { ToolResultImageProvider, type ToolResultImageLoader } from './tool-result-image.tsx'
import { ToolTitleProvider } from './tool-titles.tsx'

type SessionPanelProvidersProps = {
  client: WorkerDeckClient
  pictureVersion?: number
  fileLinks: FileLinkHandle | undefined
  loadFullResult: ToolResultFetcher
  shellActions: ShellActions
  toolTitles: Record<string, string> | undefined
  resultImages: ToolResultImageLoader
  attachmentImages: AttachmentImageLoader | undefined
  children: ReactNode
}

export function SessionPanelProviders({
  client,
  pictureVersion,
  fileLinks,
  loadFullResult,
  shellActions,
  toolTitles,
  resultImages,
  attachmentImages,
  children,
}: SessionPanelProvidersProps) {
  return (
    <FileLinkProvider value={fileLinks}>
      <ToolResultFetchProvider value={loadFullResult}>
        <ShellActionsProvider value={shellActions}>
          <ToolTitleProvider value={toolTitles}>
            <ToolResultImageProvider value={resultImages}>
              <AttachmentImageProvider value={attachmentImages}>
                <PanelPictures client={client} version={pictureVersion}>
                  {children}
                </PanelPictures>
              </AttachmentImageProvider>
            </ToolResultImageProvider>
          </ToolTitleProvider>
        </ShellActionsProvider>
      </ToolResultFetchProvider>
    </FileLinkProvider>
  )
}
