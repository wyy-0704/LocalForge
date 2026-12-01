import { useEffect, useRef, useState } from 'react'
import type { PdfDocumentTask } from '@localforge/contracts'
import { PdfRequestError, requestPdf } from './controls'

const endpoint = 'document/tasks'
const storageKey = 'localforge.pdf.document.active'
const active = (task: PdfDocumentTask) => task.status === 'running' || task.status === 'queued'
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试。'

function remember(id: string | null) {
  try {
    if (id) sessionStorage.setItem(storageKey, id)
    else sessionStorage.removeItem(storageKey)
  } catch { /* Storage is optional in private browser sessions. */ }
}

export default function useDocumentTask() {
  const [id, setId] = useState<string | null>(() => {
    try { return sessionStorage.getItem(storageKey) } catch { return null }
  })
  const [task, setTask] = useState<PdfDocumentTask | null>(null)
  const [action, setAction] = useState<'submit' | 'cancel' | null>(null)
  const [error, setError] = useState('')
  const [disconnected, setDisconnected] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const running = Boolean(id && (!task || active(task)))

  useEffect(() => () => pending.current?.abort(), [])

  useEffect(() => {
    if (!id || !running) return
    const controller = new AbortController()
    const path = endpoint + '/' + encodeURIComponent(id)
    const source = typeof EventSource === 'undefined' ? null : new EventSource('/api/pdf/' + path + '/events')
    let timer: number | undefined

    function receive(next: PdfDocumentTask) {
      if (controller.signal.aborted || next.id !== id) return
      // A final cancellation response may arrive just before an older progress event.
      setTask(previous => previous && !active(previous) ? previous : next)
      setDisconnected(false)
      if (!active(next)) {
        remember(null)
        source?.close()
      }
    }

    async function poll() {
      try {
        const next = await requestPdf<PdfDocumentTask>(path, { signal: controller.signal })
        receive(next)
        if (!active(next)) return
      } catch (cause) {
        if (controller.signal.aborted) return
        if (cause instanceof PdfRequestError && cause.status === 404) {
          remember(null)
          setId(null)
          setTask(null)
          setError(cause.message)
          return
        }
        setDisconnected(true)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2000)
    }

    // If a browser or proxy drops the stream, keep observing the same job by HTTP.
    function fallback() {
      if (source) {
        source.onmessage = null
        source.onerror = null
        source.close()
      }
      void poll()
    }
    if (source) {
      source.onmessage = event => {
        try { receive(JSON.parse(event.data)) } catch { fallback() }
      }
      source.onerror = fallback
    } else { fallback() }
    return () => {
      controller.abort()
      source?.close()
      window.clearTimeout(timer)
    }
  }, [id, running])

  async function submit(body: FormData) {
    if (pending.current || running) return
    const controller = new AbortController()
    pending.current = controller
    setTask(null)
    setId(null)
    setError('')
    setDisconnected(false)
    setAction('submit')
    try {
      const next = await requestPdf<PdfDocumentTask>(endpoint, { method: 'POST', body, signal: controller.signal })
      if (controller.signal.aborted) return
      remember(active(next) ? next.id : null)
      setTask(next)
      setId(next.id)
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause))
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setAction(null)
    }
  }

  async function cancel() {
    if (pending.current || !id || !running) return
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setAction('cancel')
    try {
      const next = await requestPdf<PdfDocumentTask>(endpoint + '/' + encodeURIComponent(id), { method: 'DELETE', signal: controller.signal })
      if (controller.signal.aborted) return
      setTask(next)
      if (!active(next)) remember(null)
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause))
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setAction(null)
    }
  }

  function reset() {
    if (pending.current || running) return
    setId(null)
    setTask(null)
    setError('')
  }
  return { task, action, error, setError, running, disconnected, submit, cancel, reset }
}
