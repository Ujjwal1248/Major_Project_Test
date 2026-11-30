import { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Loader2, MessageSquare, Package, Send, ShoppingCart, Sparkles, UserRound } from 'lucide-react'
import api from '../api/axios'
import ProductImage from '../components/ProductImage'

const STORAGE_PREFIX = 'orvix-customer-shopping:'
const STARTER_MESSAGE = {
  id: 'welcome',
  role: 'assistant',
  content: 'Tell me what you are looking for, including a budget, category, or brand. I search the live catalog and can help update your cart.'
}
const SUGGESTIONS = [
  'I need a phone charger under ₹500.',
  'Recommend affordable products for my kitchen.',
  'Show me products from a brand I like.',
  'What is in my cart and what is the total?'
]

const getAssistantLoadingDuration = () => 3000 + Math.random() * 2000
const maintainMinimumLoadingTime = async (startedAt, durationMs) => {
  const remaining = durationMs - (Date.now() - startedAt)
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
}

const money = (value) => `₹${Number(value || 0).toFixed(2)}`
const makeId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`

const readMessages = (key) => {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (!Array.isArray(stored)) return [STARTER_MESSAGE]
    const valid = stored.filter((message) => message
      && typeof message.id === 'string'
      && ['assistant', 'user'].includes(message.role)
      && typeof message.content === 'string'
      && Array.isArray(message.data || []))
    return valid.length ? valid.slice(-60) : [STARTER_MESSAGE]
  } catch (error) {
    console.warn('Shopping conversation could not be restored.', error)
    return [STARTER_MESSAGE]
  }
}

const getContextTokens = (messages) => [...new Set(messages.flatMap((message) => (
  (message.data || []).flatMap((block) => [
    block.result?.context_token,
    block.result?.cart?.context_token
  ].filter(Boolean))
)))].slice(-5)

function CustomerShoppingChat({ cart, onCartChange, onBusyChange, user }) {
  const storageKey = `${STORAGE_PREFIX}${user.id || user.email || 'customer'}`
  const [messages, setMessages] = useState(() => readMessages(storageKey))
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [quickAddId, setQuickAddId] = useState(null)
  const [error, setError] = useState('')
  const endRef = useRef(null)
  const inputRef = useRef(null)

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(messages.slice(-60)))
    } catch (storageError) {
      console.warn('Shopping conversation could not be saved.', storageError)
    }
  }, [messages, storageKey])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, sending])

  const contextTokens = useMemo(() => getContextTokens(messages), [messages])

  const ask = async (value) => {
    const question = value.trim()
    if (!question || sending || quickAddId !== null) return
    const history = messages
      .filter((message) => message.role === 'user')
      .slice(-6)
      .map((message) => ({ role: 'user', content: message.content }))
    const currentCart = cart.map((item) => ({
      productId: Number(item.id),
      quantity: Number(item.quantity)
    }))
    const startedAt = Date.now()
    const loadingDurationMs = getAssistantLoadingDuration()
    setMessages((current) => [...current, { id: makeId(), role: 'user', content: question }].slice(-60))
    setInput('')
    setError('')
    setSending(true)
    onBusyChange(true)
    try {
      const response = await api.post('/customer-shopping/chat', {
        question,
        history,
        cart: currentCart,
        contextTokens
      })
      await maintainMinimumLoadingTime(startedAt, loadingDurationMs)
      if (response.data.cart) onCartChange(response.data.cart)
      setMessages((current) => [...current, {
        id: makeId(),
        role: 'assistant',
        content: response.data.answer,
        data: response.data.data || [],
        errors: response.data.errors || []
      }].slice(-60))
    } catch (requestError) {
      await maintainMinimumLoadingTime(startedAt, loadingDurationMs)
      const message = requestError.response?.data?.message || 'The shopping assistant could not complete that request. Please try again.'
      setError(message)
      setMessages((current) => [...current, {
        id: makeId(),
        role: 'assistant',
        content: message,
        errors: [{ message }]
      }].slice(-60))
    } finally {
      setSending(false)
      onBusyChange(false)
      inputRef.current?.focus()
    }
  }

  const quickAdd = async (product) => {
    if (quickAddId !== null || sending) return
    setQuickAddId(product.id)
    setError('')
    onBusyChange(true)
    try {
      const next = cart.map((item) => ({
        productId: Number(item.id),
        quantity: Number(item.quantity)
      }))
      const existing = next.find((item) => item.productId === product.id)
      if (existing) existing.quantity += 1
      else next.push({ productId: product.id, quantity: 1 })
      const response = await api.post('/customer-shopping/cart', { items: next })
      onCartChange(response.data.cart)
      const currentProduct = response.data.cart.items.find((item) => item.id === product.id)
      setMessages((current) => [...current, {
        id: makeId(),
        role: 'assistant',
        content: `Added ${currentProduct?.name || 'the selected product'} to your cart. The cart panel shows the verified price and total.`,
        data: [{ name: 'cart_updated', result: { title: 'Cart updated', cart: response.data.cart } }]
      }].slice(-60))
    } catch (requestError) {
      const message = requestError.response?.data?.message || 'That product could not be added. Refresh its availability and try again.'
      setError(message)
      setMessages((current) => [...current, {
        id: makeId(),
        role: 'assistant',
        content: message,
        errors: [{ message }]
      }].slice(-60))
    } finally {
      setQuickAddId(null)
      onBusyChange(false)
    }
  }

  const clearChat = () => {
    setMessages([STARTER_MESSAGE])
    setError('')
  }

  return (
    <section className='flex min-h-[620px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800'>
        <div className='flex items-center gap-3'>
          <div className='rounded-xl bg-teal-100 p-2.5 text-teal-800 dark:bg-teal-950 dark:text-teal-200'><MessageSquare size={20} /></div>
          <div>
            <h2 className='font-semibold text-slate-900 dark:text-slate-100'>Shopping assistant</h2>
            <p className='text-xs text-slate-500'>Live products · verified prices · your existing cart</p>
          </div>
        </div>
        <button type='button' onClick={clearChat} className='text-xs font-medium text-slate-500 hover:text-teal-700'>Clear chat</button>
      </div>

      <div className='flex-1 space-y-5 overflow-y-auto p-4 md:p-5' aria-live='polite'>
        {messages.map((message) => (
          <article key={message.id} className={`flex gap-2.5 ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            {message.role === 'assistant' && (
              <span className='mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-200'><Bot size={17} /></span>
            )}
            <div className={`min-w-0 max-w-[94%] space-y-3 ${message.role === 'user' ? 'md:max-w-[80%]' : 'w-full md:max-w-[92%]'}`}>
              <p className={`whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm leading-6 ${
                message.role === 'user'
                  ? 'rounded-br-md bg-teal-700 text-white'
                  : message.errors?.length
                    ? 'rounded-bl-md border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200'
                    : 'rounded-bl-md bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
              }`}>{message.content}</p>
              {message.data?.map((block, index) => (
                <ShoppingResult
                  key={`${message.id}-${block.name}-${index}`}
                  block={block}
                  cart={cart}
                  quickAdd={quickAdd}
                  quickAddId={quickAddId}
                  busy={sending || quickAddId !== null}
                />
              ))}
              {message.errors?.map((item, index) => (
                <p key={`${message.id}-error-${index}`} role='alert' className='rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200'>
                  {item.message}
                </p>
              ))}
            </div>
            {message.role === 'user' && (
              <span className='mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-200'><UserRound size={16} /></span>
            )}
          </article>
        ))}
        {(sending || quickAddId !== null) && (
          <div className='flex items-center gap-3 text-sm text-slate-500'>
            <span className='flex h-8 w-8 items-center justify-center rounded-lg bg-teal-100 text-teal-800'><Bot size={17} /></span>
            <span className='inline-flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 dark:bg-slate-800'>
              <Loader2 size={15} className='animate-spin' /> {quickAddId !== null ? 'Checking availability and updating your cart…' : 'Searching the live catalog…'}
            </span>
          </div>
        )}
        {error && <p className='sr-only' role='alert'>{error}</p>}
        <div ref={endRef} />
      </div>

      {messages.length <= 1 && (
        <div className='border-t border-slate-100 px-4 py-3 dark:border-slate-800'>
          <p className='mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400'><Sparkles size={13} /> Suggested questions</p>
          <div className='flex flex-wrap gap-2'>
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} type='button'               disabled={sending || quickAddId !== null} onClick={() => ask(suggestion)} className='rounded-full border border-teal-100 bg-teal-50 px-3 py-1.5 text-left text-xs font-medium text-teal-900 hover:bg-teal-100 disabled:opacity-50 dark:border-teal-900 dark:bg-teal-950 dark:text-teal-100'>
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      )}

      <form className='flex items-end gap-2 border-t border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950' onSubmit={(event) => { event.preventDefault(); ask(input) }}>
        <textarea
          ref={inputRef}
          aria-label='Ask the shopping assistant'
          placeholder='Find a product or ask to update your cart…'
          maxLength={1200}
          rows={1}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              ask(input)
            }
          }}
          className='max-h-32 min-h-11 flex-1 resize-y rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100 dark:border-slate-700 dark:bg-slate-900 dark:text-white'
        />
        <button type='submit' disabled={sending || quickAddId !== null || !input.trim()} className='flex h-11 items-center gap-2 rounded-xl bg-teal-700 px-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50'>
          {sending ? <Loader2 size={16} className='animate-spin' /> : <Send size={16} />}
          <span className='hidden sm:inline'>Send</span>
        </button>
      </form>
    </section>
  )
}

function ShoppingResult({ block, cart, quickAdd, busy }) {
  const result = block.result || {}
  const canShowProducts = Array.isArray(result.products)
  const cartDetails = result.cart
  return (
    <div className='space-y-3'>
      {result.error && <p className='rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800'>{result.error}</p>}
      {canShowProducts && (
        <section className='rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900'>
          <h3 className='mb-2 flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100'><Package size={16} /> {result.title}</h3>
          {result.products.length ? (
            <div className='grid gap-3 sm:grid-cols-2'>
              {result.products.map((product) => {
                const quantityInCart = cart.find((item) => Number(item.id) === product.id)?.quantity || 0
                const unavailable = quantityInCart >= product.stock_quantity
                return (
                  <article key={product.id} className='overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700'>
                    <div className='flex h-28 items-center justify-center bg-slate-50 dark:bg-slate-800'>
                      <ProductImage
                        src={product.image_url}
                        product={product}
                        alt={product.name}
                        className='h-full w-full object-contain'
                        fallbackClassName='flex h-full w-full items-center justify-center'
                        iconClassName='h-[26px] w-[26px] text-slate-400'
                      />
                    </div>
                    <div className='p-3'>
                      <h4 className='line-clamp-2 text-sm font-semibold text-slate-900 dark:text-slate-100'>{product.name}</h4>
                      {result.recommended_product_id === product.id && (
                        <span className='mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200'>
                          {result.sort_by === 'cheapest' ? 'Lowest-price match' : 'Best match'}
                        </span>
                      )}
                      <p className='mt-1 text-xs text-slate-500'>{[product.brand, product.category].filter(Boolean).join(' · ') || 'Product'}</p>
                      {product.description && <p className='mt-2 line-clamp-2 text-xs text-slate-600 dark:text-slate-300'>{product.description}</p>}
                      <div className='mt-2 flex items-center justify-between gap-2'>
                        <span className='font-semibold text-teal-800 dark:text-teal-200'>{money(product.selling_price)}</span>
                        <span className='text-[11px] text-slate-500'>{product.stock_quantity} available</span>
                      </div>
                      <button
                        type='button'
                        disabled={unavailable || busy}
                        onClick={() => quickAdd(product)}
                        className='mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50'
                      >
                        <ShoppingCart size={14} /> {unavailable ? 'Stock limit in cart' : 'Add to cart'}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : (
            <p className='text-sm text-slate-500'>No matching in-stock products were found. Try a different brand, category, or budget.</p>
          )}
          {result.note && <p className='mt-2 text-[11px] text-slate-500'>{result.note}</p>}
        </section>
      )}

      {cartDetails && (
        <section className='rounded-xl border border-teal-100 bg-teal-50 p-3 dark:border-teal-900 dark:bg-teal-950/40'>
          <h3 className='flex items-center gap-2 text-sm font-semibold text-teal-950 dark:text-teal-100'><ShoppingCart size={16} /> {result.title || 'Cart summary'}</h3>
          {cartDetails.items?.length ? (
            <div className='mt-2 space-y-2'>
              {cartDetails.items.map((item) => (
                <div key={item.id} className='flex justify-between gap-3 text-xs text-slate-700 dark:text-slate-200'>
                  <span>{item.quantity} × {item.name} · {money(item.selling_price)} each</span>
                  <span className='shrink-0 font-medium'>{money(item.line_total)}</span>
                </div>
              ))}
            </div>
          ) : <p className='mt-2 text-xs text-slate-600 dark:text-slate-300'>Your cart is empty.</p>}
          <div className='mt-3 space-y-1 border-t border-teal-200 pt-2 text-xs dark:border-teal-900'>
            <div className='flex justify-between'><span>Subtotal</span><span>{money(cartDetails.subtotal)}</span></div>
            <div className='flex justify-between'><span>GST (18%)</span><span>{money(cartDetails.tax)}</span></div>
            <div className='flex justify-between font-bold'><span>Current total</span><span>{money(cartDetails.total)}</span></div>
          </div>
          <p className='mt-2 text-[11px] text-slate-500'>Your existing cart and checkout remain available beside this chat.</p>
        </section>
      )}
    </div>
  )
}

export default CustomerShoppingChat
