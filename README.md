# FoxOS

FoxOS 是一款可以离线使用的本机项目工作台。沿着项目流程打开每次技术选型，查看当时为什么选它、试过什么、最后效果如何。你也可以给开发助手授权，让它在开发过程中记录这些内容。

**[下载 Windows x64 桌面版](https://github.com/extremetarn/FoxOS/releases/latest/download/FoxOS-Windows-x64.zip)** · [版本说明与 SHA-256 校验文件](https://github.com/extremetarn/FoxOS/releases/latest) · [工作台指南](workbench/README.md)

本版不需要 NAS、服务器或 FoxOS 账号。项目、实验和技术储备池都保存在本机，不提供项目交接或跨设备同步。助手接入可选，其联网行为取决于你使用的宿主。

![FoxOS 项目总览，展示项目流程、技术档案和本轮记录](docs/images/foxos-home-1440.png)

## Windows 安装

适用于 Windows 10 / 11 x64。需要 .NET Framework 4.8 和 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。桌面包内置 Node.js，无需另装。程序尚未签名。

1. 从同一个版本下载 ZIP 和同名的 `.sha256` 文件。在下载目录打开 PowerShell，执行下方命令。校验失败请停止使用并重新下载。
2. 将整个 ZIP 解压到一个长期使用的新目录，双击 `FoxOS\FoxOS.exe`。保留同目录的 DLL 和子文件夹。
3. 选择「新建项目」开始记录，或选「查看 FoxOS 规划示例 → 建立回放项目」。在「项目流程」打开 UI-01，点「版本对比」，查看菜单的实现为什么从 HTML Popover API 改成 React useState。

```powershell
$zip = 'FoxOS-Windows-x64.zip'
$expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw).Trim() -split '\s+')[0]
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) { throw '校验失败' }
'校验通过'
```

## 如何使用

- **[项目流程](docs/images/foxos-nodes.png)**　先建流程节点，再记录选型。比如在「存储开发」下建一张「SQLite」卡，写清约束、备选、取舍、代价和复评条件。一个节点可以关联多张卡。报告和追问能回到当时的版本。
- **[思维实验室](docs/images/lab-compare.png)**　针对同一情景对照候选算法和基线，分别记下推演、实测、反例与复现步骤。
- **[技术储备池](docs/images/pool-overview.png)**　按分类浏览，也可以组合关键词和分类查找方法。一张卡可归入多个分类。采用时引用确切版本，实践后记录结果，出现反例会暂停推荐。
- **[助手接入](workbench/README.md#让助手接手记录)**　在「项目设置 → 本机 MCP 宿主」按项目授权。把界面生成的配置存入宿主的私有配置，并按需安装包内的 [FoxOS Skill](workbench/skills/foxos/SKILL.md)。配置含令牌，请勿分享或提交到 Git。

## 本机备份与升级

默认数据目录是 `%USERPROFILE%\.foxos\local`，其他系统为 `~/.foxos/local`。若设置过 `FOXOS_HOME`，请以它指向的目录为准。桌面版与浏览器版使用同一数据目录时会看到相同的记录。

1. 退出桌面版，停止浏览器版服务和所有使用该目录的 FoxOS MCP 进程。将整个数据目录复制到安全位置。项目档案 ZIP 是供阅读的明文副本，不能用它还原工作台。
2. 从 v0.1.0 升级时，将新版解压到新目录，沿用原账户和原数据目录。已存入本机的卡片、历史和验证记录保留。新版已移除技术池 JSON 交换功能，如有尚未导入的旧文件，请先在旧版核实处理并重新备份。
3. 启动后检查已有项目、附件和技术卡。若接入了助手，更新宿主配置中的程序路径和 Skill，再重连 MCP。若意外看到空库，先检查账户和数据目录，保留备份。

## 从源码运行浏览器版

安装 [Node.js](https://nodejs.org/) 24.12 或更新版本，然后在终端运行

```sh
git clone https://github.com/extremetarn/FoxOS.git
cd FoxOS/workbench
npm ci
npm run build
npm start
```

在自己的浏览器里打开终端显示的登录链接。服务只监听 `127.0.0.1`，链接包含登录信息，请勿分享。按 Ctrl+C 停止服务。Windows 也可以双击仓库根目录的 [启动 FoxOS.cmd](启动%20FoxOS.cmd)，它会准备依赖并打开浏览器。

## 从源码构建 Windows 桌面版

在 Windows 10 或 11 x64 上准备 .NET Framework 4.8、WebView2 Runtime 和官方 Node.js x64。完成 `npm ci` 后，在 `workbench` 目录执行 `npm run desktop`，打开仓库根目录的 `output/desktop/FoxOS/FoxOS.exe`。桌面版通过本机管道访问存储，无需启动浏览器服务。

详见[工作台指南与测试步骤](workbench/README.md)和[桌面版指南](workbench/desktop/README.md)。

## 许可证

[GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0-only）
