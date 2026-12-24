# WorkBuddy 国内版 · Magpie 插件 0.2.2

在 Magpie 中直接登录 WorkBuddy 国内版，或通过本机 Agent2API 使用已有账号池。两种入口可以同时启用。

两个入口均使用 [WorkBuddy 官网](https://www.workbuddy.cn/)提供的官方 SVG 图标，随插件本地加载。

| 入口 | 账号归属 | 需要运行 Agent2API | 功能 |
| --- | --- | --- | --- |
| `workbuddy-agent2api` | Agent2API 负责选择账号 | 需要 | 读取授权模型、流式或普通对话 |
| `workbuddy` | Magpie 独立网页登录 | 不需要 | 对话、图片、搜索、积分与签到 |

## 从 GitHub 安装

在 Magpie 的「插件」中添加 `github:Hal-Wang17/magpie-workbuddy`，或在终端运行以下命令。

```powershell
magpie plugin add github:Hal-Wang17/magpie-workbuddy
```

要在 Magpie 中独立使用，请选择「WorkBuddy 国内版」并完成官方网页登录，也可以运行 `magpie plugin login workbuddy`。若已有其他插件提供 `workbuddy`，可先用 `magpie plugin use github:Hal-Wang17/magpie-workbuddy workbuddy` 切换。

使用本机 Agent2API 账号池时，请按下一节设置网关。需要本地安装时，可下载 [发布页的插件 ZIP](https://github.com/Hal-Wang17/magpie-workbuddy/releases/tag/v0.2.2)。

## 使用 Agent2API 已有的 WorkBuddy 账号

1. 安装本插件。启动本机 Agent2API，在「网关 API Key」中新建一把专用于 Magpie 的密钥，**只允许 WorkBuddy 国内版**。检查要使用的账号已在 Agent2API 启用，并按需限制可用模型和用量。请勿使用管理密钥或账号登录凭据。
2. 在 Magpie 的「WorkBuddy 国内版 · Agent2API 网关」中添加 API Key，把新建的网关密钥填入 Magpie 的专用输入框，刷新模型列表。不要把它写入插件目录、聊天或命令行。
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

适用于支持账号锁的 Magpie，已在 0.1.7187 上验证。将 ZIP 解压到固定位置，保留完整的 `magpie-workbuddy` 目录。**Magpie 登记的是目录绝对路径，不会复制插件。安装后不要移动或删除该目录。**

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

若使用本机网关，到此即可按文首步骤配置。只有想在 Magpie 独立管理 WorkBuddy 账号时，才需启动网页登录：

```powershell
magpie plugin login workbuddy
```

在浏览器中确认是 WorkBuddy 官方登录页后自行完成授权。若浏览器无法自动打开，可改用 `magpie plugin login workbuddy --no-open`。不要向他人发送登录链接、授权文件或令牌。

登录后在 Magpie 中选择「WorkBuddy 国内版」，先核对账号、模型和积分，再按需发起简短对话。模型调用、绘图和搜索可能消耗额度。

## 网页登录入口的功能与限制

- 仅接入国内版网页登录。不读取或导入 Agent2API、桌面客户端、浏览器或其他插件的登录态。Magpie 按账号保管授权和必要的续期进度，插件目录中不保存账号配置。
- 内置 23 个对话模型和 2 个图片模型，支持按个人或企业账号更新目录及刷新失败回退。模型的实际可用性、权限和费用以服务端为准。
- 支持 Chat Completions 的 SSE 与普通 JSON 输出、工具调用、推理内容、用量和取消。适配层不自动重放已提交的对话，不提供 Responses API。
- 支持原生搜索、积分查询、签到及符合条件的奖励操作。查询本身不会领取奖励。签到和领取会改变账号状态，请按需操作，并检查宿主的自动签到设置。
- 生图与编辑使用非流式响应。编辑支持 JSON 内联 data URL 或 multipart 文件上传，接受 PNG、JPEG、WebP。参考图 1–16 张，单张最多 10 MiB，内联数据合计最多 14 MiB，图片请求正文最多 16 MiB。不支持蒙版或远程参考图链接。返回内联图片或允许来源的 HTTPS 链接；适配层不主动下载链接。

## 网页登录入口的续期与故障处理

- 提交续期前先记录进度，取得新授权后先核验身份，通过后才替换原授权。资料核验暂时限流时，稍后重试可继续核验，宿主重启后也能恢复。请避免在续期过程中同时为该账号改名。
- 续期被明确拒绝时请重新登录。若提示 `refresh_outcome_uncertain`，说明上次提交结果无法确认；为避免重复使用一次性凭据，插件不会自动再提交，请重新网页登录。若提示身份不一致，先确认所选账号和企业再登录。
- 出现「模块校验失败」时请重新解压完整包，不要单独替换 WASM 或关闭校验。出现账号锁不受支持的提示时请升级 Magpie。

## 停用与卸载

从 GitHub 安装时，在 PowerShell 中设置 `$plugin = 'github:Hal-Wang17/magpie-workbuddy'`。本地安装时，将 `$plugin` 设为原安装目录的绝对路径。按需选用下列命令。

| 用途 | PowerShell 命令 |
| --- | --- |
| 暂时停用 | `magpie plugin off "$plugin"` |
| 重新启用 | `magpie plugin on "$plugin"` |
| 移除本地插件注册 | `magpie plugin rm "$plugin"` |

移除注册后才可移动或删除目录。移除插件和退出账号是不同操作。如需清除登录记录，请先在 Magpie 中确认目标账号，尤其是在存在同名提供商或多个账号时。不要为卸载插件删除整个授权文件。

## 来源与验证

- 网页登录入口直接加载 `agent2api-wasm-workbuddy` 0.1.8 原版预编译 WASM 内核，未自行重编译。[对应上游完整源码 ZIP](https://github.com/ProvidersPlugin/Agent2Providers/archive/e2792d01e4da30d711fca85241115b625bf579df.zip) 包含内核、SDK 和构建脚本。网关入口见 `src/gateway.mjs`，仅使用标准客户端 API，不进行登录态导入。
- 网关验证使用模拟服务与虚构连接，覆盖多连接隔离、模型刷新、流式与普通对话、无密钥配置导入、错误及取消。没有在真实账号上发起对话。
- [上游版本源码及构建文件](https://github.com/ProvidersPlugin/Agent2Providers/tree/wasm-workbuddy-v0.1.8) · [WorkBuddy 内核](https://github.com/ProvidersPlugin/Agent2Providers/tree/wasm-workbuddy-v0.1.8/wasm/workbuddy) · [WASM SDK](https://github.com/ProvidersPlugin/Agent2Providers/tree/wasm-workbuddy-v0.1.8/wasm/sdk)。适配层源码见 `src/`，入口为 `src/index.mjs`。`core/pack.json` 描述的是原版插件，并非 Magpie 中开放的全部功能。
- `core/workbuddy.wasm`：1,253,830 字节；SHA-256 为 `6fcfc2dd357d1e2a1c833e090155e1f8b164c9521c3ee77359bb3002f4dcd95b`。可用 `Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $plugin 'core/workbuddy.wasm')` 复核。此值只对应内核，不是 ZIP 的校验值。
- 许可证为 AGPL-3.0-only，全文见 [LICENSE](LICENSE)。原包的 [三份 MIT 许可声明](core/licenses/) 一并保留。再次分发时须遵守相应许可及提供完整对应源码的要求。
- 在源码仓库运行 `npm test` 可复测会话区分、网关密钥轮换和读取模型列表时的取消行为。发布前使用 Node 26.15.1、Bun 1.5.0 和 Magpie 0.1.7187 的隔离配置，检查了双入口加载、登录与续期、多账号隔离、模型列表、对话、图片及网关导入。线上服务响应由本地模拟，真实账号授权、调用及权益以服务端为准。
