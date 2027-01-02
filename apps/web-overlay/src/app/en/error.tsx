'use client'

import { useEffect } from 'react'
import { reportClientError } from '@/lib/client-error-report'
import { describeCrash, type CrashKind } from '@/lib/error-report'
import { Button } from '@/registry/new-york/ui/button'

const hints: Record<CrashKind, string> = {
  chunk: 'A newer version of this page may be available. Reload to get the latest files.',
  network: 'Check your internet connection and try again.',
  hydration: 'The page changed while it was loading. Reload to get the latest version.',
  storage: 'Your browser is out of storage. Free up some space, then reopen the directory.',
  runtime: 'Please try again. If the problem continues, include the reference below when reporting it.',
}

export default function EnglishEntryError({ error, reset }: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const crash = describeCrash(error, error?.digest)
  const reload = crash.kind === 'chunk' || crash.kind === 'hydration'

  useEffect(() => {
    reportClientError({ message: error?.message ?? String(error), digest: error?.digest })
  }, [error])

  return (
    <main lang="en" id="main-content" tabIndex={-1} className="container mx-auto max-w-3xl px-4 py-10">
      <div role="alert" aria-labelledby="en-error-title" className="space-y-3">
        <h1 id="en-error-title" className="text-2xl font-bold text-foreground">We couldn’t load the directory</h1>
        <p className="text-muted-foreground">{hints[crash.kind]}</p>
        <p className="break-all font-mono text-xs text-muted-foreground">
          Reference: {crash.digest ?? crash.fingerprint}
        </p>
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        {crash.retryable && (
          <Button type="button" className="min-h-11" onClick={reload ? () => window.location.reload() : reset}>
            {reload ? 'Reload page' : 'Try again'}
          </Button>
        )}
        <Button asChild variant="outline" className="min-h-11">
          {/* A full navigation also recovers when the failing route is /en itself. */}
          <a href="/en">Back to the English homepage</a>
        </Button>
      </div>
    </main>
  )
}
