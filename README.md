# AiVerse 官方插件

AiVerse 官方插件的 monorepo：根目录下每个子目录是一个独立插件，各自打包、发布，通过 GitHub Release 分发安装包。

本仓库只放源码与发布用的脚本，不放索引。上架信息统一在 [yhdmgf/aiverseRules](https://github.com/yhdmgf/aiverseRules) 的 `index.json` 里维护。

## 官方插件源

在 AiVerse 的「插件 → 插件源」里粘贴下面这一条，即可订阅 aiverse 官方插件源：

```text
https://raw.githubusercontent.com/yhdmgf/aiverseRules/main/index.json
```

| 仓库 | 作用 |
| --- | --- |
| [yhdmgf/AiVerse](https://github.com/yhdmgf/AiVerse) | 主程序（Android 客户端）源码 |
| [yhdmgf/aiverse-plugins](https://github.com/yhdmgf/aiverse-plugins) | 官方插件源码与 Release 安装包（本仓库） |
| [yhdmgf/aiverseRules](https://github.com/yhdmgf/aiverseRules) | 官方插件源索引 `index.json` |

索引里收录三类插件：本仓库自研插件（`aiverse.*`）、上游 AiCode 官方插件（`jieapi.*`，走其 Release），
以及其他作者投放到商店的插件（含 Nox 商店的直链包，`package_url` 直接指包地址）。

## 仓库结构

```text
.
├── aiverse.scientific-mode/      # 每个插件一个目录
│   ├── plugin.json               # 插件清单：id / version / runtime / contributes
│   ├── dist/                     # 运行时脚本
│   └── ...
├── aiverse.doubao-gateway/
├── aiverse.qq-bot/
├── scripts/
│   └── package_plugin.py         # 打包脚本
└── .github/
    └── workflows/
        └── release-plugin.yml    # 打 tag 自动打包并发 Release
```

## 当前插件

| 目录 | 插件 id | 版本 |
| --- | --- | --- |
| `aiverse.scientific-mode` | `aiverse.scientific-mode` | 1.0.2 |
| `aiverse.doubao-gateway` | `aiverse.doubao-gateway` | 1.1.1 |
| `aiverse.qq-bot` | `aiverse.qq-bot` | 0.2.0 |

本仓库只保留自研插件。dev-tools、后台审批、小浣熊网关、env-deps、github-mcp 等非自研插件已下线，
对应目录、tag、Release 资产一并移除，安装请走上游分发渠道。

## 发版流程

1. 改插件目录下 `plugin.json` 的 `version`；
2. 打 tag 推上去，tag 形如 `aiverse.qq-bot/0.2.1`（插件 id / 新版本号，必须与 `plugin.json` 一致）；
3. `Release plugin` 工作流校验版本后打包，产物 `.artifacts/{id}_{version}.zip`，自动创建同名 Release 并挂上这个 zip。

资产文件名固定为 `{id}_{version}.zip`，zip 根目录直接是 `plugin.json`，商店按这个名字取包。

## 本地打包

```bash
python3 scripts/package_plugin.py                    # 打包全部插件
python3 scripts/package_plugin.py aiverse.qq-bot    # 只打一个
```

产物在 `.artifacts/`，不发版时也可以手动触发工作流单独取这个 artifact。
