import type { Metadata } from 'next'

import { MyListView } from '@/components/mylist/MyListView'
import { QueryProvider } from '@/components/providers/QueryProvider'

export const metadata: Metadata = { title: 'My list' }

export default function MyListPage() {
  return (
    <QueryProvider>
      <MyListView />
    </QueryProvider>
  )
}
