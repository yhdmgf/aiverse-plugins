# 豆包网页网关 1.2.6

根据用户提供的 `aiverse.doubao-gateway` 1.1.2（MIT）制作的本地修改版。清单中的仓库地址是原插件的上游，不代表上游发布或支持此版本。未修改或重签手机上的 APK。

## 开始使用

1. 选择一种方式安装：在 AiVerse「插件 → 开发中」启用本项目，或用「插件 → + → 本地 zip」导入。不要将两份同时启用。原版可保留。
2. 在「豆包网页网关」配置页的「导入凭据」导入豆包登录 Cookie（整串或 sessionid），可导入多个账号。
3. 设置每日自动签到（默认关闭，默认北京时间 09:00），变更后点「保存签到设置」。首次建议先点一次「立即签到」。

## 签到方式：用 Cookie 直接调官方接口

不需要手机控制、无障碍服务或内置浏览器。流程与豆包网关 APK 1.5.4 / 豆包活动页一致：

1. `POST /alice/user/launch`：取 `data.ug_campaign_info.campaign_group_code`（一般 `pc_incentive_task_mvp_v3`）。
2. `POST /alice/ug/campaign/v3/detail/`（`{"campaign_group_code": 编码}`）：查今天是否已签到。
3. `POST /alice/ug/campaign/landing/checkin`（`{"scene": 编码}`）：签到；返回 `checked_in`、`reward_status`、`continuous_days`、`idempotent`。

请求带 APK 相同的公共参数（`aid=1044603`、`device_platform=web`、`client_platform=pc_client`、`device_id/web_id/fp` 等）、Cookie、`Referer: https://www.doubao.com/chat/`、桌面 Chrome UA 与 `x-tt-passport-csrf-token`。

多账号支持：按导入顺序依次为每个已启用且含 Cookie 的账号签到，单个失败不影响其余账号，结果按账号显示在配置页。全部账号签到/已签到才算当天完成，部分成功会提示重试。

## 模型

- `doubao-chat`：豆包聊天（普通对话，非专家模式，默认）。
- `doubao-chat-expert`：豆包专家（自动专家模式）。
- `doubao-draw`：豆包绘画。
- 第三方模型：DeepSeek V4.1 Flash / V4 Pro、GLM 5.4 / 5.3 / 5.3 Flash、Kimi K3.1 Pro / Pro 高速 / K3、Qwen 4 Max / 3.8 Max / 3.8 Flash、MiMo V2.6 Pro / Flash。

`/v1/models` 与配置页会先尝试从豆包 `/alice/user/launch` 动态刷新模型列表（若返回了新的第三方模型则合并），拿不到时回退到上述内置列表。旧的 `doubao-work`、`doubao-2.1-*` 会转到 `doubao-chat-expert`；`draw`/`seedream` 走 `doubao-draw`。

## 行为与范围

- 自动任务默认关闭。启用后依赖插件运行及 AiVerse 在前台，约每 30 秒检查一次，到点不在前台则当日回到前台再尝试，不是系统闹钟。不自动补签昨天。
- 按北京时间每天最多自动尝试一次；当天手动尝试也会阻止当天继续自动触发。失败可人工核实后重试。同一天已确认签到后不再触发。
- 签到记录只保存时间、触发方式和结果码（及 `reward_status`、`continuous_days` 等返回摘要）。登录凭证仍加密保存在原插件凭据存储中。
- 聊天工具 `checkin` 只启动任务，`checkin_status` 可查询进度和结果。`running` 表示在执行，`done` 才表示当天已确认签到。
- ID 为 `aiverse.doubao-gateway`（与官方原版同 ID，安装会替换原版并沿用其数据目录），默认绑定 `127.0.0.1:6768`，首次需手动启动。只用签到无需启动网关。网关的原有登录、模型、额度查询等功能仍在原位置。
