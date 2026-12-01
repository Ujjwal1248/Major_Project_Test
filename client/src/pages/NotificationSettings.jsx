import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { AlertTriangle, BellRing, Check, Loader2, Mail, MessageCircle, Plus, Save, Send, Trash2 } from 'lucide-react'
import {
  addNotificationRecipient,
  getNotificationSettings,
  removeNotificationRecipient,
  saveNotificationSettings,
  sendDailyReportNow,
  sendNotificationTestEmail,
  verifyNotificationRecipient
} from '../api/notificationService'
import { useToast } from '../components/Toast'

const categoryLabels = {
  critical_stock: 'Critical stock / stockout risk',
  low_stock: 'Low stock',
  expiry: 'Expiring or expired batches',
  overstock: 'Overstock and potential wastage',
  overdue_delivery: 'Supplier deliveries overdue',
  purchase_order: 'Purchase order status changes',
  reorder: 'Reorder reminders',
  demand_spike: 'Unusual sales or demand increase'
}

const sectionLabels = {
  stock: 'Critical stock, low stock and suggested reorder quantities',
  expiry: 'Expiry risks and affected batches',
  deliveries: 'Overdue supplier deliveries',
  purchase_orders: 'Pending purchase orders',
  stock_value: 'Estimated stock value (cost price × current stock)'
}

const defaultDeliveryModes = {
  critical_stock: 'instant',
  low_stock: 'daily',
  expiry: 'instant',
  overstock: 'daily',
  overdue_delivery: 'instant',
  purchase_order: 'instant',
  reorder: 'daily',
  demand_spike: 'instant'
}

const defaultThresholds = {
  critical_stock: { stock_at_or_below: 0 },
  expiry: { days: 30 },
  overstock: { min_excess_units: 1 },
  overdue_delivery: { grace_days: 0 },
  purchase_order: { notify_status_changes: true },
  demand_spike: { multiplier: 2 }
}

const defaultSettings = {
  email_enabled: false,
  whatsapp_enabled: false,
  daily_report_enabled: false,
  daily_report_time: '08:00',
  timezone: 'Asia/Kolkata',
  send_when_healthy: false,
  report_sections: Object.fromEntries(Object.keys(sectionLabels).map((key) => [key, true])),
  alert_categories: Object.fromEntries(Object.keys(categoryLabels).map((key) => [key, true])),
  delivery_modes: defaultDeliveryModes,
  category_thresholds: defaultThresholds,
  quiet_hours_start: '',
  quiet_hours_end: '',
  reminder_interval_hours: 24,
  max_notifications_per_day: 10,
  whatsapp_number: '',
  demo_mode: false
}

function NotificationSettings() {
  const toast = useToast()
  const [settings, setSettings] = useState(defaultSettings)
  const [provider, setProvider] = useState(null)
  const [recipients, setRecipients] = useState([])
  const [shopName, setShopName] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [recipientEmail, setRecipientEmail] = useState('')
  const [pendingRecipient, setPendingRecipient] = useState(null)
  const [verificationCode, setVerificationCode] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [whatsappOptIn, setWhatsappOptIn] = useState(false)

  const loadSettings = async () => {
    try {
      const { data } = await getNotificationSettings()
      const loaded = data.settings || {}
      setSettings({
        ...defaultSettings,
        ...loaded,
        daily_report_time: String(loaded.daily_report_time || '08:00').slice(0, 5),
        quiet_hours_start: loaded.quiet_hours_start ? String(loaded.quiet_hours_start).slice(0, 5) : '',
        quiet_hours_end: loaded.quiet_hours_end ? String(loaded.quiet_hours_end).slice(0, 5) : '',
        report_sections: { ...defaultSettings.report_sections, ...(loaded.report_sections || {}) },
        alert_categories: { ...defaultSettings.alert_categories, ...(loaded.alert_categories || {}) },
        delivery_modes: { ...defaultDeliveryModes, ...(loaded.delivery_modes || {}) },
        category_thresholds: Object.fromEntries(Object.entries(defaultThresholds).map(([key, value]) => [
          key,
          { ...value, ...(loaded.category_thresholds?.[key] || {}) }
        ])),
        whatsapp_number: loaded.whatsapp_number || ''
      })
      setRecipients(data.recipients || [])
      setProvider({ ...data.providers, demoModeForced: data.demoModeForced })
      setShopName(data.shop?.name || 'Your shop')
      setWhatsappOptIn(Boolean(loaded.whatsapp_opt_in_at && loaded.whatsapp_verified_at))
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not load notification settings.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadSettings() }, [])

  const setField = (field, value) => setSettings((current) => ({ ...current, [field]: value }))
  const setSection = (group, field, value) => setSettings((current) => ({
    ...current,
    [group]: { ...current[group], [field]: value }
  }))

  const save = async (extra = {}) => {
    setSaving(true)
    try {
      const payload = {
        email_enabled: settings.email_enabled,
        whatsapp_enabled: settings.whatsapp_enabled,
        daily_report_enabled: settings.daily_report_enabled,
        daily_report_time: settings.daily_report_time,
        timezone: settings.timezone,
        send_when_healthy: settings.send_when_healthy,
        report_sections: settings.report_sections,
        alert_categories: settings.alert_categories,
        delivery_modes: settings.delivery_modes,
        category_thresholds: settings.category_thresholds,
        quiet_hours_start: settings.quiet_hours_start || null,
        quiet_hours_end: settings.quiet_hours_end || null,
        reminder_interval_hours: Number(settings.reminder_interval_hours),
        max_notifications_per_day: Number(settings.max_notifications_per_day),
        whatsapp_number: settings.whatsapp_number || null,
        demo_mode: settings.demo_mode,
        ...extra
      }
      const { data } = await saveNotificationSettings(payload)
      setSettings((current) => ({ ...current, ...data.settings }))
      toast.success('Notification settings saved.')
      await loadSettings()
      return true
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not save notification settings.')
      return false
    } finally {
      setSaving(false)
    }
  }

  const addRecipient = async (event) => {
    event.preventDefault()
    setBusyAction('recipient')
    try {
      const { data } = await addNotificationRecipient(recipientEmail)
      setPendingRecipient(data)
      setRecipientEmail('')
      if (data.verification_code) {
        setVerificationCode(data.verification_code)
      }
      toast.success(data.message)
      await loadSettings()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not add recipient.')
    } finally {
      setBusyAction('')
    }
  }

  const verifyRecipient = async (event) => {
    event.preventDefault()
    if (!pendingRecipient?.recipientId) return
    setBusyAction('verify')
    try {
      const { data } = await verifyNotificationRecipient(pendingRecipient.recipientId, verificationCode)
      toast.success(data.message)
      setPendingRecipient(null)
      setVerificationCode('')
      await loadSettings()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not verify recipient.')
    } finally {
      setBusyAction('')
    }
  }

  const remove = async (recipient) => {
    setBusyAction(`remove-${recipient.id}`)
    try {
      await removeNotificationRecipient(recipient.id)
      setRecipients((current) => current.filter((entry) => entry.id !== recipient.id))
      if (pendingRecipient?.recipientId === recipient.id) setPendingRecipient(null)
      toast.success('Recipient removed.')
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not remove recipient.')
    } finally {
      setBusyAction('')
    }
  }

  const runAction = async (name, action) => {
    setBusyAction(name)
    try {
      const { data } = await action()
      toast.success(data.message)
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not queue notification.')
    } finally {
      setBusyAction('')
    }
  }

  const handleWhatsappToggle = async (enabled) => {
    if (enabled && !provider?.whatsapp?.cloudConfigured) {
      toast.warning('WhatsApp Cloud API is not configured on the server. Manual WhatsApp sharing remains free.')
      return
    }
    if (enabled && (!settings.whatsapp_number || !whatsappOptIn)) {
      toast.warning('Add your number and confirm ownership and message opt-in first.')
      return
    }
    setField('whatsapp_enabled', enabled)
    if (enabled) await save({ whatsapp_enabled: true, whatsapp_opt_in: true })
    else await save({ whatsapp_enabled: false })
  }

  const labelClass = 'block text-sm font-medium text-slate-700 dark:text-slate-200'
  const inputClass = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500/20 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
  const cardClass = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 md:p-6'

  if (loading) {
    return <div className="flex min-h-64 items-center justify-center text-slate-500"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading notification settings…</div>
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <motion.header initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-primary-50 p-3 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300"><BellRing size={22} /></div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Notification settings</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{shopName} · owner-controlled recipients and delivery schedule</p>
          </div>
        </div>
      </motion.header>

      <section className={cardClass}>
        <div className="mb-5 flex items-center gap-3">
          <Mail className="text-primary-600" size={20} />
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">Verified email recipients</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">Email alerts are only sent to addresses you explicitly add and verify.</p>
          </div>
        </div>
        <label className="mb-4 flex items-start gap-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">
          <input type="checkbox" checked={settings.email_enabled} onChange={(event) => setField('email_enabled', event.target.checked)} className="mt-1 accent-primary-600" />
          Enable email delivery for instant alerts and scheduled reports
        </label>
        <div className="mb-4 space-y-2">
          {recipients.length ? recipients.map((recipient) => (
            <div key={recipient.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{recipient.email}</p>
                <p className={`mt-0.5 text-xs ${recipient.is_verified ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                  {recipient.is_verified ? 'Verified' : 'Verification pending'}
                </p>
              </div>
              <button onClick={() => remove(recipient)} disabled={busyAction === `remove-${recipient.id}`} className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:hover:bg-rose-900/20">
                <Trash2 size={14} />Remove
              </button>
            </div>
          )) : <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500 dark:bg-slate-800">No recipient addresses have been added.</p>}
        </div>
        <form onSubmit={addRecipient} className="flex flex-col gap-2 sm:flex-row">
          <input type="email" required maxLength={254} value={recipientEmail} onChange={(event) => setRecipientEmail(event.target.value)} placeholder="owner@example.com" className={inputClass} aria-label="New notification recipient email" />
          <button type="submit" disabled={busyAction === 'recipient'} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-primary-600 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-700 disabled:opacity-60">
            {busyAction === 'recipient' ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}Add and verify
          </button>
        </form>
        {pendingRecipient && (
          <form onSubmit={verifyRecipient} className="mt-4 rounded-xl border border-primary-200 bg-primary-50 p-4 dark:border-primary-900 dark:bg-primary-950/30">
            <label className={labelClass} htmlFor="verification-code">Enter the 8-digit code sent to the recipient</label>
            <div className="mt-2 flex gap-2">
              <input id="verification-code" required inputMode="numeric" pattern="[0-9]{8}" maxLength={8} value={verificationCode} onChange={(event) => setVerificationCode(event.target.value)} className={inputClass} />
              <button className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-60 dark:bg-white dark:text-slate-900" disabled={busyAction === 'verify'}><Check size={16} />Verify</button>
            </div>
          </form>
        )}
        {provider?.email && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span className={`rounded-full px-2.5 py-1 font-semibold ${provider.email.configured ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>
              {provider.email.configured ? `${provider.email.provider} configured` : 'Email provider not configured'}
            </span>
            {provider.email.from && <span>Sender: {provider.email.from}</span>}
            <span>{provider.email.limits}</span>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" disabled={busyAction === 'test' || (!provider?.email?.configured && !settings.demo_mode && !provider?.demoModeForced)} onClick={() => runAction('test', sendNotificationTestEmail)} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"><Send size={15} />Send test email</button>
          <button type="button" disabled={busyAction === 'report' || !recipients.some((recipient) => recipient.is_verified)} onClick={() => runAction('report', sendDailyReportNow)} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"><BellRing size={15} />Send daily report now</button>
        </div>
      </section>

      <section className={cardClass}>
        <div className="mb-5 flex items-center gap-3">
          <BellRing className="text-primary-600" size={20} />
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">Daily stock digest</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">One consolidated email at the configured local time.</p>
          </div>
        </div>
        <label className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={settings.daily_report_enabled} onChange={(event) => setField('daily_report_enabled', event.target.checked)} className="mt-1 accent-primary-600" />
          Enable scheduled daily report (requires email enabled and a verified recipient)
        </label>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className={labelClass}>Delivery time
            <input type="time" value={settings.daily_report_time} onChange={(event) => setField('daily_report_time', event.target.value)} className={inputClass} />
          </label>
          <label className={labelClass}>Timezone (IANA)
            <input value={settings.timezone} onChange={(event) => setField('timezone', event.target.value)} placeholder="Asia/Kolkata" className={inputClass} />
          </label>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {Object.entries(sectionLabels).map(([key, label]) => (
            <label key={key} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input type="checkbox" checked={Boolean(settings.report_sections[key])} onChange={(event) => setSection('report_sections', key, event.target.checked)} className="mt-1 accent-primary-600" />{label}
            </label>
          ))}
        </div>
        <label className="mt-4 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input type="checkbox" checked={settings.send_when_healthy} onChange={(event) => setField('send_when_healthy', event.target.checked)} className="mt-1 accent-primary-600" />
          Send the report even when no sections need action
        </label>
      </section>

      <section className={cardClass}>
        <div className="mb-5 flex items-center gap-3">
          <AlertTriangle className="text-amber-600" size={20} />
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">Instant alert categories</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">Alerts are deduplicated until the condition changes or is resolved.</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {Object.entries(categoryLabels).map(([key, label]) => (
            <div key={key} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
                <input type="checkbox" checked={Boolean(settings.alert_categories[key])} onChange={(event) => setSection('alert_categories', key, event.target.checked)} className="mt-1 accent-primary-600" />{label}
              </label>
              <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Delivery
                <select value={settings.delivery_modes[key] || 'instant'} onChange={(event) => setSection('delivery_modes', key, event.target.value)} className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
                  <option value="instant">Instant</option>
                  <option value="daily">Daily digest</option>
                </select>
              </label>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Low-stock and overstock categories default to the daily digest to avoid one email per product. Critical stock and delivery exceptions default to instant. Low-stock thresholds reuse each product’s reorder level and Orvix’s existing replenishment calculation.</p>
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className={labelClass}>Critical when stock is at or below
            <input type="number" min="0" max="1000000" value={settings.category_thresholds.critical_stock?.stock_at_or_below ?? 0} onChange={(event) => setSection('category_thresholds', 'critical_stock', { stock_at_or_below: Number(event.target.value) })} className={inputClass} />
          </label>
          <label className={labelClass}>Expiry window (days)
            <input type="number" min="1" max="365" value={settings.category_thresholds.expiry?.days ?? 30} onChange={(event) => setSection('category_thresholds', 'expiry', { days: Number(event.target.value) })} className={inputClass} />
          </label>
          <label className={labelClass}>Overstock minimum units
            <input type="number" min="1" max="1000000" value={settings.category_thresholds.overstock?.min_excess_units ?? 1} onChange={(event) => setSection('category_thresholds', 'overstock', { min_excess_units: Number(event.target.value) })} className={inputClass} />
          </label>
          <label className={labelClass}>Delivery overdue grace (days)
            <input type="number" min="0" max="365" value={settings.category_thresholds.overdue_delivery?.grace_days ?? 0} onChange={(event) => setSection('category_thresholds', 'overdue_delivery', { grace_days: Number(event.target.value) })} className={inputClass} />
          </label>
          <label className={labelClass}>Demand increase multiplier
            <input type="number" min="1.1" max="100" step="0.1" value={settings.category_thresholds.demand_spike?.multiplier ?? 2} onChange={(event) => setSection('category_thresholds', 'demand_spike', { multiplier: Number(event.target.value) })} className={inputClass} />
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input type="checkbox" checked={settings.category_thresholds.purchase_order?.notify_status_changes ?? true} onChange={(event) => setSection('category_thresholds', 'purchase_order', { notify_status_changes: event.target.checked })} className="accent-primary-600" />
            Alert on purchase-order status changes
          </label>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          <label className={labelClass}>Reminder interval (hours)
            <input type="number" min="1" max="720" value={settings.reminder_interval_hours} onChange={(event) => setField('reminder_interval_hours', event.target.value)} className={inputClass} />
          </label>
          <label className={labelClass}>Max automated messages/day
            <input type="number" min="1" max="500" value={settings.max_notifications_per_day} onChange={(event) => setField('max_notifications_per_day', event.target.value)} className={inputClass} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className={labelClass}>Quiet from<input type="time" value={settings.quiet_hours_start} onChange={(event) => setField('quiet_hours_start', event.target.value)} className={inputClass} /></label>
            <label className={labelClass}>Quiet until<input type="time" value={settings.quiet_hours_end} onChange={(event) => setField('quiet_hours_end', event.target.value)} className={inputClass} /></label>
          </div>
        </div>
      </section>

      <section className={cardClass}>
        <div className="mb-4 flex items-center gap-3">
          <MessageCircle className="text-emerald-600" size={20} />
          <div>
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">WhatsApp (optional)</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">Cloud API is off by default. Manual WhatsApp sharing is free and does not send automatically.</p>
          </div>
        </div>
        <label className={labelClass}>Shop owner WhatsApp number (E.164)
          <input type="tel" value={settings.whatsapp_number} onChange={(event) => { setField('whatsapp_number', event.target.value); setWhatsappOptIn(false) }} placeholder="+919876543210" className={inputClass} />
        </label>
        <label className="mt-3 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input type="checkbox" checked={whatsappOptIn} onChange={(event) => setWhatsappOptIn(event.target.checked)} className="mt-1 accent-primary-600" />
          I confirm this is my business number, that I control it, and that I opt in to approved WhatsApp notification templates.
        </label>
        <label className="mt-3 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input type="checkbox" checked={settings.whatsapp_enabled} onChange={(event) => handleWhatsappToggle(event.target.checked)} className="mt-1 accent-primary-600" />
          Enable WhatsApp Cloud API alerts (may incur charges)
        </label>
        <div className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          {provider?.whatsapp?.possibleCharges || 'WhatsApp Cloud API may incur charges under Meta pricing. It will remain disabled unless server credentials, an approved template, and your explicit opt-in are present.'}
        </div>
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
          Cloud API status: {provider?.whatsapp?.cloudConfigured ? 'configured on server' : 'not configured'}.
        </p>
        <label className="mt-4 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
          <input type="checkbox" checked={settings.demo_mode} disabled={provider?.demoModeForced} onChange={(event) => setField('demo_mode', event.target.checked)} className="mt-1 accent-primary-600" />
          Demo mode: simulate notification delivery without sending any real message
        </label>
      </section>

      <section className={cardClass}>
        <h2 className="font-semibold text-slate-900 dark:text-slate-100">Provider setup and troubleshooting</h2>
        <div className="mt-3 space-y-3 text-sm leading-6 text-slate-600 dark:text-slate-400">
          <p><strong className="text-slate-800 dark:text-slate-200">Gmail (free-first):</strong> enable 2-Step Verification on the mailbox, create a Google App Password, then set server-only SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, SMTP_SECURE=true, SMTP_USER, SMTP_PASS, and SMTP_FROM. Never use your normal Gmail password or expose these values to the browser.</p>
          <p><strong className="text-slate-800 dark:text-slate-200">Resend (optional):</strong> set EMAIL_PROVIDER=resend, RESEND_API_KEY and RESEND_FROM_EMAIL on the API. Verify the sender domain/address in Resend and confirm the account's current free-tier limits.</p>
          <p><strong className="text-slate-800 dark:text-slate-200">WhatsApp Cloud API (optional):</strong> configure WHATSAPP_ENABLED=true, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_TEMPLATE_NAME, and optionally WHATSAPP_TEMPLATE_LANGUAGE / WHATSAPP_GRAPH_API_VERSION. Submit and obtain Meta approval for the template before sending. Meta pricing may apply; configuration alone does not enable sending in Orvix.</p>
          <p><strong className="text-slate-800 dark:text-slate-200">Troubleshooting:</strong> confirm server env values, provider sender verification, Gmail App Password status, verified recipient state, and worker health at /health/notifications. Delivery status “sent” means provider accepted the request, not that the inbox/WhatsApp recipient received it.</p>
        </div>
      </section>

      <div className="sticky bottom-4 flex justify-end">
        <button type="button" onClick={() => save({ whatsapp_opt_in: whatsappOptIn })} disabled={saving} className="inline-flex items-center gap-2 rounded-xl bg-primary-600 px-5 py-3 text-sm font-semibold text-white shadow-lg hover:bg-primary-700 disabled:opacity-60">
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}Save notification settings
        </button>
      </div>
    </div>
  )
}

export default NotificationSettings
