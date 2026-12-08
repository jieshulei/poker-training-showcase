# 牌桌手记

《牌桌手记》模拟九人线下德州扑克现金桌。玩家使用虚拟筹码练习下注判断，可以在结算后逐个亮牌，回看当时的位置、价格与行动。

[在线打开 beta.19 牌桌](https://jieshulei.github.io/poker-training-showcase/) · [本机启动](#本机运行) · [牌局服务](backend/app/main.py) · [浏览器存档](backend/app/table_sessions.py)

[![完整训练桌的桌面布局](docs/assets/table-desktop.webp)](https://jieshulei.github.io/poker-training-showcase/)

## 试玩入口

在线直接打开与本机版相同的 beta.19 React 牌桌。网页会自动初始化原牌局引擎，无需登录、手动下载或安装。可以自选合法加注金额，打到结算后点头像亮牌、打开复盘或继续下一手。在线牌局运行在当前网页，刷新会重新开桌。

桌面把价格、操作与行动线集中在右侧。手机优先展示座序、筹码、底池和操作，详情按需展开。本机启动支持 SQLite 存档续练。 [离线单手演示](https://github.com/jieshulei/poker-training-showcase/releases/download/v0.2.0-beta.19/poker-training-demo.html)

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

先完成本机运行小节中的 Python 环境和项目依赖安装，再在仓库根目录运行。

```powershell
npm ci
& .\.venv\Scripts\python.exe scripts/prepare-browser.py .browser-vendor
& .\.venv\Scripts\python.exe scripts/build-browser.py --vendor .browser-vendor
```

构建产物在 `frontend/dist-browser/`。GitHub Pages 从 `main` 分支的 `docs/` 发布该产物。浏览器通过 Web Worker 调用原牌局服务，运行资源随站点提供。 [浏览器入口源码](frontend/src/browser/)
