import { useEffect, useRef, useState } from 'react'
import { Camera, X } from 'lucide-react'

function BarcodeScanner({ onDetected, label = 'Scan barcode' }) {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const timerRef = useRef(null)
  const [isOpen, setIsOpen] = useState(false)
  const [manualCode, setManualCode] = useState('')
  const [error, setError] = useState('')

  const stopCamera = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    setIsOpen(false)
  }

  const detect = async () => {
    if (!videoRef.current || !streamRef.current || !('BarcodeDetector' in window)) return
    try {
      const detector = new window.BarcodeDetector()
      const codes = await detector.detect(videoRef.current)
      if (codes.length > 0 && codes[0].rawValue) {
        onDetected(codes[0].rawValue)
        stopCamera()
        return
      }
    } catch (scanError) {
      setError(scanError.message || 'Unable to read this barcode.')
    }
    timerRef.current = window.setTimeout(detect, 250)
  }

  const startCamera = async () => {
    setError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera access is not available in this browser. Enter the code manually.')
      return
    }
    if (!('BarcodeDetector' in window)) {
      setError('Barcode scanning is not supported in this browser. Enter the code manually.')
      return
    }
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      })
      setIsOpen(true)
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = streamRef.current
          videoRef.current.play()
          detect()
        }
      }, 0)
    } catch (cameraError) {
      setError(cameraError.name === 'NotAllowedError'
        ? 'Camera permission was denied. Enter the code manually or allow camera access.'
        : 'Could not open the camera. Enter the code manually.')
    }
  }

  useEffect(() => () => stopCamera(), [])

  const submitManualCode = (event) => {
    event.preventDefault()
    const code = manualCode.trim()
    if (!code) return
    onDetected(code)
    setManualCode('')
    stopCamera()
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button type="button" onClick={isOpen ? stopCamera : startCamera} className="btn btn-secondary flex items-center gap-2">
          {isOpen ? <X className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
          {isOpen ? 'Close scanner' : label}
        </button>
        <form onSubmit={submitManualCode} className="flex flex-1 gap-2">
          <input
            value={manualCode}
            onChange={(event) => setManualCode(event.target.value)}
            className="input flex-1"
            placeholder="Enter or scan product code"
            aria-label="Product barcode or SKU"
          />
          <button type="submit" className="btn btn-primary">Use code</button>
        </form>
      </div>
      {isOpen && (
        <div className="overflow-hidden rounded-xl border border-slate-300 bg-black">
          <video ref={videoRef} className="h-48 w-full object-cover" muted playsInline />
          <p className="px-3 py-2 text-center text-xs text-white">Point the rear camera at a barcode.</p>
        </div>
      )}
      {error && <p className="text-sm text-amber-600">{error}</p>}
    </div>
  )
}

export default BarcodeScanner
