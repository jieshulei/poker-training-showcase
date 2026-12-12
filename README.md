# 牌桌手记 · 德州扑克决策训练工具

[打开在线训练桌](https://graceful-gumdrop-3919c2.netlify.app/) · [查看实现](#关键实现) · [本机运行](#本机运行)

**对手突然加大下注，我当时该继续，还是退出？** 牌桌手记让玩家用虚拟筹码和模拟对手练习。每局结束后，玩家可以查看对手底牌，对照当时的下注记录，检查自己在哪一步高估或低估了对手。

这是机器博弈创新设计赛的参赛项目。我负责设计从练习到复盘的流程、调整手机端操作，并在上线前检查连续对局和进度恢复。开发过程中使用了 AI 辅助。

[![沉浸牌室，桌面显示对手座位和当前行动提示](docs/assets/lounge-desktop.png)](https://graceful-gumdrop-3919c2.netlify.app/)

## 试打一局

1. **做一次选择。** 手机或电脑打开链接，无需注册或安装。首次加载后进入九人桌。轮到你时，根据提示选择操作，也可以在允许的范围内输入下注金额。
2. **验证一次判断。** 结算后，先想想谁可能拿着强牌，再点对手头像查看底牌，对照下注记录找出你当时依据的线索。
3. **继续练习。** 点「下一手」直接开新局。在线进度只在当前标签页内保留，想在重启后继续练习可使用本机版。

## 三种牌桌布局

打开「训练设置」即可切换布局，当前手牌、筹码和出牌顺序保持不变。浏览器会记住上次选择。

- **经典牌桌** 默认使用青金绒面，桌布还可选经典蓝、墨绿、围桌绿和暖纸绒面。
- **专注模式** 把座位列表、公共牌和决策区分开，方便核对自己的位置和下一步操作。
- **沉浸牌室** 以第一人称视角围桌练习，行动提示区分刚刚出牌的人和当前行动者。

[直接试用专注模式](https://graceful-gumdrop-3919c2.netlify.app/?view=focus) · [直接试用沉浸牌室](https://graceful-gumdrop-3919c2.netlify.app/?view=lounge)

<details>
<summary>查看专注模式截图</summary>

![专注模式的座位和操作区](docs/assets/focus-desktop.png)

</details>

## 怎样验证对手的打法有区别？

训练桌需要让玩家练习在多人参与时应对大额下注。为此，项目用两套对手配置做了对照，统计第一轮有人大幅加注后，仍有 5 至 6 人继续的局数。

| 模拟对手的打法 | 模拟局数 | 符合场景的局数 |
| --- | ---: | ---: |
| 偏好小额下注、跟随对手 | 192 | 0 |
| 偏好大额加注、多人参与 | 192 | 40 |

两组使用相同的初始发牌和庄家位置。结果表明，第二种配置能让玩家更常遇到这类多人决策。这里统计的是 **384 局模拟对局**，没有测量真人训练后的水平变化。

<details>
<summary>查看对照实验的统计口径</summary>

每组采用 96 个发牌种子，每个种子分别运行两种固定玩家脚本。统计条件为翻牌前首次加注至 10–20 个大盲注，且有 5 至 6 人看到前三张公共牌。两组同时调整了对手配置和下注尺度，因此结果反映两套配置的整体差异。

</details>

## 关键实现

- **打开链接就能练习。** 在线版通过 [Web Worker](frontend/src/browser/worker.js) 和 Pyodide 在浏览器后台运行 [FastAPI](backend/app/main.py) 与 [Python 牌局引擎](backend/app/engine.py)，与本机版共用 React 界面。加载前校验引擎资源的长度和 SHA-256。
- **防止重复扣筹码。** [前端](frontend/src/api.ts)提交操作时附带牌局版本。[服务端](backend/app/main.py)拒绝已过期的操作，前端再读取最新牌局。
- **本机重启后接着练。** [存档模块](backend/app/table_sessions.py)用 SQLite 按浏览器分别保存进度，避免不同浏览器的练习记录互相覆盖。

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
