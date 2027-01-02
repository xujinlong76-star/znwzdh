import { RouteSkeleton } from '@/components/route-skeleton'

export default function Loading() {
  return (
    <main lang="en" id="main-content" className="mx-auto max-w-3xl">
      <p role="status" className="sr-only">Loading the directory…</p>
      {/* The shared skeleton has its own Chinese screen-reader announcement. */}
      <div aria-hidden="true">
        <RouteSkeleton variant="list" count={8} />
      </div>
    </main>
  )
}
