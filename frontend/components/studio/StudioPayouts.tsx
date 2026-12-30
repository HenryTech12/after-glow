'use client'

import { useState } from 'react'

import { naira } from '@/lib/api/billing'
import { LINE_STATUS, monthName, payoutsApi, TRANSFER_STATUS } from '@/lib/api/payouts'
import type { AccountResolved, PayoutAccount, PayoutsMe } from '@/lib/api/types'

import {
  btn,
  can,
  errorText,
  Field,
  input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  useLoad,
  useRoles,
} from './kit'
import { DownloadButton, when } from './payoutKit'
import { PayoutAdmin } from './StudioPayoutAdmin'

function AccountCard({ a, label }: { a: PayoutAccount; label: string }) {
  return (
    <div className="bg-surface-2 rounded-2xl p-4 text-sm">
      <p className="text-text-2 text-xs">{label}</p>
      <p className="font-semibold">
        {a.bank_name} ···· {a.last4}
      </p>
      <p className="text-text-2">{a.account_name}</p>
      {a.hold_until && (
        <p className="text-gold-text mt-1">Payouts can go here from {when(a.hold_until)}.</p>
      )}
    </div>
  )
}

/** Look the account up with Paystack, show the name it gives, then confirm with a password. */
function AccountForm({ me, onSaved }: { me: PayoutsMe; onSaved: () => void }) {
  const banks = useLoad(() => payoutsApi.banks(), 'banks')
  const [bank, setBank] = useState('')
  const [number, setNumber] = useState('')
  const [found, setFound] = useState<AccountResolved | null>(null)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const change = me.account !== null
  const check = async () => {
    setBusy(true)
    setError('')
    try {
      setFound(await payoutsApi.resolve(bank, number))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    if (!found) return
    setBusy(true)
    setError('')
    try {
      await payoutsApi.confirm(found.token, password)
      setFound(null)
      setPassword('')
      setNumber('')
      onSaved()
    } catch (err) {
      // A spent or expired check needs a new look-up.
      setFound(null)
      setPassword('')
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  if (banks.error) return <LoadError message={banks.error} onRetry={banks.reload} />
  return (
    <form
      aria-label={change ? 'Change bank account' : 'Add bank account'}
      className="bg-surface-2 flex flex-col gap-3 rounded-2xl p-4"
      onSubmit={(e) => {
        e.preventDefault()
        void (found ? save() : check())
      }}
    >
      {!found ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bank">
              <select
                className={input}
                value={bank}
                onChange={(e) => setBank(e.target.value)}
                disabled={!banks.data}
              >
                <option value="">{banks.data ? 'Choose your bank' : 'Loading banks…'}</option>
                {banks.data?.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Account number" hint="10 digits (NUBAN).">
              <input
                className={input}
                inputMode="numeric"
                autoComplete="off"
                maxLength={10}
                value={number}
                onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
          </div>
          <div>
            <button
              type="submit"
              className={primary}
              disabled={busy || !bank || number.length !== 10}
            >
              {busy ? 'Checking with Paystack…' : 'Check account'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm" role="status">
            Paystack says <strong>{found.bank_name}</strong> account ···· {found.last4} belongs to{' '}
            <strong>{found.account_name}</strong>. If that isn’t you or your company, stop here.
          </p>
          <Field
            label="Your Afterglow password"
            hint={
              change
                ? `To protect your earnings, payouts go to a new account only after ${me.hold_hours} hours, and we email you about the change.`
                : 'We ask for it before any change to where your money goes.'
            }
          >
            <input
              className={input}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary} disabled={busy}>
              {busy ? 'Saving…' : change ? 'Request the change' : 'Save account'}
            </button>
            <button type="button" className={btn} onClick={() => setFound(null)}>
              Back
            </button>
          </div>
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </form>
  )
}

function ProducerPayouts() {
  const me = useLoad(() => payoutsApi.me(), 'payouts-me')
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState('')
  const [cancelError, setCancelError] = useState('')
  if (me.error) return <LoadError message={me.error} onRetry={me.reload} />
  if (!me.data) return <Loading label="Loading your payouts" />
  const m = me.data
  const cancel = async () => {
    setCancelError('')
    try {
      await payoutsApi.cancelChange()
      setSaved('The change is cancelled. Payouts keep going to your current account.')
      me.reload()
    } catch (err) {
      setCancelError(errorText(err))
    }
  }
  return (
    <section aria-labelledby="my-payouts" className="flex flex-col gap-5">
      <h2 id="my-payouts" className="font-display text-xl font-bold">
        Your earnings
      </h2>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="bg-surface rounded-2xl p-3">
          <dt className="text-text-2 text-xs">Carried to your next payout</dt>
          <dd className="font-semibold">{naira(m.balance_kobo)}</dd>
        </div>
        <div className="bg-surface rounded-2xl p-3">
          <dt className="text-text-2 text-xs">Reserve held</dt>
          <dd className="font-semibold">{naira(m.reserve_held_kobo)}</dd>
          {m.next_reserve_release && (
            <dd className="text-text-2 text-xs">Next release {when(m.next_reserve_release)}</dd>
          )}
        </div>
        <div className="bg-surface rounded-2xl p-3">
          <dt className="text-text-2 text-xs">Smallest payout</dt>
          <dd className="font-semibold">{naira(m.minimum_kobo)}</dd>
        </div>
        <div className="bg-surface rounded-2xl p-3">
          <dt className="text-text-2 text-xs">Tax withheld</dt>
          <dd className="font-semibold">{m.withholding_pct}%</dd>
        </div>
      </dl>
      <p className="text-text-2 max-w-3xl text-sm">
        Each month we pay your share of that month’s revenue pool, split by qualified watch time,
        plus your share of any premiere tickets. {m.reserve_pct}% is held for {m.reserve_days} days
        to cover late refunds and chargebacks, then released to you automatically. Amounts under{' '}
        {naira(m.minimum_kobo)} roll over to the next month. Viewing that looks automated or
        suspicious is left out, and your statement shows how many minutes.
      </p>

      <section aria-labelledby="bank" className="flex flex-col gap-3">
        <h3 id="bank" className="font-semibold">
          Bank account
        </h3>
        {saved && <Notice kind="ok">{saved}</Notice>}
        <div className="grid gap-3 md:grid-cols-2">
          {m.account ? (
            <AccountCard a={m.account} label="Payouts go to" />
          ) : (
            <p className="bg-surface rounded-2xl p-4 text-sm">
              No bank account yet. Add one so we can pay you; until then your earnings are kept.
            </p>
          )}
          {m.pending && (
            <div className="flex flex-col gap-2">
              <AccountCard a={m.pending} label="Change waiting" />
              <button type="button" className={`${btn} self-start`} onClick={() => void cancel()}>
                Cancel this change
              </button>
              {cancelError && <Notice kind="error">{cancelError}</Notice>}
            </div>
          )}
        </div>
        {editing || !m.account ? (
          <AccountForm
            me={m}
            onSaved={() => {
              setEditing(false)
              setSaved(
                m.account
                  ? `Change requested. Payouts go to the new account after ${m.hold_hours} hours; we’ve emailed you.`
                  : 'Account saved. We’ve emailed you a confirmation.',
              )
              me.reload()
            }}
          />
        ) : (
          <button
            type="button"
            className={`${btn} self-start`}
            onClick={() => {
              setSaved('')
              setEditing(true)
            }}
          >
            Change bank account
          </button>
        )}
      </section>

      <section aria-labelledby="statements" className="flex flex-col gap-3">
        <h3 id="statements" className="font-semibold">
          Statements
        </h3>
        {m.statements.length === 0 ? (
          <p className="bg-surface rounded-2xl p-4 text-sm">
            No statements yet. One appears after each month’s payout is approved.
          </p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Statements">
            {m.statements.map((s) => (
              <li
                key={s.line_id}
                className="bg-surface flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4"
              >
                <div className="text-sm">
                  <p className="font-semibold">{monthName(s.month)}</p>
                  <p className="text-text-2">
                    Your share {naira(s.earnings_kobo)} · payable {naira(s.payable_kobo)}
                  </p>
                  <p className="text-muted">
                    {s.transfer_status
                      ? `${TRANSFER_STATUS[s.transfer_status]} · ${s.transfer_reference}`
                      : LINE_STATUS[s.status]}
                  </p>
                </div>
                <div className="flex gap-2">
                  <DownloadButton
                    label="PDF"
                    fetch={() => payoutsApi.statement(s.line_id, 'pdf')}
                  />
                  <DownloadButton
                    label="CSV"
                    fetch={() => payoutsApi.statement(s.line_id, 'csv')}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  )
}

/** Studio → Payouts (D-114 to D-121): producers' earnings, and the monthly runs for admins. */
export function StudioPayouts() {
  const roles = useRoles()
  const producer = roles.includes('creator')
  const admin = can(roles, 'admin')
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Payouts"
        description={
          admin
            ? 'Each month: prepare a draft, review every line, then approve it. Transfers go through Paystack, once each.'
            : 'What you’ve earned on Afterglow, where it is paid, and your monthly statements.'
        }
      />
      {producer && <ProducerPayouts />}
      {admin && <PayoutAdmin />}
    </div>
  )
}
