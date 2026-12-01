import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { AlertTriangle, Eye, FilePlus2, Loader2, Pencil, Plus, Printer, RefreshCw, Search, Trash2, Truck, X } from 'lucide-react'
import api from '../api/axios'
import { useToast } from '../components/Toast'
import { TableSkeleton } from '../components/PageSkeleton'

const TABS = [
  { id: 'replenishment', label: 'AI replenishment' },
  { id: 'orders', label: 'Purchase orders' },
  { id: 'suppliers', label: 'Suppliers' },
  { id: 'reports', label: 'Reports' }
]
const money = (value) => `₹${Number(value || 0).toFixed(2)}`
const statusLabel = (status) => status.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
const errorMessage = (error) => error.response?.data?.message || 'The request could not be completed.'
const emptySupplier = () => ({
  name: '', contact_name: '', email: '', phone: '', address: '', lead_time_days: 7, products: []
})

function Purchasing() {
  const location = useLocation()
  const toast = useToast()
  const toastRef = useRef(toast)
  toastRef.current = toast
  const [tab, setTab] = useState('replenishment')
  const [loading, setLoading] = useState(true)
  const [suppliers, setSuppliers] = useState([])
  const [orders, setOrders] = useState([])
  const [products, setProducts] = useState([])
  const [recommendations, setRecommendations] = useState([])
  const [summary, setSummary] = useState({})
  const [report, setReport] = useState([])
  const [search, setSearch] = useState('')
  const [supplierForm, setSupplierForm] = useState(null)
  const [supplierDetails, setSupplierDetails] = useState(null)
  const [supplierEditingId, setSupplierEditingId] = useState(null)
  const [orderForm, setOrderForm] = useState(null)
  const [editOrderId, setEditOrderId] = useState(null)
  const [orderDetails, setOrderDetails] = useState(null)
  const [receiptOrder, setReceiptOrder] = useState(null)
  const [receiptKey, setReceiptKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [filterStatus, setFilterStatus] = useState('')

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const [supplierResponse, orderResponse, productResponse, recommendationResponse, reportResponse] = await Promise.all([
        api.get('/purchasing/suppliers', { params: { search } }),
        api.get('/purchasing/purchase-orders', { params: filterStatus ? { status: filterStatus } : {} }),
        api.get('/products', { params: { page: 1, limit: 500 } }),
        api.get('/purchasing/replenishment'),
        api.get('/purchasing/purchase-orders/report')
      ])
      setSuppliers(supplierResponse.data.suppliers || [])
      setOrders(orderResponse.data.purchase_orders || [])
      setProducts(productResponse.data.products || [])
      setRecommendations(recommendationResponse.data.recommendations || [])
      setSummary(recommendationResponse.data.summary || {})
      setReport(reportResponse.data.report || [])
    } catch (error) {
      toastRef.current.error(errorMessage(error))
    } finally {
      setLoading(false)
    }
  }, [filterStatus, search])

  useEffect(() => { loadData() }, [loadData])

  useEffect(() => {
    const orderId = Number(new URLSearchParams(location.search).get('order'))
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return
    setTab('orders')
    api.get(`/purchasing/purchase-orders/${orderId}`)
      .then((response) => setOrderDetails(response.data.purchase_order))
      .catch((error) => toastRef.current.error(errorMessage(error)))
  }, [location.search])

  const visibleRecommendations = useMemo(() => recommendations.filter((item) =>
    item.low_stock || item.slow_moving || item.excess_quantity > 0
  ), [recommendations])
  const productById = useMemo(() => new Map(products.map((product) => [Number(product.id), product])), [products])

  const openSupplier = async (supplierId = null) => {
    setSupplierEditingId(supplierId)
    if (!supplierId) {
      setSupplierForm(emptySupplier())
      return
    }
    try {
      const response = await api.get(`/purchasing/suppliers/${supplierId}`)
      setSupplierForm(response.data.supplier)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const viewSupplier = async (supplierId) => {
    try {
      const response = await api.get(`/purchasing/suppliers/${supplierId}`)
      setSupplierDetails(response.data.supplier)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const editDraft = async (orderId) => {
    try {
      const response = await api.get(`/purchasing/purchase-orders/${orderId}`)
      const order = response.data.purchase_order
      setEditOrderId(Number(order.id))
      setOrderForm({
        supplier_id: String(order.supplier_id),
        notes: order.notes || '',
        expected_delivery_date: order.expected_delivery_date?.slice(0, 10) || '',
        items: order.items.map((item) => ({
          product_id: Number(item.product_id),
          quantity: Number(item.quantity),
          unit_cost: Number(item.unit_cost)
        }))
      })
      await updateOrderSupplier(String(order.supplier_id))
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const submitSupplier = async (event) => {
    event.preventDefault()
    setBusy(true)
    try {
      const payload = {
        ...supplierForm,
        lead_time_days: Number(supplierForm.lead_time_days),
        products: (supplierForm.products || []).map((product) => ({
          ...product,
          unit_cost: Number(product.unit_cost),
          lead_time_days: product.lead_time_days === '' || product.lead_time_days == null
            ? null
            : Number(product.lead_time_days)
        }))
      }
      if (supplierEditingId) await api.put(`/purchasing/suppliers/${supplierEditingId}`, payload)
      else await api.post('/purchasing/suppliers', payload)
      setSupplierForm(null)
      toast.success(supplierEditingId ? 'Supplier updated.' : 'Supplier created.')
      await loadData()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const deleteSupplier = async (supplier) => {
    if (!window.confirm(`Delete supplier "${supplier.name}"? Suppliers with purchase history cannot be deleted.`)) return
    try {
      await api.delete(`/purchasing/suppliers/${supplier.id}`)
      toast.success('Supplier deleted.')
      await loadData()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const startOrder = (initialItems = []) => {
    setEditOrderId(null)
    setOrderForm({
      supplier_id: '',
      notes: '',
      expected_delivery_date: '',
      items: initialItems.map((item) => ({
        product_id: Number(item.id),
        quantity: Math.max(1, Number(item.reorder_quantity || 1)),
        unit_cost: Number(item.suppliers?.[0]?.unit_cost ?? item.cost_price ?? 0)
      }))
    })
  }

  const selectedSupplierProducts = useMemo(() => {
    const supplier = suppliers.find((item) => Number(item.id) === Number(orderForm?.supplier_id))
    return supplier?.products || []
  }, [orderForm?.supplier_id, suppliers])

  const updateOrderSupplier = async (supplierId) => {
    if (!supplierId) {
      setOrderForm((current) => ({ ...current, supplier_id: '', items: [] }))
      return
    }
    try {
      const response = await api.get(`/purchasing/suppliers/${supplierId}`)
      const availableProducts = response.data.supplier.products.filter((item) => item.available)
      setSuppliers((current) => current.map((supplier) =>
        Number(supplier.id) === Number(supplierId) ? { ...supplier, products: availableProducts } : supplier
      ))
      const availableIds = new Set(availableProducts.map((item) => Number(item.product_id)))
      setOrderForm((current) => ({
        ...current,
        supplier_id: supplierId,
        items: current.items
          .filter((line) => availableIds.has(Number(line.product_id)))
          .map((line) => {
            const supplied = availableProducts.find((item) => Number(item.product_id) === Number(line.product_id))
            return { ...line, unit_cost: Number(supplied.unit_cost) }
          })
      }))
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const saveOrder = async (event) => {
    event.preventDefault()
    setBusy(true)
    try {
      const payload = {
        ...orderForm,
        supplier_id: Number(orderForm.supplier_id),
        expected_delivery_date: orderForm.expected_delivery_date || null,
        items: orderForm.items.map((item) => ({
          product_id: Number(item.product_id),
          quantity: Number(item.quantity),
          unit_cost: Number(item.unit_cost)
        }))
      }
      if (editOrderId) await api.put(`/purchasing/purchase-orders/${editOrderId}`, payload)
      else await api.post('/purchasing/purchase-orders', payload)
      setOrderForm(null)
      setEditOrderId(null)
      setTab('orders')
      toast.success(editOrderId ? 'Draft purchase order updated.' : 'Draft purchase order created. Submit it for approval when ready.')
      await loadData()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const viewOrder = async (orderId) => {
    try {
      const response = await api.get(`/purchasing/purchase-orders/${orderId}`)
      setOrderDetails(response.data.purchase_order)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const orderAction = async (order, action) => {
    setBusy(true)
    try {
      await api.post(`/purchasing/purchase-orders/${order.id}/${action}`)
      const actionLabel = { submit: 'submitted', approve: 'approved', cancel: 'cancelled' }[action]
      toast.success(`Purchase order ${actionLabel}.`)
      await loadData()
      if (orderDetails?.id === order.id) await viewOrder(order.id)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const openReceipt = async (order) => {
    await viewOrder(order.id)
    setReceiptOrder(order)
    setReceiptKey(globalThis.crypto?.randomUUID?.() || `receipt-${order.id}-${Date.now()}`)
  }

  const submitReceipt = async (event) => {
    event.preventDefault()
    setBusy(true)
    try {
      const items = (orderDetails?.id === receiptOrder.id ? orderDetails.items : [])
        .map((item) => ({
          item_id: Number(item.id),
          quantity: Number(item.receiving_now || 0),
          expiry_date: item.receiving_expiry_date || null
        }))
        .filter((item) => item.quantity > 0)
      if (!items.length) {
        toast.warning('Enter a received quantity for at least one product.')
        return
      }
      await api.post(`/purchasing/purchase-orders/${receiptOrder.id}/receipts`, {
        items,
        notes: orderDetails.receipt_notes || null
      }, {
        headers: { 'Idempotency-Key': receiptKey }
      })
      setReceiptOrder(null)
      setOrderDetails(null)
      toast.success('Receipt saved and inventory updated.')
      await loadData()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const editSupplierField = (field, value) => setSupplierForm((current) => ({ ...current, [field]: value }))
  const toggleSupplierProduct = (product, checked) => {
    setSupplierForm((current) => {
      const linked = current.products || []
      if (checked) return {
        ...current,
        products: [...linked, {
          product_id: Number(product.id), unit_cost: Number(product.cost_price || 0), lead_time_days: '', available: true
        }]
      }
      return { ...current, products: linked.filter((item) => Number(item.product_id) !== Number(product.id)) }
    })
  }
  const updateSupplierProduct = (productId, field, value) => setSupplierForm((current) => ({
    ...current,
    products: current.products.map((item) =>
      Number(item.product_id) === Number(productId) ? { ...item, [field]: value } : item
    )
  }))

  const addOrderLine = () => {
    const supplied = selectedSupplierProducts.find((product) =>
      !orderForm.items.some((item) => Number(item.product_id) === Number(product.product_id))
    )
    if (!supplied) return toast.warning('All products from this supplier are already in the order.')
    setOrderForm((current) => ({
      ...current,
      items: [...current.items, {
        product_id: Number(supplied.product_id), quantity: 1, unit_cost: Number(supplied.unit_cost)
      }]
    }))
  }

  const fieldClass = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100'
  const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60'

  return (
    <div className='space-y-6 p-4 md:p-6'>
      <style>{'@media print { body * { visibility: hidden !important; } .purchase-order-print, .purchase-order-print * { visibility: visible !important; } .purchase-order-print { position: absolute; inset: 0; width: 100%; max-height: none !important; overflow: visible !important; } }'}</style>
      <header className='flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between'>
        <div>
          <div className='flex items-center gap-3'>
            <div className='rounded-2xl bg-indigo-100 p-3 text-indigo-700'><Truck size={24} /></div>
            <div>
              <h1 className='text-3xl font-bold text-slate-900'>Supplier &amp; replenishment</h1>
              <p className='mt-1 text-sm text-slate-500'>Manage suppliers, review demand signals, and control every order.</p>
            </div>
          </div>
        </div>
        <button className='btn-secondary inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50' onClick={loadData} disabled={loading}>
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </header>

      <nav className='flex gap-2 overflow-x-auto border-b border-slate-200 pb-2'>
        {TABS.map((item) => (
          <button key={item.id} onClick={() => setTab(item.id)} className={`whitespace-nowrap rounded-xl px-4 py-2 text-sm font-semibold ${tab === item.id ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
            {item.label}
          </button>
        ))}
      </nav>

      {tab === 'replenishment' && (
        <section className='space-y-5'>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            <Metric label='Low stock / at risk' value={summary.low_stock || 0} tone='amber' />
            <Metric label='Estimated stockouts' value={summary.stockout_risk || 0} tone='red' />
            <Metric label='Slow-moving products' value={summary.slow_moving || 0} tone='blue' />
            <Metric label='Excess inventory' value={summary.excess || 0} tone='violet' />
          </div>
          <div className='card overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm'>
            <div className='flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between'>
              <div>
                <h2 className='text-lg font-bold text-slate-900'>Replenishment recommendations</h2>
                <p className='text-sm text-slate-500'>Sales trends and saved forecasts inform estimates. Review before drafting an order.</p>
              </div>
              <span className='text-sm text-slate-500'>No orders are sent automatically</span>
            </div>
            {loading ? <Loading /> : visibleRecommendations.length === 0 ? <Empty message='No low-stock or excess inventory signals right now.' /> : (
              <div className='overflow-x-auto'>
                <table className='w-full min-w-[850px] text-left text-sm'>
                  <thead className='bg-slate-50 text-xs uppercase text-slate-500'>
                    <tr>{['Product', 'On hand', 'Daily demand', 'Stockout estimate', 'Recommended order', 'Supplier options', ''].map((title) => <th key={title} className='px-5 py-3'>{title}</th>)}</tr>
                  </thead>
                  <tbody className='divide-y divide-slate-100'>
                    {visibleRecommendations.map((item) => (
                      <tr key={item.id}>
                        <td className='px-5 py-4'>
                          <div className='font-semibold text-slate-900'>{item.name}</div>
                          <div className='text-xs text-slate-500'>{item.sku || item.category || 'Product'}{item.slow_moving ? ' · Slow moving' : ''}{item.excess_quantity > 0 ? ` · Excess ${item.excess_quantity}` : ''}</div>
                        </td>
                        <td className='px-5 py-4'>{item.stock_quantity} <span className='text-xs text-slate-400'>/ reorder at {item.reorder_level}</span></td>
                        <td className='px-5 py-4'>{item.daily_demand} / day</td>
                        <td className='px-5 py-4'>{item.stockout_in_days === null ? 'No forecasted stockout' : item.stockout_in_days === 0 ? 'Out of stock' : `${item.stockout_in_days} days`}</td>
                        <td className='px-5 py-4 font-semibold'>{item.reorder_quantity || 0} units</td>
                        <td className='px-5 py-4'>{item.suppliers[0] ? `${item.suppliers[0].supplier_name} · ${money(item.suppliers[0].unit_cost)}` : <span className='text-amber-700'>No supplier linked</span>}</td>
                        <td className='px-5 py-4'>{item.reorder_quantity > 0 && <button className='rounded-lg border border-indigo-200 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50' onClick={() => startOrder([item])}>Draft PO</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'suppliers' && (
        <section className='space-y-4'>
          <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
            <div className='relative w-full sm:max-w-sm'>
              <Search size={16} className='absolute left-3 top-3 text-slate-400' />
              <input className={`${fieldClass} pl-9`} placeholder='Search suppliers' value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <button className={buttonClass} onClick={() => openSupplier()}><Plus size={17} /> Add supplier</button>
          </div>
          <div className='card overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm'>
            {loading ? <Loading /> : suppliers.length === 0 ? <Empty message='No suppliers yet. Add a supplier and link the products they provide.' /> : (
              <div className='overflow-x-auto'>
                <table className='w-full min-w-[750px] text-left text-sm'>
                  <thead className='bg-slate-50 text-xs uppercase text-slate-500'><tr>{['Supplier', 'Contact', 'Lead time', 'Products', 'Purchase orders', ''].map((title) => <th key={title} className='px-5 py-3'>{title}</th>)}</tr></thead>
                  <tbody className='divide-y divide-slate-100'>
                    {suppliers.map((supplier) => (
                      <tr key={supplier.id}>
                        <td className='px-5 py-4'><div className='font-semibold text-slate-900'>{supplier.name}</div><div className='text-xs text-slate-500'>{supplier.address || 'No address added'}</div></td>
                        <td className='px-5 py-4'>{supplier.contact_name || '—'}<div className='text-xs text-slate-500'>{supplier.email || supplier.phone || 'No contact details'}</div></td>
                        <td className='px-5 py-4'>{supplier.lead_time_days} days</td>
                        <td className='px-5 py-4'>{supplier.product_count}</td>
                        <td className='px-5 py-4'>{supplier.purchase_order_count}</td>
                        <td className='px-5 py-4'><div className='flex items-center gap-2'><button title='Supplier details and purchase history' className='rounded-lg p-2 text-slate-500 hover:bg-slate-100' onClick={() => viewSupplier(supplier.id)}><Eye size={16} /></button><button title='Edit supplier' className='rounded-lg p-2 text-slate-500 hover:bg-slate-100' onClick={() => openSupplier(supplier.id)}><Pencil size={16} /></button><button title='Delete supplier' className='rounded-lg p-2 text-red-500 hover:bg-red-50' onClick={() => deleteSupplier(supplier)}><Trash2 size={16} /></button></div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'orders' && (
        <section className='space-y-4'>
          <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
            <select className={`${fieldClass} sm:max-w-xs`} value={filterStatus} onChange={(event) => setFilterStatus(event.target.value)}>
              <option value=''>All statuses</option>
              {['draft', 'pending', 'approved', 'partially_received', 'received', 'cancelled'].map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
            </select>
            <button className={buttonClass} onClick={() => startOrder()}><FilePlus2 size={17} /> Create purchase order</button>
          </div>
          <div className='card overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm'>
            {loading ? <Loading /> : orders.length === 0 ? <Empty message='No purchase orders match this view.' /> : (
              <div className='overflow-x-auto'>
                <table className='w-full min-w-[850px] text-left text-sm'>
                  <thead className='bg-slate-50 text-xs uppercase text-slate-500'><tr>{['Order', 'Supplier', 'Created', 'Items', 'Value', 'Status', 'Actions'].map((title) => <th key={title} className='px-5 py-3'>{title}</th>)}</tr></thead>
                  <tbody className='divide-y divide-slate-100'>
                    {orders.map((order) => (
                      <tr key={order.id}>
                        <td className='px-5 py-4 font-semibold text-indigo-700'><button onClick={() => viewOrder(order.id)}>PO-{order.id}</button></td>
                        <td className='px-5 py-4'>{order.supplier_name}</td>
                        <td className='px-5 py-4'>{new Date(order.created_at).toLocaleDateString()}</td>
                        <td className='px-5 py-4'>{order.item_count}</td>
                        <td className='px-5 py-4'>{money(order.total)}</td>
                        <td className='px-5 py-4'><Status status={order.status} /></td>
                        <td className='px-5 py-4'><div className='flex flex-wrap gap-2'>
                          <button className='rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold' onClick={() => viewOrder(order.id)}>Details</button>
                          {order.status === 'draft' && <button disabled={busy} className='rounded-lg border border-indigo-200 px-2.5 py-1.5 text-xs font-semibold text-indigo-700' onClick={() => orderAction(order, 'submit')}>Submit</button>}
                          {order.status === 'draft' && <button disabled={busy} className='rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold' onClick={() => editDraft(order.id)}>Edit</button>}
                          {order.status === 'pending' && <button disabled={busy} className='rounded-lg border border-green-200 px-2.5 py-1.5 text-xs font-semibold text-green-700' onClick={() => orderAction(order, 'approve')}>Approve</button>}
                          {['approved', 'partially_received'].includes(order.status) && <button className='rounded-lg border border-amber-200 px-2.5 py-1.5 text-xs font-semibold text-amber-800' onClick={() => openReceipt(order)}>Receive</button>}
                          {['draft', 'pending', 'approved'].includes(order.status) && <button disabled={busy} className='rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700' onClick={() => orderAction(order, 'cancel')}>Cancel</button>}
                        </div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'reports' && (
        <section className='card overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm'>
          <div className='border-b border-slate-100 p-5'><h2 className='text-lg font-bold text-slate-900'>Purchase order report</h2><p className='text-sm text-slate-500'>Order count and value by status for the last 12 months.</p></div>
          {loading ? <Loading /> : <div className='overflow-x-auto'><table className='w-full min-w-[500px] text-left text-sm'><thead className='bg-slate-50 text-xs uppercase text-slate-500'><tr><th className='px-5 py-3'>Status</th><th className='px-5 py-3'>Orders</th><th className='px-5 py-3'>Order value</th></tr></thead><tbody className='divide-y divide-slate-100'>{report.map((line) => <tr key={line.status}><td className='px-5 py-4'><Status status={line.status} /></td><td className='px-5 py-4'>{line.order_count}</td><td className='px-5 py-4 font-semibold'>{money(line.order_value)}</td></tr>)}</tbody></table></div>}
        </section>
      )}

      {supplierForm && (
        <Modal title={supplierEditingId ? 'Edit supplier' : 'Add supplier'} onClose={() => setSupplierForm(null)}>
          <form onSubmit={submitSupplier} className='space-y-4'>
            <div className='grid gap-3 sm:grid-cols-2'>
              <Field label='Supplier name *'><input required maxLength={255} className={fieldClass} value={supplierForm.name} onChange={(event) => editSupplierField('name', event.target.value)} /></Field>
              <Field label='Contact person'><input className={fieldClass} value={supplierForm.contact_name || ''} onChange={(event) => editSupplierField('contact_name', event.target.value)} /></Field>
              <Field label='Email'><input type='email' className={fieldClass} value={supplierForm.email || ''} onChange={(event) => editSupplierField('email', event.target.value)} /></Field>
              <Field label='Phone'><input className={fieldClass} value={supplierForm.phone || ''} onChange={(event) => editSupplierField('phone', event.target.value)} /></Field>
              <Field label='Lead time (days)'><input type='number' min='0' max='3650' className={fieldClass} value={supplierForm.lead_time_days} onChange={(event) => editSupplierField('lead_time_days', event.target.value)} /></Field>
              <Field label='Address'><input className={fieldClass} value={supplierForm.address || ''} onChange={(event) => editSupplierField('address', event.target.value)} /></Field>
            </div>
            <div>
              <h3 className='mb-2 text-sm font-semibold text-slate-800'>Products supplied and purchase cost</h3>
              <div className='max-h-56 space-y-2 overflow-y-auto rounded-xl border border-slate-200 p-3'>
                <div className='grid grid-cols-[auto_1fr_100px_85px_24px] gap-2 text-xs font-semibold text-slate-500'>
                  <span></span><span>Product</span><span>Cost</span><span>Lead days</span><span>Available</span>
                </div>
                {products.map((product) => {
                  const linked = supplierForm.products?.find((item) => Number(item.product_id) === Number(product.id))
                  return <div key={product.id} className='grid grid-cols-[auto_1fr_100px_85px_24px] items-center gap-2 text-sm'>
                    <input type='checkbox' checked={Boolean(linked)} onChange={(event) => toggleSupplierProduct(product, event.target.checked)} />
                    <span className='truncate'>{product.name}</span>
                    <input aria-label={`${product.name} cost`} type='number' min='0' step='0.01' disabled={!linked} className={fieldClass} value={linked?.unit_cost ?? ''} onChange={(event) => updateSupplierProduct(product.id, 'unit_cost', event.target.value)} />
                    <input aria-label={`${product.name} lead time`} type='number' min='0' disabled={!linked} className={fieldClass} placeholder='Days' value={linked?.lead_time_days ?? ''} onChange={(event) => updateSupplierProduct(product.id, 'lead_time_days', event.target.value)} />
                    <input aria-label={`${product.name} available`} type='checkbox' disabled={!linked} checked={linked?.available ?? false} onChange={(event) => updateSupplierProduct(product.id, 'available', event.target.checked)} />
                  </div>
                })}
                {!products.length && <p className='text-sm text-slate-500'>No active products found.</p>}
              </div>
              <p className='mt-1 text-xs text-slate-500'>Cost and optional product-specific lead time are used to compare suppliers.</p>
            </div>
            <div className='flex justify-end gap-2'><button type='button' className='rounded-xl border px-4 py-2.5 text-sm' onClick={() => setSupplierForm(null)}>Cancel</button><button className={buttonClass} disabled={busy}>{busy ? <Loader2 className='animate-spin' size={16} /> : null}Save supplier</button></div>
          </form>
        </Modal>
      )}

      {supplierDetails && (
        <Modal title={supplierDetails.name} onClose={() => setSupplierDetails(null)}>
          <div className='space-y-5'>
            <div className='grid gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-2'>
              <p><span className='font-semibold'>Contact:</span> {supplierDetails.contact_name || '—'}</p>
              <p><span className='font-semibold'>Lead time:</span> {supplierDetails.lead_time_days} days</p>
              <p><span className='font-semibold'>Email:</span> {supplierDetails.email || '—'}</p>
              <p><span className='font-semibold'>Phone:</span> {supplierDetails.phone || '—'}</p>
              <p className='sm:col-span-2'><span className='font-semibold'>Address:</span> {supplierDetails.address || '—'}</p>
            </div>
            <div>
              <h3 className='mb-2 font-semibold text-slate-900'>Supplied products</h3>
              {supplierDetails.products.length ? <div className='flex flex-wrap gap-2'>{supplierDetails.products.map((item) => <span key={item.product_id} className='rounded-full bg-indigo-50 px-3 py-1 text-xs text-indigo-800'>{item.name} · {money(item.unit_cost)}</span>)}</div> : <p className='text-sm text-slate-500'>No products linked.</p>}
            </div>
            <div>
              <h3 className='mb-2 font-semibold text-slate-900'>Purchase history</h3>
              {supplierDetails.purchase_history.length ? <div className='space-y-2'>{supplierDetails.purchase_history.map((order) => <div key={order.id} className='flex items-center justify-between rounded-xl border border-slate-100 p-3 text-sm'><span>PO-{order.id} · {new Date(order.created_at).toLocaleDateString()} · {statusLabel(order.status)}</span><span className='font-semibold'>{money(order.total)}</span></div>)}</div> : <p className='text-sm text-slate-500'>No purchase orders yet.</p>}
            </div>
            <div className='flex justify-end'><button className='rounded-xl border px-4 py-2.5 text-sm' onClick={() => setSupplierDetails(null)}>Close</button></div>
          </div>
        </Modal>
      )}

      {orderForm && (
        <Modal title={editOrderId ? `Edit draft PO-${editOrderId}` : 'Create draft purchase order'} onClose={() => { setOrderForm(null); setEditOrderId(null) }}>
          <form onSubmit={saveOrder} className='space-y-4'>
            <Field label='Supplier *'>
              <select required className={fieldClass} value={orderForm.supplier_id} onChange={(event) => updateOrderSupplier(event.target.value)}>
                <option value=''>Select supplier</option>
                {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select>
            </Field>
            {orderForm.supplier_id && (
              <div className='space-y-2'>
                <div className='flex items-center justify-between'><h3 className='text-sm font-semibold'>Order lines</h3><button type='button' className='text-sm font-semibold text-indigo-700' onClick={addOrderLine}><Plus size={15} className='mr-1 inline' />Add product</button></div>
                {orderForm.items.map((line, index) => {
                  const product = productById.get(Number(line.product_id))
                  const supplied = selectedSupplierProducts.find((item) => Number(item.product_id) === Number(line.product_id))
                  return <div key={`${line.product_id}-${index}`} className='grid grid-cols-[1fr_90px_120px_auto] items-center gap-2'>
                    <select className={fieldClass} value={line.product_id} onChange={(event) => {
                      const choice = selectedSupplierProducts.find((item) => Number(item.product_id) === Number(event.target.value))
                      setOrderForm((current) => ({ ...current, items: current.items.map((entry, itemIndex) => itemIndex === index ? { ...entry, product_id: Number(event.target.value), unit_cost: Number(choice?.unit_cost || 0) } : entry) }))
                    }}>{selectedSupplierProducts.map((item) => <option key={item.product_id} value={item.product_id}>{item.name || productById.get(Number(item.product_id))?.name}</option>)}</select>
                    <input aria-label='Quantity' required type='number' min='1' className={fieldClass} value={line.quantity} onChange={(event) => setOrderForm((current) => ({ ...current, items: current.items.map((entry, itemIndex) => itemIndex === index ? { ...entry, quantity: event.target.value } : entry) }))} />
                    <input aria-label='Unit cost' required type='number' min='0' step='0.01' className={fieldClass} value={line.unit_cost} onChange={(event) => setOrderForm((current) => ({ ...current, items: current.items.map((entry, itemIndex) => itemIndex === index ? { ...entry, unit_cost: event.target.value } : entry) }))} />
                    <button type='button' className='rounded-lg p-2 text-red-500 hover:bg-red-50' onClick={() => setOrderForm((current) => ({ ...current, items: current.items.filter((_, itemIndex) => itemIndex !== index) }))}><X size={16} /></button>
                    <span className='col-span-full -mt-2 text-xs text-slate-500'>{product?.sku ? `SKU: ${product.sku}` : ''}{supplied ? ` · Supplier cost: ${money(supplied.unit_cost)}` : ''}</span>
                  </div>
                })}
                {orderForm.items.length === 0 && <p className='rounded-xl bg-amber-50 p-3 text-sm text-amber-800'>Choose a supplier with linked products, then add order lines.</p>}
              </div>
            )}
            <div className='grid gap-3 sm:grid-cols-2'>
              <Field label='Expected delivery'><input type='date' className={fieldClass} value={orderForm.expected_delivery_date} onChange={(event) => setOrderForm((current) => ({ ...current, expected_delivery_date: event.target.value }))} /></Field>
              <Field label='Notes'><input className={fieldClass} value={orderForm.notes} onChange={(event) => setOrderForm((current) => ({ ...current, notes: event.target.value }))} /></Field>
            </div>
            <p className='rounded-xl bg-indigo-50 p-3 text-sm text-indigo-800'>This creates a draft only. Submit it for review and approval before any supplier commitment.</p>
            <div className='flex justify-end gap-2'><button type='button' className='rounded-xl border px-4 py-2.5 text-sm' onClick={() => { setOrderForm(null); setEditOrderId(null) }}>Cancel</button><button className={buttonClass} disabled={busy || !orderForm.items.length}>{busy ? <Loader2 className='animate-spin' size={16} /> : null}Save draft</button></div>
          </form>
        </Modal>
      )}

      {orderDetails && !receiptOrder && (
        <Modal title={`Purchase order PO-${orderDetails.id}`} onClose={() => setOrderDetails(null)} printTarget>
          <div className='space-y-4 print:space-y-2'>
            <div className='flex flex-wrap items-center justify-between gap-3'><div><p className='font-semibold'>{orderDetails.supplier_name}</p><p className='text-sm text-slate-500'>Created {new Date(orderDetails.created_at).toLocaleString()}</p></div><Status status={orderDetails.status} /><button className='rounded-lg border px-3 py-2 text-sm print:hidden' onClick={() => window.print()}><Printer size={15} className='mr-1 inline' />Print</button></div>
            {orderDetails.notes && <p className='text-sm text-slate-600'>{orderDetails.notes}</p>}
            <div className='overflow-x-auto'><table className='w-full text-left text-sm'><thead><tr className='border-b text-xs uppercase text-slate-500'><th className='py-2'>Product</th><th className='py-2'>Quantity</th><th className='py-2'>Received</th><th className='py-2'>Unit cost</th><th className='py-2'>Total</th></tr></thead><tbody>{orderDetails.items.map((item) => <tr key={item.id} className='border-b'><td className='py-3'>{item.product_name}</td><td className='py-3'>{item.quantity}</td><td className='py-3'>{item.received_quantity}</td><td className='py-3'>{money(item.unit_cost)}</td><td className='py-3'>{money(item.quantity * item.unit_cost)}</td></tr>)}</tbody><tfoot><tr><td colSpan='4' className='py-3 text-right font-semibold'>Order total</td><td className='py-3 font-bold'>{money(orderDetails.total)}</td></tr></tfoot></table></div>
            <h3 className='font-semibold'>Receiving history</h3>
            {orderDetails.receipts?.length ? orderDetails.receipts.map((receipt) => <div key={receipt.id} className='rounded-xl bg-slate-50 p-3 text-sm'><div>{new Date(receipt.received_at).toLocaleString()} · {receipt.received_by_name || 'Staff'}</div><div className='text-slate-500'>{receipt.items.map((item) => `${item.product_name}: ${item.quantity}`).join(', ')}</div></div>) : <p className='text-sm text-slate-500'>No goods received yet.</p>}
          </div>
        </Modal>
      )}

      {receiptOrder && (
        <Modal title={`Receive goods for PO-${receiptOrder.id}`} onClose={() => { setReceiptOrder(null); setOrderDetails(null) }}>
          {orderDetails?.id !== receiptOrder.id ? <Loading /> : (
            <form onSubmit={submitReceipt} className='space-y-4'>
              <div className='flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800'><AlertTriangle size={18} className='shrink-0' />Only quantities entered below will be added to inventory. Previously received quantities are protected from duplicate posting.</div>
              {orderDetails.items.map((item, index) => {
                const remaining = Number(item.quantity) - Number(item.received_quantity)
                return <div key={item.id} className='grid grid-cols-[1fr_auto_110px] items-center gap-3'>
                  <span className='font-medium'>{item.product_name}</span><span className='text-xs text-slate-500'>Remaining {remaining}</span>
                  <input aria-label={`Receive ${item.product_name}`} type='number' min='0' max={remaining} className={fieldClass} value={item.receiving_now || ''} onChange={(event) => setOrderDetails((current) => ({ ...current, items: current.items.map((line, lineIndex) => lineIndex === index ? { ...line, receiving_now: event.target.value } : line) }))} />
                  <label className='col-span-full grid grid-cols-[auto_1fr] items-center gap-3 text-xs text-slate-500'>
                    <span>Expiry date for this received batch</span>
                    <input aria-label={`Expiry date for ${item.product_name}`} type='date' className={fieldClass} value={item.receiving_expiry_date || ''} onChange={(event) => setOrderDetails((current) => ({ ...current, items: current.items.map((line, lineIndex) => lineIndex === index ? { ...line, receiving_expiry_date: event.target.value } : line) }))} />
                  </label>
                </div>
              })}
              <Field label='Receipt notes'><input className={fieldClass} value={orderDetails.receipt_notes || ''} onChange={(event) => setOrderDetails((current) => ({ ...current, receipt_notes: event.target.value }))} /></Field>
              <div className='flex justify-end gap-2'><button type='button' className='rounded-xl border px-4 py-2.5 text-sm' onClick={() => { setReceiptOrder(null); setOrderDetails(null) }}>Close</button><button className={buttonClass} disabled={busy}>{busy ? <Loader2 className='animate-spin' size={16} /> : null}Record receipt</button></div>
            </form>
          )}
        </Modal>
      )}
    </div>
  )
}

function Metric({ label, value, tone }) {
  const color = { amber: 'bg-amber-50 text-amber-700', red: 'bg-red-50 text-red-700', blue: 'bg-blue-50 text-blue-700', violet: 'bg-violet-50 text-violet-700' }[tone]
  return <div className='rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'><p className='text-sm text-slate-500'>{label}</p><p className={`mt-2 inline-flex rounded-xl px-3 py-1 text-2xl font-bold ${color}`}>{value}</p></div>
}

function Status({ status }) {
  const color = {
    draft: 'bg-slate-100 text-slate-700',
    pending: 'bg-amber-100 text-amber-800',
    approved: 'bg-green-100 text-green-800',
    partially_received: 'bg-blue-100 text-blue-800',
    received: 'bg-emerald-100 text-emerald-800',
    cancelled: 'bg-red-100 text-red-800'
  }[status] || 'bg-slate-100 text-slate-700'
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${color}`}>{statusLabel(status)}</span>
}

function Field({ label, children }) {
  return <label className='block space-y-1.5 text-sm font-medium text-slate-700'><span>{label}</span>{children}</label>
}

function Modal({ title, children, onClose, printTarget = false }) {
  return <div className='fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-3 sm:p-6 print:bg-white print:p-0' role='presentation' onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div role='dialog' aria-modal='true' aria-label={title} className={`max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl print:max-h-none print:max-w-none print:overflow-visible print:rounded-none print:shadow-none sm:p-6 ${printTarget ? 'purchase-order-print' : ''}`}>
      <div className='mb-5 flex items-center justify-between print:hidden'><h2 className='text-xl font-bold text-slate-900'>{title}</h2><button className='rounded-lg p-2 text-slate-500 hover:bg-slate-100' onClick={onClose}><X size={18} /></button></div>
      {children}
    </div>
  </div>
}

function Loading() {
  return <div className='px-5'><TableSkeleton rows={4} columns={4} /></div>
}

function Empty({ message }) {
  return <div className='p-10 text-center text-sm text-slate-500'>{message}</div>
}

export default Purchasing
