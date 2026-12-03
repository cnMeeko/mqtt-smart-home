# MQTT 智能家居

手机端智能家居控制台：后端保持 MQTT 长连接（TCP / WebSocket），前端是适配手机的网页（底部三个页签：列表 / 自动化 / 我的），执行记录保存 30 天，内置定时、倒计时、设备状态联动三类自动化，Docker 部署、GitHub Actions 构建镜像、Watchtower 实现 OTA。

## 功能

- **多台 MQTT 服务器**：可添加任意多台 broker（最多 20 台），每台可独立配置地址、端口、路径（WebSocket）、账号密码、客户端 ID、接收主题、发送主题、QoS、retain、自动发现、离线判定；后端为每台各保持一条长连接、各自订阅，互不影响，改一台只重连那一台。
- **设备归属**：每台设备绑定一台服务器，从该 broker 收状态、往该 broker 发指令；不同服务器上出现同名主题时会成为两台独立设备。旧的单服务器配置在启动时自动迁移为「服务器 1」。
- **设备列表**：左侧设备名（在线绿色 / 离线红色），中间执行状态（已打开 / 已关闭），右侧「开 / 关」两个按钮。
- **执行记录**：长按设备名进入，按天展示什么时间打开、什么时间关闭、持续多久、来源（手机端 / 设备上报 / 自动化）；顶部「关闭」返回列表；仅保留 30 天。
- **自动化**：
  - 定时：每天（或指定星期）固定时刻执行；
  - 倒计时：保存后 N 秒/分钟/小时执行，可循环；
  - 设备状态：当某设备变为打开/关闭时，执行另一个设备的开关，可设延迟。
  - 支持启用/停用、立即执行、编辑、删除。
- **我的**：MQTT 服务器（多台增删改）、设备管理（增删改）、自动化管理（增删改）、关于（版本、运行信息、检查更新）。

## 快速开始

服务器上：

```bash
mkdir -p /opt/mqtt-home/data && cd /opt/mqtt-home
curl -fsSLO https://raw.githubusercontent.com/cnMeeko/mqtt-smart-home/main/deploy/docker-compose.yml
# 数据目录必须归容器内的 app 用户（uid 100），否则启动会报 EACCES
chown -R 100:101 data
docker compose up -d
```

浏览器打开 `http://<服务器IP>:8899`，默认访问口令 `home2026`（在 compose 的 `ACCESS_PASSWORD` 中修改）。

本地开发：

```bash
npm install
DATA_DIR=./data PORT=8080 node server/index.js
```

## 设备接入约定

默认按「每台服务器 + 每个设备一个状态主题、一个指令主题」建模：

```
状态上报（设备 → 平台）：doubao-home/<key>/state        payload: ON / OFF，或 {"state":"on"}、{"power":"off"}
指令下发（平台 → 设备）：doubao-home/<key>/set          payload: {"cmd":"on"} / {"cmd":"off"}
```

- 平台收到某主题的消息即认为设备在线（离线判定默认 180 秒未上报）。
- 开启「自动发现」后，能解析出开/关状态的新主题会自动建设备：`<前缀>/<key>/state` 取 `key` 作设备名、指令主题自动对应 `<前缀>/<key>/set`。
- 状态解析：先按设备配置的「状态字段」取值，未配置时依次尝试 `state / power / status / switch / relay / cmd / value`；再与设备的「打开值 / 关闭值」比对，兼容 `ON/OFF`、`1/0`、`true/false`、`open/closed`。
- 指令内容可在设备管理里改成任意字符串或 JSON，适配 Tasmota、ESPHome、自有固件等。

## 数据

- 服务器、设备、自动化：`/data/state.json`（`brokers[]` + 设备上的 `brokerId`）
- 执行记录：`/data/history/<deviceId>.jsonl`，每行一条 JSON `{t, s, src, note, p}`，每天自动清理超过 30 天的记录。
- 挂载 `./data:/data` 即可持久化，升级不丢数据；宿主机上这个目录的属主需是容器内的 `app`（uid 100 / gid 101）。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/bootstrap` | 服务器列表、设备、自动化、连接状态 |
| GET/POST/PUT/DELETE | `/api/brokers[/:id]` | MQTT 服务器增删改查（改一台只重连那一台） |
| POST | `/api/brokers/:id/reconnect` | 单独重连某台服务器 |
| PUT | `/api/config` | 旧接口保留，等价于修改第一台服务器 |
| POST | `/api/mqtt/reconnect` | 手动重连 |
| GET/POST/PUT/DELETE | `/api/devices[/:id]` | 设备增删改查 |
| POST | `/api/devices/:id/command` | `{"command":"on"|"off"|"toggle"}` |
| GET | `/api/devices/:id/history?days=30` | 执行记录 |
| GET/POST/PUT/DELETE | `/api/automations[/:id]` | 自动化增删改查 |
| POST | `/api/automations/:id/toggle` | 启用/停用 |
| POST | `/api/automations/:id/run` | 立即执行 |
| GET | `/api/update/check` | 检查新版本（优先比对 Release，没有 Release 时比对 main 最新提交） |
| GET | `/api/events` | SSE 实时推送（设备状态、连接状态） |

设置 `ACCESS_PASSWORD` 后，所有 `/api/*` 需要请求头 `x-token: <口令>`（前端内置口令登录页）。

## 构建与 OTA

- `.github/workflows/build.yml`：推送到 `main` 或打 `v*` 标签时，用 buildx 构建 `linux/amd64` 镜像并推送到 `ghcr.io/<owner>/mqtt-smart-home`；打标签时自动创建 Release（供「检查更新」比对版本）。
- 服务器 compose 中带 `watchtower` 服务，只监控带 `com.centurylinklabs.watchtower.enable=true` 标签的容器，每 5 分钟检查 `:latest`，有新镜像自动拉取并重启，即 OTA。
- 「我的 → 关于 → 检查更新」优先比对 GitHub Release 的最新版本号；仓库还没有 Release 时，退化为比对 `main` 最新提交与镜像构建时的提交（`BUILD_REVISION`）。
- 想走正式版本流程：`git tag v1.0.1 && git push origin v1.0.1`，工作流会自动构建并创建 Release。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | 8080 | 监听端口 |
| `DATA_DIR` | ./data | 数据目录 |
| `ACCESS_PASSWORD` | 空 | 访问口令，空表示不校验 |
| `APP_VERSION` | package.json | 版本号（构建时注入） |
| `UPDATE_REPO` | cnMeeko/mqtt-smart-home | 检查更新用的仓库 |
| `BUILD_REVISION` | 空 | 构建时的 commit sha（用于「检查更新」比对） |
| `TZ` | Asia/Shanghai | 时区，影响定时任务 |
