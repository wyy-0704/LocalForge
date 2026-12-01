# LocalForge 本地全能媒体与文档工作台

基于 Node.js 的本地全栈媒体与文档处理工作台，内置**图片批处理工坊、PDF 文档工坊、音视频轻量工坊**与**任务历史及缓存管理中心**，支持浅色 / 深色双主题切换。文件处理始终在本机完成。安装依赖并备好所需 OCR 模型后，可完全离线使用。

## 下载 Windows 桌面安装包

从 [GitHub Releases](https://github.com/wyy-0704/LocalForge/releases/latest) 下载 `LocalForge-Setup-版本号.exe`，运行安装向导，选择安装位置。安装包内置 Electron、Node.js 和媒体处理引擎。通过桌面快捷方式启动，重复双击会唤醒已有窗口。

桌面端为本机服务自动分配端口。SQLite 历史、上传文件、转换结果和 OCR 模型保存在当前 Windows 用户的 `%APPDATA%\LocalForge\data\`，覆盖安装和版本更新可继续使用。离线识别模型位于该目录下的 `models\`。关闭桌面窗口会停止本次服务并释放数据库。

桌面端启动约 3 秒后会静默检查更新，也可点击侧栏底部的「检查更新」。发现新版后可查看更新说明，选择下载，并在工作完成后重启安装。更新器使用 GitHub Releases 上的差分块映射，无法复用旧安装包时会下载完整安装包。断网期间仍可使用已安装的工作台和已缓存的模型。

## 从源码启动 Web 版

Windows 日常使用可双击根目录的 **`静默启动工作台.vbs`**。服务在后台运行，默认浏览器会打开工作台，不显示命令窗口。再次双击会复用正在运行的服务，并重新打开工作台。关闭浏览器标签页后，后台任务仍可继续。[打开工作台](http://127.0.0.1:4317)

- **`启动工作台.bat`** 提供相同的启动和复用功能。首次启动时保留控制台，方便查看安装、构建和运行日志，也可按 `Ctrl+C` 停止。
- **`停止工作台.bat`** 通过当前项目和端口专用的 Windows 命名管道通知服务退出。运行中的 PDF 转文档和媒体任务会取消并清理，其他 Node 服务可以继续运行。

静默启动失败时，可在数据目录的 `launcher-error.log` 查看原因。默认路径为 `data/launcher-error.log`。

启动器先检测所选端口上的工作台。需要新建服务时，缺少 `node_modules/` 就执行 `npm ci`，缺少前端或服务端入口就执行 `npm run build`。两者齐全时直接运行 `node server/dist/index.js`。更新源码后请运行一次 `npm run build` 并重启服务。如果更新时仍开着旧版工作台，可在原控制台按一次 `Ctrl+C`，随后使用新的静默启动和停止脚本。

服务默认只监听 `127.0.0.1:4317`。如需自定义端口，请在启动和停止脚本的环境中设置相同的 `LOCALFORGE_API_PORT`。前端页面、静态资源和 API 共用这一地址，各工坊的服务端路由在首次使用时加载。

### 常用命令

- `npm start` 启动已构建的生产服务。设置 `LOCALFORGE_OPEN=1` 可自动打开浏览器，双击启动器已启用此选项。
- `npm run dev` 同时启动 Vite 和服务端热重载，Vite 会将 `/api` 代理到本地后端。[打开开发页面](http://127.0.0.1:5173)
- `npm run build` 构建前端静态资源并编译服务端和 Electron 桌面端。
- `npm run typecheck` 检查所有工作区的 TypeScript 类型。
- `npm test` 运行服务端 Vitest 测试和桌面更新控制器测试，覆盖媒体处理、数据库、HTTP 路由及更新状态切换。

### 从源码运行及打包桌面端

在 Windows 的项目根目录运行 `npm ci` 安装锁定的依赖，然后按需执行以下命令。首次桌面调试或打包需要下载对应架构的 Electron 运行时，打安装包还会缓存 NSIS 工具。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:dev` | 构建工作台并打开 Electron 调试窗口 |
| `npm run desktop:pack` | 生成免安装目录，直接运行其中的 `LocalForge.exe` |
| `npm run desktop:dist` | 在 `release/` 生成 NSIS 安装包、`.exe.blockmap` 和 `latest.yml` |

本地打包使用当前 Windows Node.js 的架构。正式发布流程在 64 位 Windows 上安装 x64 依赖并打包。

### 发布桌面版与增量更新

桌面版本取自根目录 `package.json`。将桌面端代码、锁文件和发布工作流提交并推送到 GitHub 后，可在该提交上发布首版。

```powershell
git tag v0.1.0
git push origin v0.1.0
```

后续发版时，先提交本次功能改动，再更新根版本和锁文件，提交后打对应的标签。

```powershell
npm version 0.1.1 --no-git-tag-version
git add package.json package-lock.json
git commit -m "Release v0.1.1"
git push origin main
git tag v0.1.1
git push origin v0.1.1
```

标签推送会触发 GitHub Actions 执行测试、构建并上传 x64 安装包、`latest.yml` 和 `.exe.blockmap`。工作流会启动打包后的工作台，检查图片转换、FFmpeg 和 PDF 文字提取，确认三个发布文件齐备后公开 Release。可在对应 Release 中补充面向用户的更新说明。保留旧版的安装包及块映射，已安装旧版的用户即可从桌面端检查并下载更新。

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

- Web 版数据默认保存在项目根目录下的 `data/` 目录（`data/uploads/`、`data/outputs/`、`data/localforge.sqlite`），可通过环境变量 `LOCALFORGE_DATA_DIR` 指定自定义数据目录。桌面版使用上文的 Windows 用户数据目录。
- 健康检查接口 `GET /api/health` 返回 `{"status":"ok"}`。
- 前后端通过 `@localforge/contracts` 共享 `TaskRecord`、`HealthResponse`、`ApiError` 等类型定义。
- 依赖由根目录 `package-lock.json` 统一锁定；`scripts/verify-ffmpeg.cjs` 在安装后自动校验本地 `ffmpeg-static` 可执行文件完整性。
