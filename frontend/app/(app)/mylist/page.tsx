import type { Metadata } from 'next'

import { MyListView } from '@/components/mylist/MyListView'

export const metadata: Metadata = { title: 'My list' }

export default function MyListPage() {
  return <MyListView />
}
