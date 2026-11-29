import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import {
  BarChart3, Package, IndianRupee, Download, Brain,
  TrendingUp, AlertTriangle, ShoppingBag, RefreshCw, X
} from 'lucide-react'
import api from '../api/axios'
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, PieChart, Pie, Cell, LabelList, AreaChart, Area
} from 'recharts'

const fadeUp = { hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0, transition: { duration: 0.35 } } }
const stagger = { hidden: { opacity: 0 }, show: { opacity: 1, transition: { staggerChildren: 0.07 } } }

// Chart colors aligned with mandatory palette
const CHART_COLORS   = ['#176b58', '#22c55e', '#d97745', '#2f8f83', '#ef4444', '#8b9b91']
const PAYMENT_COLORS = { CARD: '#176b58', CASH: '#22c55e', UPI: '#d97745', WALLET: '#eab308' }

const tooltipStyle = {
  backgroundColor: '#17201c',
  border: '1px solid #29352f',
  borderRadius: 10,
  boxShadow: '0 8px 24px rgba(0,0,0,0.30)',
  padding: '10px 14px',
  fontSize: 12,
  color: '#f1f5f9',
}

const isDark = () => document.documentElement.classList.contains('dark')
const getStyle = () => isDark() ? tooltipStyle : {
  ...tooltipStyle,
  backgroundColor: '#ffffff',
  border: '1px solid #e4e8e3',
  color: '#111827',
  boxShadow: '0 8px 24px rgba(0,0,0,0.08)',
}

const getForecastUncertaintyRange = uncertainty => {
  if (!Array.isArray(uncertainty?.lower) || !Array.isArray(uncertainty?.upper)) return null
  return {
    lower: uncertainty.lower.reduce((total, value) => total + Number(value || 0), 0),
    upper: uncertainty.upper.reduce((total, value) => total + Number(value || 0), 0),
    sampleSize: uncertainty.sample_size
  }
}

const withCurrentStock = (forecast, stockQuantity) => ({
  ...forecast,
  stock_quantity: stockQuantity,
  recommended_reorder_quantity: Math.max(
    0,
    Math.ceil(Number(forecast.forecast_total) - stockQuantity),
    Number(forecast.reorder_level) - stockQuantity
  ),
  stockout_in_days: stockQuantity <= 0 ? 0 : forecast.stockout_in_days
})

function Analytics() {
  const [loading, setLoading] = useState(true)
  const [timeRange, setTimeRange] = useState('30d')
  const [trendGranularity, setTrendGranularity] = useState('day')
  const [forecastHorizon, setForecastHorizon] = useState(30)
  const [fullRetrain, setFullRetrain] = useState(false)
  const [productSearch, setProductSearch] = useState('')
  const [forecastProducts, setForecastProducts] = useState([])
  const [selectedForecastProduct, setSelectedForecastProduct] = useState('')
  const [forecastLoading, setForecastLoading] = useState(false)
  const [forecastMessage, setForecastMessage] = useState('')
  const [stockProcessing, setStockProcessing] = useState(false)
  const [stockTargets, setStockTargets] = useState({})
  const [stockSaving, setStockSaving] = useState({})
  const [stockMessages, setStockMessages] = useState({})
  const [analyticsError, setAnalyticsError] = useState('')
  const [occasionMessage, setOccasionMessage] = useState('')
  const [occasionSaving, setOccasionSaving] = useState(false)
  const [occasionForm, setOccasionForm] = useState({
    name: '', occasionDate: '', category: '', region: '', occasionType: 'festival',
    preEventDays: 7, postEventDays: 7
  })
  const [forecastState, setForecastState] = useState({
    current_job: null, latest_job: null, latest_completed: null, is_up_to_date: false,
    reason_outdated: null, forecasts: []
  })
  const [analyticsData, setAnalyticsData] = useState({
    generatedAt: null,
    summary: { revenue: 0, orders: 0, units: 0, average_order_value: 0, previous_revenue: 0, revenue_change_percent: null },
    inventory: { active_products: 0, low_stock: 0, out_of_stock: 0 },
    insights: [],
    dailyTrend: [], productDemandForecast: [], categoryDemand: [], paymentMethodMix: [], upcomingOccasions: []
  })

  useEffect(() => { fetchAnalyticsData() }, [timeRange])

  const fetchAnalyticsData = async () => {
    setLoading(true)
    setAnalyticsError('')
    try {
      const results = await Promise.allSettled([
        api.get('/analytics/overview', { params: { range: timeRange } }),
        api.get('/ml/forecast-jobs/latest'),
        api.get('/occasions')
      ])
      if (results[0].status !== 'fulfilled') throw results[0].reason
      const overview = results[0].value.data
      const latestForecast = results[1].status === 'fulfilled' ? results[1].value.data : null
      const eventStart = new Date()
      eventStart.setHours(0, 0, 0, 0)
      const eventEnd = new Date(eventStart)
      eventEnd.setDate(eventEnd.getDate() + 30)
      const upcomingOccasions = results[2].status === 'fulfilled'
        ? (results[2].value.data?.occasions || []).filter(occasion => {
          if (!occasion.active) return false
          const date = new Date(`${occasion.occasion_date}T00:00:00`)
          return date >= eventStart && date <= eventEnd
        })
        : []
      const inventory = overview.inventory || {}
      const summary = overview.summary || {}
      const lowStock = Number(inventory.low_stock || 0)
      const activeProducts = Number(inventory.active_products || 0)
      const revenueChange = summary.revenue_change_percent
      const productDemandForecast = (overview.top_products || []).map(product => ({
        id: product.id,
        product: product.name,
        recentDemand: Number(product.units_sold || 0),
        revenue: Number(product.revenue || 0)
      }))
      const categoryDemand = (overview.category_demand || []).map(category => ({
        category: category.category,
        demandUnits: Number(category.units_sold || 0),
        revenue: Number(category.revenue || 0)
      }))
      const paymentMethodMix = (overview.payment_methods || []).map((item, index) => {
        const method = String(item.method || 'UNKNOWN')
        return {
          method,
          amount: Number(item.amount || 0),
          txCount: Number(item.orders || 0),
          color: PAYMENT_COLORS[method] || CHART_COLORS[index % CHART_COLORS.length]
        }
      })
      setAnalyticsData({
        generatedAt: overview.generated_at,
        summary,
        inventory,
        insights: [
          {
            icon: AlertTriangle, color: 'warning', title: 'Inventory Risk',
            text: `${lowStock} of ${activeProducts} active products are at or below their reorder level.`
          },
          {
            icon: TrendingUp, color: 'success', title: 'Revenue Comparison',
            text: revenueChange === null
              ? 'There is not enough previous-period revenue to calculate a comparison.'
              : `Revenue is ${Math.abs(revenueChange)}% ${revenueChange >= 0 ? 'higher' : 'lower'} than the previous period.`
          },
          {
            icon: Package, color: 'primary', title: 'Forecast Status',
            text: latestForecast?.is_up_to_date
              ? 'Forecasts match the current sales dataset.'
              : latestForecast?.reason_outdated || 'Generate a forecast to see evidence-based demand and reorder recommendations.'
          }
        ],
        dailyTrend: overview.daily_trend || [],
        productDemandForecast,
        categoryDemand,
        paymentMethodMix,
        upcomingOccasions,
      })
      if (latestForecast) setForecastState(latestForecast)
    } catch (err) {
      console.error('Analytics fetch error:', err)
      setAnalyticsError(err.response?.data?.message || 'Could not load analytics data. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const response = await api.get('/ml/forecast-products', {
          params: { search: productSearch, limit: 50 }
        })
        setForecastProducts(response.data?.products || [])
      } catch (err) {
        console.error('Forecast product search error:', err)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [productSearch])

  useEffect(() => {
    if (!['queued', 'running'].includes(forecastState.current_job?.status)) return undefined
    const timer = setInterval(async () => {
      try {
        const jobResponse = await api.get(`/ml/forecast-jobs/${forecastState.current_job.id}`)
        const job = jobResponse.data.job
        if (['completed', 'failed', 'cancelled'].includes(job.status)) {
          const latestResponse = await api.get('/ml/forecast-jobs/latest')
          setForecastState(latestResponse.data)
          return
        }
        setForecastState(current => ({
          ...current,
          current_job: job,
          latest_job: job
        }))
      } catch (err) {
        console.error('Forecast job status error:', err)
      }
    }, 2500)
    return () => clearInterval(timer)
  }, [forecastState.current_job?.id, forecastState.current_job?.status])

  const regenerateForecast = async () => {
    if (fullRetrain && !window.confirm('Full retraining may take longer. Continue?')) return
    setForecastLoading(true)
    setForecastMessage('')
    try {
      const response = await api.post('/ml/forecast-jobs', {
        horizon_days: Number(forecastHorizon),
        product_id: selectedForecastProduct || null,
        full_retrain: fullRetrain,
        confirmed: fullRetrain
      })
      setForecastState(current => ({
        ...current,
        current_job: response.data.job,
        latest_job: response.data.job
      }))
      setForecastMessage(response.data.duplicate ? 'An equivalent forecast job is already running.' : 'Forecast generation queued.')
    } catch (err) {
      setForecastMessage(err.response?.data?.message || 'Could not start forecast generation.')
    } finally {
      setForecastLoading(false)
    }
  }

  const cancelQueuedForecast = async () => {
    const jobId = forecastState.current_job?.id
    if (!jobId) return
    try {
      await api.post(`/ml/forecast-jobs/${jobId}/cancel`)
      const response = await api.get('/ml/forecast-jobs/latest')
      setForecastState(response.data)
      setForecastMessage('Queued forecast cancelled.')
    } catch (err) {
      setForecastMessage(err.response?.data?.message || 'Could not cancel this forecast job.')
    }
  }

  const startStockProcessing = () => {
    setStockTargets(current => {
      const targets = { ...current }
      forecastState.forecasts
        .filter(item => Number(item.recommended_reorder_quantity) > 0)
        .forEach(item => {
          if (targets[item.product_id] === undefined) {
            targets[item.product_id] = Number(item.stock_quantity) + Number(item.recommended_reorder_quantity)
          }
        })
      return targets
    })
    setStockProcessing(true)
    setStockMessages({})
  }

  const saveStockTarget = async product => {
    const productId = Number(product.product_id)
    const newStock = Number(stockTargets[productId])
    if (!Number.isSafeInteger(newStock) || newStock < 0) {
      setStockMessages(current => ({ ...current, [productId]: 'Enter a whole stock quantity of zero or more.' }))
      return
    }
    if (newStock === Number(product.stock_quantity)) {
      setStockMessages(current => ({ ...current, [productId]: 'Stock is already at that quantity.' }))
      return
    }

    setStockSaving(current => ({ ...current, [productId]: true }))
    setStockMessages(current => ({ ...current, [productId]: '' }))
    try {
      const response = await api.patch(`/products/${productId}/stock`, {
        stock_quantity: newStock,
        expected_stock: Number(product.stock_quantity)
      })
      const savedStock = Number(response.data.product.stock_quantity)
      setForecastState(current => ({
        ...current,
        forecasts: current.forecasts.map(item => Number(item.product_id) === productId
          ? withCurrentStock(item, savedStock)
          : item)
      }))
      setStockMessages(current => ({ ...current, [productId]: 'Stock updated.' }))
      try {
        const [latestResponse, overviewResponse] = await Promise.all([
          api.get('/ml/forecast-jobs/latest'),
          api.get('/analytics/overview', { params: { range: timeRange } })
        ])
        setForecastState(latestResponse.data)
        setAnalyticsData(current => ({ ...current, inventory: overviewResponse.data.inventory }))
      } catch (refreshError) {
        console.error('Stock updated but analytics refresh failed:', refreshError)
        setStockMessages(current => ({
          ...current,
          [productId]: 'Stock updated; analytics could not refresh. Reload to see current totals.'
        }))
      }
    } catch (err) {
      const currentStock = err.response?.data?.current_stock
      if (Number.isSafeInteger(Number(currentStock))) {
        setStockTargets(current => ({ ...current, [productId]: Number(currentStock) }))
        setForecastState(current => ({
          ...current,
          forecasts: current.forecasts.map(item => Number(item.product_id) === productId
            ? withCurrentStock(item, Number(currentStock))
            : item)
        }))
      }
      setStockMessages(current => ({
        ...current,
        [productId]: err.response?.data?.message || 'Could not update stock.'
      }))
    } finally {
      setStockSaving(current => ({ ...current, [productId]: false }))
    }
  }

  const saveOccasion = async event => {
    event.preventDefault()
    const categories = occasionForm.category.trim() ? [occasionForm.category.trim()] : []
    setOccasionSaving(true)
    setOccasionMessage('')
    try {
      await api.post('/occasions', {
        name: occasionForm.name.trim(),
        occasionDate: occasionForm.occasionDate,
        categories,
        region: occasionForm.region.trim() || null,
        occasionType: occasionForm.occasionType,
        preEventDays: Number(occasionForm.preEventDays),
        postEventDays: Number(occasionForm.postEventDays),
        active: true
      })
      setOccasionForm({
        name: '', occasionDate: '', category: '', region: '', occasionType: 'festival',
        preEventDays: 7, postEventDays: 7
      })
      setOccasionMessage('Event added to the calendar.')
      await fetchAnalyticsData()
    } catch (err) {
      setOccasionMessage(err.response?.data?.message || 'Could not save this event.')
    } finally {
      setOccasionSaving(false)
    }
  }

  const exportReport = () => {
    const blob = new Blob([JSON.stringify({ ...analyticsData, forecastState }, null, 2)], { type: 'application/json' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href = url; a.download = `analytics-${new Date().toISOString().slice(0, 10)}.json`
    a.click(); URL.revokeObjectURL(url)
  }

  const displayedJob = forecastState.current_job || (
    ['failed', 'cancelled'].includes(forecastState.latest_job?.status)
      ? forecastState.latest_job
      : null
  )
  const forecastMetadata = forecastState.latest_completed?.result_metadata || {}
  const firstForecast = forecastState.forecasts[0]
  const uncertaintyRange = getForecastUncertaintyRange(firstForecast?.uncertainty)
  const restockRecommendations = forecastState.forecasts.filter(
    item => Number(item.recommended_reorder_quantity) > 0
  )
  const trendData = Object.values(analyticsData.dailyTrend.reduce((groups, row) => {
    const date = new Date(`${String(row.date).slice(0, 10)}T00:00:00Z`)
    let key = String(row.date).slice(0, 10)
    if (trendGranularity === 'week') {
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
      key = date.toISOString().slice(0, 10)
    } else if (trendGranularity === 'month') {
      key = key.slice(0, 7)
    }
    if (!groups[key]) groups[key] = { date: key, revenue: 0, units: 0, orders: 0 }
    groups[key].revenue += Number(row.revenue || 0)
    groups[key].units += Number(row.units || 0)
    groups[key].orders += Number(row.orders || 0)
    return groups
  }, {})).sort((left, right) => left.date.localeCompare(right.date))

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 border-4 border-primary-100 border-t-primary-600 rounded-full animate-spin" />
          <p className="text-sm text-gray-500 dark:text-slate-400 font-medium">Loading analytics...</p>
        </div>
      </div>
    )
  }

  const kpiCards = [
    { title: 'Revenue', value: `₹${Number(analyticsData.summary.revenue).toLocaleString()}`, icon: IndianRupee, color: 'from-primary-600 to-primary-500', soft: 'bg-primary-600' },
    { title: 'Orders', value: Number(analyticsData.summary.orders).toLocaleString(), icon: ShoppingBag, color: 'from-accent-600 to-accent-500', soft: 'bg-accent-600' },
    { title: 'Units Sold', value: Number(analyticsData.summary.units).toLocaleString(), icon: BarChart3, color: 'from-success-600 to-success-500', soft: 'bg-success-600' },
    { title: 'Low Stock', value: Number(analyticsData.inventory.low_stock).toLocaleString(), icon: Package, color: 'from-warning-500 to-warning-400', soft: 'bg-warning-500' },
  ]

  return (
    <motion.div variants={stagger} initial="hidden" animate="show" className="space-y-8">

      {/* ── Header ── */}
      <motion.div variants={fadeUp} className="page-header">
        <div>
          <h1 className="page-title flex items-center gap-3">
            <div className="w-9 h-9 bg-gradient-to-br from-primary-600 to-accent-500 rounded-xl flex items-center justify-center shadow-primary">
              <Brain size={18} className="text-white" />
            </div>
            AI Analytics
          </h1>
          <p className="page-subtitle">Live insights from your inventory, sales, and forecast data</p>
        </div>
        <button onClick={exportReport} className="btn-secondary">
          <Download size={15} /> Export Report
        </button>
      </motion.div>

      {/* ── Time Range Filter ── */}
      <motion.div variants={fadeUp} className="flex items-center gap-2">
        <span className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Range:</span>
        <div className="flex items-center gap-1 bg-gray-100 dark:bg-slate-800 rounded-xl p-1">
          {[{ key: '7d', label: '7 Days' }, { key: '30d', label: '30 Days' }, { key: '90d', label: '90 Days' }, { key: '12m', label: '12 Months' }].map(opt => (
            <button
              key={opt.key}
              onClick={() => setTimeRange(opt.key)}
              className={`px-4 py-1.5 text-sm font-semibold rounded-lg transition-all duration-200 ${
                timeRange === opt.key
                  ? 'bg-primary-600 text-white shadow-sm'
                  : 'text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </motion.div>

      {analyticsError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          {analyticsError}
          <button onClick={fetchAnalyticsData} className="ml-3 font-semibold underline">Retry</button>
        </div>
      )}

      {/* Forecast generation controls */}
      <motion.section variants={fadeUp} className="card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="chart-title">Demand forecast</h2>
            <p className="chart-sub mt-1">
              {forecastState.latest_completed?.completed_at
                ? `Last generated ${new Date(forecastState.latest_completed.completed_at).toLocaleString()}`
                : 'No completed forecast yet'}
              {' · '}
              {forecastState.is_up_to_date ? 'Current' : forecastState.reason_outdated || 'Not generated'}
            </p>
            {forecastState.reason_outdated && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{forecastState.reason_outdated}</p>
            )}
          </div>
          <span className="badge badge-primary">
            {forecastState.current_job?.status
              || (forecastState.latest_completed
                ? (forecastState.is_up_to_date ? 'Up to date' : 'Outdated')
                : 'Not generated')}
          </span>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-[150px_minmax(200px,1fr)_200px_auto]">
          <label className="text-sm font-medium text-gray-700 dark:text-slate-300">
            Forecast period
            <select
              value={forecastHorizon}
              onChange={event => setForecastHorizon(Number(event.target.value))}
              className="input mt-1 w-full"
            >
              {[7, 15, 30, 90].map(days => <option key={days} value={days}>{days} days</option>)}
            </select>
          </label>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-300">
            Product (optional)
            <input
              value={productSearch}
              onChange={event => setProductSearch(event.target.value)}
              placeholder="Search products..."
              className="input mt-1 w-full"
            />
            <select
              value={selectedForecastProduct}
              onChange={event => setSelectedForecastProduct(event.target.value)}
              className="input mt-1 w-full"
            >
              <option value="">All products</option>
              {forecastProducts.map(product => (
                <option key={product.id} value={product.id}>{product.name}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 self-end pb-2 text-sm text-gray-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={fullRetrain}
              onChange={event => setFullRetrain(event.target.checked)}
            />
            Force full retraining
          </label>
          <button
            onClick={regenerateForecast}
            disabled={forecastLoading || ['queued', 'running'].includes(forecastState.current_job?.status)}
            className="btn-primary self-end"
          >
            <RefreshCw size={15} className={forecastLoading || ['queued', 'running'].includes(forecastState.current_job?.status) ? 'animate-spin' : ''} />
            Regenerate forecast
          </button>
        </div>

        {fullRetrain && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">
            Full retraining is more expensive and will require confirmation before it starts.
          </p>
        )}
        {forecastState.latest_completed && (
          <p className="mt-3 text-xs text-gray-500 dark:text-slate-400">
            {forecastMetadata.update_mode?.replaceAll('_', ' ') || 'Forecast generated'}
            {forecastMetadata.reused_models != null && ` · ${forecastMetadata.reused_models} model(s) reused`}
            {forecastMetadata.recalculated_products != null && ` · ${forecastMetadata.recalculated_products} recalculated`}
            {forecastMetadata.data_quality?.invalid_sales_rows_ignored > 0
              && ` · ${forecastMetadata.data_quality.invalid_sales_rows_ignored} invalid sale row(s) ignored`}
          </p>
        )}
        {forecastMessage && <p role="status" className="mt-3 text-sm text-gray-600 dark:text-slate-300">{forecastMessage}</p>}

        {displayedJob && (
          <div className="mt-5 rounded-xl border border-gray-200 p-4 dark:border-slate-700">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-gray-900 dark:text-slate-100">
                  Forecast job {displayedJob.status}
                </p>
                <p className="text-xs text-gray-500 dark:text-slate-400">
                  {displayedJob.status_message || 'Waiting for an available worker'}
                  {displayedJob.started_at && ` · Started ${new Date(displayedJob.started_at).toLocaleTimeString()}`}
                </p>
                {displayedJob.status === 'failed' && displayedJob.error && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">{displayedJob.error}</p>
                )}
              </div>
              {displayedJob.status === 'queued' && (
                <button onClick={cancelQueuedForecast} className="btn-secondary px-3 py-2" aria-label="Cancel queued forecast">
                  <X size={15} />
                </button>
              )}
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
              <div
                className={`h-full rounded-full bg-primary-600 transition-all ${displayedJob.status === 'running' ? 'w-1/3 animate-pulse' : ''}`}
                style={displayedJob.status === 'running'
                  ? undefined
                  : { width: `${Math.min(100, Number(displayedJob.progress) || 0)}%` }}
              />
            </div>
            <p className="mt-1 text-right text-xs text-gray-500 dark:text-slate-400">
              {displayedJob.status === 'running' ? 'Processing · ' : `${Number(displayedJob.progress) || 0}% · `}
              {displayedJob.elapsed_seconds || 0}s elapsed
            </p>
          </div>
        )}
      </motion.section>

      {/* ── AI Insights Banner ── */}
      <motion.div variants={fadeUp}>
        <div className="bg-gradient-to-br from-primary-600 via-primary-700 to-accent-700 rounded-2xl p-6 text-white shadow-primary-lg relative overflow-hidden">
          <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full -mr-24 -mt-24 pointer-events-none" />
          <div className="absolute bottom-0 left-0 w-32 h-32 bg-white/5 rounded-full -ml-12 -mb-12 pointer-events-none" />
          <div className="relative">
            <div className="flex items-center gap-2 mb-5">
              <Brain size={20} className="text-primary-200" />
              <h2 className="text-lg font-bold">AI-Powered Insights</h2>
              <span className="ml-auto badge bg-white/20 text-white ring-0 text-xs">Live</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {analyticsData.insights.map((insight, i) => (
                <div key={i} className="bg-white/10 backdrop-blur rounded-xl p-4">
                  <p className="text-primary-200 text-xs font-semibold uppercase tracking-wider mb-2">{insight.title}</p>
                  <p className="text-white text-sm leading-relaxed">{insight.text}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </motion.div>

      {/* ── Upcoming Occasions ── */}
      <motion.div variants={fadeUp} className="card p-6">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h2 className="chart-title">Upcoming occasions</h2>
            <p className="chart-sub">Configured events for the next 30 days; forecast effects require historical evidence</p>
          </div>
          <span className="badge badge-primary">{analyticsData.upcomingOccasions.length} scheduled</span>
        </div>

        <form onSubmit={saveOccasion} className="mb-6 grid gap-3 rounded-xl bg-gray-50 p-4 dark:bg-slate-800/60 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Event name
            <input required maxLength={120} className="input mt-1" value={occasionForm.name}
              onChange={event => setOccasionForm({ ...occasionForm, name: event.target.value })} />
          </label>
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Date
            <input required type="date" className="input mt-1" value={occasionForm.occasionDate}
              onChange={event => setOccasionForm({ ...occasionForm, occasionDate: event.target.value })} />
          </label>
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Product category (optional)
            <input maxLength={100} className="input mt-1" value={occasionForm.category}
              onChange={event => setOccasionForm({ ...occasionForm, category: event.target.value })} />
          </label>
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Region (optional)
            <input maxLength={120} className="input mt-1" value={occasionForm.region}
              onChange={event => setOccasionForm({ ...occasionForm, region: event.target.value })} />
          </label>
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Event type
            <select className="input mt-1" value={occasionForm.occasionType}
              onChange={event => setOccasionForm({ ...occasionForm, occasionType: event.target.value })}>
              <option value="festival">Festival</option>
              <option value="holiday">Holiday</option>
              <option value="promotion">Promotion</option>
              <option value="local_event">Local event</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Days before
            <input type="number" min="0" max="90" required className="input mt-1" value={occasionForm.preEventDays}
              onChange={event => setOccasionForm({ ...occasionForm, preEventDays: event.target.value })} />
          </label>
          <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
            Days after
            <input type="number" min="0" max="90" required className="input mt-1" value={occasionForm.postEventDays}
              onChange={event => setOccasionForm({ ...occasionForm, postEventDays: event.target.value })} />
          </label>
          <button type="submit" disabled={occasionSaving} className="btn-primary self-end">
            {occasionSaving ? 'Saving...' : 'Add event'}
          </button>
          {occasionMessage && <p role="status" className="text-sm text-gray-600 dark:text-slate-300 sm:col-span-2 lg:col-span-4">{occasionMessage}</p>}
        </form>

        {analyticsData.upcomingOccasions.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-slate-400">No configured occasions in the next 30 days.</p>
        ) : (
          <div className="space-y-4">
            {analyticsData.upcomingOccasions.map(occasion => {
              const evidence = forecastState.latest_completed?.result_metadata?.upcoming_events
                ?.find(event => Number(event.id) === Number(occasion.id))
              return (
              <div key={occasion.id} className="rounded-xl border border-gray-200 dark:border-slate-700 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h3 className="font-semibold text-gray-900 dark:text-slate-100">{occasion.name}</h3>
                    <p className="text-xs capitalize text-gray-500 dark:text-slate-400">
                      {String(occasion.occasion_type || 'event').replace('_', ' ')}
                      {occasion.region ? ` · ${occasion.region}` : ' · All regions'}
                    </p>
                  </div>
                  <span className="text-sm text-gray-500 dark:text-slate-400">
                    {new Date(`${occasion.occasion_date}T00:00:00`).toLocaleDateString()}
                  </span>
                </div>
                <p className="text-sm text-gray-600 dark:text-slate-300">
                  {occasion.categories.length ? occasion.categories.join(', ') : 'No product category restriction'}
                </p>
                <p className="mt-1 text-xs text-gray-500 dark:text-slate-400">
                  Impact window: {occasion.pre_event_days} days before through {occasion.post_event_days} days after.
                  Forecast adjustments are only applied when comparable historical event data supports them.
                </p>
                {evidence?.categories?.length > 0 && (
                  <div className="mt-3 space-y-1">
                    {evidence.categories.map(category => (
                      <p key={`${occasion.id}-${category.category}`} className="text-xs text-gray-600 dark:text-slate-300">
                        {category.category}: {category.evidence_type === 'historical_same_event_category' && category.change_percent !== null
                          ? `${category.change_percent > 0 ? '+' : ''}${category.change_percent}% observed across ${category.evidence_occurrences} comparable event(s)`
                          : 'No supported historical adjustment'}
                      </p>
                    ))}
                  </div>
                )}
              </div>
              )
            })}
          </div>
        )}
      </motion.div>

      {/* ── KPI Cards ── */}
      <motion.div variants={fadeUp} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        {kpiCards.map((card, i) => (
          <motion.div
            key={i}
            whileHover={{ y: -3 }}
            className="card p-5 group relative overflow-hidden"
          >
            <div className={`absolute -top-8 -right-8 w-24 h-24 rounded-full bg-gradient-to-br ${card.color} opacity-[0.07]`} />
            <div className={`w-10 h-10 ${card.soft} rounded-xl flex items-center justify-center mb-4 shadow-sm`}>
              <card.icon size={18} className="text-white" />
            </div>
            <p className="text-2xl font-bold text-gray-900 dark:text-slate-100">{card.value}</p>
            <p className="text-sm font-medium text-gray-500 dark:text-slate-400 mt-1">{card.title}</p>
            <div className={`absolute bottom-0 left-0 right-0 h-0.5 bg-gradient-to-r ${card.color} opacity-0 group-hover:opacity-100 transition-opacity`} />
          </motion.div>
        ))}
      </motion.div>

      {/* ── Revenue and forecast charts ── */}
      <motion.div variants={fadeUp} className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* Actual revenue trend */}
        <div className="card p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="chart-title mb-1">Revenue trend</h3>
              <p className="chart-sub mb-5">Recorded {trendGranularity} sales revenue in the selected range</p>
            </div>
            <div className="flex gap-1 rounded-lg bg-gray-100 p-1 dark:bg-slate-800">
              {[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([value, label]) => (
                <button key={value} onClick={() => setTrendGranularity(value)}
                  className={`rounded-md px-2 py-1 text-xs font-medium ${trendGranularity === value ? 'bg-white text-gray-900 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-gray-500 dark:text-slate-400'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={trendData} margin={{ left: 4, right: 12 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false}
                tickFormatter={value => new Date(`${value.length === 7 ? `${value}-01` : value}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false}
                tickFormatter={value => `₹${Number(value / 1000).toFixed(0)}k`} />
              <Tooltip contentStyle={getStyle()} formatter={value => [`₹${Number(value).toLocaleString()}`, 'Revenue']} />
              <Area type="monotone" dataKey="revenue" stroke="#176b58" fill="#176b58" fillOpacity={0.12} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Forecast compared with historical demand */}
        <div className="card p-6">
          <h3 className="chart-title mb-1">Forecast vs recent demand</h3>
          <p className="chart-sub mb-5">
            Historical units ({timeRange}) compared with the selected forecast horizon
          </p>
          <ResponsiveContainer width="100%" height={280}>
            {forecastState.forecasts.length ? (
              <BarChart
                data={forecastState.forecasts.slice(0, 8).map(forecast => ({
                  product: forecast.product_name,
                  historicalUnits: Number(analyticsData.productDemandForecast.find(
                    product => Number(product.id) === Number(forecast.product_id)
                  )?.recentDemand || 0),
                  forecastUnits: Number(forecast.forecast_total || 0)
                }))}
                layout="vertical" margin={{ left: 12, right: 16 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <YAxis dataKey="product" type="category" tick={{ fontSize: 11, fill: '#6b7280' }} width={110} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={getStyle()} formatter={value => [Number(value).toLocaleString(), 'Units']} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="historicalUnits" fill="#bfdbfe" radius={[0, 5, 5, 0]} name="Historical units" maxBarSize={20} />
                <Bar dataKey="forecastUnits" fill="#176b58" radius={[0, 5, 5, 0]} name={`Forecast (${forecastState.latest_completed?.horizon_days || forecastHorizon}d)`} maxBarSize={20} />
              </BarChart>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-gray-500 dark:text-slate-400">
                {forecastState.latest_completed
                  ? `No products had enough reliable sales history for this forecast (${forecastMetadata.insufficient_products?.length || 0} insufficient).`
                  : 'No forecast results yet. Generate a forecast to see product-level demand.'}
              </div>
            )}
          </ResponsiveContainer>
        </div>
      </motion.div>

      {/* Category demand and reorder recommendations */}
      <motion.div variants={fadeUp} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="card p-6">
          <h3 className="chart-title mb-1">Category demand mix</h3>
          <p className="chart-sub mb-5">Recorded units sold by category ({timeRange})</p>
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie data={analyticsData.categoryDemand} dataKey="demandUnits" nameKey="category"
                cx="50%" cy="50%" innerRadius={70} outerRadius={110} paddingAngle={3}>
                {analyticsData.categoryDemand.map((_, i) => (
                  <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip contentStyle={getStyle()} formatter={value => [Number(value).toLocaleString(), 'Units']} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <div className="card p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="chart-title mb-1">Smart inventory recommendations</h3>
              <p className="chart-sub mb-5">Review forecasted reorder quantities; changes save only when applied</p>
            </div>
            {restockRecommendations.length > 0 && (
              <button
                type="button"
                onClick={stockProcessing ? () => setStockProcessing(false) : startStockProcessing}
                className="btn-secondary px-3 py-2"
              >
                {stockProcessing ? 'Done' : 'Process stock recommendations'}
              </button>
            )}
          </div>
          {restockRecommendations.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-slate-400">
              {forecastState.forecasts.length
                ? 'No products currently meet the forecast reorder criteria.'
                : 'Recommendations will appear after a forecast completes.'}
            </p>
          ) : (
            <div className="max-h-[360px] space-y-4 overflow-y-auto">
              {restockRecommendations.map(item => (
                <div key={item.product_id} className="border-b border-gray-100 pb-4 last:border-0 dark:border-slate-700">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-gray-900 dark:text-slate-100">{item.product_name}</p>
                      <p className="text-xs text-gray-500 dark:text-slate-400">
                        Current stock {item.stock_quantity} · Forecast {item.forecast_total} units / {item.horizon_days} days
                        {item.stockout_in_days != null ? ` · ${item.stockout_in_days === 0 ? 'Out of stock' : `Stockout risk in ${item.stockout_in_days} days`}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-lg bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                      Suggested reorder {item.recommended_reorder_quantity}
                    </span>
                  </div>
                  {stockProcessing && (
                    <div className="mt-3 flex flex-wrap items-end gap-2">
                      <label className="text-xs font-medium text-gray-600 dark:text-slate-300">
                        Set stock quantity after restock
                        <input
                          type="number"
                          min="0"
                          max="2147483647"
                          step="1"
                          inputMode="numeric"
                          value={stockTargets[item.product_id] ?? Number(item.stock_quantity) + Number(item.recommended_reorder_quantity)}
                          onChange={event => setStockTargets(current => ({
                            ...current,
                            [item.product_id]: event.target.value
                          }))}
                          className="input mt-1 w-44"
                          aria-label={`New stock quantity for ${item.product_name}`}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => saveStockTarget(item)}
                        disabled={stockSaving[item.product_id]}
                        className="btn-primary px-3 py-2"
                      >
                        {stockSaving[item.product_id] ? 'Saving...' : 'Apply stock'}
                      </button>
                    </div>
                  )}
                  {stockMessages[item.product_id] && (
                    <p role="status" className={`mt-2 text-xs ${
                      stockMessages[item.product_id].startsWith('Stock updated')
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}>
                      {stockMessages[item.product_id]}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          {firstForecast?.method && (
            <p className="mt-4 border-t border-gray-100 pt-3 text-xs text-gray-500 dark:border-slate-700 dark:text-slate-400">
              Method: {firstForecast.method}
              {firstForecast.history_days ? ` · History: ${firstForecast.history_days} days` : ''}
              {firstForecast.active_days ? ` (${firstForecast.active_days} active)` : ''}
              {firstForecast.validation_mae != null ? ` · Holdout MAE: ${Number(firstForecast.validation_mae).toFixed(2)}` : ''}
              {uncertaintyRange && ` · Empirical horizon range: ${uncertaintyRange.lower.toFixed(1)}–${uncertaintyRange.upper.toFixed(1)} units (n=${uncertaintyRange.sampleSize})`}
            </p>
          )}
        </div>
      </motion.div>

      {/* ── Payment Method Analysis ── */}
      <motion.div variants={fadeUp} className="card p-6">
        <h3 className="chart-title mb-1">Payment Method Analysis</h3>
        <p className="chart-sub mb-5">Revenue and transaction count by payment method ({timeRange})</p>
        <ResponsiveContainer width="100%" height={280}>
          <BarChart data={analyticsData.paymentMethodMix} margin={{ right: 16 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
            <XAxis dataKey="method" tick={{ fontSize: 12, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} tickFormatter={v => `₹${Number(v/1000).toFixed(0)}k`} />
            <Tooltip
              contentStyle={getStyle()}
              formatter={(v, name) => [
                name.toLowerCase().includes('amount') ? `₹${Number(v).toLocaleString()}` : Number(v).toLocaleString(),
                name.toLowerCase().includes('amount') ? 'Amount' : 'Transactions'
              ]}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="amount" name="Amount" radius={[6, 6, 0, 0]} maxBarSize={60}>
              {analyticsData.paymentMethodMix.map(item => (
                <Cell key={item.method} fill={item.color} />
              ))}
              <LabelList
                dataKey="txCount"
                position="top"
                formatter={v => `${v} Tx`}
                style={{ fontSize: 10, fill: '#64748b', fontWeight: 600 }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </motion.div>

    </motion.div>
  )
}

export default Analytics
