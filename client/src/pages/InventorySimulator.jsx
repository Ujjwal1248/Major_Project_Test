import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  CalendarDays,
  Clock3,
  PackageCheck,
  Play,
  Save,
  ShoppingCart,
  TrendingUp
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import {
  generateProductForecast,
  getForecastJobStatus,
  getSavedScenarios,
  getSimulatorCatalog,
  explainInventoryScenario,
  runInventorySimulation,
  saveInventoryScenario
} from '../api/inventorySimulatorService'

const periods = [7, 14, 30, 60]
const money = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0
})
const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 })
const getChartTooltip = () => {
  const dark = document.documentElement.classList.contains('dark')
  return {
    backgroundColor: dark ? '#17201c' : '#ffffff',
    border: `1px solid ${dark ? '#29352f' : '#e4e8e3'}`,
    borderRadius: 10,
    color: dark ? '#f1f5f9' : '#111827',
    fontSize: 12
  }
}

const getErrorMessage = (error, fallback) =>
  error.response?.data?.message || error.response?.data?.detail || fallback

const sumTimeline = (products, side, metric) => {
  const firstProduct = products[0]
  if (!firstProduct) return []
  return firstProduct[side].timeline.map((day, index) => {
    const row = { date: day.date.slice(5) }
    for (const product of products) {
      row[metric] = (row[metric] || 0) + Number(product[side].timeline[index]?.[metric] || 0)
    }
    return row
  })
}

const signed = (value, formatter = number) => {
  if (value === null || value === undefined) return 'Unavailable'
  const amount = formatter.format ? formatter.format(Math.abs(value)) : value
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${amount}`
}

function MetricCard({ icon: Icon, label, value, detail, tone = 'primary' }) {
  const colors = {
    primary: 'bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300',
    warning: 'bg-warning-50 text-warning-700 dark:bg-warning-900/30 dark:text-warning-300',
    danger: 'bg-danger-50 text-danger-700 dark:bg-danger-900/30 dark:text-danger-300',
    success: 'bg-success-50 text-success-700 dark:bg-success-900/30 dark:text-success-300'
  }
  return (
    <article className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">{label}</p>
          <p className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">{value}</p>
        </div>
        <span className={`rounded-xl p-2.5 ${colors[tone]}`}><Icon size={18} /></span>
      </div>
      {detail && <p className="mt-2 text-xs text-gray-500 dark:text-slate-400">{detail}</p>}
    </article>
  )
}

function ChartPanel({ title, description, children, className = '' }) {
  return (
    <section className={`rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 ${className}`}>
      <div className="mb-4">
        <h2 className="font-semibold text-gray-900 dark:text-white">{title}</h2>
        {description && <p className="mt-1 text-xs text-gray-500 dark:text-slate-400">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function InventorySimulator() {
  const [products, setProducts] = useState([])
  const [categories, setCategories] = useState([])
  const [selectedIds, setSelectedIds] = useState([])
  const [categoryFilter, setCategoryFilter] = useState('')
  const [horizonDays, setHorizonDays] = useState(30)
  const [demandChange, setDemandChange] = useState(0)
  const [deliveryDelay, setDeliveryDelay] = useState(0)
  const [additionalQuantity, setAdditionalQuantity] = useState(0)
  const [simulation, setSimulation] = useState(null)
  const [savedScenarios, setSavedScenarios] = useState([])
  const [comparisonId, setComparisonId] = useState('')
  const [scenarioName, setScenarioName] = useState('')
  const [saving, setSaving] = useState(false)
  const [explaining, setExplaining] = useState(false)
  const [aiExplanation, setAiExplanation] = useState('')
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [refreshingForecasts, setRefreshingForecasts] = useState(false)
  const [forecastRefreshAvailable, setForecastRefreshAvailable] = useState(false)
  const [forecastRefreshProgress, setForecastRefreshProgress] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    Promise.all([getSimulatorCatalog(), getSavedScenarios()])
      .then(([catalog, saved]) => {
        if (!active) return
        setProducts(catalog.products || [])
        setCategories(catalog.categories || [])
        setSavedScenarios(saved)
      })
      .catch((loadError) => {
        if (active) setError(getErrorMessage(loadError, 'Could not load simulator data.'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [])

  const visibleProducts = useMemo(() => products.filter((product) =>
    !categoryFilter || (product.category || 'Uncategorized') === categoryFilter
  ), [products, categoryFilter])

  const configuration = useMemo(() => ({
    product_ids: selectedIds,
    horizon_days: horizonDays,
    demand_change_percent: Number(demandChange),
    delivery_delay_days: Number(deliveryDelay),
    additional_order_quantity: Number(additionalQuantity)
  }), [selectedIds, horizonDays, demandChange, deliveryDelay, additionalQuantity])

  useEffect(() => {
    setSimulation(null)
    setAiExplanation('')
  }, [configuration])

  const selectedComparison = useMemo(
    () => savedScenarios.find((scenario) => String(scenario.id) === comparisonId) || null,
    [savedScenarios, comparisonId]
  )

  const trendData = useMemo(() => {
    if (!simulation?.products?.length) return []
    const demand = sumTimeline(simulation.products, 'baseline', 'adjusted_demand')
    const stock = sumTimeline(simulation.products, 'baseline', 'closing_stock')
    const scenarioDemand = sumTimeline(simulation.products, 'scenario', 'adjusted_demand')
    const scenarioStock = sumTimeline(simulation.products, 'scenario', 'closing_stock')
    return demand.map((day, index) => ({
      date: day.date,
      baselineDemand: day.adjusted_demand,
      scenarioDemand: scenarioDemand[index]?.adjusted_demand || 0,
      baselineStock: stock[index]?.closing_stock || 0,
      scenarioStock: scenarioStock[index]?.closing_stock || 0
    }))
  }, [simulation])

  const deliveryData = useMemo(() => {
    if (!simulation?.products?.length) return []
    const deliveries = sumTimeline(simulation.products, 'scenario', 'incoming_deliveries')
    return deliveries.map((day, index) => ({
      date: day.date,
      deliveries: day.incoming_deliveries,
      stockoutProducts: simulation.products.reduce(
        (total, product) => total + Number(product.scenario.timeline[index]?.stockout || 0),
        0
      )
    }))
  }, [simulation])

  const riskByCategory = useMemo(() => {
    if (!simulation?.products?.length) return []
    const grouped = new Map()
    for (const product of simulation.products) {
      const current = grouped.get(product.category) || {
        category: product.category,
        stockoutDays: 0,
        wastage: 0
      }
      current.stockoutDays += product.scenario.stockout_days
      current.wastage += product.scenario.expiry_wastage_quantity
      grouped.set(product.category, current)
    }
    return [...grouped.values()].sort((left, right) =>
      right.stockoutDays - left.stockoutDays || right.wastage - left.wastage
    )
  }, [simulation])

  const revenueComparison = useMemo(() => {
    if (!simulation) return []
    const rows = [
      { name: 'Revenue', baseline: simulation.summary.baseline.revenue, scenario: simulation.summary.scenario.revenue },
      { name: 'Gross profit', baseline: simulation.summary.baseline.gross_profit, scenario: simulation.summary.scenario.gross_profit }
    ]
    const compared = selectedComparison?.result?.summary?.scenario
    if (compared) {
      rows[0].savedScenario = compared.revenue
      rows[1].savedScenario = compared.gross_profit
    }
    return rows
  }, [simulation, selectedComparison])

  const toggleProduct = (id) => {
    setSelectedIds((current) => current.includes(id)
      ? current.filter((productId) => productId !== id)
      : current.length < 100 ? [...current, id] : current
    )
  }

  const toggleVisible = () => {
    const ids = visibleProducts.map((product) => Number(product.id))
    const allSelected = ids.length > 0 && ids.every((id) => selectedIds.includes(id))
    setSelectedIds((current) => {
      const next = allSelected
        ? current.filter((id) => !ids.includes(id))
        : [...new Set([...current, ...ids])].slice(0, 100)
      return next
    })
  }

  const runScenario = async () => {
    setRunning(true)
    setError('')
    setNotice('')
    setForecastRefreshAvailable(false)
    try {
      const result = await runInventorySimulation(configuration)
      setSimulation(result)
      setAiExplanation('')
    } catch (runError) {
      const message = getErrorMessage(runError, 'Simulation could not be completed.')
      setError(message)
      setForecastRefreshAvailable(message.includes('No current stored forecast covers'))
    } finally {
      setRunning(false)
    }
  }

  const generateForecastsAndRetry = async () => {
    const productIdsToRefresh = [...selectedIds]
    const requestedConfiguration = configuration
    const forecastHorizon = { 7: 7, 14: 15, 30: 30, 60: 90 }[horizonDays]
    const productsWithoutHistory = []
    setRefreshingForecasts(true)
    setForecastRefreshAvailable(false)
    setError('')
    setNotice('')

    try {
      for (const [index, productId] of productIdsToRefresh.entries()) {
        const product = products.find((item) => Number(item.id) === productId)
        setForecastRefreshProgress(
          `Generating forecast ${index + 1} of ${productIdsToRefresh.length}${product ? ` · ${product.name}` : ''}`
        )
        let job = await generateProductForecast(productId, forecastHorizon)
        let attempts = 0
        while (['queued', 'running'].includes(job.status) && attempts < 450) {
          await new Promise((resolve) => setTimeout(resolve, 2000))
          job = await getForecastJobStatus(job.id)
          attempts += 1
        }

        if (['queued', 'running'].includes(job.status)) {
          throw new Error('Forecast generation is taking too long. Check its status in Analytics and try again.')
        }
        if (job.status !== 'completed') {
          throw new Error(job.error || job.status_message || 'Forecast generation failed.')
        }

        const insufficient = (job.result_metadata?.insufficient_products || [])
          .find((item) => Number(item.product_id) === productId)
        if (insufficient) {
          const history = `${insufficient.history_days ?? 0} calendar days and ${insufficient.active_days ?? 0} days with sales`
          productsWithoutHistory.push(
            `${product?.name || `Product ${productId}`} (${insufficient.reason || `only ${history}; at least 14 calendar days and 3 sales days are required`})`
          )
        }
      }

      if (productsWithoutHistory.length) {
        setError(`A current forecast could not be generated for: ${productsWithoutHistory.join('; ')}.`)
        return
      }

      setForecastRefreshProgress('Forecasts are ready. Running the simulation…')
      const result = await runInventorySimulation(requestedConfiguration)
      setSimulation(result)
      setAiExplanation('')
      setNotice('Current forecasts generated from sales history; simulation completed.')
    } catch (refreshError) {
      const message = getErrorMessage(refreshError, 'Could not generate current forecasts.')
      setError(message)
      setForecastRefreshAvailable(message.includes('No current stored forecast covers'))
    } finally {
      setRefreshingForecasts(false)
      setForecastRefreshProgress('')
    }
  }

  const explainScenario = async () => {
    setExplaining(true)
    setError('')
    setNotice('')
    try {
      const response = await explainInventoryScenario(configuration)
      setSimulation(response.simulation)
      setAiExplanation(response.explanation)
    } catch (explainError) {
      setError(getErrorMessage(explainError, 'AI explanation is unavailable.'))
    } finally {
      setExplaining(false)
    }
  }

  const saveScenario = async () => {
    if (!scenarioName.trim()) {
      setError('Enter a name before saving this scenario.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const saved = await saveInventoryScenario(scenarioName.trim(), configuration)
      setSavedScenarios((current) => [saved, ...current.filter((item) => item.id !== saved.id)])
      setComparisonId(String(saved.id))
      setSimulation(saved.result)
      setNotice('Scenario saved with its verified simulation results.')
    } catch (saveError) {
      setError(getErrorMessage(saveError, 'Scenario could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center" role="status">
        <div className="flex items-center gap-3 text-sm text-gray-500 dark:text-slate-400">
          <span className="h-5 w-5 animate-spin motion-reduce:animate-none rounded-full border-2 border-primary-600 border-t-transparent" />
          Loading simulator data…
        </div>
      </div>
    )
  }

  const baseline = simulation?.summary?.baseline
  const scenario = simulation?.summary?.scenario
  const productRisk = [...(simulation?.products || [])].sort((left, right) =>
    right.scenario.stockout_days - left.scenario.stockout_days
      || right.scenario.expiry_wastage_quantity - left.scenario.expiry_wastage_quantity
  )
  const earliestOrderDate = (simulation?.products || [])
    .map((item) => item.scenario.recommended_order_date)
    .filter(Boolean)
    .sort()[0]

  return (
    <main className="mx-auto max-w-[1500px] space-y-6 p-4 sm:p-6">
      <header className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary-700 dark:text-primary-300">Planning workspace</p>
          <h1 className="mt-2 text-2xl font-bold text-gray-900 dark:text-white sm:text-3xl">Inventory What-If Simulator</h1>
          <p className="mt-2 max-w-3xl text-sm text-gray-600 dark:text-slate-400">
            Explore demand and supplier-delay scenarios using stored forecasts and current inventory. Simulations are read-only; they never adjust stock or place orders.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start rounded-xl border border-primary-200 bg-primary-50 px-3 py-2 text-xs font-medium text-primary-800 dark:border-primary-900 dark:bg-primary-950/40 dark:text-primary-200 lg:self-auto">
          <PackageCheck size={16} />
          Existing forecast model · no new model training
        </div>
      </header>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-danger-200 bg-danger-50 px-4 py-3 text-sm text-danger-800 dark:border-danger-900 dark:bg-danger-950/30 dark:text-danger-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {forecastRefreshAvailable && selectedIds.length > 0 && (
        <section className="flex flex-col gap-3 rounded-xl border border-primary-200 bg-primary-50 p-4 text-sm text-primary-900 dark:border-primary-900 dark:bg-primary-950/30 dark:text-primary-100 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold">Refresh forecast coverage</p>
            <p className="mt-1 text-xs text-primary-800 dark:text-primary-200">
              Generate forecasts for the selected products from their sales history, then retry. Products without enough history will be reported instead of assigned invented demand.
            </p>
            {refreshingForecasts && <p role="status" className="mt-2 text-xs font-medium">{forecastRefreshProgress}</p>}
          </div>
          <button
            type="button"
            onClick={generateForecastsAndRetry}
            disabled={refreshingForecasts || running}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-primary-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {refreshingForecasts ? <span className="h-4 w-4 animate-spin motion-reduce:animate-none rounded-full border-2 border-white border-t-transparent" /> : <TrendingUp size={16} />}
            {refreshingForecasts ? 'Generating…' : 'Generate forecasts and retry'}
          </button>
        </section>
      )}
      {notice && <div role="status" className="rounded-xl border border-success-200 bg-success-50 px-4 py-3 text-sm text-success-800 dark:border-success-900 dark:bg-success-950/30 dark:text-success-200">{notice}</div>}

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
        <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold text-gray-900 dark:text-white">Scenario controls</h2>
              <p className="mt-1 text-xs text-gray-500 dark:text-slate-400">Add-on quantity applies to each selected product.</p>
            </div>
            <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-600 dark:bg-slate-800 dark:text-slate-300">{selectedIds.length} / 100 selected</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
              Demand change (%)
              <input
                type="number"
                min="-100"
                max="1000"
                value={demandChange}
                disabled={refreshingForecasts}
                onChange={(event) => setDemandChange(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none focus:border-primary-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </label>
            <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
              Delivery delay (days)
              <input
                type="number"
                min="0"
                max="3650"
                value={deliveryDelay}
                disabled={refreshingForecasts}
                onChange={(event) => setDeliveryDelay(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none focus:border-primary-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </label>
            <label className="text-xs font-semibold text-gray-600 dark:text-slate-300">
              Add-on units / product
              <input
                type="number"
                min="0"
                max="2147483647"
                value={additionalQuantity}
                disabled={refreshingForecasts}
                onChange={(event) => setAdditionalQuantity(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none focus:border-primary-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </label>
            <fieldset>
              <legend className="text-xs font-semibold text-gray-600 dark:text-slate-300">Simulation period</legend>
              <div className="mt-1.5 flex h-[42px] items-center gap-1 rounded-lg bg-gray-100 p-1 dark:bg-slate-800">
                {periods.map((period) => (
                  <button
                    type="button"
                    key={period}
                    onClick={() => setHorizonDays(period)}
                    disabled={refreshingForecasts}
                    aria-pressed={horizonDays === period}
                    className={`flex-1 rounded-md px-1 py-2 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 ${horizonDays === period ? 'bg-primary-700 text-white shadow-sm' : 'text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-700'}`}
                  >
                    {period}d
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="mt-5 border-t border-gray-100 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="sim-category" className="text-xs font-semibold text-gray-600 dark:text-slate-300">Category</label>
                <select
                  id="sim-category"
                  value={categoryFilter}
                  disabled={refreshingForecasts}
                  onChange={(event) => setCategoryFilter(event.target.value)}
                  className="max-w-[220px] rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-800 focus:border-primary-600 focus:outline-none focus:ring-2 focus:ring-primary-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                >
                  <option value="">All categories</option>
                  {categories.map((category) => <option key={category} value={category}>{category}</option>)}
                </select>
                <button type="button" onClick={toggleVisible} disabled={refreshingForecasts} className="rounded-lg px-2.5 py-2 text-xs font-semibold text-primary-700 hover:bg-primary-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 disabled:cursor-not-allowed disabled:opacity-50 dark:text-primary-300 dark:hover:bg-primary-950/40">
                  {visibleProducts.length && visibleProducts.every((product) => selectedIds.includes(Number(product.id))) ? 'Clear visible' : 'Select visible'}
                </button>
              </div>
              <span className="text-xs text-gray-500 dark:text-slate-400">A stored forecast must cover the selected future dates.</span>
            </div>

            <div className="mt-3 max-h-64 space-y-1 overflow-y-auto rounded-xl border border-gray-200 p-2 dark:border-slate-800">
              {visibleProducts.length ? visibleProducts.map((product) => {
                const id = Number(product.id)
                return (
                  <label key={id} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 hover:bg-gray-50 dark:hover:bg-slate-800/70">
                    <span className="flex min-w-0 items-center gap-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(id)}
                        disabled={refreshingForecasts || (!selectedIds.includes(id) && selectedIds.length >= 100)}
                        onChange={() => toggleProduct(id)}
                        className="h-4 w-4 rounded border-gray-300 text-primary-700 focus:ring-2 focus:ring-primary-600"
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-gray-900 dark:text-white">{product.name}</span>
                        <span className="block truncate text-xs text-gray-500 dark:text-slate-400">{product.category || 'Uncategorized'}{product.sku ? ` · ${product.sku}` : ''}</span>
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-gray-500 dark:text-slate-400">
                      <span className="block">Stock {number.format(product.stock_quantity)}</span>
                      <span className="block">{product.lead_time_days == null ? 'Lead time unavailable' : `Lead ${product.lead_time_days}d`}</span>
                    </span>
                  </label>
                )
              }) : <p className="px-3 py-8 text-center text-sm text-gray-500 dark:text-slate-400">No products in this category.</p>}
            </div>
            <p className="mt-2 text-xs text-gray-500 dark:text-slate-400">
              The simulator uses stored values for the selected future dates. If coverage is missing, generate forecasts here from sales history; it will not invent demand.
            </p>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={runScenario}
              disabled={running || refreshingForecasts || selectedIds.length === 0}
              className="inline-flex items-center gap-2 rounded-xl bg-primary-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-primary-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {running ? <span className="h-4 w-4 animate-spin motion-reduce:animate-none rounded-full border-2 border-white border-t-transparent" /> : <Play size={16} />}
              {running ? 'Simulating…' : 'Run simulation'}
            </button>
            <label className="sr-only" htmlFor="scenario-name">Saved scenario name</label>
            <input
              id="scenario-name"
              value={scenarioName}
              onChange={(event) => setScenarioName(event.target.value)}
              maxLength={100}
              placeholder="Scenario name"
              className="min-w-[170px] flex-1 rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-primary-600 focus:outline-none focus:ring-2 focus:ring-primary-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
            <button
              type="button"
              onClick={saveScenario}
              disabled={saving || refreshingForecasts || !simulation}
              className="inline-flex items-center gap-2 rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              title="Recalculates on the server before saving the result snapshot"
            >
              <Save size={16} /> {saving ? 'Saving…' : 'Save scenario'}
            </button>
            <button
              type="button"
              onClick={explainScenario}
              disabled={explaining || refreshingForecasts || !simulation}
              className="inline-flex items-center gap-2 rounded-xl border border-primary-200 px-4 py-2.5 text-sm font-semibold text-primary-800 hover:bg-primary-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-primary-900 dark:text-primary-200 dark:hover:bg-primary-950/40"
              title="Recalculates on the server and asks the configured Groq or Gemini provider to explain those results"
            >
              {explaining ? <span className="h-4 w-4 animate-spin motion-reduce:animate-none rounded-full border-2 border-primary-700 border-t-transparent" /> : <TrendingUp size={16} />}
              {explaining ? 'Explaining…' : 'Explain with AI'}
            </button>
          </div>
        </div>

        <aside className="rounded-2xl border border-primary-100 bg-gradient-to-br from-primary-50 to-white p-5 dark:border-primary-900/50 dark:from-primary-950/40 dark:to-slate-900">
          <div className="flex items-center gap-2 text-primary-800 dark:text-primary-200"><Boxes size={18} /><h2 className="font-semibold">Compare saved scenarios</h2></div>
          <p className="mt-2 text-sm text-gray-600 dark:text-slate-400">Saved results are snapshots tied to your account. Choose one to compare its revenue and profit with the current run.</p>
          <label htmlFor="scenario-compare" className="mt-4 block text-xs font-semibold text-gray-600 dark:text-slate-300">Comparison scenario</label>
          <select
            id="scenario-compare"
            value={comparisonId}
            onChange={(event) => setComparisonId(event.target.value)}
            className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm focus:border-primary-600 focus:outline-none focus:ring-2 focus:ring-primary-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          >
            <option value="">No saved comparison</option>
            {savedScenarios.map((saved) => <option value={saved.id} key={saved.id}>{saved.name}</option>)}
          </select>
          {selectedComparison && (
            <div className="mt-4 rounded-xl border border-primary-100 bg-white/80 p-3 text-xs dark:border-primary-900/50 dark:bg-slate-900/70">
              <p className="font-semibold text-gray-800 dark:text-slate-200">{selectedComparison.name}</p>
              <p className="mt-1 text-gray-500 dark:text-slate-400">
                {selectedComparison.configuration?.horizon_days} days · {new Date(selectedComparison.created_at).toLocaleString()}
              </p>
            </div>
          )}
          <div className="mt-5 flex items-start gap-2 rounded-xl bg-white/70 p-3 text-xs leading-relaxed text-gray-600 dark:bg-slate-900/60 dark:text-slate-400">
            <CalendarDays size={16} className="mt-0.5 shrink-0 text-primary-700 dark:text-primary-300" />
            <span>Each run uses the latest stored forecast whose dated daily values cover the full period, current batches, open purchase orders, and supplier lead times.</span>
          </div>
        </aside>
      </section>

      {!simulation && (
        <section className="rounded-2xl border border-dashed border-gray-300 bg-white px-5 py-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <TrendingUp className="mx-auto text-gray-400 dark:text-slate-500" size={28} />
          <h2 className="mt-3 font-semibold text-gray-900 dark:text-white">Run a scenario to see inventory projections</h2>
          <p className="mt-1 text-sm text-gray-500 dark:text-slate-400">Select products or a category, set assumptions, and calculate the baseline-to-scenario impact.</p>
        </section>
      )}

      {simulation && baseline && scenario && (
        <>
          {aiExplanation && (
            <section aria-label="AI explanation of verified simulation results" className="rounded-2xl border border-primary-200 bg-primary-50/70 p-5 dark:border-primary-900 dark:bg-primary-950/30">
              <div className="flex items-center gap-2 font-semibold text-primary-900 dark:text-primary-100">
                <TrendingUp size={17} /> AI explanation
              </div>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-gray-700 dark:text-slate-300">{aiExplanation}</p>
              <p className="mt-2 text-[11px] text-gray-500 dark:text-slate-400">Qualitative explanation from verified simulation output. The metrics above remain authoritative.</p>
            </section>
          )}
          <section aria-label="Scenario metrics" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              icon={Boxes}
              label="Stock · starting → ending"
              value={`${number.format(scenario.starting_stock)} → ${number.format(scenario.projected_ending_stock)}`}
              detail={`Baseline ending ${number.format(baseline.projected_ending_stock)} · change ${signed(scenario.projected_ending_stock - baseline.projected_ending_stock)}`}
            />
            <MetricCard
              icon={ShoppingCart}
              label="Units sold · lost demand"
              value={`${number.format(scenario.expected_units_sold)} · ${number.format(scenario.lost_sales_units)}`}
              detail={`Baseline lost sales ${number.format(baseline.lost_sales_units)} units`}
              tone={scenario.lost_sales_units > 0 ? 'warning' : 'success'}
            />
            <MetricCard
              icon={TrendingUp}
              label="Revenue · gross profit"
              value={`${money.format(scenario.revenue)} · ${money.format(scenario.gross_profit)}`}
              detail={`Vs baseline: revenue ${signed(scenario.revenue - baseline.revenue, money)} · profit ${signed(scenario.gross_profit - baseline.gross_profit, money)}`}
              tone="success"
            />
            <MetricCard
              icon={Clock3}
              label="Stockout days · risk"
              value={`${number.format(scenario.stockout_days)} · ${scenario.stockout_risk}`}
              detail={`${scenario.products_at_high_risk} products with projected unmet demand`}
              tone={scenario.stockout_risk === 'high' ? 'danger' : 'warning'}
            />
            <MetricCard
              icon={Boxes}
              label="Inventory value · turnover"
              value={`${money.format(scenario.ending_inventory_value)} · ${scenario.inventory_turnover === null ? 'Unavailable' : number.format(scenario.inventory_turnover)}`}
              detail={`Baseline value ${money.format(baseline.ending_inventory_value)} · turnover over ${simulation.horizon_days} days`}
            />
            <MetricCard
              icon={AlertTriangle}
              label="Expiry wastage · overstock"
              value={`${number.format(scenario.expiry_wastage_quantity)} · ${scenario.overstock_quantity === null ? 'Unavailable' : number.format(scenario.overstock_quantity)}`}
              detail={`Wastage value ${money.format(scenario.expiry_wastage_value)} · baseline wastage ${number.format(baseline.expiry_wastage_quantity)}`}
              tone={scenario.expiry_wastage_quantity > 0 ? 'warning' : 'success'}
            />
            <MetricCard
              icon={ShoppingCart}
              label="Recommended order"
              value={scenario.recommended_order_quantity === null ? 'Unavailable' : number.format(scenario.recommended_order_quantity)}
              detail={earliestOrderDate ? `Recommended order date ${earliestOrderDate}` : 'No order date is indicated by this projection'}
              tone={scenario.recommended_order_quantity > 0 ? 'warning' : 'primary'}
            />
            <MetricCard
              icon={ArrowUpRight}
              label="Scenario vs baseline"
              value={`${signed(scenario.gross_profit - baseline.gross_profit, money)} profit`}
              detail={`${signed(scenario.stockout_days - baseline.stockout_days)} stockout days · ${signed(scenario.lost_sales_units - baseline.lost_sales_units)} lost units`}
              tone={scenario.gross_profit >= baseline.gross_profit ? 'success' : 'danger'}
            />
          </section>

          <section className="grid gap-5 xl:grid-cols-2">
            <ChartPanel title="Daily stock projection" description={`Aggregate closing stock over the ${simulation.horizon_days}-day horizon`}>
              <div className="h-72" role="img" aria-label="Line chart comparing baseline and scenario daily stock">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trendData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} width={48} />
                    <Tooltip contentStyle={getChartTooltip()} />
                    <Legend />
                    <Line type="monotone" dataKey="baselineStock" name="Baseline stock" stroke="#94a3b8" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="scenarioStock" name="Scenario stock" stroke="#176b58" strokeWidth={2.5} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </ChartPanel>
            <ChartPanel title="Baseline vs scenario demand" description="Daily forecast demand after the demand-change assumption">
              <div className="h-72" role="img" aria-label="Line chart comparing baseline and scenario demand">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trendData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} width={48} />
                    <Tooltip contentStyle={getChartTooltip()} />
                    <Legend />
                    <Line type="monotone" dataKey="baselineDemand" name="Baseline demand" stroke="#94a3b8" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="scenarioDemand" name="Scenario demand" stroke="#d97745" strokeWidth={2.5} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </ChartPanel>
            <ChartPanel title="Revenue and gross profit" description={selectedComparison ? `Saved comparison: ${selectedComparison.name}` : 'Calculated from projected units sold, product price, discount, and batch cost'}>
              <div className="h-72" role="img" aria-label="Bar chart comparing revenue and gross profit">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={revenueComparison} margin={{ top: 8, right: 12, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} tickFormatter={(value) => `₹${number.format(value)}`} width={64} />
                    <Tooltip contentStyle={getChartTooltip()} formatter={(value) => money.format(Number(value))} />
                    <Legend />
                    <Bar dataKey="baseline" name="Baseline" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="scenario" name="Current scenario" fill="#176b58" radius={[4, 4, 0, 0]} />
                    {selectedComparison && <Bar dataKey="savedScenario" name={selectedComparison.name} fill="#d97745" radius={[4, 4, 0, 0]} />}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </ChartPanel>
            <ChartPanel title="Stockout and replenishment timeline" description="Expected incoming units and the number of selected products with unfulfilled demand each day">
              <div className="h-72" role="img" aria-label="Chart showing deliveries and stockout products by day">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={deliveryData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis yAxisId="units" tick={{ fontSize: 11 }} width={48} />
                    <YAxis yAxisId="products" orientation="right" tick={{ fontSize: 11 }} allowDecimals={false} width={42} />
                    <Tooltip contentStyle={getChartTooltip()} />
                    <Legend />
                    <Bar yAxisId="units" dataKey="deliveries" name="Incoming deliveries" fill="#2f8f83" radius={[4, 4, 0, 0]} />
                    <Line yAxisId="products" dataKey="stockoutProducts" name="Products with stockout" stroke="#ef4444" strokeWidth={2.5} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </ChartPanel>
          </section>

          <section className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <ChartPanel title="Category risk ranking" description="Sorted by actual projected stockout days, then expiry wastage units">
              <div className="h-72" role="img" aria-label="Category risk ranking chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={riskByCategory} layout="vertical" margin={{ top: 4, right: 12, left: 10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 11 }} />
                    <YAxis type="category" dataKey="category" width={100} tick={{ fontSize: 11 }} />
                    <Tooltip contentStyle={getChartTooltip()} />
                    <Legend />
                    <Bar dataKey="stockoutDays" name="Stockout days" fill="#ef4444" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="wastage" name="Expiry / wastage units" fill="#d97745" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </ChartPanel>

            <ChartPanel title="Product risk details" description="Risk labels are based on simulated stockouts and expiry, not probabilities">
              <div className="max-h-72 overflow-auto">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead className="sticky top-0 bg-gray-50 text-gray-500 dark:bg-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Product</th>
                      <th className="px-3 py-2 font-semibold">Risk</th>
                      <th className="px-3 py-2 font-semibold">Lost units</th>
                      <th className="px-3 py-2 font-semibold">Expiry</th>
                      <th className="px-3 py-2 font-semibold">Order qty / date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                    {productRisk.map((item) => (
                      <tr key={item.product_id}>
                        <td className="px-3 py-2.5">
                          <span className="block font-medium text-gray-800 dark:text-slate-200">{item.product_name}</span>
                          <span className="text-gray-500 dark:text-slate-400">{item.category}</span>
                        </td>
                        <td className="px-3 py-2.5 capitalize">{item.scenario.stockout_risk}</td>
                        <td className="px-3 py-2.5">{number.format(item.scenario.lost_sales_units)}</td>
                        <td className="px-3 py-2.5">{number.format(item.scenario.expiry_wastage_quantity)}</td>
                        <td className="px-3 py-2.5">
                          {item.scenario.recommended_order_quantity === null ? 'Unavailable' : number.format(item.scenario.recommended_order_quantity)}
                          {item.scenario.recommended_order_date ? ` · ${item.scenario.recommended_order_date}` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ChartPanel>
          </section>
          <p className="flex items-start gap-2 text-xs leading-relaxed text-gray-500 dark:text-slate-400">
            <ArrowDownRight size={14} className="mt-0.5 shrink-0" />
            Results are projections from stored forecast values, not probabilities. Any product lacking a current forecast, supplier lead time, or consistent batch balance is reported as unavailable instead of receiving an invented value.
          </p>
        </>
      )}
    </main>
  )
}

export default InventorySimulator
