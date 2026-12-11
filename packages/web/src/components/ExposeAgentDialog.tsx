import { exposureConfirmText } from '@workerdeck/protocol'
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, Button } from '@workerdeck/ui'

export function ExposeAgentDialog({ name, onConfirm, onClose }: { name?: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <AlertDialog open={name !== undefined} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogTitle>Expose {name} fully?</AlertDialogTitle>
        <AlertDialogDescription>{exposureConfirmText(name ?? 'The agent')}</AlertDialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <AlertDialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button
            variant="destructive"
            onClick={() => {
              onClose()
              onConfirm()
            }}
          >
            Expose fully
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
