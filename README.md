# FoxOS

FoxOS 是一款本地项目工作台。项目负责人可以沿着流程图查看每一步做了什么，打开技术卡比较方案和实现依据，或在某个版本上追问。开发助手可以通过 MCP 直接记录决策、实验和验证结果。

**[下载 Windows x64 桌面版](https://github.com/extremetarn/FoxOS/releases/latest/download/FoxOS-Windows-x64.zip)** · [版本说明和 SHA-256 校验文件](https://github.com/extremetarn/FoxOS/releases/latest)

完整解压后双击 `FoxOS/FoxOS.exe`，无需另装 Node.js。适用于 Windows 10 或 11 x64，需 .NET Framework 4.8 和 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。程序尚未签名。

![FoxOS 项目总览，展示项目流程、技术档案和本轮记录](docs/images/foxos-home-1440.png)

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

首次使用可选「查看 FoxOS 规划示例」→「建立回放项目」。打开「技术档案」里的 UI-01，比较两版快捷导航方案，再点开第 1 版的追问，看看建议怎样影响了后续设计。

## 可以做什么

- **[项目流程](docs/images/foxos-nodes.png)** 记录每个项目自己的先后顺序、并行任务和验收条件。报告引用具体版次，后来修订技术卡也能回看当时的依据。
- **[思维实验室](docs/images/lab-compare.png)** 围绕同一个情景对照候选算法与基线，分别保留推演、实测、反例和复现条件。
- **[技术储备池](docs/images/pool-overview.png)** 按问题和环境查找经复核的技术，固定采用的版本，跟踪实际效果。可用本地 JSON 文件手动导入导出。
- **[助手接入](workbench/README.md#让助手接手记录)** 按项目向不同宿主授权，配合 [FoxOS Skill](workbench/skills/foxos/SKILL.md) 记录和回查。请把令牌保存在宿主的私有配置中。

项目数据默认存储在当前用户主目录下的 `.foxos/local`，也可用 `FOXOS_HOME` 指向独立目录。项目档案 ZIP 便于离线阅读，无法用来恢复数据库。请单独备份数据目录，妥善保管明文导出文件。

## 从源码构建 Windows 桌面版

在 Windows 10 或 11 x64 上准备 .NET Framework 4.8、WebView2 Runtime 和官方 Node.js x64。完成 `npm ci` 后，在 `workbench` 目录执行 `npm run desktop`，打开仓库根目录的 `output/desktop/FoxOS/FoxOS.exe`。桌面版通过本机管道访问存储，无需启动浏览器服务。

详见[工作台指南与测试步骤](workbench/README.md)和[桌面版指南](workbench/desktop/README.md)。

## 许可证

[GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0-only）
