import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Bot, ChevronLeft, ChevronRight, Heart, Package, Plus, ShoppingBag, ShoppingCart, Trash2 } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import api from '../api/axios'
import { useToast } from '../components/Toast'
import ProductImage from '../components/ProductImage'
import CustomerShoppingChat from './CustomerShoppingChat'
import { CardGridSkeleton } from '../components/PageSkeleton'

const API_PAGE_SIZE = 500
const PRODUCT_PAGE_SIZE = 12

const getStoredUser = () => {
  try {
    return JSON.parse(localStorage.getItem('user') || '{}')
  } catch {
    return {}
  }
}

const loadRazorpayCheckout = () => new Promise((resolve, reject) => {
  if (window.Razorpay) {
    resolve()
    return
  }
  const existingScript = document.querySelector('script[data-razorpay-checkout]')
  if (existingScript) {
    existingScript.addEventListener('load', resolve, { once: true })
    existingScript.addEventListener('error', () => reject(new Error('Could not load the secure payment window')), { once: true })
    return
  }
  const script = document.createElement('script')
  script.src = 'https://checkout.razorpay.com/v1/checkout.js'
  script.async = true
  script.dataset.razorpayCheckout = 'true'
  script.onload = resolve
  script.onerror = () => reject(new Error('Could not load the secure payment window'))
  document.body.appendChild(script)
})

const money = value => `₹${Number(value || 0).toFixed(2)}`

function ClientDashboard() {
  const toast = useToast()
  const location = useLocation()
  const user = useMemo(getStoredUser, [])
  const [products, setProducts] = useState([])
  const [cart, setCart] = useState([])
  const [cartTotals, setCartTotals] = useState({ subtotal: 0, tax: 0, total: 0 })
  const [orders, setOrders] = useState([])
  const [wishlist, setWishlist] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('wishlist') || '[]')
    } catch {
      return []
    }
  })
  const [searchTerm, setSearchTerm] = useState('')
  const [productPage, setProductPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [pageError, setPageError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [payingId, setPayingId] = useState(null)
  const [shoppingMode, setShoppingMode] = useState('browse')
  const [cartWorking, setCartWorking] = useState(false)
  const [assistantBusy, setAssistantBusy] = useState(false)
  const cartActionLock = useRef(false)

  const searchFromUrl = new URLSearchParams(location.search).get('search') || ''
  useEffect(() => {
    setSearchTerm(searchFromUrl)
    setProductPage(1)
  }, [searchFromUrl])

  const fetchProducts = async () => {
    setLoading(true)
    setPageError('')
    try {
      const firstPage = await api.get('/products', { params: { page: 1, limit: API_PAGE_SIZE } })
      const pageCount = Math.ceil(Number(firstPage.data.total || 0) / API_PAGE_SIZE)
      const otherPages = await Promise.all(
        Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
          api.get('/products', { params: { page: index + 2, limit: API_PAGE_SIZE } })
        )
      )
      const catalog = [
        ...(firstPage.data.products || []),
        ...otherPages.flatMap(response => response.data.products || [])
      ]
      setProducts(catalog.filter(product =>
        Number(product.stock_quantity) > 0 &&
        Number.isFinite(Number(product.selling_price)) &&
        Number(product.selling_price) > 0
      ))
    } catch (error) {
      setPageError(error.response?.data?.message || 'Could not load the product catalog.')
      toast.error(error.response?.data?.message || 'Could not load the product catalog.')
    } finally {
      setLoading(false)
    }
  }

  const fetchMyRequests = async () => {
    try {
      const response = await api.get('/purchase-requests/mine')
      setOrders(response.data.requests || [])
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not load your purchase requests.')
    }
  }

  useEffect(() => {
    fetchProducts()
    fetchMyRequests()
  }, [])

  const applyValidatedCart = snapshot => {
    setCart(snapshot.items)
    setCartTotals({
      subtotal: snapshot.subtotal,
      tax: snapshot.tax,
      total: snapshot.total
    })
  }

  const updateCartThroughServer = async items => {
    if (cartActionLock.current || assistantBusy) return false
    cartActionLock.current = true
    setCartWorking(true)
    try {
      const response = await api.post('/customer-shopping/cart', { items })
      applyValidatedCart(response.data.cart)
      return true
    } catch (error) {
      toast.error(error.response?.data?.message || 'The cart could not be validated. Please try again.')
      if (error.response?.status === 409) fetchProducts()
      return false
    } finally {
      cartActionLock.current = false
      setCartWorking(false)
    }
  }

  const addToCart = async product => {
    if (cartWorking || assistantBusy || cartActionLock.current) return
    const next = cart.map(item => ({ productId: Number(item.id), quantity: Number(item.quantity) }))
    const existing = next.find(item => item.productId === Number(product.id))
    if (existing) existing.quantity += 1
    else next.push({ productId: Number(product.id), quantity: 1 })
    if (await updateCartThroughServer(next)) toast.success(`${product.name} added to cart`)
  }

  const updateQuantity = async (productId, nextQuantity) => {
    if (cartWorking || assistantBusy || cartActionLock.current) return
    const next = cart
      .filter(item => nextQuantity > 0 || Number(item.id) !== Number(productId))
      .map(item => ({
        productId: Number(item.id),
        quantity: Number(item.id) === Number(productId) ? nextQuantity : Number(item.quantity)
      }))
    await updateCartThroughServer(next)
  }

  const clearCart = async () => {
    if (cartWorking || assistantBusy || cartActionLock.current) return
    await updateCartThroughServer([])
  }

  const toggleWishlist = product => {
    setWishlist(current => {
      const next = current.some(item => item.id === product.id)
        ? current.filter(item => item.id !== product.id)
        : [...current, { id: product.id, name: product.name }]
      localStorage.setItem('wishlist', JSON.stringify(next))
      return next
    })
  }

  const matchingProducts = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    if (!term) return products
    return products.filter(product =>
      [product.name, product.category, product.brand, product.sku]
        .concat(product.description || '')
        .some(value => String(value || '').toLowerCase().includes(term))
    )
  }, [products, searchTerm])
  const totalProductPages = Math.max(1, Math.ceil(matchingProducts.length / PRODUCT_PAGE_SIZE))
  const visibleProducts = matchingProducts.slice(
    (productPage - 1) * PRODUCT_PAGE_SIZE,
    productPage * PRODUCT_PAGE_SIZE
  )
  const subtotal = cartTotals.subtotal
  const cartTax = cartTotals.tax
  const cartTotal = cartTotals.total

  const submitPurchaseRequest = async () => {
    if (cart.length === 0) {
      toast.warning('Add at least one product to your cart')
      return
    }
    setSubmitting(true)
    try {
      const response = await api.post('/purchase-requests', {
        items: cart.map(item => ({ productId: item.id, quantity: item.quantity }))
      })
      setCart([])
      setCartTotals({ subtotal: 0, tax: 0, total: 0 })
      toast.success(response.data.message || 'Purchase request sent for approval')
      await fetchMyRequests()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not submit your purchase request')
      if (error.response?.status === 409) fetchProducts()
    } finally {
      setSubmitting(false)
    }
  }

  const payForRequest = async request => {
    setPayingId(request.id)
    try {
      const response = await api.post(`/purchase-requests/${request.id}/payment-order`)
      await loadRazorpayCheckout()
      const { order, keyId, customerName } = response.data
      const checkout = new window.Razorpay({
        key: keyId,
        amount: order.amount,
        currency: order.currency,
        name: 'Orvix',
        description: `Approved purchase request #${request.id}`,
        order_id: order.id,
        prefill: {
          name: customerName?.customer_name || user.name || '',
          email: customerName?.customer_email || user.email || ''
        },
        theme: { color: '#0f766e' },
        handler: async paymentResponse => {
          try {
            await api.post(`/purchase-requests/${request.id}/verify-payment`, paymentResponse)
            toast.success('Payment verified. Your purchase is complete.')
            await fetchMyRequests()
          } catch (error) {
            toast.error(error.response?.data?.message || 'Payment verification failed. Contact the store before retrying.')
          } finally {
            setPayingId(null)
          }
        },
        modal: {
          ondismiss: () => setPayingId(null)
        }
      })
      checkout.on('payment.failed', event => {
        setPayingId(null)
        toast.error(event.error?.description || 'Payment was not completed')
        fetchMyRequests()
      })
      checkout.open()
    } catch (error) {
      setPayingId(null)
      toast.error(error.response?.data?.message || error.message || 'Could not start payment')
    }
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-8">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold text-slate-900 dark:text-slate-100">Shop Orvix</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Welcome, {user.name || 'Customer'}. Browse the catalog or shop by chatting with the assistant.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-slate-500">{products.length} priced products in stock</span>
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900" role="tablist" aria-label="Shopping method">
            <button type="button" role="tab" aria-selected={shoppingMode === 'browse'} onClick={() => setShoppingMode('browse')} className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${shoppingMode === 'browse' ? 'bg-teal-700 text-white' : 'text-slate-600 dark:text-slate-300'}`}>
              <ShoppingBag size={16} /> Browse
            </button>
            <button type="button" role="tab" aria-selected={shoppingMode === 'chat'} onClick={() => setShoppingMode('chat')} className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${shoppingMode === 'chat' ? 'bg-teal-700 text-white' : 'text-slate-600 dark:text-slate-300'}`}>
              <Bot size={16} /> AI shopping chat
            </button>
          </div>
        </div>
      </header>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,0.8fr)]">
        {shoppingMode === 'chat' ? (
          <CustomerShoppingChat
            cart={cart}
            onCartChange={applyValidatedCart}
            onBusyChange={setAssistantBusy}
            user={user}
          />
        ) : (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              type="search"
              value={searchTerm}
              onChange={event => { setSearchTerm(event.target.value); setProductPage(1) }}
              placeholder="Search products by name, brand, category, description, or SKU"
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <button type="button" onClick={fetchProducts} className="rounded-xl border border-slate-300 px-4 py-3 text-sm dark:border-slate-700">
              Refresh catalog
            </button>
          </div>

          {loading ? (
            <CardGridSkeleton count={6} />
          ) : pageError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200">
              {pageError}
              <button type="button" onClick={fetchProducts} className="ml-3 font-semibold underline">Try again</button>
            </div>
          ) : visibleProducts.length ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3">
                {visibleProducts.map((product, index) => (
                  <motion.article
                    key={product.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: index * 0.02 }}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex h-40 items-center justify-center bg-slate-50 dark:bg-slate-800">
                      <ProductImage
                        src={product.image_url}
                        product={product}
                        alt={product.name}
                        className="h-full w-full object-contain"
                        fallbackClassName="flex h-full w-full items-center justify-center"
                        iconClassName="h-10 w-10 text-slate-400"
                      />
                    </div>
                    <div className="p-4">
                      <h2 className="truncate font-medium text-slate-900 dark:text-slate-100">{product.name}</h2>
                      <p className="mt-1 text-xs text-slate-500">{product.category || product.brand || 'Product'} · SKU {product.sku || 'N/A'}</p>
                      {product.description && <p className="mt-2 line-clamp-2 text-xs text-slate-500">{product.description}</p>}
                      <div className="mt-3 flex items-center justify-between">
                        <span className="font-semibold text-teal-700 dark:text-teal-300">{money(product.selling_price)}</span>
                        <span className="text-xs text-slate-500">{product.stock_quantity} in stock</span>
                      </div>
                      <div className="mt-4 flex gap-2">
                        <button
                          type="button"
                          onClick={() => addToCart(product)}
                          disabled={cartWorking || assistantBusy}
                          className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-teal-700 px-3 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-50"
                        >
                          <Plus className="h-4 w-4" />
                          Add to cart
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleWishlist(product)}
                          aria-label={`Toggle ${product.name} wishlist`}
                          className="rounded-lg border border-slate-200 px-3 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                        >
                          <Heart className={`h-4 w-4 ${wishlist.some(item => item.id === product.id) ? 'fill-rose-500 text-rose-500' : ''}`} />
                        </button>
                      </div>
                    </div>
                  </motion.article>
                ))}
              </div>
              <div className="flex items-center justify-center gap-4">
                <button
                  type="button"
                  onClick={() => setProductPage(page => Math.max(1, page - 1))}
                  disabled={productPage <= 1}
                  className="rounded-lg border border-slate-300 p-2 disabled:opacity-40 dark:border-slate-700"
                  aria-label="Previous products"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="text-sm text-slate-600 dark:text-slate-400">
                  Page {productPage} of {totalProductPages}
                </span>
                <button
                  type="button"
                  onClick={() => setProductPage(page => Math.min(totalProductPages, page + 1))}
                  disabled={productPage >= totalProductPages}
                  className="rounded-lg border border-slate-300 p-2 disabled:opacity-40 dark:border-slate-700"
                  aria-label="Next products"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500 dark:border-slate-700 dark:bg-slate-900">
              No priced, in-stock products match your search.
            </div>
          )}
        </section>
        )}

        <aside className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-slate-100">
                  <ShoppingCart className="h-5 w-5" /> Your cart
                </h2>
                <p className="mt-1 text-sm text-slate-500">Order for {user.name || 'Customer'}</p>
              </div>
              {!!cart.length && (
                <button type="button" onClick={clearCart} disabled={cartWorking || assistantBusy} className="text-xs text-rose-600 hover:underline disabled:opacity-50">
                  Clear cart
                </button>
              )}
            </div>

            {cart.length ? (
              <>
                <div className="mt-4 max-h-80 space-y-3 overflow-y-auto">
                  {cart.map(item => (
                    <div key={item.id} className="flex items-center gap-3 border-b border-slate-100 pb-3 dark:border-slate-800">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800">
                        <ProductImage
                          src={item.image_url}
                          product={item}
                          alt=""
                          className="h-full w-full object-cover"
                          fallbackClassName="flex h-full w-full items-center justify-center"
                          iconClassName="h-5 w-5 text-slate-400"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">{item.name}</p>
                        <p className="text-xs text-slate-500">{money(item.selling_price)} each</p>
                        <div className="mt-1 flex items-center gap-2">
                          <button type="button" onClick={() => updateQuantity(item.id, item.quantity - 1)} disabled={cartWorking || assistantBusy} className="rounded border px-2 text-sm disabled:opacity-50 dark:border-slate-700">−</button>
                          <span className="min-w-5 text-center text-sm">{item.quantity}</span>
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, item.quantity + 1)}
                            disabled={item.quantity >= Number(item.stock_quantity) || cartWorking || assistantBusy}
                            className="rounded border px-2 text-sm disabled:opacity-40 dark:border-slate-700"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-medium">{money(Number(item.selling_price) * item.quantity)}</p>
                        <button type="button" onClick={() => updateQuantity(item.id, 0)} disabled={cartWorking || assistantBusy} aria-label={`Remove ${item.name}`} className="mt-1 text-rose-600 disabled:opacity-50">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm dark:border-slate-800">
                  <div className="flex justify-between"><span>Subtotal</span><span>{money(subtotal)}</span></div>
                  <div className="flex justify-between text-slate-500"><span>GST (18%)</span><span>{money(cartTax)}</span></div>
                  <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold dark:border-slate-800">
                    <span>Cart total</span><span>{money(cartTotal)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={submitting || cartWorking || assistantBusy}
                  onClick={submitPurchaseRequest}
                  className="mt-4 w-full rounded-lg bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-60"
                >
                  {submitting ? 'Submitting…' : 'Submit for staff approval'}
                </button>
                <p className="mt-2 text-xs text-slate-500">
                  No payment is taken until staff approves your request.
                </p>
              </>
            ) : (
              <p className="py-8 text-center text-sm text-slate-500">Your cart is empty. Add products to continue.</p>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Your purchase requests</h2>
                <p className="mt-1 text-xs text-slate-500">Payment is available only after staff approval.</p>
              </div>
              <button type="button" onClick={fetchMyRequests} className="text-sm text-teal-700 hover:underline">Refresh</button>
            </div>
            {orders.length ? (
              <div className="mt-4 space-y-3">
                {orders.map(order => (
                  <div key={order.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Request #{order.id}</p>
                        <p className="mt-1 text-xs capitalize text-slate-500">{order.status} · payment {order.payment_status}</p>
                      </div>
                      <p className="text-sm font-semibold">{money(order.total)}</p>
                    </div>
                    <div className="mt-2 space-y-1">
                      {(order.items || []).map(item => (
                        <p key={item.id} className="text-xs text-slate-600 dark:text-slate-400">
                          {item.quantity} × {item.name}
                        </p>
                      ))}
                    </div>
                    {order.status === 'approved' && (
                      <button
                        type="button"
                        disabled={payingId === order.id}
                        onClick={() => payForRequest(order)}
                        className="mt-3 w-full rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {payingId === order.id ? 'Opening secure payment…' : 'Pay securely with Razorpay'}
                      </button>
                    )}
                    {order.status === 'paid' && order.invoice_id && (
                      <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
                        Payment complete · Invoice #{order.invoice_id}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-6 text-center text-sm text-slate-500">No purchase requests yet.</p>
            )}
          </section>
        </aside>
      </div>
    </motion.div>
  )
}

export default ClientDashboard
