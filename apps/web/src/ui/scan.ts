type Read = (v: HTMLVideoElement) => Promise<string | null>;
type Detector = { new (o: { formats: string[] }): { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> }; getSupportedFormats(): Promise<string[]> };
let reader: Promise<Read> | null = null;
/** The browser's own QR reader where there is one, otherwise jsQR, which is only downloaded then. */
const getReader = () => (reader ??= (async (): Promise<Read> => {
  const D = (globalThis as { BarcodeDetector?: Detector }).BarcodeDetector;
  if (D && (await D.getSupportedFormats().catch(() => [] as string[])).includes('qr_code')) { const d = new D({ formats: ['qr_code'] }); return async (v) => (await d.detect(v))[0]?.rawValue ?? null; }
  const { default: jsQR } = await import('jsqr'), c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true })!;
  return async (v) => {
    const k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight, 1)); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k); if (!c.width) return null;
    g.drawImage(v, 0, 0, c.width, c.height); const f = g.getImageData(0, 0, c.width, c.height); return jsQR(f.data, f.width, f.height, { inversionAttempts: 'dontInvert' })?.data || null;
  };
})());

/**
 * Opens the camera and resolves with the first QR code it sees, then lets the camera go. Call it again for the next ticket.
 * Rejects with NotAllowedError when the visitor says no, NotFoundError when there is no camera, AbortError when you abort.
 */
export async function readCode(video: HTMLVideoElement, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!navigator.mediaDevices) throw new DOMException('No camera here', 'NotFoundError');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 } } });
  try {
    signal.throwIfAborted(); video.srcObject = stream; video.muted = true; video.playsInline = true; await video.play().catch(() => {});
    const read = await getReader();
    for (;;) { signal.throwIfAborted(); const text = await read(video).catch(() => null); if (text) return text; await new Promise((r) => setTimeout(r, 100)); }
  } finally { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; }
}
