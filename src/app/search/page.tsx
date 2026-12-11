import type { Metadata } from 'next'
import Header from '@/components/layout/Header'
import MobileNav from '@/components/layout/MobileNav'
import SearchClient from './SearchClient'

export const metadata: Metadata = {
  title: 'Search',
  description: 'Search second-hand books, laptops, furniture and hostel items near you on StudySwaps.',
  // The results live on /browse, which is the indexable page; this is the typing surface.
  robots: { index: false, follow: true },
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams
  return (
    <>
      <div className="hidden lg:block"><Header /></div>
      <main><SearchClient initialQuery={typeof q === 'string' ? q : ''} /></main>
      <MobileNav />
    </>
  )
}
