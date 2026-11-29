import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Activity, AlertTriangle, Boxes, Download, PackageSearch,
  RefreshCw, Search, ShieldAlert, Sparkles
} from 'lucide-react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart,
  Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis
} from 'recharts'
import api from '../api/axios'

const money = (value) => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0
}).format(Number(value || 0))
const number = (value) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(Number(value || 0))
const RISK_COLORS = { low: '#10b981', medium: '#f59e0b', high: '#ef4444' }
const REPORT_SECTIONS = [
  { id: 'overview', label: 'Overview', description: 'Key inventory health metrics' },
  { id: 'aging', label: 'Aging & expiry', description: 'Batch age and expiry exposure' },
  { id: 'demand', label: 'Demand & wastage', description: 'Forecast demand and losses' },
  { id: 'products', label: 'Product risk', description: 'Searchable product-level risks' }
]
const PRODUCTS_PER_PAGE = 10
const chartTooltip = {
  contentStyle: { borderRadius: 12, border: '1px solid #dbe3e9', boxShadow: '0 12px 30px rgba(15,23,42,.12)' }
}

function InventoryIntelligence() {
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [riskFilter, setRiskFilter] = useState('all')
  const [sortKey, setSortKey] = useState('risk_level')
  const [sortDirection, setSortDirection] = useState('desc')
  const [disposalBatch, setDisposalBatch] = useState(null)
  const [disposalQuantity, setDisposalQuantity] = useState('')
  const [disposalReason, setDisposalReason] = useState('')
  const [savingDisposal, setSavingDisposal] = useState(false)
  const [activeSection, setActiveSection] = useState('overview')
  const [tablePage, setTablePage] = useState(1)
  const [expiryPage, setExpiryPage] = useState(1)
  const sectionTabRefs = useRef({})
  const [filters, setFilters] = useState({
    category: '',
    supplier_id: '',
    from: '',
    to: '',
    alert_days: 30,
    bucket_first: 30,
    bucket_second: 60,
    bucket_third: 90
  })
  const [appliedFilters, setAppliedFilters] = useState(filters)

  const loadReport = async () => {
    setLoading(true)
    setError('')
    try {
      const { data } = await api.get('/inventory-intelligence/overview', { params: appliedFilters })
      setReport(data)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Could not load inventory intelligence. Check the API connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setLoading(true)
    setError('')
    api.get('/inventory-intelligence/overview', { params: appliedFilters, signal: controller.signal })
      .then(({ data }) => { if (active) setReport(data) })
      .catch((requestError) => {
        if (active && requestError.name !== 'CanceledError') {
          setError(requestError.response?.data?.message || 'Could not load inventory intelligence. Check the API connection and try again.')
        }
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [appliedFilters])

  const tableRows = useMemo(() => {
    const query = search.trim().toLowerCase()
    const rows = (report?.products || []).filter((product) => {
      const matchesQuery = !query || [product.name, product.sku, product.category]
        .some((value) => String(value || '').toLowerCase().includes(query))
      const matchesRisk = riskFilter === 'all' || product.risk_level === riskFilter
      return matchesQuery && matchesRisk
    })
    const riskRank = { low: 0, medium: 1, high: 2 }
    return rows.sort((left, right) => {
      let a = left[sortKey]
      let b = right[sortKey]
      if (sortKey === 'risk_level') {
        a = riskRank[left.risk_level]
        b = riskRank[right.risk_level]
      } else if (typeof a === 'string') {
        a = a.toLowerCase()
        b = String(b || '').toLowerCase()
      } else {
        a = Number(a ?? -1)
        b = Number(b ?? -1)
      }
      const compared = a < b ? -1 : a > b ? 1 : 0
      return sortDirection === 'asc' ? compared : -compared
    })
  }, [report, search, riskFilter, sortKey, sortDirection])
  const tablePageCount = Math.max(1, Math.ceil(tableRows.length / PRODUCTS_PER_PAGE))
  const visibleTableRows = tableRows.slice(
    (tablePage - 1) * PRODUCTS_PER_PAGE,
    tablePage * PRODUCTS_PER_PAGE
  )

  useEffect(() => {
    setTablePage((current) => Math.min(current, tablePageCount))
  }, [tablePageCount])
  const expiryRows = report?.expiry_batches || []
  const expiryPageCount = Math.max(1, Math.ceil(expiryRows.length / PRODUCTS_PER_PAGE))
  const visibleExpiryRows = expiryRows.slice(
    (expiryPage - 1) * PRODUCTS_PER_PAGE,
    expiryPage * PRODUCTS_PER_PAGE
  )

  useEffect(() => {
    setExpiryPage((current) => Math.min(current, expiryPageCount))
  }, [expiryPageCount])

  const wastageTrend = useMemo(() => {
    const months = new Map()
    for (const point of report?.charts?.expiry_timeline || []) {
      const previous = months.get(point.month) || { month: point.month, predicted: 0, actual: 0 }
      previous.predicted += Number(point.value || 0)
      months.set(point.month, previous)
    }
    for (const point of report?.charts?.actual_wastage_by_month || []) {
      const previous = months.get(point.month) || { month: point.month, predicted: 0, actual: 0 }
      previous.actual += Number(point.value || 0)
      months.set(point.month, previous)
    }
    return [...months.values()].sort((left, right) => left.month.localeCompare(right.month))
  }, [report])

  const exportCsv = () => {
    const columns = [
      ['Product', (row) => row.name],
      ['SKU', (row) => row.sku],
      ['Category', (row) => row.category],
      ['Current stock', (row) => row.stock_quantity],
      ['30-day forecast', (row) => row.forecast_demand[30]],
      ['Expected stock after 7 days', (row) => row.expected_remaining_stock[7]],
      ['Expected stock after 15 days', (row) => row.expected_remaining_stock[15]],
      ['Expected stock after 30 days', (row) => row.expected_remaining_stock[30]],
      ['Expected stock after 90 days', (row) => row.expected_remaining_stock[90]],
      ['Oldest stock age (days)', (row) => row.stock_age_days],
      ['Earliest expiry', (row) => row.expiry_date],
      ['Overstock quantity', (row) => row.overstock_quantity],
      ['Potential wastage quantity', (row) => row.potential_wastage_quantity],
      ['Potential wastage value', (row) => row.potential_wastage_value],
      ['Risk', (row) => row.risk_level],
      ['Recommended action', (row) => row.recommendation]
    ]
    const escape = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`
    const contents = [
      columns.map(([label]) => escape(label)).join(','),
      ...tableRows.map((row) => columns.map(([, getValue]) => escape(getValue(row))).join(','))
    ].join('\r\n')
    const url = URL.createObjectURL(new Blob([contents], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'orvix-inventory-intelligence.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  const submitDisposal = async (event) => {
    event.preventDefault()
    setSavingDisposal(true)
    try {
      await api.post(`/inventory-intelligence/batches/${disposalBatch.batch_id}/wastage`, {
        quantity: Number(disposalQuantity),
        reason: disposalReason.trim()
      })
      setDisposalBatch(null)
      setDisposalQuantity('')
      setDisposalReason('')
      await loadReport()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Could not record this wastage adjustment.')
    } finally {
      setSavingDisposal(false)
    }
  }

  const updateFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }))
  const applyFilters = (event) => {
    event.preventDefault()
    setTablePage(1)
    setExpiryPage(1)
    setAppliedFilters({
      ...filters,
      alert_days: Number(filters.alert_days),
      bucket_first: Number(filters.bucket_first),
      bucket_second: Number(filters.bucket_second),
      bucket_third: Number(filters.bucket_third)
    })
  }
  const handleSectionKeyDown = (event, currentIndex) => {
    let nextIndex = currentIndex
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % REPORT_SECTIONS.length
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + REPORT_SECTIONS.length) % REPORT_SECTIONS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = REPORT_SECTIONS.length - 1
    else return
    event.preventDefault()
    const nextSection = REPORT_SECTIONS[nextIndex]
    setActiveSection(nextSection.id)
    sectionTabRefs.current[nextSection.id]?.focus()
  }
  const summary = report?.summary || {}
  const categories = report?.filters?.categories || []
  const suppliers = report?.filters?.suppliers || []
  const bucketEnds = report?.settings?.bucket_ends || { first: 30, second: 60, third: 90 }
  const agingBucketLabels = [
    `0-${bucketEnds.first}`,
    `${bucketEnds.first + 1}-${bucketEnds.second}`,
    `${bucketEnds.second + 1}-${bucketEnds.third}`,
    `${bucketEnds.third + 1}+`
  ]

  return (
    <div className='space-y-6 p-4 md:p-6'>
      <header className='flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between'>
        <div>
          <div className='mb-2 inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300'>
            <Sparkles size={14} /> Inventory intelligence
          </div>
          <h1 className='text-3xl font-bold tracking-tight text-slate-950 dark:text-white'>Inventory health &amp; risk</h1>
          <p className='mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-400'>Batch-level aging, expiry exposure, FEFO stock, and demand-aware purchasing signals from your live store data.</p>
        </div>
        <div className='flex gap-2'>
          <button type='button' onClick={exportCsv} disabled={!tableRows.length} className='inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-dark-card dark:text-slate-200'>
            <Download size={16} /> Export CSV
          </button>
          <button type='button' onClick={loadReport} disabled={loading} className='inline-flex items-center gap-2 rounded-xl bg-primary-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary-700 disabled:opacity-60'>
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>
      </header>

      <form onSubmit={applyFilters} className='grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8 dark:border-slate-800 dark:bg-dark-card'>
        <FilterField label='Category'>
          <select value={filters.category} onChange={(event) => updateFilter('category', event.target.value)} className={fieldClass}>
            <option value=''>All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}
          </select>
        </FilterField>
        <FilterField label='Supplier'>
          <select value={filters.supplier_id} onChange={(event) => updateFilter('supplier_id', event.target.value)} className={fieldClass}>
            <option value=''>All suppliers</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select>
        </FilterField>
        <FilterField label='Received from'><input type='date' value={filters.from} onChange={(event) => updateFilter('from', event.target.value)} className={fieldClass} /></FilterField>
        <FilterField label='Received to'><input type='date' value={filters.to} onChange={(event) => updateFilter('to', event.target.value)} className={fieldClass} /></FilterField>
        <FilterField label='Expiry alert'>
          <select value={filters.alert_days} onChange={(event) => updateFilter('alert_days', event.target.value)} className={fieldClass}>
            {[7, 15, 30].map((days) => <option key={days} value={days}>{days} days</option>)}
          </select>
        </FilterField>
        <FilterField label='Age band 1 (days)'><input type='number' min='1' max='365' value={filters.bucket_first} onChange={(event) => updateFilter('bucket_first', event.target.value)} className={fieldClass} /></FilterField>
        <FilterField label='Age band 2 (days)'><input type='number' min='2' max='730' value={filters.bucket_second} onChange={(event) => updateFilter('bucket_second', event.target.value)} className={fieldClass} /></FilterField>
        <FilterField label='Age band 3 (days)'><input type='number' min='3' max='1095' value={filters.bucket_third} onChange={(event) => updateFilter('bucket_third', event.target.value)} className={fieldClass} /></FilterField>
        <div className='flex items-end sm:col-span-2 lg:col-span-4 xl:col-span-8'>
          <button className='rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300' type='submit'>Apply filters</button>
          <span className='ml-3 self-center text-xs text-slate-500 dark:text-slate-400'>Age bands are non-overlapping; the final band starts after the third value.</span>
        </div>
      </form>

      {error && <div role='alert' className='flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200'>
        <AlertTriangle className='mt-0.5 shrink-0' size={18} /><div className='flex-1'>{error}</div><button type='button' className='font-semibold underline' onClick={loadReport}>Retry</button>
      </div>}

      {loading && !report ? <Loading /> : report && (
        <>
          {summary.untracked_stock_quantity > 0 && !appliedFilters.from && !appliedFilters.to && !appliedFilters.supplier_id && (
            <div role='status' className='rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'>
              {number(summary.untracked_stock_quantity)} unit(s) are not assigned to a batch. Review the stock-adjustment or import workflow before relying on aging totals.
            </div>
          )}
          <div className='flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-dark-card'>
            <div role='tablist' aria-label='Inventory report pages' className='flex gap-2 overflow-x-auto'>
              {REPORT_SECTIONS.map((section, index) => {
                const selected = activeSection === section.id
                return (
                  <button
                    key={section.id}
                    ref={(element) => { sectionTabRefs.current[section.id] = element }}
                    id={`inventory-tab-${section.id}`}
                    type='button'
                    role='tab'
                    aria-selected={selected}
                    aria-controls='inventory-report-panel'
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setActiveSection(section.id)}
                    onKeyDown={(event) => handleSectionKeyDown(event, index)}
                    className={`min-w-max rounded-xl px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                      selected
                        ? 'bg-primary-600 font-semibold text-white'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className='block'>{section.label}</span>
                    <span className={`hidden text-[11px] sm:block ${selected ? 'text-white/80' : 'text-slate-500 dark:text-slate-400'}`}>
                      {section.description}
                    </span>
                  </button>
                )
              })}
            </div>
            <span className='shrink-0 px-2 text-xs font-medium text-slate-500 dark:text-slate-400' aria-live='polite'>
              Page {REPORT_SECTIONS.findIndex((section) => section.id === activeSection) + 1} of {REPORT_SECTIONS.length}
            </span>
          </div>

          <section
            id='inventory-report-panel'
            role='tabpanel'
            aria-labelledby={`inventory-tab-${activeSection}`}
            tabIndex={0}
            className='space-y-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500'
          >
          {activeSection === 'overview' && (
            <>
              <section className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6'>
                <MetricCard title='Total inventory value' value={money(summary.total_inventory_value)} icon={Boxes} tone='emerald' />
                <MetricCard title='Aging inventory value' value={money(summary.aging_inventory_value)} icon={Activity} tone='blue' />
                <MetricCard title='Overstock value' value={money(summary.overstock_value)} icon={PackageSearch} tone='violet' />
                <MetricCard title='Predicted wastage' value={money(summary.predicted_wastage_value)} icon={AlertTriangle} tone='amber' detail={`Actual recorded: ${money(summary.actual_wastage_value)}`} />
                <MetricCard title={`Near expiry · ${report.settings.alert_days}d`} value={`${number(summary.near_expiry_quantity)} units`} icon={AlertTriangle} tone='orange' />
                <MetricCard title='High-risk products' value={number(summary.high_risk_products)} icon={ShieldAlert} tone='red' />
              </section>
              <section className='grid gap-4 xl:grid-cols-2'>
                <Panel title='Overstock risk distribution' subtitle='Product risk classification from coverage, open orders, and expiry exposure.'>
                  <ChartFrame data={report.charts.overstock_risk_distribution}>
                    <PieChart>
                      <Pie data={report.charts.overstock_risk_distribution} dataKey='count' nameKey='risk' innerRadius={62} outerRadius={104} paddingAngle={3}>
                        {report.charts.overstock_risk_distribution.map((entry) => <Cell key={entry.risk} fill={RISK_COLORS[entry.risk]} />)}
                      </Pie>
                      <Tooltip {...chartTooltip} />
                      <Legend formatter={(value) => `${value} risk`} />
                    </PieChart>
                  </ChartFrame>
                </Panel>
              </section>
            </>
          )}

          {activeSection === 'aging' && (
            <>
              <section className='grid gap-4 xl:grid-cols-2'>
                <Panel title='Inventory aging distribution' subtitle='Remaining batch stock, valued at the recorded purchase cost.'>
              <ChartFrame data={report.charts.aging_distribution}>
                <BarChart data={report.charts.aging_distribution} margin={{ top: 10, right: 12, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray='3 3' vertical={false} />
                  <XAxis dataKey='bucket' tick={{ fontSize: 11 }} />
                  <YAxis yAxisId='qty' tick={{ fontSize: 11 }} />
                  <Tooltip {...chartTooltip} formatter={(value, name, item) => name === 'quantity' ? [`${number(value)} units · ${money(item.payload.value)}`, 'Stock'] : [money(value), 'Inventory value']} />
                  <Bar yAxisId='qty' dataKey='quantity' name='quantity' fill='#10b981' radius={[6, 6, 0, 0]} />
                </BarChart>
              </ChartFrame>
              <div className='mt-3 flex flex-wrap gap-2'>{report.charts.aging_distribution.map((item) => <span key={item.bucket} className='rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300'>{item.bucket}d · {money(item.value)}</span>)}</div>
              <div className='mt-4 overflow-x-auto'>
                <table className='w-full min-w-[480px] text-left text-xs'>
                  <thead className='text-slate-500'><tr>{['Category', 'Batch value', ...agingBucketLabels].map((label) => <th key={label} className='px-2 py-2'>{label}</th>)}</tr></thead>
                  <tbody className='divide-y divide-slate-100 dark:divide-slate-800'>
                    {report.charts.category_aging.slice(0, 8).map((category) => <tr key={category.category}>
                      <td className='px-2 py-2 font-semibold text-slate-700 dark:text-slate-200'>{category.category}</td>
                      <td className='px-2 py-2'>{money(category.value)}</td>
                      {agingBucketLabels.map((bucket) => <td key={bucket} className='px-2 py-2'>{money(category.buckets[bucket])}</td>)}
                    </tr>)}
                  </tbody>
                </table>
              </div>
                </Panel>
              </section>
              <section className='grid gap-4 xl:grid-cols-[1.4fr_1fr]'>
                <Panel title='Expiry timeline' subtitle={`Batch expiry exposure and forecasted unsold units within the selected ${report.settings.alert_days}-day alert window.`}>
                  {report.charts.expiry_timeline.length > 0 && <div className='mb-4'>
                    <ChartFrame data={report.charts.expiry_timeline}>
                      <BarChart data={report.charts.expiry_timeline} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray='3 3' vertical={false} />
                        <XAxis dataKey='month' tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 11 }} />
                        <Tooltip {...chartTooltip} formatter={(value) => [`${number(value)} units`, 'Forecast unsold']} />
                        <Bar dataKey='quantity' fill='#f59e0b' radius={[5, 5, 0, 0]} />
                      </BarChart>
                    </ChartFrame>
                  </div>}
                  {expiryRows.length ? <div className='overflow-x-auto'>
                    <table className='w-full min-w-[780px] text-left text-sm'>
                      <thead className='bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/70 dark:text-slate-400'><tr>{['Product / supplier', 'Batch received', 'Expiry', 'On hand', 'Predicted waste', 'Status', 'Action'].map((label) => <th key={label} className='px-4 py-3'>{label}</th>)}</tr></thead>
                      <tbody className='divide-y divide-slate-100 dark:divide-slate-800'>
                        {visibleExpiryRows.map((batch) => (
                          <tr key={batch.batch_id} className='hover:bg-slate-50/80 dark:hover:bg-slate-800/40'>
                            <td className='px-4 py-3'><div className='font-semibold text-slate-900 dark:text-slate-100'>{batch.product_name}</div><div className='text-xs text-slate-500'>{batch.supplier_name || 'Opening / adjusted stock'}</div></td>
                            <td className='px-4 py-3 text-slate-600 dark:text-slate-300'>{new Date(batch.received_at).toLocaleDateString()}</td>
                            <td className='px-4 py-3'>{batch.expiry_date || '—'}{batch.days_until_expiry >= 0 && <div className='text-xs text-slate-500'>{batch.days_until_expiry} days</div>}</td>
                            <td className='px-4 py-3'>{number(batch.quantity)}</td>
                            <td className='px-4 py-3 font-semibold'>{number(batch.predicted_wastage_quantity)} · {money(batch.predicted_wastage_value)}</td>
                            <td className='px-4 py-3'><RiskBadge risk={batch.status === 'expired' ? 'high' : batch.status === 'near_expiry' ? 'medium' : 'low'} label={batch.status.replace('_', ' ')} /></td>
                            <td className='px-4 py-3'>{batch.quantity > 0 && <button type='button' onClick={() => { setDisposalBatch(batch); setDisposalQuantity(String(batch.quantity)); setDisposalReason(batch.status === 'expired' ? 'Expired stock' : '') }} className='rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300'>Record actual waste</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div> : <EmptyState text='No expiry-dated batches match these filters.' />}
                  <Pagination
                    page={expiryPage}
                    pageCount={expiryPageCount}
                    total={expiryRows.length}
                    pageSize={PRODUCTS_PER_PAGE}
                    onPageChange={setExpiryPage}
                    label='expiry batches'
                  />
                </Panel>
                <Panel title='Slow-moving products' subtitle='In-stock products with no recorded sales in the last 30 days and stock above their reorder level.'>
                  <div className='space-y-2'>
                    {(report.products.filter((product) => product.slow_moving).slice(0, 8)).map((product) => (
                      <div key={product.id} className='flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3 dark:border-slate-800'>
                        <div className='min-w-0'><p className='truncate text-sm font-semibold text-slate-900 dark:text-slate-100'>{product.name}</p><p className='text-xs text-slate-500'>{product.category} · {product.stock_quantity} units · age {product.stock_age_days ?? '—'}d</p></div>
                        <div className='text-right'><p className='text-sm font-bold text-amber-700 dark:text-amber-300'>{money(product.inventory_value)}</p><p className='text-xs text-slate-500'>at purchase cost</p></div>
                      </div>
                    ))}
                    {!report.products.some((product) => product.slow_moving) && <EmptyState text='No slow-moving products found in this view.' />}
                  </div>
                  <p className='mt-4 rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'>Recommendations are advisory. Review discounts and incoming supplier orders with an authorized staff member; Orvix does not change prices or place orders automatically.</p>
                </Panel>
              </section>
            </>
          )}

          {activeSection === 'demand' && (
            <section className='grid gap-4 xl:grid-cols-2'>
            <Panel title='Predicted vs recorded wastage' subtitle='Forecasted loss uses current batch expiry and demand; actual loss is recorded separately.'>
              <ChartFrame data={wastageTrend}>
                <AreaChart data={wastageTrend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray='3 3' vertical={false} />
                  <XAxis dataKey='month' tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip {...chartTooltip} formatter={(value) => money(value)} />
                  <Legend />
                  <Area type='monotone' dataKey='predicted' name='Predicted wastage' stroke='#f59e0b' fill='#f59e0b' fillOpacity={0.18} />
                  <Area type='monotone' dataKey='actual' name='Actual recorded wastage' stroke='#ef4444' fill='#ef4444' fillOpacity={0.10} />
                </AreaChart>
              </ChartFrame>
            </Panel>
            <Panel title='Demand versus available stock' subtitle='Thirty-day saved forecast when available, otherwise weighted recent sales history.'>
              <ChartFrame data={report.charts.demand_vs_stock}>
                <BarChart data={report.charts.demand_vs_stock} margin={{ top: 8, right: 8, left: 0, bottom: 36 }}>
                  <CartesianGrid strokeDasharray='3 3' vertical={false} />
                  <XAxis dataKey='product' angle={-22} textAnchor='end' interval={0} height={56} tick={{ fontSize: 9 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip {...chartTooltip} />
                  <Legend />
                  <Bar dataKey='stock' name='Available stock' fill='#0f766e' radius={[4, 4, 0, 0]} />
                  <Bar dataKey='demand' name='Forecast demand' fill='#6366f1' radius={[4, 4, 0, 0]} />
                </BarChart>
              </ChartFrame>
            </Panel>
            </section>
          )}

          {activeSection === 'products' && <Panel title='Product risk register' subtitle='Search, sort, filter, and export the live product-level risk analysis.'>
            <div className='mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
              <label className='relative block w-full sm:max-w-sm'>
                <Search size={16} className='absolute left-3 top-3 text-slate-400' />
                <input aria-label='Search risk products' value={search} onChange={(event) => { setSearch(event.target.value); setTablePage(1) }} placeholder='Search product, SKU, category' className={`${fieldClass} pl-9`} />
              </label>
              <div className='flex gap-2'>
                <select aria-label='Risk filter' value={riskFilter} onChange={(event) => { setRiskFilter(event.target.value); setTablePage(1) }} className={fieldClass}>
                  <option value='all'>All risk levels</option><option value='high'>High risk</option><option value='medium'>Medium risk</option><option value='low'>Low risk</option>
                </select>
                <select aria-label='Sort risk table' value={`${sortKey}:${sortDirection}`} onChange={(event) => {
                  const [key, direction] = event.target.value.split(':')
                  setSortKey(key); setSortDirection(direction); setTablePage(1)
                }} className={fieldClass}>
                  <option value='risk_level:desc'>Sort: highest risk</option><option value='overstock_value:desc'>Sort: overstock value</option><option value='potential_wastage_value:desc'>Sort: predicted wastage</option><option value='stock_age_days:desc'>Sort: oldest stock</option><option value='name:asc'>Sort: product name</option><option value='stock_quantity:desc'>Sort: current stock</option>
                </select>
              </div>
            </div>
            {tableRows.length ? <div className='overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800'>
              <table className='w-full min-w-[1450px] text-left text-sm'>
                <thead className='bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-800/70 dark:text-slate-400'>
                  <tr>{['Product', 'Stock', 'Forecast 30d', 'Expected 7 / 15 / 30 / 90d', 'Age', 'Aged value', 'Expiry', 'Overstock', 'Predicted waste', 'Risk', 'Recommended action'].map((label) => <th key={label} className='px-3 py-3'>{label}</th>)}</tr>
                </thead>
                <tbody className='divide-y divide-slate-100 dark:divide-slate-800'>
                  {visibleTableRows.map((product) => (
                    <tr key={product.id} className='align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/30'>
                      <td className='px-3 py-3'><div className='font-semibold text-slate-900 dark:text-slate-100'>{product.name}</div><div className='text-xs text-slate-500'>{product.sku || 'No SKU'} · {product.category}</div></td>
                      <td className='px-3 py-3 font-semibold'>{number(product.stock_quantity)}</td>
                      <td className='px-3 py-3'>{number(product.forecast_demand[30])}<div className='text-[11px] text-slate-500'>{product.forecast_source === 'weighted_sales_history' ? 'sales history' : 'saved ML forecast'}</div></td>
                      <td className='px-3 py-3'>{[7, 15, 30, 90].map((days) => <span key={days} className='mr-1 inline-block rounded-md bg-slate-100 px-1.5 py-1 text-xs dark:bg-slate-800'>{number(product.expected_remaining_stock[days])}</span>)}</td>
                      <td className='px-3 py-3'>{product.stock_age_days == null ? '—' : `${product.stock_age_days}d`}</td>
                      <td className='px-3 py-3'>{money(product.aging_inventory_value)}</td>
                      <td className='px-3 py-3'>{product.expiry_date || '—'}</td>
                      <td className='px-3 py-3'><div className='font-semibold'>{number(product.overstock_quantity)} units</div><div className='text-xs text-slate-500'>{money(product.overstock_value)}</div></td>
                      <td className='px-3 py-3'><div className='font-semibold'>{number(product.potential_wastage_quantity)} units</div><div className='text-xs text-slate-500'>{money(product.potential_wastage_value)}</div></td>
                      <td className='px-3 py-3'><RiskBadge risk={product.risk_level} /></td>
                      <td className='max-w-[260px] whitespace-normal px-3 py-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300'>{product.recommendation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div> : <EmptyState text='No products match this search and risk filter.' />}
            <Pagination
              page={tablePage}
              pageCount={tablePageCount}
              total={tableRows.length}
              pageSize={PRODUCTS_PER_PAGE}
              onPageChange={setTablePage}
              label='products'
            />
            <p className='mt-3 text-xs text-slate-500'>Expected stock is capped at zero where forecast demand exceeds available stock. Forecast demand uses saved model output where available and weighted 30/60-day sales history as a fallback.</p>
          </Panel>}
          </section>
        </>
      )}

      {disposalBatch && <div className='fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/55 p-4' role='presentation' onMouseDown={(event) => { if (event.target === event.currentTarget && !savingDisposal) setDisposalBatch(null) }}>
        <form role='dialog' aria-modal='true' aria-labelledby='wastage-title' onSubmit={submitDisposal} className='w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-2xl dark:bg-dark-card'>
          <div><h2 id='wastage-title' className='text-xl font-bold text-slate-900 dark:text-white'>Record actual wastage</h2><p className='mt-1 text-sm text-slate-500'>{disposalBatch.product_name} · batch expires {disposalBatch.expiry_date}</p></div>
          <p className='rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'>This records a physical write-off and reduces both the batch and product stock. Predicted wastage is not changed into actual wastage until you confirm.</p>
          <FilterField label={`Quantity to write off (up to ${disposalBatch.quantity})`}><input required type='number' min='1' max={disposalBatch.quantity} step='1' value={disposalQuantity} onChange={(event) => setDisposalQuantity(event.target.value)} className={fieldClass} /></FilterField>
          <FilterField label='Reason'><input required maxLength='500' value={disposalReason} onChange={(event) => setDisposalReason(event.target.value)} placeholder='Expired, damaged, or other reason' className={fieldClass} /></FilterField>
          <div className='flex justify-end gap-2'><button type='button' disabled={savingDisposal} onClick={() => setDisposalBatch(null)} className='rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold dark:border-slate-700'>Cancel</button><button disabled={savingDisposal} className='rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60'>{savingDisposal ? 'Saving…' : 'Record write-off'}</button></div>
        </form>
      </div>}
    </div>
  )
}

const fieldClass = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'

function FilterField({ label, children }) {
  return <label className='block min-w-0 space-y-1 text-xs font-medium text-slate-500 dark:text-slate-400'><span>{label}</span>{children}</label>
}

function MetricCard({ title, value, icon: Icon, tone, detail }) {
  const tones = {
    emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
    blue: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300',
    violet: 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
    orange: 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300',
    red: 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
  }
  return <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className='rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-dark-card'>
    <div className='flex items-start justify-between gap-2'><p className='text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400'>{title}</p><span className={`rounded-xl p-2 ${tones[tone]}`}><Icon size={18} /></span></div>
    <p className='mt-3 text-2xl font-bold tracking-tight text-slate-900 dark:text-white'>{value}</p>{detail && <p className='mt-1 text-xs text-slate-500'>{detail}</p>}
  </motion.div>
}

function Panel({ title, subtitle, children }) {
  return <section className='min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 dark:border-slate-800 dark:bg-dark-card'>
    <div className='mb-4'><h2 className='font-semibold text-slate-900 dark:text-slate-100'>{title}</h2><p className='mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400'>{subtitle}</p></div>{children}
  </section>
}

function ChartFrame({ data, children }) {
  return data?.length ? <div className='h-[280px] w-full min-w-0'><ResponsiveContainer width='100%' height='100%'>{children}</ResponsiveContainer></div> : <EmptyState text='Not enough inventory data for this chart yet.' />
}

function RiskBadge({ risk, label }) {
  const style = {
    high: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300',
    medium: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    low: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
  }[risk] || 'bg-slate-100 text-slate-700'
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold uppercase ${style}`}>{label || `${risk} risk`}</span>
}

function EmptyState({ text }) {
  return <div className='flex min-h-[100px] items-center justify-center rounded-xl border border-dashed border-slate-200 px-4 text-center text-sm text-slate-500 dark:border-slate-700'>{text}</div>
}

function Pagination({ page, pageCount, total, pageSize, onPageChange, label }) {
  if (total <= pageSize) return null
  const firstItem = (page - 1) * pageSize + 1
  const lastItem = Math.min(page * pageSize, total)
  return (
    <nav aria-label={`${label} pagination`} className='mt-4 flex flex-col gap-3 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between dark:text-slate-400'>
      <p aria-live='polite'>Showing {firstItem}-{lastItem} of {total} {label}</p>
      <div className='flex items-center gap-2'>
        <button
          type='button'
          disabled={page === 1}
          onClick={() => onPageChange(page - 1)}
          className='rounded-lg border border-slate-200 px-3 py-2 font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-200'
        >
          Previous
        </button>
        <span aria-current='page' className='min-w-[5rem] text-center'>Page {page} of {pageCount}</span>
        <button
          type='button'
          disabled={page === pageCount}
          onClick={() => onPageChange(page + 1)}
          className='rounded-lg border border-slate-200 px-3 py-2 font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-200'
        >
          Next
        </button>
      </div>
    </nav>
  )
}

function Loading() {
  return <div className='flex min-h-[320px] items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white text-sm text-slate-500 dark:border-slate-800 dark:bg-dark-card'><RefreshCw className='animate-spin text-primary-600' size={18} />Calculating batch aging and demand risk…</div>
}

export default InventoryIntelligence
