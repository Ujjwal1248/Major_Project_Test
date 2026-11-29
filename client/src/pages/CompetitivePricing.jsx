import { useEffect, useState } from 'react'
import { ExternalLink, RefreshCw, Search } from 'lucide-react'
import { useParams } from 'react-router-dom'
import api from '../api/axios'

function CompetitivePricing() {
  const { productId: routeProductId } = useParams()
  const [products, setProducts] = useState([])
  const [productId, setProductId] = useState(routeProductId || '')
  const [product, setProduct] = useState(null)
  const [results, setResults] = useState([])
  const [currentPrice, setCurrentPrice] = useState(null)
  const [selectedPrice, setSelectedPrice] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState(null)
  const platforms = ['Amazon', 'Flipkart', 'Blinkit', 'Zepto', 'Swiggy Instamart']
  const [selectedPlatforms, setSelectedPlatforms] = useState(platforms)

  useEffect(() => {
    if (routeProductId) return
    api.get('/products', { params: { page: 1, limit: 100 } })
      .then(response => setProducts(response.data?.products || []))
      .catch(() => setMessage({ type: 'error', text: 'Could not load products.' }))
  }, [routeProductId])

  const searchPrices = async () => {
    if (!productId) return setMessage({ type: 'error', text: 'Select a product first.' })
    setProduct(null)
    setResults([])
    setCurrentPrice(null)
    setSelectedPrice('')
    setLoading(true)
    setMessage(null)
    try {
      const { data } = await api.get(`/competitive-pricing/${productId}/search`, {
        params: { platforms: selectedPlatforms.join(',') }
      })
      setProduct(data.product)
      setResults(data.results || [])
      setCurrentPrice(Number(data.product.selling_price))
      setSelectedPrice(data.lowestPrice === null ? '' : String(data.lowestPrice))
      setMessage({ type: data.results?.length ? 'success' : 'warning', text: data.results?.length ? `Found ${data.results.length} verified result(s) from ${selectedPlatforms.join(', ')}.` : 'No relevant verified results were returned for the selected platforms.' })
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Price search failed.' })
      setResults([])
    } finally { setLoading(false) }
  }

  const togglePlatform = (platform) => {
    setSelectedPlatforms(current => current.includes(platform)
      ? current.filter(item => item !== platform)
      : [...current, platform])
  }

  const changePrice = async () => {
    const price = Number(selectedPrice)
    if (!Number.isFinite(price) || price < 0) return setMessage({ type: 'error', text: 'Enter a valid non-negative price.' })
    if (!window.confirm(`Change ${product?.name} selling price to ₹${price.toLocaleString()}?`)) return
    try {
      await api.patch(`/competitive-pricing/${productId}/price`, { sellingPrice: price })
      setCurrentPrice(price)
      setMessage({ type: 'success', text: 'Product price updated successfully.' })
    } catch (error) {
      setMessage({ type: 'error', text: error.response?.data?.message || 'Price update failed.' })
    }
  }

  const money = value => `₹${Number(value || 0).toLocaleString()}`
  return (
    <div className="space-y-6 p-6 lg:p-8">
      <div className="page-header"><div><h1 className="page-title">Competitive Pricing</h1><p className="page-subtitle">Compare verified Apify results from Amazon, Flipkart, Blinkit, Zepto, and Swiggy Instamart.</p></div></div>
      <div className="card p-5 flex flex-wrap items-center gap-3">
        <Search size={18} className="text-gray-400" />
        <select className="input flex-1 min-w-[240px]" value={productId} onChange={event => setProductId(event.target.value)}><option value="">Select a product</option>{products.map(item => <option key={item.id} value={item.id}>{item.name}{item.brand ? ` — ${item.brand}` : ''}</option>)}</select>
        <button type="button" className="btn-primary" onClick={searchPrices} disabled={loading || !productId || !selectedPlatforms.length}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> {loading ? 'Searching...' : 'Connect / Search Prices'}</button>
      </div>
      <div className="card p-5">
        <p className="mb-3 text-sm font-semibold text-gray-700 dark:text-slate-200">Search these platforms</p>
        <div className="flex flex-wrap gap-4">
          {platforms.map(platform => (
            <label key={platform} className="flex items-center gap-2 text-sm text-gray-600 dark:text-slate-300">
              <input type="checkbox" checked={selectedPlatforms.includes(platform)} onChange={() => togglePlatform(platform)} />
              {platform}
            </label>
          ))}
        </div>
        <p className="mt-3 text-xs text-gray-500 dark:text-slate-400">Only listings with matching brand evidence and product-name terms are shown. Results are limited to four per platform.</p>
      </div>
      {message && <div className={`rounded-lg border px-4 py-3 text-sm ${message.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : message.type === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-red-200 bg-red-50 text-red-800'}`}>{message.text}</div>}
      {product && <div className="card p-5 grid grid-cols-1 md:grid-cols-4 gap-4"><div><p className="text-xs text-gray-500">Product</p><p className="font-semibold">{product.name}</p></div><div><p className="text-xs text-gray-500">Brand / category</p><p>{product.brand || '—'} / {product.category || '—'}</p></div><div><p className="text-xs text-gray-500">Current selling price</p><p className="font-semibold">{money(currentPrice)}</p></div><div><p className="text-xs text-gray-500">Purchase cost</p><p>{money(product.cost_price)}</p></div></div>}
      <div className="card p-6 overflow-x-auto"><h2 className="text-lg font-semibold mb-4">Platform comparison</h2>{!results.length ? <p className="text-sm text-gray-500">No verified Apify prices to display.</p> : <table className="min-w-full text-sm"><thead><tr className="border-b text-left text-xs uppercase text-gray-500"><th className="py-3 pr-4">Platform</th><th className="py-3 pr-4">Product</th><th className="py-3 pr-4">Price</th><th className="py-3 pr-4">Availability</th><th className="py-3 pr-4">Updated</th><th className="py-3">Use</th></tr></thead><tbody>{results.map((item, index) => <tr key={`${item.platform}-${item.productUrl}`} className={`border-b border-gray-100 ${index === 0 ? 'bg-emerald-50' : ''}`}><td className="py-3 pr-4 font-medium">{item.platform}{index === 0 && <span className="ml-2 text-xs text-emerald-700">Lowest</span>}</td><td className="py-3 pr-4"><a className="text-primary-600" href={item.productUrl} target="_blank" rel="noreferrer">{item.productName} <ExternalLink size={11} className="inline" /></a></td><td className="py-3 pr-4 font-semibold">{money(item.price)}</td><td className="py-3 pr-4">{String(item.availability)}</td><td className="py-3 pr-4">{new Date(item.fetchedAt).toLocaleString()}</td><td className="py-3"><button className="btn-secondary text-xs" onClick={() => setSelectedPrice(String(item.price))}>Select price</button></td></tr>)}</tbody></table>}</div>
      {product && <div className="card p-6 flex flex-wrap items-end gap-3"><label className="text-sm font-medium">New selling price<input className="input mt-1" type="number" min="0" step="0.01" value={selectedPrice} onChange={event => setSelectedPrice(event.target.value)} /></label><button className="btn-primary" onClick={changePrice} disabled={!selectedPrice}>Change Price</button><p className="text-xs text-gray-500">Authorized admin/staff users only. Confirmation is required.</p></div>}
    </div>
  )
}

export default CompetitivePricing
