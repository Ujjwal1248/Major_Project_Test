import { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Loader2, Send, Sparkles, Trash2, UserRound } from 'lucide-react'
import api from '../api/axios'

const STORAGE_PREFIX = 'orvix-business-assistant:'
const STARTER_MESSAGE = {
  id: 'welcome',
  role: 'assistant',
  content: 'Hi! Ask about sales, products, inventory, profit, or reorder suggestions. I’ll retrieve verified store data and show the figures below.'
}
const SUGGESTIONS = [
  { text: 'How much did we sell today?', admin: false },
  { text: 'Compare this month with last month.', admin: false },
  { text: 'Which products should we reorder?', admin: false },
  { text: 'Show products selling the most.', admin: false },
  { text: 'Which products are not selling well?', admin: true },
  { text: 'Estimate gross profit this month.', admin: true },
  { text: 'Summarize current inventory.', admin: false }
]

const getAssistantLoadingDuration = () => 3000 + Math.random() * 2000
const maintainMinimumLoadingTime = async (startedAt, durationMs) => {
  const remaining = durationMs - (Date.now() - startedAt)
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
}

const createId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`
const formatValue = (value, format) => {
  if (value === null || value === undefined) return '—'
  if (format === 'currency') {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2
    }).format(Number(value))
  }
  if (format === 'percent') return `${Number(value).toLocaleString('en-IN')}%`
  if (format === 'number') return Number(value).toLocaleString('en-IN')
  return String(value)
}

function readHistory(key) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null')
    return Array.isArray(stored) && stored.length ? stored.slice(-100) : [STARTER_MESSAGE]
  } catch (error) {
    console.warn('Business assistant chat history could not be restored.', error)
    return [STARTER_MESSAGE]
  }
}

function BusinessAssistant() {
  const user = useMemo(() => JSON.parse(localStorage.getItem('user') || '{}'), [])
  const storageKey = `${STORAGE_PREFIX}${user.id || user.email || 'store-user'}`
  const [messages, setMessages] = useState(() => readHistory(storageKey))
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const scrollRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(messages.slice(-100)))
    } catch (storageError) {
      console.warn('Business assistant chat history could not be saved.', storageError)
    }
  }, [messages, storageKey])

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, sending])

  const ask = async (text) => {
    const question = text.trim()
    if (!question || sending) return
    const previousUserMessages = messages
      .filter((message) => message.role === 'user' && !message.error)
      .slice(-6)
      .map((message) => ({ role: 'user', content: message.content }))
    const userMessage = { id: createId(), role: 'user', content: question }
    const startedAt = Date.now()
    const loadingDurationMs = getAssistantLoadingDuration()
    setMessages((current) => [...current, userMessage].slice(-100))
    setInput('')
    setError('')
    setSending(true)

    try {
      const response = await api.post('/business-assistant/chat', {
        question,
        history: previousUserMessages
      })
      await maintainMinimumLoadingTime(startedAt, loadingDurationMs)
      setMessages((current) => [...current, {
        id: createId(),
        role: 'assistant',
        content: response.data.answer,
        data: response.data.data || []
      }].slice(-100))
    } catch (requestError) {
      await maintainMinimumLoadingTime(startedAt, loadingDurationMs)
      const message = requestError.response?.data?.message || 'The assistant could not complete that request. Please try again.'
      setError(message)
      setMessages((current) => [...current, {
        id: createId(),
        role: 'assistant',
        content: message,
        error: true
      }].slice(-100))
    } finally {
      setSending(false)
      inputRef.current?.focus()
    }
  }

  const clearHistory = () => {
    setMessages([STARTER_MESSAGE])
    setError('')
  }

  const suggestions = SUGGESTIONS.filter((item) => !item.admin || user.role === 'admin')

  return (
    <div className='mx-auto flex h-[calc(100vh-7rem)] max-w-6xl flex-col gap-5 p-4 md:p-6'>
      <header className='flex flex-wrap items-center justify-between gap-4'>
        <div className='flex items-center gap-3'>
          <div className='rounded-2xl bg-indigo-100 p-3 text-indigo-700 dark:bg-primary-900/40 dark:text-primary-300'><Bot size={25} /></div>
          <div>
            <h1 className='text-2xl font-bold text-slate-900 dark:text-slate-100 md:text-3xl'>Business Assistant</h1>
            <p className='mt-1 text-sm text-slate-500 dark:text-slate-400'>Ask natural-language questions about your store’s actual data.</p>
          </div>
        </div>
        <button
          type='button'
          onClick={clearHistory}
          className='inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-dark-card dark:text-slate-300 dark:hover:bg-slate-800'
        >
          <Trash2 size={16} /> Clear chat
        </button>
      </header>

      <section className='flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-dark-card'>
        <div className='flex items-center gap-2 border-b border-slate-100 px-5 py-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400'>
          <span className='h-2 w-2 rounded-full bg-emerald-500' />
          Store data is retrieved through role-authorized tools; the assistant cannot place orders or change records.
        </div>

        <div className='flex-1 space-y-5 overflow-y-auto p-4 md:p-6' aria-live='polite'>
          {messages.map((message) => (
            <article key={message.id} className={`flex gap-3 ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              {message.role === 'assistant' && (
                <div className='mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 dark:bg-primary-900/40 dark:text-primary-300'><Bot size={19} /></div>
              )}
              <div className={`min-w-0 max-w-[92%] space-y-3 md:max-w-[85%] ${message.role === 'user' ? 'items-end' : ''}`}>
                <div className={`whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm leading-6 ${
                  message.role === 'user'
                    ? 'rounded-br-md bg-indigo-600 text-white'
                    : message.error
                      ? 'rounded-bl-md border border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300'
                      : 'rounded-bl-md bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
                }`}>
                  {message.content}
                </div>
                {message.data?.map((block, index) => (
                  <DataBlock key={`${message.id}-${block.name}-${index}`} block={block} />
                ))}
              </div>
              {message.role === 'user' && (
                <div className='mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'><UserRound size={18} /></div>
              )}
            </article>
          ))}
          {sending && (
            <div className='flex items-center gap-3 text-sm text-slate-500 dark:text-slate-400'>
              <div className='flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 dark:bg-primary-900/40 dark:text-primary-300'><Bot size={19} /></div>
              <div className='inline-flex items-center gap-2 rounded-2xl bg-slate-100 px-4 py-3 dark:bg-slate-800'>
                <Loader2 className='animate-spin' size={16} /> Checking authorized store data…
              </div>
            </div>
          )}
          <div ref={scrollRef} />
        </div>

        {messages.length <= 1 && (
          <div className='border-t border-slate-100 px-4 py-3 dark:border-slate-700'>
            <div className='mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400'><Sparkles size={14} /> Suggested questions</div>
            <div className='flex flex-wrap gap-2'>
              {suggestions.map((suggestion) => (
                <button
                  type='button'
                  key={suggestion.text}
                  disabled={sending}
                  onClick={() => ask(suggestion.text)}
                  className='rounded-full border border-indigo-100 bg-indigo-50 px-3 py-2 text-left text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 dark:border-primary-800 dark:bg-primary-950/40 dark:text-primary-200 dark:hover:bg-primary-900/50'
                >
                  {suggestion.text}
                </button>
              ))}
            </div>
          </div>
        )}

        <form
          className='flex items-end gap-3 border-t border-slate-100 bg-slate-50/70 p-3 md:p-4 dark:border-slate-700 dark:bg-slate-800/50'
          onSubmit={(event) => { event.preventDefault(); ask(input) }}
        >
          <textarea
            ref={inputRef}
            rows={1}
            maxLength={1200}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                ask(input)
              }
            }}
            placeholder='Ask about sales, products, stock, or performance…'
            aria-label='Ask the business assistant'
            className='max-h-32 min-h-11 flex-1 resize-y rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-primary-400 dark:focus:ring-primary-900/50'
          />
          <button type='submit' disabled={sending || !input.trim()} className='flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50'>
            {sending ? <Loader2 className='animate-spin' size={17} /> : <Send size={17} />}
            <span className='hidden sm:inline'>Ask</span>
          </button>
        </form>
        {error && <p className='sr-only' role='alert'>{error}</p>}
      </section>
    </div>
  )
}

function DataBlock({ block }) {
  const result = block.result || {}
  return (
    <section className='overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-dark-card'>
      <div className='border-b border-slate-100 px-4 py-3 dark:border-slate-700'>
        <h3 className='text-sm font-bold text-slate-800 dark:text-slate-200'>{result.title || 'Verified store data'}</h3>
        {result.note && <p className='mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400'>{result.note}</p>}
      </div>
      {result.metrics?.length > 0 && (
        <div className='grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 lg:grid-cols-4'>
          {result.metrics.map((metric, index) => (
            <div key={`${metric.label}-${index}`} className='rounded-xl bg-slate-50 p-3 dark:bg-slate-800'>
              <p className='text-xs leading-4 text-slate-500 dark:text-slate-400'>{metric.label}</p>
              <p className='mt-1 break-words text-base font-bold text-slate-900 dark:text-slate-100'>{formatValue(metric.value, metric.format)}</p>
            </div>
          ))}
        </div>
      )}
      {result.chart && <MiniChart chart={result.chart} />}
      {result.table?.rows?.length > 0 && (
        <div className='overflow-x-auto border-t border-slate-100 dark:border-slate-700'>
          <table className='w-full min-w-[400px] text-left text-xs'>
            <thead className='bg-slate-50 text-slate-500 dark:bg-slate-800 dark:text-slate-400'><tr>{result.table.columns.map((column) => <th key={column.key} className='px-4 py-2.5 font-semibold'>{column.label}</th>)}</tr></thead>
            <tbody className='divide-y divide-slate-100 text-slate-700 dark:divide-slate-700 dark:text-slate-300'>
              {result.table.rows.map((row, index) => (
                <tr key={row.id ?? index}>
                  {result.table.columns.map((column) => <td key={column.key} className='px-4 py-2.5'>{formatValue(row[column.key], column.format)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result.table && result.table.rows?.length === 0 && <p className='px-4 pb-4 text-sm text-slate-500 dark:text-slate-400'>No matching records for this query.</p>}
    </section>
  )
}

function MiniChart({ chart }) {
  if (chart.type !== 'bar' || !chart.series?.length) return null
  const maximum = Math.max(1, ...chart.series.flatMap((series) => series.values.map(Number)))
  return (
    <div className='border-t border-slate-100 px-4 py-4 dark:border-slate-700'>
      <div className='flex h-32 items-end justify-around gap-6'>
        {chart.labels.map((label, index) => (
          <div key={`${label}-${index}`} className='flex h-full flex-1 flex-col items-center justify-end gap-2'>
            <span className='text-xs font-semibold text-slate-700 dark:text-slate-300'>{formatValue(chart.series[0].values[index], 'currency')}</span>
            <div className='w-full max-w-20 rounded-t-lg bg-indigo-500' style={{ height: `${Math.max(4, (Number(chart.series[0].values[index]) / maximum) * 100)}%` }} />
            <span className='text-center text-[11px] text-slate-500 dark:text-slate-400'>{label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export default BusinessAssistant
