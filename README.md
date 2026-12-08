# AiVerse 官方插件

AiVerse 官方插件的 monorepo：根目录下每个子目录是一个独立插件，各自打包、发布，通过 GitHub Release 分发安装包。

本仓库只放源码与发布用的脚本，不放索引。上架信息统一在 [yhdmgf/aiverseRules](https://github.com/yhdmgf/aiverseRules) 的 `index.json` 里维护。

## 仓库结构

```text
.
├── aiverse.dev-tools/            # 每个插件一个目录
│   ├── plugin.json               # 插件清单：id / version / runtime / contributes
│   ├── dist/                     # 运行时脚本
│   └── ...
├── bigorange.github-mcp/
├── scripts/
│   └── package_plugin.py         # 打包脚本
└── .github/
    └── workflows/
        └── release-plugin.yml    # 打 tag 自动打包并发 Release
```

## 当前插件

| 目录 | 插件 id | 版本 |
| --- | --- | --- |
| `aiverse.dev-tools` | `aiverse.dev-tools` | 1.1.1 |
| `aiverse.background-approval` | `aiverse.background-approval` | 1.1.1 |
| `aiverse.gateway` | `aiverse.gateway` | 1.0.3 |
| `aiverse.env-deps` | `aiverse.env-deps` | 1.1.0 |
| `bigorange.github-mcp` | `bigorange.github-mcp` | 1.5.3 |
| `aiverse.scientific-mode` | `aiverse.scientific-mode` | 1.0.2 |
| `aiverse.doubao-gateway` | `aiverse.doubao-gateway` | 1.1.1 |

## 发版流程

1. 改插件目录下 `plugin.json` 的 `version`；
2. 打 tag 推上去，tag 形如 `aiverse.gateway/1.0.4`（目录名或插件 id / 新版本号，必须与 `plugin.json` 一致）；
3. `Release plugin` 工作流校验版本后打包，产物 `.artifacts/{id}_{version}.zip`，自动创建同名 Release 并挂上这个 zip。

资产文件名固定为 `{id}_{version}.zip`，zip 根目录直接是 `plugin.json`，商店按这个名字取包。

## 本地打包

```bash
python3 scripts/package_plugin.py                    # 打包全部插件
python3 scripts/package_plugin.py aiverse.gateway    # 只打一个
```

产物在 `.artifacts/`，不发版时也可以手动触发工作流单独取这个 artifact。
