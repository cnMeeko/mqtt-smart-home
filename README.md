# 手机控车

手机端车辆与 MQTT 控制台：Node.js 后端 + 手机网页面板 + Kotlin/Jetpack Compose Android App，支持多人账号隔离、管理员后台、自动化规则、Docker 部署和 GitHub Actions 自动构建 APK / Docker 镜像。

## 功能

- **账号登录**：Web 和 Android App 均使用账号 + 密码登录；默认管理员为 `admin` / `admin`，首次登录后请及时修改。
- **多人隔离**：普通用户只能看到和操作自己的服务器、设备和自动化；管理员可查看全部归属关系。
- **管理员后台**：浏览器打开 `http://<服务器IP>:9988/admin`，支持添加用户、重置用户密码、修改管理员账号密码、查看和按用户添加设备。
- **设备管理**：支持 MQTT 设备和智能电动车设备；设备按用户归属隔离。
- **自动化**：支持启用/停用、添加、编辑；面板和 App 主自动化列表不展示“立即执行”和“删除”按钮。
- **Android OTA**：APK 通过 GitHub Releases 发布；`android/keystore.b64` 随仓库保留，保证后续构建使用同一签名，可覆盖安装升级，不需要卸载重装。
- **Docker**：只发布一个应用镜像 `ghcr.io/cnmeeko/phone-car-control:latest`。

## 快速开始

```bash
mkdir -p /opt/phone-car-control/data && cd /opt/phone-car-control
curl -fsSLO https://raw.githubusercontent.com/cnMeeko/mqtt-smart-home/main/deploy/docker-compose.yml
chown -R 100:101 data
docker compose up -d
```

浏览器打开：

- 面板：`http://<服务器IP>:9988/`
- 管理员后台：`http://<服务器IP>:9988/admin`
- 默认账号：`admin`，默认密码：`admin`

## 本地开发

```bash
npm install
DATA_DIR=./data PORT=9988 node server/index.js
```

## API 摘要

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/login` | 账号密码登录，返回 `token` 和 `user` |
| GET | `/api/auth` | 校验当前登录状态 |
| POST | `/api/auth/logout` | 退出登录 |
| POST | `/api/auth/account` | 修改账号或密码，必须验证旧密码 |
| GET | `/api/bootstrap` | 当前用户可见的服务器、设备、自动化和版本 |
| GET/POST/PUT/DELETE | `/api/devices[/:id]` | 设备管理，按用户归属校验 |
| GET/POST/PUT/DELETE | `/api/automations[/:id]` | 自动化管理，按用户归属校验 |
| GET | `/api/admin/users` | 管理员：用户列表 |
| POST | `/api/admin/users` | 管理员：添加用户 |
| POST | `/api/admin/users/:id/reset-password` | 管理员：重置用户密码 |
| GET | `/api/admin/devices` | 管理员：跨用户设备列表 |

除 `/api/auth/login` 外，所有 `/api/*` 请求都需要在请求头携带 `x-token: <登录返回的 token>`。

## 版本与构建

- 当前版本：`1.5.3`，Android `versionCode = 9`。
- `.github/workflows/android.yml`：推送后构建 Release APK，并发布到 GitHub Releases，APK 文件名为 `PhoneCarControl-<version>.apk`。
- `.github/workflows/build.yml`：构建并推送唯一 Docker 镜像 `ghcr.io/cnmeeko/phone-car-control:latest`。
- Android 包名/namespace 保持为 `cn.meeko.smarthome`，这是为了保持应用签名和 OTA 覆盖安装兼容；显示名称已改为“手机控车”。

## 目录与数据

- 服务器、设备、自动化和用户：`/data/state.json`
- 执行记录：`/data/history/<deviceId>.jsonl`
- 挂载 `./data:/data` 即可持久化；升级不丢失数据。
