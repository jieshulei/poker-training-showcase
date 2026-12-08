# 牌桌手记

《牌桌手记》是一个网页德州扑克训练桌。它模拟九人线下松桌，用虚拟筹码练习下注判断和手后复盘。React 和 TypeScript 负责交互，FastAPI 负责牌局与结算，SQLite 按浏览器保存各自的进度。

[打开项目演示](https://jieshulei.github.io/poker-training-showcase/) · [牌局服务](backend/app/main.py) · [浏览器存档](backend/app/table_sessions.py)

[![beta.18 的真实桌面画面](docs/assets/table-desktop.png)](https://jieshulei.github.io/poker-training-showcase/)

## 两个值得看代码的地方

- **避免重复下注。** 写请求携带当前牌桌版本。同一浏览器的两个标签页如果提交相同旧状态，后到的旧请求会收到 `409`，页面可以重新读取当前状态。复跑时核对了被拒绝前后的底池、筹码和行动次数。
- **中断后接着打。** 两个浏览器各玩各的牌局。SQLite 保存已确认的动作和牌局进度，重启后原浏览器可以继续。手机界面保留手牌、底池和行动按钮，行动线和决策细节按需展开。

## 本机运行

以下命令针对 Windows PowerShell、Python 3.12 和 Node.js 24，在仓库根目录执行。

```powershell
py -3.12 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -c backend/requirements.lock.txt -e ./backend
npm ci
npm --workspace frontend run build
New-Item -ItemType Directory -Force local-data | Out-Null
& .\.venv\Scripts\python.exe scripts/local_preview.py --backend backend --dist frontend/dist --database local-data/table.sqlite --port 15279
```

打开 [本机训练桌](http://127.0.0.1:15279/)。牌桌使用独立的本地 SQLite 文件。网页项目演示使用 beta.18 的实测画面，完整的出牌、机器人决策和存档流程可通过本机程序体验。
