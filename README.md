# LocalForge 本地全能媒体与文档工作台

基于 Node.js 的本地全栈媒体与文档处理工作台，内置**图片批处理工坊、PDF 文档工坊、音视频轻量工坊**与**任务历史及缓存管理中心**，支持浅色 / 深色双主题切换。文件处理始终在本机完成。安装依赖并备好所需 OCR 模型后，可完全离线使用。

## 本地启动

日常使用请双击根目录的 **`启动工作台.bat`**。启动器直接运行编译好的 Node 服务，监听就绪后会在默认浏览器打开工作台。页面、静态资源和 API 共用一个本地地址。[打开工作台](http://127.0.0.1:4317)

首次启动时，如果缺少 `node_modules/`，启动器会执行 `npm ci` 安装锁定依赖。如果缺少 `server/dist/index.js` 或 `client/dist/index.html`，会执行一次 `npm run build`。两项构建产物齐全时，启动器直接执行 `node server/dist/index.js`。更新源码后请手动运行一次 `npm run build`，让生产模式使用新版本。

服务默认只监听 `127.0.0.1:4317`。可在启动前设置 `LOCALFORGE_API_PORT` 更改端口。按 `Ctrl+C` 停止服务。

### 常用命令

- `npm start` 启动已构建的生产服务。设置 `LOCALFORGE_OPEN=1` 可自动打开浏览器，双击启动器已启用此选项。
- `npm run dev` 同时启动 Vite 和服务端热重载，Vite 会将 `/api` 代理到本地后端。[打开开发页面](http://127.0.0.1:5173)
- `npm run build` 构建前端静态资源并编译服务端 TypeScript。
- `npm run typecheck` 检查前后端 TypeScript 类型。
- `npm test` 运行服务端 Vitest 测试，覆盖图片、PDF、音视频、历史、数据库与 HTTP 路由。

## 四大功能模块

| 工作区 | 核心能力 | 前端页面 | 服务端路由 |
| --- | --- | --- | --- |
| **图片工坊** | 批量拖拽上传（PNG/JPG/WebP/AVIF）、画质压缩与格式转换、等比缩放/裁剪、自定义文字水印、压缩前后分屏对比滑块、单张/ZIP 批量下载 | `client/src/pages/ImageStudio/` | `/api/image` → `server/src/modules/image/` |
| **PDF 工坊** | 多文档排序合并、按范围提取页面、逐页拆分、旋转与删页、电子版与扫描件转 Word / 纯文本（离线 OCR） | `client/src/pages/PdfStudio/` | `/api/pdf` → `server/src/modules/pdf/` |
| **音视频工坊** | 基于本地 FFmpeg 的视频转 MP4（高清/均衡/极小体积）、提取 MP3/WAV 音频、视频片段转高清 GIF、SSE 实时进度与取消任务 | `client/src/pages/MediaStudio/` | `/api/media` → `server/src/modules/media/` |
| **任务历史** | SQLite 持久化记录、按模块/状态/文件名检索与分页、重新下载产物、单条删除与上传/输出缓存空间统计清理 | `client/src/pages/HistoryCenter/` | `/api/history` → `server/src/modules/history/` |

### PDF 转文档

在 **PDF 工坊 → PDF 转文档** 中选择一个 PDF。默认的「智能自动」逐页检查文字层，文本充足时直接提取，文字稀少或仅含扫描图时调用本地 OCR。也可选择「强制 OCR」重新识别所有选中页面，或用「仅提取文字」快速导出电子版。

- 默认输出可编辑的 Word（`.docx`），保留所选页面之间的分页符。关闭分页可连续排版，也可改为 UTF-8 纯文本（`.txt`）。
- 页码范围留空会处理全部页面。输入 `3, 1, 5-7` 可按指定顺序导出，重复页只处理一次。
- 任务显示当前原文页码、识别方式和转换进度，可随时取消。完成后可查看页数及耗时，在当前页或「任务历史」下载结果。
- 离线 OCR 适合合同、公文和书籍等文字类扫描件，复杂表格和手写体可能需要在导出后调整。

**首次离线模型准备**　仅在实际需要 OCR 的页面上，服务才会下载缺少的语言模型。默认的中英混合使用简体中文和英文两个模型（合计约 6.3 MiB），仅英文使用英文模型。界面会显示初始化和下载进度。服务校验 SHA-256 后将文件缓存到 `data/models/`，以后直接从该目录加载。设置 `LOCALFORGE_DATA_DIR` 时使用该目录下的 `models/`。任务缓存清理仅清理上传文件和转换结果，语言模型可重复使用。

要在断网电脑上首次运行 OCR，可预先将对应文件复制到上述目录，保留原文件名。转换使用随 npm 依赖提供的 PDFium（WebAssembly）、Sharp、Tesseract.js 和 docx，无需安装 Python 或 Office。[简体中文模型](https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@4.1.0/chi_sim.traineddata) · [英文模型](https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@4.1.0/eng.traineddata)

## 数据存储与共享契约

- 本地数据默认保存在项目根目录下的 `data/` 目录（`data/uploads/`、`data/outputs/`、`data/localforge.sqlite`），可通过环境变量 `LOCALFORGE_DATA_DIR` 指定自定义数据目录。
- 健康检查接口 `GET /api/health` 返回 `{"status":"ok"}`。
- 前后端通过 `@localforge/contracts` 共享 `TaskRecord`、`HealthResponse`、`ApiError` 等类型定义。
- 依赖由根目录 `package-lock.json` 统一锁定；`scripts/verify-ffmpeg.cjs` 在安装后自动校验本地 `ffmpeg-static` 可执行文件完整性。
