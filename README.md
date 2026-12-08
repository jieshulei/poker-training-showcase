# 牌桌手记

《牌桌手记》模拟九人线下德州扑克现金桌。玩家使用虚拟筹码练习下注判断，可以在结算后逐个亮牌，回看当时的位置、价格与行动。

[在线打一手](https://jieshulei.github.io/poker-training-showcase/) · [本机启动](#本机运行) · [牌局服务](backend/app/main.py) · [浏览器存档](backend/app/table_sessions.py)

[![完整训练桌的桌面布局](docs/assets/table-desktop.webp)](https://jieshulei.github.io/poker-training-showcase/)

## 试玩入口

在线演示无需账号。它使用真实牌局引擎导出的一手九人牌例，可以选择弃牌、跟注或固定加注，继续打到结算，再点对手位置查看底牌或打开复盘。演示流程在浏览器内运行。

完整训练桌可从源码启动，支持 6–9 人、连续开局、自定义下注、可选教练和 SQLite 续练。桌面把价格、行动与行动线集中在右侧。手机优先展示座序、筹码、底池和操作，详情按需展开。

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

在线演示源码在 [`showcase/`](showcase/)。要重录牌例，先安装 `backend[test]` 依赖，再执行 [`record_showcase.py`](scripts/record_showcase.py)。静态页与离线 HTML 由 [`build_showcase.py`](scripts/build_showcase.py)生成。两段脚本均支持 `--help`。
