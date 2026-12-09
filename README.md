# 牌桌手记

《牌桌手记》是一张模拟九人线下德州扑克现金局的虚拟筹码训练桌。当前版本为 **0.2.0-beta.20**，默认使用经典蓝外观。

[打开完整训练桌](https://jieshulei.github.io/poker-training-showcase/) · [本机运行](#本机运行) · [牌局引擎](backend/app/engine.py) · [请求与状态同步](frontend/src/api.ts)

[![经典蓝训练桌，桌下操作区与右侧行动线](docs/assets/beta20-table-desktop.png)](https://jieshulei.github.io/poker-training-showcase/)

## 在线训练

手机或电脑浏览器打开链接即可开始。首次载入时，页面会在后台初始化引擎并打开默认九人桌。可以按合法尺度任意输入下注额，结算后逐个查看对手底牌，复盘后点「下一手」继续练习。训练设置内可切换经典蓝、墨绿、围桌绿和暖纸绒面，同一手牌可以接着打。

在线牌局在当前标签页内运行，无需安装或注册。外观保存在浏览器里。本机运行支持 SQLite 存档和重启后续练。

## 实现

- 浏览器和本机版共用 React 牌桌、行动栏和训练设置。在线版在 [Web Worker](frontend/src/browser/worker.js) 中通过 Pyodide 运行同一套 [FastAPI 接口](backend/app/main.py)和 Python 牌局引擎。下载的引擎资源先校验长度和 SHA-256，再交给 Worker。
- 写操作带上当前牌桌的版本。重复提交或过期写入由服务拒绝，客户端重新读取确认过的牌局。[请求层](frontend/src/api.ts) · [版本校验](backend/app/main.py)
- 牌局引擎跟踪合法动作、筹码、主池和边池。本机存档由 SQLite 提供，按浏览器保存进度。[牌局引擎](backend/app/engine.py) · [存档](backend/app/table_sessions.py)

## 本机运行

以下示例使用 Windows PowerShell、Python 3.12 和 Node.js 24。从仓库根目录执行。

```powershell
py -3.12 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -c backend/requirements.lock.txt -e ./backend
npm ci
npm --workspace frontend run build
New-Item -ItemType Directory -Force local-data | Out-Null
& .\.venv\Scripts\python.exe scripts/local_preview.py --backend backend --dist frontend/dist --database local-data/table.sqlite --port 15279
```

打开 [本机训练桌](http://127.0.0.1:15279/)。存档文件为 `local-data/table.sqlite`。

```powershell
npm --workspace frontend run test -- --run
```

## 构建在线入口

使用上面建立的 Python 环境和已安装的前端依赖执行。

```powershell
& .\.venv\Scripts\python.exe scripts/prepare-browser.py .browser-vendor
& .\.venv\Scripts\python.exe scripts/build-browser.py --vendor .browser-vendor
```

产物位于 `frontend/dist-browser/`。GitHub Pages 从 `main` 的 `docs/` 发布构建。所用 Python 和 Pyodide 的许可文件在 [runtime](docs/runtime/)。
