'use client'

import { useEffect } from 'react'
import { reportFirstVisitNavigation } from '@/lib/navhub-api'

export function FirstVisitTracker({ successfulSearch = false }: { successfulSearch?: boolean }) {
  useEffect(() => {
    reportFirstVisitNavigation(successfulSearch ? 'success' : 'empty', successfulSearch ? 'search_results' : undefined)
  }, [successfulSearch])
  return null
}
