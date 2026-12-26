# WorkBuddy国内版 · Magpie 插件 0.3.2

在 Magpie 中直接登录 WorkBuddy国内版，或通过本机 Agent2API 使用已有账号池。安装后默认只显示 `workbuddy` 账号入口，登录窗口会先让你选择三种方式。需要已有网关 Key 的连接时，再按需开启 Agent2API 兼容入口。

使用 [WorkBuddy 官网提供的方形绿色标志](https://static.workbuddy.cn/web/agents/59a39545871add6c3f216d728a51b8c6b4ed9656/assets/workbuddy.svg)，原始 SVG 未作改写，随插件本地加载。

| 入口 | 账号归属 | 需要运行 Agent2API | 功能 |
| --- | --- | --- | --- |
| `workbuddy-agent2api` | Agent2API 负责选择账号 | 需要 | 读取授权模型、流式或普通对话 |
| `workbuddy` | Magpie 独立管理账号 | 不需要 | 对话、图片、搜索、积分与签到 |

## 从 GitHub 安装

要跟踪 `main` 分支的最新提交，在 Magpie 的「插件」中添加 `github:Hal-Wang17/magpie-workbuddy`，或在终端运行以下命令。

```powershell
magpie plugin add github:Hal-Wang17/magpie-workbuddy
```

要在 Magpie 中独立使用，请选择「WorkBuddy国内版」并完成网页登录、导入本机登录态或导入凭据文件，也可以运行 `magpie plugin login workbuddy`。若已有其他插件提供 `workbuddy`，可先用 `magpie plugin use github:Hal-Wang17/magpie-workbuddy workbuddy` 切换。

使用本机 Agent2API 账号池时，请按下一节设置网关。固定到 `#v0.3.2` 或下载 [v0.3.2 发布版 ZIP](https://github.com/Hal-Wang17/magpie-workbuddy/releases/tag/v0.3.2) 均不包含该版本之后的提交，包括上游内核检查。

## 使用 Agent2API 已有的 WorkBuddy 账号

这个入口仅连接本机 Agent2API，它的 Key 不能用于 WorkBuddy 账号登录。默认隐藏该入口，网页登录、导入本机登录态和导入凭据文件始终可用。需要时可在插件页的「选项」中保存 `{ "agent2api": true }`，或运行 `magpie plugin options github:Hal-Wang17/magpie-workbuddy '{"agent2api": true}'`，然后重启 Magpie。改回 `false` 并重启会隐藏 Agent2API 入口。保存选项会替换整份设置，需要保留自定义端口时，请同时提交 `agent2apiPort`。传入 `off` 并重启可清除设置，恢复默认端口 3065。

1. 启动本机 Agent2API，在「网关 API Key」中新建一把专用于 Magpie 的密钥，**只允许 WorkBuddy 国内版**。检查要使用的账号已在 Agent2API 启用，并按需限制可用模型和用量。请勿使用管理密钥或账号登录凭据。
2. 在 Magpie 的「WorkBuddy国内版 · Agent2API 网关」中添加 API Key，把新建的网关密钥填入 Magpie 的专用输入框，刷新模型列表。不要把它写入插件目录、聊天或命令行。
3. 选择该入口列出的模型进行对话。模型 ID 和别名来自该 Key 的 `GET /v1/models`，消息通过 `POST /v1/chat/completions` 发送。一把网关 Key 可以连接一个账号池，由 Agent2API 选择账号。若需要独立账号卡片、余额和签到，请使用网页登录入口。

默认仅连接 `http://127.0.0.1:3065/v1`，不跟随重定向。如 Agent2API 更改了端口，在插件选项中设置 `agent2apiPort` 为 1024 至 65535 的整数。请确保端口属于可信的本机 Agent2API 服务，不能填 Magpie 自己的网关端口。网关依赖 Agent2API 运行，不会在连接失败时自动切换到网页登录账号。

### 可选：批量导入网关连接配置

通常直接在 Magpie 中填一把网关 Key 即可。批量配置请使用随包的 [agent2api-profile.json](agent2api-profile.json)，其中只有类型和槽位编号。每个槽位对应一条网关连接。从 0.2.1 起，给同一槽位更换 Key 后再导入，会更新该连接。对于旧版导入的连接，请先用原 Key 再导入一次，建立槽位关联。

默认槽位为 `[1]`，要求为执行导入的 Magpie 进程预先安全注入专用环境变量 `MAGPIE_WB_AGENT2API_KEY_1`。多条独立网关连接可改为 `[1, 2, 3]`，分别对应后缀 1、2、3。请避免向无关进程提供这些变量。若运行环境不传递变量，请改用 Magpie 的 API Key 输入框。

```powershell
magpie accounts import workbuddy-agent2api .\magpie-workbuddy\agent2api-profile.json
```

导入时逐条验证模型列表，成功后由 Magpie 保存网关连接，不会读取 Agent2API 数据目录。不要选择含账号登录信息的文件。网关权限配置请参考 [Agent2API 官方文档](https://github.com/aimod-cc/Agent2API/blob/main/docs/README.zh-CN.md)。

## 本地安装（Windows / PowerShell）

离线安装前，请确保 Magpie 已备好插件宿主所需的 Bun 运行时。ZIP 不包含 Bun；如果是首次使用 Magpie 插件，请先联网完成运行时初始化。网页登录和实际调用 WorkBuddy 服务也需要联网。

适用于支持账号锁的 Magpie，已在 0.1.7349 上验证。将 ZIP 解压到固定位置，保留完整的 `magpie-workbuddy` 目录。**Magpie 登记的是目录绝对路径，不会复制插件。安装后不要移动或删除该目录。**

在包含 `magpie-workbuddy` 文件夹的目录中打开 PowerShell，运行：

```powershell
$plugin = (Resolve-Path -LiteralPath .\magpie-workbuddy).Path
magpie plugin add "$plugin"
magpie plugin list
```

如已安装另一款提供 `workbuddy` 的插件，确认要切换后再执行：

```powershell
magpie plugin use "$plugin" workbuddy
```

若使用本机网关，到此即可按文首步骤配置。想在 Magpie 独立管理 WorkBuddy 账号时，运行：

```powershell
magpie plugin login workbuddy
```

命令会列出三种方式。网页登录时，在浏览器中确认是 WorkBuddy 官方登录页后自行完成授权。若浏览器无法自动打开，可改用 `magpie plugin login workbuddy --no-open`。不要向他人发送登录链接、授权文件或令牌。

### 三种登录方式

- **网页登录**：调用官方授权页，由 Magpie 完成登录与后续续期。
- **导入本机登录态**：只读官方国内版桌面客户端的固定凭据路径。Windows 为 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\workbuddy-desktop.info`，macOS 和 Linux 使用对应的用户数据目录。当前文件缺失时可读取符合命名规则的备份。请先在官方国内版客户端登录。
- **导入凭据文件**：粘贴单个账号的 JSON，或使用 Magpie 的「从文件导入账号」选择 `.info`、`.json` 等文本凭据文件。假设你的凭据文件位于 `C:\WorkBuddy\workbuddy-desktop.info`，CLI 可运行 `magpie accounts import workbuddy C:\WorkBuddy\workbuddy-desktop.info --yes`。

凭据可以是扁平的 `{ "uid": "...", "accessToken": "...", "refreshToken": "..." }`，也可以是官方客户端的 `account` / `auth` 嵌套结构。本机读取只投影当前账号的必要字段，不导入 `accounts`、`allAccounts` 等其他账号，也不接受调用方指定文件路径。文件必须是非空的单个 JSON 对象，最大 256 KiB。

登录后在 Magpie 中选择「WorkBuddy国内版」，先核对账号、模型和积分，再按需发起简短对话。模型调用、绘图和搜索可能消耗额度。

## 独立账号入口的功能与限制

- 只接入国内版。只有用户主动选择「导入本机登录态」时才读取桌面客户端的固定凭据文件，不读取 Agent2API、浏览器或其他插件的登录态。Magpie 按账号保管授权和必要的续期进度，插件目录中不保存账号配置。
- 国际版凭据、数组或包含多个账号的导出、损坏文件会被拒绝。WorkBuddy 5.6 及以后版本若以 `$wbEncrypted` 加密保存凭据，本插件和上游 Agent2API 均无法直接导入，请改用网页登录。
- 有效凭据导入时只读核验账号身份，不消耗刷新令牌。带 `refreshToken` 的账号由 Magpie 自动续期；续期会轮换一次性令牌，共享该令牌的来源客户端可能因此需要重新登录。没有 `refreshToken` 的账号过期后需重新导入或网页登录。
- 内置 23 个对话模型和 2 个图片模型，支持按个人或企业账号更新目录及刷新失败回退。模型的实际可用性、权限和费用以服务端为准。
- 支持 Chat Completions 的 SSE 与普通 JSON 输出、工具调用、推理内容、用量和取消。适配层不自动重放已提交的对话，不提供 Responses API。
- 支持原生搜索、积分查询、签到及符合条件的奖励操作。查询本身不会领取奖励。签到和领取会改变账号状态，请按需操作，并检查宿主的自动签到设置。
- 生图与编辑使用非流式响应。编辑支持 JSON 内联 data URL 或 multipart 文件上传，接受 PNG、JPEG、WebP。参考图 1–16 张，单张最多 10 MiB，内联数据合计最多 14 MiB，图片请求正文最多 16 MiB。不支持蒙版或远程参考图链接。返回内联图片或允许来源的 HTTPS 链接；适配层不主动下载链接。

## 上游内核更新：自动记录与人工移植

本插件的独立账号内核直接来自上游 [`ProvidersPlugin/Agent2Providers`](https://github.com/ProvidersPlugin/Agent2Providers) 的 `agent2api-wasm-workbuddy` 预编译 WASM，外层 `src/` 为 Magpie 自写适配层。仓库通过 GitHub Actions 每天检查上游国内版正式版，并在发现更高版本时自动提交 [`upstream-release.json`](upstream-release.json)。这条提交只更新版本记录，不会移植源码或替换 WASM。

### 在 Magpie 中查看更新

- **安装方式**：从 `github:Hal-Wang17/magpie-workbuddy` 安装并跟踪 `main`。固定到旧标签或继续使用旧 ZIP 都不会获得后续的版本记录提交。
- **自动检查**：[`check-workbuddy-upstream.yml`](.github/workflows/check-workbuddy-upstream.yml) 每天北京时间 11:17（UTC 03:17）查询上游标签，也可在 GitHub 仓库的 Actions 页面选择 **Check WorkBuddy upstream → Run workflow** 手动检查。每次检查前先运行上游版本检测和记录相关的测试，仅在发现更高的正式版本时提交记录并推送到 `main`，同一版本不会重复提交。
- **查看上游新版**：仓库新增版本记录提交后，Magpie 的原生 Git 更新检查会看到远端 `main` 前进，「插件 → 已安装」会显示「有新提交」；没有更新时工作流不会提交。Magpie 0.1.7493 没有插件自定义上游徽标的接口，账号用量卡片上的更新按钮已回退，不再重新添加。
- **提交不等于升级**：安装这个新提交只会取得版本记录，不代表内核已经移植。安装后「有新提交」可能消失，但 `upstream-release.json` 的 `latestStableVersion` 仍会高于 `core/pack.json` 的 `version`，直到人工完成移植。插件的 `package.json` 版本与 WorkBuddy 内核版本相互独立。
- **读取记录**：`upstream-release.json` 的 `latestStableVersion` 是最新上游国内版正式号，`latestStableTag` 是精确标签，`releaseUrl` 指向上游发布页；`schemaVersion` 标识记录格式。通过 GitHub 比较 `latestStableTag` 与当前已移植版本对应的上游标签，可查看待移植改动。
- **版本来源**：GitHub API 分页读取标签后，只接受 `wasm-workbuddy-vX.Y.Z`，排除 `wasm-workbuddy-intl-vX.Y.Z`、预发布标签和其他组件。版本按数值比较，因此 `0.1.10` 晚于 `0.1.9`。接口、网络、JSON 或标签异常时工作流失败且不改写旧记录，也不会降级。当前集成版本始终以 `core/pack.json` 为准，待移植状态由 `latestStableVersion > core/pack.json.version` 推导。

### 插件运行时检查

- **区分两种提示**：「插件 → 已安装」中的「有新提交」来自仓库提交；插件运行时检查则直接读取上游标签，二者互不替代。
- **后台检查**：宿主提供 `client.tui.showToast` 时，插件加载后在后台检查一次。成功结果缓存 6 小时，期间再次加载会复用缓存，不是每 6 小时轮询。联网失败时回退到旧缓存，没有缓存则返回检查失败；两种情况都不会发送新版通知。
- **查看结果**：Magpie 0.1.7493 仅将新版通知写入日志，不会弹窗。打开 `~/.cache/magpie-workbuddy/upstream.json` 可查看内置版本 `current`、上游版本 `latest`、是否有新版 `updateAvailable`、检查时间 `checkedAt`、变更摘要 `summary` 和 GitHub 对比链接 `compareUrl`。同一上游版本只通知一次，记录保存在同目录的 `upstream-notified.json`。
- **运行版本来源**：用 `git ls-remote` 查询国内版正式标签，失败再读取 `releases.atom`。支持环境变量代理、`127.0.0.1:7897`、`git config http.proxy`、`127.0.0.1:17895` 和直连回退。

### 人工移植清单

- **绝不自动升级**：工作流和运行时检查均不下载或替换 WASM、不修改续期或账号逻辑，不创建标签或发布，也不安装插件。
- **移植时必须同步的位置**：
  1. 对照 `upstream-release.json` 的上游标签和比较页，替换 `core/workbuddy.wasm`；
  2. 同步 `core/pack.json` 的 `version` 和 `signature.value`（取上游官方发布 ZIP 中**已签名**的 `pack.json`，不要用源码 tag 里未签名的 `pack.json`；保留本仓库无空格的 `name`/`label`，并用 `official-2026` Ed25519 公钥验证签名，签名载荷含 `wasm.json` 哈希且 `ui=` 为空）；
  3. 修改 `src/abi.mjs` 中硬编码的期望 SHA-256 和报错文案里的版本号——**只换 WASM 不改这里会报「模块校验失败」**；
  4. 核对 `core/wasm.json`（宿主能力、origin、内存/并发要求）与 `src/` 宿主桥接；若上游改动了续期/刷新凭据/会话逻辑，重点核对 `src/account.mjs` 与 `src/host.mjs` 的续期适配（包括 `context.journal` 必须支持 `input.value === null` 释放已提交的持久化台账）。
- **移植完成**：`core/pack.json` 更新到记录中的上游版本后，待移植状态自动解除；`npm test` 会检查 `upstream-release.json` 不落后于已集成内核。
- **注意**：本功能已包含在仓库代码中，从 `github:Hal-Wang17/magpie-workbuddy` 正常安装或升级即可保留；请勿用旧版本地压缩包覆盖 `src/`。

## 独立账号入口的续期与故障处理

- 提交续期前先记录进度，取得新授权后先核验身份，通过后才替换原授权。资料核验暂时失败或上游明确拒绝续期时，台账按结果释放；已落盘的新凭据（`workbuddyPendingRefresh`）优先恢复核验而不重放一次性刷新令牌。请避免在续期过程中同时为该账号改名。
- 刷新凭据缺失或已到期（`refresh_token_expired`）时提示重新登录。若提示 `refresh_outcome_uncertain`，说明上次提交因网络或超时等原因结果无法确认；为避免重复使用一次性凭据，插件不会自动重发，请重新网页登录。若提示身份不一致，先确认所选账号和企业再登录。
- 出现「模块校验失败」时请重新解压完整包，不要单独替换 WASM 或关闭校验（人工移植上游新版内核时，必须按上文移植清单同步替换 WASM、`core/pack.json` 和 `src/abi.mjs` 中的期望 SHA-256）。出现账号锁不受支持的提示时请升级 Magpie。

## 停用与卸载

从 GitHub 安装时，在 PowerShell 中设置 `$plugin = 'github:Hal-Wang17/magpie-workbuddy'`。本地安装时，将 `$plugin` 设为原安装目录的绝对路径。按需选用下列命令。

| 用途 | PowerShell 命令 |
| --- | --- |
| 暂时停用 | `magpie plugin off "$plugin"` |
| 重新启用 | `magpie plugin on "$plugin"` |
| 移除本地插件注册 | `magpie plugin rm "$plugin"` |

移除注册后才可移动或删除目录。移除插件和退出账号是不同操作。如需清除登录记录，请先在 Magpie 中确认目标账号，尤其是在存在同名提供商或多个账号时。不要为卸载插件删除整个授权文件。

## 来源与验证

- 独立账号入口直接加载 `agent2api-wasm-workbuddy` 0.1.9 原版预编译 WASM 内核，未自行重编译。[对应上游完整源码 ZIP](https://github.com/ProvidersPlugin/Agent2Providers/archive/e3a3e7a45a72d633273a9e18dde5acc46e1982e4.zip) 包含内核、SDK 和构建脚本。Magpie 适配层新增本机只读凭据桥接与登录方法声明。网关入口见 `src/gateway.mjs`，仅使用标准客户端 API，不进行登录态导入。
- 网关验证使用模拟服务与虚构连接，覆盖多连接隔离、模型刷新、流式与普通对话、无密钥配置导入、错误及取消。没有在真实账号上发起对话。
- [上游版本源码及构建文件](https://github.com/ProvidersPlugin/Agent2Providers/tree/wasm-workbuddy-v0.1.9) · [WorkBuddy 内核](https://github.com/ProvidersPlugin/Agent2Providers/tree/wasm-workbuddy-v0.1.9/wasm/workbuddy) · [WASM SDK](https://github.com/ProvidersPlugin/Agent2Providers/tree/wasm-workbuddy-v0.1.9/wasm/sdk)。适配层源码见 `src/`，入口为 `src/index.mjs`。`core/pack.json` 描述的是原版插件，并非 Magpie 中开放的全部功能。
- `core/workbuddy.wasm`：1,254,795 字节；SHA-256 为 `d53bce51d236e38b259e33a9fc5cfeff7bb9f2a438f067869816c61139eed62f`，取自官方发布包 `agent2api-wasm-workbuddy-0.1.9-wasm32-unknown-unknown.zip`（SHA-256 `c2a860c554a0ecc8a4ef8a279b9a330afc2c4a52045b06505ffc372c99d6c72b`），并通过包内 `official-2026` Ed25519 签名校验。可用 `Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $plugin 'core/workbuddy.wasm')` 复核。此值只对应内核，不是 ZIP 的校验值。
- 许可证为 AGPL-3.0-only，全文见 [LICENSE](LICENSE)。原包的 [三份 MIT 许可声明](core/licenses/) 一并保留。再次分发时须遵守相应许可及提供完整对应源码的要求。
- 在源码仓库运行 `npm test` 可复测三种登录方式、凭据校验、文件安全、会话区分、网关密钥轮换和取消行为。发布前使用 Node 26.15.1、Bun 1.5.0 和 Magpie 0.1.7349 的隔离配置，检查了默认单一 WorkBuddy 入口、三种登录方式、网关按需加载与关闭、文件导入、续期、多账号隔离、模型列表、对话、图片及网关导入。线上服务响应由本地模拟，真实账号授权、调用及权益以服务端为准。
