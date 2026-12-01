import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react'

type Tone = 'success' | 'error' | 'info'
type Notify = (message: string, tone?: Tone) => void
type ToastEntry = { id: number; message: string; tone: Tone }

const ToastContext = createContext<Notify | null>(null)
const icons = { success: CheckCircle2, error: CircleAlert, info: Info }

export function useToast(): Notify {
  const notify = useContext(ToastContext)
  if (!notify) throw new Error('ToastProvider 未接入当前页面')
  return notify
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0)
  const timers = useRef(new Map<number, number>())
  const [entries, setEntries] = useState<ToastEntry[]>([])

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setEntries(previous => previous.filter(entry => entry.id !== id))
  }, [])

  const notify = useCallback<Notify>((message, tone = 'info') => {
    const id = ++nextId.current
    setEntries(previous => [...previous.slice(-2), { id, message, tone }])
    timers.current.set(id, window.setTimeout(() => dismiss(id), 3200))
  }, [dismiss])

  useEffect(() => {
    const scheduled = timers.current
    return () => scheduled.forEach(timer => window.clearTimeout(timer))
  }, [])

  return <ToastContext.Provider value={notify}>
    {children}
    <div className="toast-region" aria-live="polite" aria-relevant="additions">
      {entries.map(entry => {
        const Icon = icons[entry.tone]
        return <div key={entry.id} className={`toast toast--${entry.tone}`} role="status">
          <Icon size={18} aria-hidden="true" />
          <span>{entry.message}</span>
          <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => dismiss(entry.id)}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      })}
    </div>
  </ToastContext.Provider>
}
