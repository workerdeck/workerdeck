import { Empty } from '@workerdeck/ui'
import { BrandMark } from '@/components/shell/BrandMark.tsx'
export function SessionsView() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <Empty
        icon={<BrandMark />}
        dimIcon={false}
        title="No session open"
        description="Pick one on the left, or start a new project from the button above it."
      />
    </div>
  )
}
