import { Files, History, Images, Video } from 'lucide-react'

export const workspaces = {
  image: { title: '图片工坊', icon: Images, intro: '图片批处理、格式转换与文字水印的工作空间。' },
  pdf: { title: 'PDF 工坊', icon: Files, intro: 'PDF 合并、页面提取与文档整理的工作空间。' },
  media: { title: '音视频工坊', icon: Video, intro: '音视频转码、音频提取与动图导出的工作空间。' },
  history: { title: '任务历史', icon: History, intro: '处理记录、任务状态与本地产物的管理空间。' },
}

export type WorkspaceId = keyof typeof workspaces
export const workspaceIds = Object.keys(workspaces) as WorkspaceId[]

export function readWorkspace(): WorkspaceId {
  const id = window.location.hash.replace(/^#\/?/, '')
  return Object.hasOwn(workspaces, id) ? id as WorkspaceId : 'image'
}
