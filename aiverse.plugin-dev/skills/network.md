---
name: 使用网络
description: 安装 / 更新开发规则时需要访问网络：用 npx 从 GitHub 克隆 yhdmgf/aiverse-plugin-skill，并从 npm 拉取依赖。
---

# 使用网络

本插件本身不做任何网络请求；只有在你点击「安装 / 更新开发规则」或「一键安装 Node.js」时才需要联网：

- `npx skills add yhdmgf/aiverse-plugin-skill` 会从 GitHub 克隆 Skill 仓库，并从 npm 下载 `skills` CLI 及其依赖。
- 「一键安装 Node.js」会通过系统包管理器（apt-get / apk / pkg / dnf / yum）下载 Node.js 与 npm。

其余操作（环境检测、读写 `~/.aiverse/skills/`）都在本机完成。
