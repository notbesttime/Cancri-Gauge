# Cancri Gauge

> Cancri Code 的用量仪表 —— 挂在软件里的实时用量悬浮窗

在 Cancri Code 窗口里挂一个小悬浮窗，随时看到：

- **套餐额度**：还剩多少钱、用了百分之几、剩几天
- **真实对话速度**：当前 / 最近一次 / 平均，单位 tok/s
- **各模型占比**：含每个模型用了多少 token
- **用量统计**：今天 / 24h / 7天 / 30天 / 全部，点一下就切

收起时是一个胶囊：左边环形进度 + 可用余额，右边直接显示当前速度，**不展开也能看**。

<img src="docs/overlay-card.png" width="300" alt="展开的悬浮窗">
<img src="docs/overlay-pill.png" width="300" alt="收起的胶囊">

<sub>左：展开状态（套餐额度 / 对话速度 / 累计用量 / 各模型占比 / 今日费用）· 右：收起状态<br>截图为示例数据</sub>

> App 里已经能看到用量明细，但看不到「总用量」和「各模型占比」——这个插件补的就是这块。

## 前置要求

- Windows 10 / 11
- Node.js 18 或更新（`node -v` 能跑就行）
- 已安装并登录 Cancri Code

## 让 AI 帮你装（推荐，零手工）

把下面整段**复制给你的 AI 助手**（Claude Code / Cursor / Cline / 通义灵码 / 任何能执行命令的都能用）。
它会自己装好，你只需要双击 Cancri Code 图标。

```
请帮我在本机安装「Cancri 用量悬浮窗」。这是一个给 Cancri Code 加用量悬浮窗的
小插件，仓库地址：https://github.com/notbesttime/Cancri-Gauge。

我的目标：装完之后我只要双击 Cancri Code 图标就能自动带悬浮窗，
不需要我自己去双击任何 .bat 文件。

请按这个顺序做：

1. 确认是 Windows，执行 node -v 看版本。低于 18 或没有 Node.js，先告诉我怎么装。

2. 把仓库 clone 或下载到一个固定目录（路径尽量不要有空格），进入该目录。

3. 执行：node install.mjs --yes

4. 如果第 3 步报「没找到 cancri-code.exe」：
   - 在磁盘上搜索 cancri-code.exe（常见位置：C:/Users/<我>/AppData/Local/Programs/、
     D:/ 下的 Games 目录、或开始菜单快捷方式指向的位置）
   - 找到后把它写进插件目录的 config.json，格式：
     {"exe": "完整路径"}
   - 然后重新执行 node install.mjs --yes

5. 确认输出里这 4 项都是 [OK]：
   config.json 指向正确 / 快捷方式已备份 / 隐藏启动器已生成 / 快捷方式已接管

6. 执行 node install.mjs --check 复核一遍，把结果给我看。

7. 最后告诉我两件事：
   - 现在要把 Cancri Code 完全关掉，再从桌面图标重新打开（这一步必须我自己做）
   - 以后怎么卸载（双击 完全卸载.bat）

约束（请务必遵守）：
- 不要用 taskkill /F 强杀正在运行的 Cancri Code。
- 不要改注册表、不要加开机自启、不要设全局环境变量。
- 如果 Cancri Code 正开着，只提醒我关掉重开，不要替我重启它。
- 不要修改插件源码；装不上就把报错原文发给我。
```

### 超短版（懒人一句话）

不想贴那么长，只给 AI 这一句也能跑：

```
帮我装这个 Cancri Code 用量悬浮窗插件：把 https://github.com/notbesttime/Cancri-Gauge clone 下来，
在该目录执行 node install.mjs --yes，自检 4 项全 [OK] 就告诉我
"把 Cancri Code 关掉重开"，装不上把报错原文发我。别用 taskkill /F 杀我的 App。
```

装完的效果：**以后双击 Cancri Code 图标，右下角就自动有悬浮窗**，不用再碰任何脚本。

> 为什么需要"关掉重开一次"：悬浮窗靠 WebView2 的调试端口注入，而这个端口只能在
> App 进程**启动的那一刻**开启。所以第一次装完要重启 App，之后就一直是自动的了。

## 手动安装（三步）

不想用 AI 的话，自己点也行：

### 1. 下载

```
git clone https://github.com/notbesttime/Cancri-Gauge
cd Cancri-Gauge
```

### 2. 双击 `接管快捷方式.bat`

或者命令行 `node install.mjs --yes`（两者等价，后者输出更详细）。

它会自动：找到 App 位置 → 写 `config.json` → 生成 `隐藏启动.vbs` → 接管快捷方式（先备份）。

### 3. 重新打开 Cancri Code

从桌面图标启动，约 1–2 秒后右下角出现悬浮窗。以后每次启动都自动挂上。

## 卸载

一键彻底卸载：双击 `完全卸载.bat`，会问你要不要连用量历史一起删。

也可以单独操作：

| 做什么 | 怎么做 |
| --- | --- |
| 只去掉悬浮窗 | 双击 `卸载悬浮窗.bat` |
| 恢复快捷方式 | 双击 `还原快捷方式.bat` |
| 全部清干净 | 双击 `完全卸载.bat`，选 2 |

卸载**不会**影响 App 本身，也不会动你的任何设置。

## 它到底改了系统哪些东西

装完只动两个地方，其它一概不碰：

| 位置 | 改了什么 | 怎么还原 |
| --- | --- | --- |
| 桌面 + 开始菜单的 `Cancri Code.lnk` | 目标改成 `wscript.exe` + `隐藏启动.vbs` | 自动备份，双击 `还原快捷方式.bat` 即恢复 |
| 项目文件夹内 | 生成 `隐藏启动.vbs`、`config.json`、`data/` | 删掉文件夹即可 |

**明确不碰的**（已实测确认）：

- ✗ 注册表 —— 不写任何 `Run` 启动项
- ✗ 全局环境变量 —— `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 只在启动 App 的那一个进程里临时设置，系统里查不到
- ✗ 启动文件夹 —— 除非你自己双击了 `开机自启-安装.bat`
- ✗ 计划任务
- ✗ App 自身的安装目录和 `AppData/com.cancri.code` —— **只读不写**
- ✗ 你的对话内容

**唯一会驻留的后台进程**是看护脚本（`watch.mjs`）。它会在 App 关闭 **10 分钟**后自动退出，不会永远挂着。

## 它是怎么读到数据的

| 数据 | 来源 |
| --- | --- |
| 套餐额度 / 官方用量 / 模型占比 | App 自己的接口（用你已登录的会话） |
| 逐轮速度 / token | App 写在本地 `store/chat-archives.json`（旧版）或 `store/chat-archives-v2/items/*.json.zst`（新版，zstd 压缩） |
| 实时速度 | 读 App 界面正在显示的 `tok/s` 文本 |

技术上，它通过 WebView2 的**远程调试端口**（CDP）把一段脚本注入 App 页面，
于是能读到页面数据、也能在页面上画悬浮窗。这个端口只能靠环境变量在**进程启动时**开启，
所以安装脚本改的是快捷方式——让它带着环境变量启动 App。

## 隐私

- **不连任何第三方服务器**。唯一的外部请求是 App 自己的接口，用你本机已有的登录状态。
- **不上传任何数据**。所有统计在本机算，`data/` 目录不会离开这台电脑。
- **不读对话内容**。只读 token 数、模型名、耗时这些**计量字段**。
- 注入的脚本**不发网络请求**，数据由本地进程推给它。

## 常见问题

### 悬浮窗没出现？

1. 跑 `node config.mjs` 看有没有找到 App
2. 确认 App 是从**桌面快捷方式**启动的
3. 双击 `启动.bat`，它会打印卡在哪一步
4. 检查 `9222` 端口有没有被别的程序占用

### 速度一直是 0 或横杠？

需要至少完成**一轮对话**才有数据。刚装时历史是空的。

### 用了外接模型，名字是一串 uuid？

插件会读 App 里存的自定义模型名，通常 5 分钟内自动对上。
也可手动：`node watch.mjs --names`。

### 「官方未计」是什么意思？

那些模型不在官方用量接口里（自建接入点 / 未上报），只能用本地对话记录统计，
所以只报 token 和轮次，不算占比、不算钱。

## 命令行

```
node boot.mjs              启动 App（带调试端口）+ 挂悬浮窗 + 看护
node boot.mjs --serve      同上，并启动本地网页面板
node watch.mjs             只跑看护（注入 + 定时推送）
node watch.mjs --names     同步外接模型名
node inject.mjs --persist  注入并持久化（App 内重载后自动回来）
node inject.mjs --remove   移除悬浮窗
node inject.mjs --status   查看状态（JSON）
node collect.mjs           采集一次官方用量
node config.mjs            环境诊断
node install.mjs --yes     一步装完（非交互）
node install.mjs --check   只体检不改动
node 卸载全部.mjs --purge   彻底卸载含数据
```

## 文件结构

```
overlay.js         悬浮窗本体（注入 App 页面，Shadow DOM，零网络）
watch.mjs          看护：注入 + 每 12 秒推送 + 每 60 秒采集
boot.mjs           一键启动器
inject.mjs         CDP 注入 / 移除 / 状态
collect.mjs        官方用量采集（额度 / 调用明细）
history.mjs        对话归档 -> 逐轮历史（速率来源）
dataset.mjs        范围聚合 + 打包（server 与 watch 共用）
config.mjs         路径 / 端口配置与自动探测
install.mjs        一步式安装器（给 AI 和人用）
卸载全部.mjs        彻底卸载（--purge 连数据一起删）
server.mjs         本地网页面板服务
dashboard.html     网页面板
接管快捷方式.ps1    安装：探测路径 + 改快捷方式 + 写 config.json
还原快捷方式.ps1    卸载：恢复原快捷方式
```

## 网页面板（可选）

不想用小悬浮窗的话，还有个完整的网页面板：

```
node boot.mjs --serve
```

浏览器打开 http://127.0.0.1:8790 ，能看到更宽的图表、完整的模型排行和每日趋势。
面板数据来自本机，不走外网。

<img src="docs/dashboard.png" width="640" alt="网页面板">

## 换了 App 版本还能用吗

App 升级时可能改动本地存储格式——这个插件以前就因为一次改版而读不到数据。
现在做了**两层兜底**，遇到变化会自己找路，不需要你动手：

| 层级 | 做法 | 覆盖的情况 |
| --- | --- | --- |
| ① 通用归档发现 | 不写死文件名，在 App 数据目录里搜能解析出 `turnStats` 的文件；解压按**文件头魔数**自动识别 zstd / gzip / xz / brotli / 明文 | 改路径、改目录结构、改压缩算法 |
| ② 官方明细兜底 | 归档彻底读不到时，改用官方逐次调用明细（`data/calls.jsonl`）算时间范围，界面标注**（据官方明细）** | 归档格式完全不可解析 |

只有两层都失败时，才会提示「本地归档读不到」并说明原因。

**自己排查**（一般用不到）：

```
node history.mjs      # 看能不能重建轮次历史
node config.mjs       # 看能不能找到 App
```

## 已知限制

- **仅 Windows**（依赖 WebView2 调试端口）
- App 升级可能改变本地归档格式。已同时支持 v1（单个 `chat-archives.json`）与 v2（`chat-archives-v2/items/*.json.zst`，zstd 分片）；万一再变，悬浮窗会明确提示「本地归档读不到」并给出原因，而不是静默显示 0
- 悬浮窗必须在 App 启动时注入，**不能对已运行中的 App 临时启用**
- 「全部」用官方聚合（权威）；其它范围来自本地归档，所以**轮次数会少于官方调用次数**（一个回合可能发多次请求），界面分别标了「轮」和「次」
- 今日费用取自官方明细（单次最多 99 条），命中上限时标 **≥** 表示下限
- 不计算外接自定义模型的费用（官方不返回该数据）

## License

MIT
