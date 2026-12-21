'use client'

import { useEffect } from 'react'

// Replaces the root layout when it fails, so it carries its own minimal inline styling.
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          background: '#090909',
          color: '#F4F1EB',
          fontFamily: 'system-ui, sans-serif',
          textAlign: 'center',
          padding: 24,
        }}
      >
        <div role="alert">
          <h1 style={{ fontSize: 24, margin: 0 }}>Something went wrong</h1>
          <p style={{ color: '#D1CCC2', marginTop: 12 }}>Please try again.</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              marginTop: 24,
              minHeight: 44,
              padding: '0 24px',
              borderRadius: 999,
              border: 0,
              background: '#B51224',
              color: '#F4F1EB',
              fontWeight: 600,
              fontSize: 16,
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      </body>
    </html>
  )
}
