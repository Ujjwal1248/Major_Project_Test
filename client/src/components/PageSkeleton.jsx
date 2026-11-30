export function PageSkeleton({ compact = false }) {
  if (compact) {
    return (
      <div className="flex min-h-[65vh] items-center justify-center px-4" role="status" aria-label="Loading page">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-gray-200 bg-white p-8 dark:border-slate-700 dark:bg-slate-800">
          <div className="skeleton mx-auto h-12 w-40" />
          <div className="skeleton h-8 w-3/4" />
          <div className="skeleton h-12 w-full" />
          <div className="skeleton h-12 w-full" />
          <div className="skeleton h-11 w-full" />
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-[65vh] space-y-6 p-1" role="status" aria-label="Loading page">
      <div className="space-y-6" aria-hidden="true">
        <div className="space-y-2">
          <div className="skeleton h-8 w-48" />
          <div className="skeleton h-4 w-64 max-w-full" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
              <div className="skeleton h-4 w-2/5" />
              <div className="skeleton h-8 w-3/5" />
              <div className="skeleton h-3 w-1/3" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
              <div className="skeleton h-5 w-2/5" />
              <div className="skeleton h-56 w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function TableSkeleton({ rows = 5, columns = 4 }) {
  return (
    <div className="space-y-4 py-4" role="status" aria-label="Loading data">
      <div className="flex gap-4" aria-hidden="true">
        {Array.from({ length: columns }, (_, index) => (
          <div key={`header-${index}`} className="skeleton h-4 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div key={`row-${row}`} className="flex gap-4" aria-hidden="true">
          {Array.from({ length: columns }, (_, column) => (
            <div key={`cell-${row}-${column}`} className="skeleton h-5 flex-1" />
          ))}
        </div>
      ))}
    </div>
  )
}

export function CardGridSkeleton({ count = 6 }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3" role="status" aria-label="Loading products">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="skeleton h-40 rounded-none" aria-hidden="true" />
          <div className="space-y-3 p-4" aria-hidden="true">
            <div className="skeleton h-5 w-3/4" />
            <div className="skeleton h-4 w-1/2" />
            <div className="skeleton h-9 w-2/5" />
          </div>
        </div>
      ))}
    </div>
  )
}
