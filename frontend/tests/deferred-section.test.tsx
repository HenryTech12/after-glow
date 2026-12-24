import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DeferredSection } from '@/components/ui/DeferredSection'

// A controllable IntersectionObserver: the test decides which targets intersect.
const observers: { cb: IntersectionObserverCallback; targets: Element[] }[] = []

class FakeObserver {
  targets: Element[] = []
  constructor(public cb: IntersectionObserverCallback) {
    observers.push(this)
  }
  observe(el: Element) {
    this.targets.push(el)
  }
  disconnect() {
    this.targets = []
  }
  unobserve() {}
  takeRecords() {
    return []
  }
}

function intersect(target: Element) {
  for (const o of observers) {
    if (o.targets.includes(target)) {
      act(() => o.cb([{ target, isIntersecting: true } as IntersectionObserverEntry], o as never))
    }
  }
}

beforeEach(() => vi.stubGlobal('IntersectionObserver', FakeObserver))
afterEach(() => {
  observers.length = 0
  vi.unstubAllGlobals()
})

function Sections() {
  return (
    <>
      {['one', 'two', 'three'].map((n) => (
        <DeferredSection key={n} placeholder={<p>{n} waiting</p>}>
          <p>{n} loaded</p>
        </DeferredSection>
      ))}
    </>
  )
}

describe('DeferredSection', () => {
  it('waits until the section nears the viewport', () => {
    render(<Sections />)
    expect(screen.getByText('one waiting')).toBeTruthy()
    intersect(screen.getByText('one waiting').parentElement!)
    expect(screen.getByText('one loaded')).toBeTruthy()
    expect(screen.getByText('two waiting')).toBeTruthy()
  })

  it('loads the sections above one that loads, so a jump past them does not leave gaps', () => {
    render(<Sections />)
    intersect(screen.getByText('three waiting').parentElement!)
    expect(screen.getByText('one loaded')).toBeTruthy()
    expect(screen.getByText('two loaded')).toBeTruthy()
    expect(screen.getByText('three loaded')).toBeTruthy()
  })

  it('does not load the sections below one that loads', () => {
    render(<Sections />)
    intersect(screen.getByText('two waiting').parentElement!)
    expect(screen.getByText('one loaded')).toBeTruthy()
    expect(screen.getByText('three waiting')).toBeTruthy()
  })
})
