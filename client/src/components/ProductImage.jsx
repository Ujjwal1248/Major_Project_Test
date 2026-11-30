import { useState } from 'react'
import { Package } from 'lucide-react'
import { getExternalImageUrl } from '../config'
import { getProductImageUrl } from '../productImageUrls'

export default function ProductImage({
  src,
  product,
  alt = '',
  className = 'h-full w-full object-contain',
  fallbackClassName = 'flex h-full w-full items-center justify-center',
  iconClassName = 'h-10 w-10 text-gray-300 dark:text-slate-500',
  loading = 'lazy'
}) {
  const imageUrl = getExternalImageUrl(src) || getExternalImageUrl(getProductImageUrl(product))
  const [failedUrl, setFailedUrl] = useState(null)

  if (!imageUrl || failedUrl === imageUrl) {
    return (
      <div className={fallbackClassName} role="img" aria-label={alt || 'Product image unavailable'}>
        <Package className={iconClassName} aria-hidden="true" />
      </div>
    )
  }

  return (
    <img
      src={imageUrl}
      alt={alt}
      className={className}
      loading={loading}
      decoding="async"
      onError={() => setFailedUrl(imageUrl)}
    />
  )
}
