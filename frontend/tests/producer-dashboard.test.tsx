import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { hours, naira, ProducerDashboard, Retention } from '@/components/studio/ProducerDashboard'
import { studioApi } from '@/lib/api/studio'
import type { ProducerDashboard as Dashboard } from '@/lib/api/types'

const base = (days: number, over: Partial<Dashboard> = {}): Dashboard => ({
  source: 'live',
  scope: 'own',
  days,
  timezone: 'Africa/Lagos',
  since: '2026-12-01',
  until: '2026-12-28',
  totals: { plays: 12, views: 9, watch_seconds: 5400 },
  earnings: null,
  daily: Array.from({ length: days }, (_, i) => ({
    day: `2026-12-${String(i + 1).padStart(2, '0')}`,
    views: i === days - 1 ? 9 : 0,
    watch_seconds: i === days - 1 ? 5400 : 0,
  })),
  titles: [
    {
      title_id: 'ttl_1',
      title: 'Okada Kings',
      status: 'published',
      plays: 12,
      views: 9,
      watch_seconds: 5400,
      completion_rate: 0.42,
      retention: Array.from({ length: 20 }, (_, i) => 1 - i * 0.03),
    },
    {
      title_id: 'ttl_2',
      title: 'Lagos Rain',
      status: 'published',
      plays: 3,
      views: 0,
      watch_seconds: 0,
      completion_rate: null,
      retention: Array.from({ length: 20 }, () => 0),
    },
  ],
  places: {
    countries: [
      { country: 'NG', name: 'Nigeria', views: 7 },
      { country: 'GH', name: 'Ghana', views: 2 },
    ],
    cities: [{ city: 'Lagos', country: 'NG', views: 6 }],
    other_city_views: 3,
  },
  scenes: [
    {
      title_id: 'ttl_1',
      title: 'Okada Kings',
      episode_id: null,
      episode_label: null,
      start_sec: 70,
      end_sec: 80,
      reactions: 42,
      emoji: '😂',
    },
  ],
  ...over,
})

afterEach(() => vi.restoreAllMocks())

describe('producer dashboard', () => {
  it('formats watch time and naira', () => {
    expect(hours(5400)).toBe('1 h 30 min')
    expect(hours(150)).toBe('2 min')
    expect(naira(123456)).toBe('₦1,234.56')
  })

  it('shows live figures with no earnings yet, and no demo label', async () => {
    vi.spyOn(studioApi, 'dashboard').mockImplementation((days) => Promise.resolve(base(days)))
    render(<ProducerDashboard />)
    expect(await screen.findByText('No earnings yet')).toBeTruthy()
    expect(screen.queryByText('Demo figures.')).toBeNull()
    expect(screen.getAllByText('1 h 30 min').length).toBeGreaterThan(0)
    expect(screen.getByText('1:10–1:20')).toBeTruthy()
    expect(screen.getByText('42 reactions')).toBeTruthy()
    expect(screen.getByText('Views per day (Africa/Lagos), most 9')).toBeTruthy()
    // Completion per title; a title with no views shows a dash.
    expect(screen.getByText('42%')).toBeTruthy()
    expect(screen.getByText('–')).toBeTruthy()
    // Places: countries, named cities, and the rest counted together.
    expect(screen.getByText('Ghana')).toBeTruthy()
    expect(screen.getByText('Lagos, NG')).toBeTruthy()
    expect(screen.getByText(/3 views from other or unknown cities/)).toBeTruthy()
    // The charts' figures are also tables.
    fireEvent.click(screen.getAllByText('Show as a table')[0]!)
    expect(screen.getAllByRole('row').length).toBeGreaterThan(28)
  })

  it('draws retention for a chosen title, with a tooltip and a table', () => {
    const titles = base(28).titles
    render(<Retention titles={titles} />)
    // Only titles with views can be chosen.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Okada Kings'])
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/100% at the start, 43%/)
    const columns = screen.getByRole('img').querySelectorAll('rect')
    fireEvent.mouseEnter(columns[10]!)
    expect(screen.getByRole('status').textContent).toBe('50–55% of the film70% still watching')
    fireEvent.click(screen.getByText('Show as a table'))
    expect(screen.getByText('95–100%')).toBeTruthy()
  })

  it('labels demo figures, and changes period', async () => {
    const spy = vi
      .spyOn(studioApi, 'dashboard')
      .mockImplementation((days) =>
        Promise.resolve(
          base(days, { source: 'demo', earnings: { amount_kobo: 250000, currency: 'NGN' } }),
        ),
      )
    render(<ProducerDashboard />)
    expect(await screen.findByText('Demo figures.')).toBeTruthy()
    expect(screen.getByText('Earnings (demo)')).toBeTruthy()
    expect(screen.getByText('₦2,500.00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '7 days' }))
    expect(spy).toHaveBeenLastCalledWith(7)
    expect(await screen.findByRole('button', { name: '7 days', pressed: true })).toBeTruthy()
  })

  it('has an empty state with no views', async () => {
    vi.spyOn(studioApi, 'dashboard').mockImplementation((days) =>
      Promise.resolve(
        base(days, {
          totals: { plays: 0, views: 0, watch_seconds: 0 },
          titles: [],
          places: { countries: [], cities: [], other_city_views: 0 },
          scenes: [],
        }),
      ),
    )
    render(<ProducerDashboard />)
    expect((await screen.findAllByText(/No views in this period yet/)).length).toBe(3)
    expect(screen.getByText('No reactions yet.')).toBeTruthy()
  })
})
