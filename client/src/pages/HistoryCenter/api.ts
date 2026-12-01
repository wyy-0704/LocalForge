import { useEffect, useState } from 'react'
import type { ApiError, TaskRecord } from '@localforge/contracts'

export type HistoryTask = Omit<TaskRecord, 'params' | 'outputPath'> & {
  savingsPercent: number | null
  downloadable: boolean
  deletable: boolean
}

export interface HistoryPage {
  items: HistoryTask[]
  total: number
  page: number
  pageSize: number
}

export interface FileUsage {
  bytes: number
  files: number
}

export interface CacheUsage {
  uploads: FileUsage
  outputs: FileUsage
  retentionDays: number
}

export const apiRoot = '/api/history'

export async function request(path: string, options?: RequestInit) {
  let response: Response
  try {
    response = await fetch(apiRoot + path, { cache: 'no-store', ...options })
  } catch (error) {
    if (options?.signal?.aborted) throw error
    throw new Error('无法连接本地服务，请检查服务后重试。')
  }
  if (!response.ok) {
    const body: ApiError | null = await response.json().catch(() => null)
    throw new Error(body?.error?.message || `本地服务返回错误（${response.status}）。`)
  }
  return response
}

interface Resource<T> {
  path: string
  data?: T
  error?: string
}

export function useResource<T>(path: string, revision: number, pollMs?: number) {
  const [state, setState] = useState<Resource<T>>({ path })
  useEffect(() => {
    const controller = new AbortController()
    let loading = false
    async function load() {
      if (loading) return
      loading = true
      try {
        const response = await request(path, { signal: controller.signal })
        const data: T = await response.json()
        if (!controller.signal.aborted) setState({ path, data })
      } catch (error) {
        if (!controller.signal.aborted) {
          setState({ path, error: error instanceof Error ? error.message : '读取失败，请重试。' })
        }
      } finally {
        loading = false
      }
    }
    void load()
    window.addEventListener('focus', load)
    const interval = pollMs && window.setInterval(() => {
      if (!document.hidden) void load()
    }, pollMs)
    return () => {
      controller.abort()
      window.removeEventListener('focus', load)
      window.clearInterval(interval)
    }
  }, [path, revision, pollMs])
  return state.path === path ? state : { path }
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']

export function formatBytes(bytes: number | null) {
  if (bytes === null) return '—'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${numberFormat.format(value)} ${units[unit]}`
}
