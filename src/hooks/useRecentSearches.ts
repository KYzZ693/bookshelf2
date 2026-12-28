import { useSyncExternalStore } from 'react'
import {
  clearRecentSearches,
  getRecentSearches,
  recordSearch,
  removeRecentSearch,
  subscribeRecentSearches,
  type RecentSearch,
} from '@/lib/recentSearches'

const NONE: RecentSearch[] = []

/** The last 5 searches on this device, shared by the navbar, the search page and the home page. */
export function useRecentSearches() {
  const items = useSyncExternalStore(subscribeRecentSearches, getRecentSearches, () => NONE)
  return { items, record: recordSearch, remove: removeRecentSearch, clear: clearRecentSearches }
}
