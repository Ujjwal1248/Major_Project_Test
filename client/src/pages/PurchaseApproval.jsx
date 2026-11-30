import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Check, ClipboardList, RefreshCw, X } from 'lucide-react'
import api from '../api/axios'
import { useToast } from '../components/Toast'
import { TableSkeleton } from '../components/PageSkeleton'

const money = value => `₹${Number(value || 0).toFixed(2)}`

function PurchaseApproval() {
  const toast = useToast()
  const toastRef = useRef(toast)
  const [requests, setRequests] = useState([])
  const [statusFilter, setStatusFilter] = useState('pending')
  const [loading, setLoading] = useState(true)
  const [workingId, setWorkingId] = useState(null)

  const fetchRequests = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.get('/purchase-requests', {
        params: statusFilter ? { status: statusFilter } : {}
      })
      setRequests(response.data.requests || [])
    } catch (error) {
      toastRef.current.error(error.response?.data?.message || 'Failed to load purchase requests')
    } finally {
      setLoading(false)
    }
  }, [statusFilter])

  useEffect(() => {
    fetchRequests()
  }, [fetchRequests])

  const updateRequest = async (request, action) => {
    setWorkingId(request.id)
    try {
      await api.patch(`/purchase-requests/${request.id}/${action}`)
      toast.success(
        action === 'approve'
          ? 'Purchase approved and stock reserved'
          : action === 'reject'
            ? 'Purchase request rejected'
            : 'Approval cancelled and stock released'
      )
      await fetchRequests()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Could not update purchase request')
    } finally {
      setWorkingId(null)
    }
  }

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <ClipboardList className="h-4 w-4" />
            <span>Customer orders</span>
          </div>
          <h1 className="mt-1 text-3xl font-semibold text-slate-900 dark:text-slate-100">Purchase approvals</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Approve customer requests here. Approval reserves stock; payment is completed by the customer afterward.
          </p>
        </div>
        <div className="flex gap-2">
          <select
            value={statusFilter}
            onChange={event => setStatusFilter(event.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            aria-label="Filter purchase requests"
          >
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="paid">Paid</option>
            <option value="rejected">Rejected</option>
            <option value="">All statuses</option>
          </select>
          <button
            type="button"
            onClick={fetchRequests}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </header>

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <TableSkeleton rows={5} columns={5} />
        </div>
      ) : requests.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <ClipboardList className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-3 font-medium text-slate-700 dark:text-slate-200">No purchase requests found</p>
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map(request => (
            <section key={request.id} className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-semibold text-slate-900 dark:text-slate-100">
                      Request #{request.id} · {request.customer_name}
                    </h2>
                    <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {request.status}
                    </span>
                    <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs capitalize text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                      Payment: {request.payment_status}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-500">
                    {request.account_email || request.customer_email || 'Customer'} · {new Date(request.created_at).toLocaleString()}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {request.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        disabled={workingId === request.id}
                        onClick={() => updateRequest(request, 'approve')}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={workingId === request.id}
                        onClick={() => updateRequest(request, 'reject')}
                        className="inline-flex items-center gap-2 rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300"
                      >
                        <X className="h-4 w-4" />
                        Reject
                      </button>
                    </>
                  )}
                  {request.status === 'approved' && !request.razorpay_order_id && (
                    <button
                      type="button"
                      disabled={workingId === request.id}
                      onClick={() => updateRequest(request, 'cancel')}
                      className="rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300"
                    >
                      Cancel approval
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[420px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500 dark:border-slate-800">
                      <th className="py-2 pr-3">Product</th>
                      <th className="py-2 px-3 text-right">Qty</th>
                      <th className="py-2 px-3 text-right">Unit price</th>
                      <th className="py-2 pl-3 text-right">Line total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(request.items || []).map(item => (
                      <tr key={item.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                        <td className="py-2 pr-3 text-slate-800 dark:text-slate-200">
                          {item.name}
                          {item.sku && <span className="ml-2 text-xs text-slate-500">{item.sku}</span>}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-600 dark:text-slate-400">{item.quantity}</td>
                        <td className="py-2 px-3 text-right text-slate-600 dark:text-slate-400">{money(item.unitPrice)}</td>
                        <td className="py-2 pl-3 text-right font-medium text-slate-800 dark:text-slate-200">{money(item.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3} className="pt-3 text-right font-semibold text-slate-700 dark:text-slate-300">Total including GST</td>
                      <td className="pt-3 pl-3 text-right font-semibold text-slate-900 dark:text-slate-100">{money(request.total)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </motion.div>
  )
}

export default PurchaseApproval
