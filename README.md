# 牌桌手记

《牌桌手记》模拟九人线下德州扑克现金桌。玩家使用虚拟筹码练习下注判断，可以在结算后逐个亮牌，回看当时的位置、价格与行动。

[在线打开 beta.19 牌桌](https://jieshulei.github.io/poker-training-showcase/) · [本机启动](#本机运行) · [牌局服务](backend/app/main.py) · [浏览器存档](backend/app/table_sessions.py)

[![完整训练桌的桌面布局](docs/assets/table-desktop.webp)](https://jieshulei.github.io/poker-training-showcase/)

## 试玩入口

在线直接打开与本机版共用组件和样式的 beta.19 牌桌，无需登录、手动下载或安装。试玩使用一手由原引擎生成的固定牌例。你可以弃牌、跟注或按预设尺度加注，打完后点头像逐座亮牌、进入复盘，也可以重打这手。

桌面把价格、操作与行动线集中在右侧。手机优先展示座序、筹码、底池和操作，详情按需展开。本机启动支持自定义注额、完整训练和 SQLite 续练。 [离线单手演示](https://github.com/jieshulei/poker-training-showcase/releases/download/v0.2.0-beta.19/poker-training-demo.html)

## 两处实现

- **过期操作与重复记账。** React 写请求携带当前牌桌版本。旧版本写请求收到 `409`，客户端重新读桌况，避免因为迟到或重复的请求再次扣筹码。见 [请求层](frontend/src/api.ts)和 [FastAPI 写入入口](backend/app/main.py)。
- **存档与牌局校验。** SQLite 按浏览器保存已确认的进度，服务重启后可以继续。牌局引擎负责筹码、边池和结果，用 PokerKit 对照合法动作。见 [存档实现](backend/app/table_sessions.py)和 [牌局引擎](backend/app/engine.py)。

## 本机运行

示例使用 Windows PowerShell、Python 3.12 和 Node.js 24。在仓库根目录运行。

```powershell
py -3.12 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -c backend/requirements.lock.txt -e ./backend
npm ci
npm --workspace frontend run build
New-Item -ItemType Directory -Force local-data | Out-Null
& .\.venv\Scripts\python.exe scripts/local_preview.py --backend backend --dist frontend/dist --database local-data/table.sqlite --port 15279
```

打开 [本机训练桌](http://127.0.0.1:15279/)。存档位于 `local-data/table.sqlite`。

```powershell
npm --workspace frontend run test -- --run
```

## 构建在线入口

先创建本机运行小节中的 Python 环境，再在仓库根目录运行。

```powershell
npm ci
& .\.venv\Scripts\python.exe -m pip install -c backend/requirements.lock.txt -e "./backend[test]"
& .\.venv\Scripts\python.exe scripts/build-trial.py
```

脚本从原牌局 API 录制试玩分支。构建产物在 `frontend/dist-trial/`，GitHub Pages 从 `main` 分支的 `docs/` 发布该产物。完整浏览器运行的构建脚本也随源码提供。 [完整浏览器构建](scripts/build-browser.py)
