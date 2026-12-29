import type { Meta, StoryObj } from '@storybook/react-vite'
import type { WorkerDeckClient } from '@workerdeck/client'
import { AvatarDialog } from '../src/components/agent/AvatarDialog.tsx'

function noop() {}

const client = {
  changeAgentAvatar: () => Promise.reject(new Error('This story has no gateway')),
} as unknown as WorkerDeckClient

const meta: Meta<typeof AvatarDialog> = {
  title: 'Agent/AvatarDialog',
  component: AvatarDialog,
  args: { client, agent: { id: 'a1', name: 'Juno', project: 'violet', face: { v: 2, animal: 'fox', color: 'mint' } }, onClose: noop },
}

export default meta
type Story = StoryObj<typeof AvatarDialog>

export const Default: Story = {}

export const OlderGateway: Story = {
  args: { agent: { id: 'a1', name: 'Juno', project: 'violet' } },
  play: ({ canvasElement }) => {
    const dialog = canvasElement.ownerDocument.querySelector('[role="dialog"]')
    if (!dialog?.textContent?.includes('Update this gateway')) {
      throw new Error('Missing gateway update hint')
    }
    for (const button of dialog.querySelectorAll('button')) {
      if (
        !['Close', 'Cancel'].includes(button.ariaLabel ?? button.textContent ?? '') &&
        !button.matches(':disabled,[aria-disabled=true]')
      ) {
        throw new Error('Avatar controls must be disabled')
      }
    }
  },
}
