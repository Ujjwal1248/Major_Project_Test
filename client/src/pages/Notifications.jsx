import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertTriangle, Bell, Check, CheckCheck, Clock3, Download, ExternalLink,
  Loader2, MessageCircle, PackageCheck, RefreshCw, Search, ShieldCheck
} from 'lucide-react'
import api from '../api/axios'
import {
  getNotifications,
  retryNotificationDelivery,
  updateNotification
} from '../api/notificationService'
import { useToast } from '../components/Toast'

const filters = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'critical', label: 'Critical' },
  { id: 'resolved', label: 'Resolved' }
]

const categoryLabels = {
  critical_stock: 'Critical stock',
  low_stock: 'Low stock',
  expiry: 'Expiry',
  overstock: 'Overstock',
  overdue_delivery: 'Overdue delivery',
  purchase_order: 'Purchase order',
  reorder: 'Reorder',
  demand_spike: 'Demand increase'
}

const priorityClasses = {
  critical: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300',
  warning: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300',
  info: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-300'
}

function Notifications() {
  const toast = useToast()
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [priority, setPriority] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [notifications, setNotifications] = useState([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [analytics, setAnalytics] = useState({ active: 0, acknowledged: 0, resolved: 0 })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')

  const loadNotifications = async () => {
    setLoading(true)
    setMessage('')
    try {
      const { data } = await getNotifications({
        filter,
        search: search.trim() || undefined,
        category: category || undefined,
        priority: priority || undefined,
        from: from || undefined,
        to: to || undefined
      })
      setNotifications(data.notifications || [])
      setUnreadCount(Number(data.unread_count || 0))
      setAnalytics(data.analytics || { active: 0, acknowledged: 0, resolved: 0 })
    } catch (error) {
      setMessage(error.response?.data?.message || 'Notifications could not be loaded.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadNotifications() }, [filter, category, priority, from, to])

  const applyAction = async (notification, action, payload = {}) => {
    const key = `${notification.id}-${action}`
    setBusy(key)
    try {
      const { data } = await updateNotification(notification.id, action, payload)
      const updatedNotification = data.notification
      if (!updatedNotification) throw new Error('Notification update response was incomplete.')
      setNotifications((current) => current.flatMap((item) => {
        if (item.id !== notification.id) return [item]
        const updated = { ...item, ...updatedNotification }
        if (filter === 'unread' && updated.is_read) return []
        if (filter === 'critical' && (updated.priority !== 'critical' || updated.status === 'resolved')) return []
        if (filter === 'resolved' && updated.status !== 'resolved') return []
        return [updated]
      }))
      if (!notification.is_read && updatedNotification.is_read) {
        setUnreadCount((current) => Math.max(0, current - 1))
      }
      setAnalytics((current) => {
        const wasResolved = notification.status === 'resolved'
        const isResolved = updatedNotification.status === 'resolved'
        const wasAcknowledged = Boolean(notification.acknowledged_at)
        const isAcknowledged = Boolean(updatedNotification.acknowledged_at)
        return {
          ...current,
          active: Math.max(0, Number(current.active || 0) + (wasResolved === isResolved ? 0 : isResolved ? -1 : 1)),
          resolved: Math.max(0, Number(current.resolved || 0) + (isResolved && !wasResolved ? 1 : !isResolved && wasResolved ? -1 : 0)),
          acknowledged: Math.max(0, Number(current.acknowledged || 0) + (isAcknowledged && !wasAcknowledged ? 1 : !isAcknowledged && wasAcknowledged ? -1 : 0))
        }
      })
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not update notification.')
    } finally {
      setBusy('')
    }
  }

  const retry = async (delivery) => {
    setBusy(`retry-${delivery.id}`)
    try {
      const { data } = await retryNotificationDelivery(delivery.id)
      toast.success(data.message)
      await loadNotifications()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not retry delivery.')
    } finally {
      setBusy('')
    }
  }

  const downloadCsv = async () => {
    setBusy('export')
    try {
      const response = await api.get('/notifications/export.csv', { responseType: 'blob' })
      const url = URL.createObjectURL(response.data)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'orvix-notification-history.csv'
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not export notification history.')
    } finally {
      setBusy('')
    }
  }

  const activeCount = Number(analytics.active || 0)
  const snoozeOptions = [
    { minutes: 60, label: '1 hour' },
    { minutes: 240, label: '4 hours' },
    { minutes: 720, label: '12 hours' },
    { minutes: 1440, label: '24 hours' }
  ]
  const cardClass = 'rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900'

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-primary-50 p-3 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300"><Bell size={22} /></div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Notification Center</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">What needs attention today? Review, snooze, acknowledge, or resolve shop alerts.</p>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={loadNotifications} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"><RefreshCw size={15} />Refresh</button>
          <button onClick={downloadCsv} disabled={busy === 'export'} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-white dark:text-slate-900"><Download size={15} />Export CSV</button>
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        {[
          { label: 'Unread', value: unreadCount, icon: Bell, tone: 'text-primary-600' },
          { label: 'Active alerts', value: activeCount, icon: AlertTriangle, tone: 'text-amber-600' },
          { label: 'Acknowledged / resolved', value: `${analytics.acknowledged || 0} / ${analytics.resolved || 0}`, icon: ShieldCheck, tone: 'text-emerald-600' }
        ].map((item) => (
          <div key={item.label} className={`${cardClass} flex items-center gap-3 p-4`}>
            <item.icon size={19} className={item.tone} />
            <div><p className="text-xs font-medium text-slate-500 dark:text-slate-400">{item.label}</p><p className="text-xl font-bold text-slate-900 dark:text-slate-100">{item.value}</p></div>
          </div>
        ))}
      </section>

      <section className={`${cardClass} p-4 md:p-5`}>
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Notification status">
          {filters.map((item) => (
            <button key={item.id} role="tab" aria-selected={filter === item.id} onClick={() => setFilter(item.id)} className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${filter === item.id ? 'bg-primary-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'}`}>{item.label}</button>
          ))}
        </div>
        <form className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6" onSubmit={(event) => { event.preventDefault(); loadNotifications() }}>
          <label className="relative sm:col-span-2">
            <span className="sr-only">Search notification, product or SKU</span>
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product, SKU or alert…" className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-primary-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          </label>
          <label><span className="sr-only">Alert type</span><select value={category} onChange={(event) => setCategory(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"><option value="">All types</option>{Object.entries(categoryLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label><span className="sr-only">Priority</span><select value={priority} onChange={(event) => setPriority(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"><option value="">All priorities</option><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select></label>
          <label><span className="sr-only">From date</span><input aria-label="From date" type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200" /></label>
          <label><span className="sr-only">To date</span><input aria-label="To date" type="date" value={to} onChange={(event) => setTo(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200" /></label>
          <button type="submit" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800 lg:col-start-6">Search</button>
        </form>
      </section>

      {message && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">{message}</div>}
      {loading ? (
        <div className="flex min-h-48 items-center justify-center text-slate-500"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading notifications…</div>
      ) : notifications.length === 0 ? (
        <div className={`${cardClass} px-6 py-12 text-center`}>
          <CheckCheck size={30} className="mx-auto text-emerald-500" />
          <h2 className="mt-3 font-semibold text-slate-900 dark:text-slate-100">Nothing needs attention</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">No notifications match these filters.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {notifications.map((notification) => {
            const resolved = notification.status === 'resolved'
            const telegramDeliveries = (notification.deliveries || [])
              .filter((delivery) => delivery.channel === 'telegram')
            const isBusy = (action) => busy === `${notification.id}-${action}`
            const messageText = [
              notification.message,
              notification.stock_quantity != null && `Stock: ${notification.stock_quantity} · minimum: ${notification.reorder_level ?? '—'}`,
              notification.metadata?.reorder_quantity != null && `Suggested reorder: ${notification.metadata.reorder_quantity}`,
              notification.metadata?.excess_quantity != null && `Potential excess: ${notification.metadata.excess_quantity} units`,
              notification.expiry_date && `Batch ${notification.batch_id} expires ${String(notification.expiry_date).slice(0, 10)}`,
              notification.expected_delivery_date && `Expected delivery: ${String(notification.expected_delivery_date).slice(0, 10)}`
            ].filter(Boolean)
            const link = notification.purchase_order_id
              ? `/purchasing?order=${encodeURIComponent(notification.purchase_order_id)}`
              : notification.product_id
                ? `/products?search=${encodeURIComponent(notification.product_name || notification.sku || '')}`
                : null
            return (
              <article key={notification.id} className={`${cardClass} overflow-hidden ${!notification.is_read ? 'ring-1 ring-primary-200 dark:ring-primary-900' : ''}`}>
                <div className="p-4 md:p-5">
                  <div className="flex flex-col gap-4 md:flex-row md:items-start">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div className={`mt-0.5 rounded-xl border p-2 ${priorityClasses[notification.priority] || priorityClasses.info}`}><AlertTriangle size={17} /></div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-semibold text-slate-900 dark:text-slate-100">{notification.title}</h2>
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${priorityClasses[notification.priority] || priorityClasses.info}`}>{notification.priority}</span>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{categoryLabels[notification.category] || notification.category}</span>
                          {resolved && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">Resolved</span>}
                          {notification.status === 'restock_ordered' && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-900/40 dark:text-violet-300">Restock ordered</span>}
                          {!notification.is_read && <span className="h-2 w-2 rounded-full bg-primary-600" aria-label="Unread" />}
                        </div>
                        <p className="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">{messageText[0]}</p>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                          {notification.product_name && <span>Product: {notification.product_name}{notification.sku ? ` · ${notification.sku}` : ''}</span>}
                          {notification.stock_quantity != null && <span>Stock {notification.stock_quantity} / minimum {notification.reorder_level ?? '—'}</span>}
                          {notification.metadata?.reorder_quantity != null && <span>Suggested reorder {notification.metadata.reorder_quantity}</span>}
                          {notification.expiry_date && <span>Batch {notification.batch_id} · expires {String(notification.expiry_date).slice(0, 10)}</span>}
                          {notification.expected_delivery_date && <span>Expected {String(notification.expected_delivery_date).slice(0, 10)}</span>}
                          {notification.snoozed_until && new Date(notification.snoozed_until) > new Date() && <span className="inline-flex items-center gap-1"><Clock3 size={12} />Snoozed until {new Date(notification.snoozed_until).toLocaleString()}</span>}
                          <span>{new Date(notification.created_at).toLocaleString()}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 md:w-[400px] md:shrink-0 md:justify-end">
                      {!notification.is_read && <button onClick={() => applyAction(notification, 'read')} disabled={isBusy('read')} title="Mark as read" className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><Check size={14} />Read</button>}
                      {!notification.acknowledged_at && !resolved && <button onClick={() => applyAction(notification, 'acknowledge')} disabled={isBusy('acknowledge')} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><ShieldCheck size={14} />Acknowledge</button>}
                      {!resolved && <button onClick={() => applyAction(notification, 'restock-ordered')} disabled={isBusy('restock-ordered')} className="inline-flex items-center gap-1 rounded-lg border border-violet-200 px-2.5 py-2 text-xs font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50 dark:border-violet-900 dark:text-violet-300 dark:hover:bg-violet-950/40"><PackageCheck size={14} />Restock ordered</button>}
                      {!resolved && <button onClick={() => applyAction(notification, 'resolve')} disabled={isBusy('resolve')} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 dark:border-emerald-900 dark:text-emerald-300 dark:hover:bg-emerald-950/40"><CheckCheck size={14} />Resolve</button>}
                      {!resolved && (
                        <select aria-label={`Snooze ${notification.title}`} defaultValue="" onChange={(event) => { if (event.target.value) applyAction(notification, 'snooze', { minutes: Number(event.target.value) }); event.target.value = '' }} className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          <option value="">Snooze…</option>{snoozeOptions.map((option) => <option key={option.minutes} value={option.minutes}>{option.label}</option>)}
                        </select>
                      )}
                      {link && <Link to={link} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-primary-700 hover:bg-primary-50 dark:border-slate-700 dark:text-primary-300 dark:hover:bg-primary-950/30"><ExternalLink size={14} />Open {notification.product_id ? 'product' : 'order'}</Link>}
                    </div>
                  </div>
                </div>
                {telegramDeliveries.length > 0 && (
                  <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/30">
                    <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300"><MessageCircle size={13} />Telegram delivery history · “sent” means accepted, not confirmed read</p>
                    <div className="space-y-1.5">
                      {telegramDeliveries.map((delivery) => (
                        <div key={delivery.id} className="grid gap-2 text-xs text-slate-600 dark:text-slate-400 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-semibold text-slate-700 dark:text-slate-200">Telegram</span>
                            <span className="rounded-full bg-slate-200/70 px-2 py-0.5 font-medium capitalize dark:bg-slate-700">{delivery.status}</span>
                            <time dateTime={delivery.created_at}>{new Date(delivery.created_at).toLocaleString()}</time>
                            {delivery.safe_error && <span className="basis-full break-words text-rose-600 dark:text-rose-400">{delivery.safe_error}</span>}
                          </div>
                          {delivery.status === 'failed' && <button onClick={() => retry(delivery)} disabled={busy === `retry-${delivery.id}`} className="inline-flex items-center gap-1 justify-self-start rounded-md border border-rose-200 px-2 py-1 font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/30"><RefreshCw size={12} />Retry</button>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default Notifications
