# Cboard 沟通板

Cboard 沟通板是基于开源项目 [Cboard](https://github.com/cboard-org/cboard)（GPL-3.0 协议）适配的 Nimi 辅助与替代沟通（AAC）应用，帮助存在言语或语言沟通障碍的用户通过图形符号组句并朗读发声。无需登录即可立即离线使用。

## 立即开始使用

1. 点击主沟通板上的图形卡片（如“是”、“否”、“食物”、“饮料”、“情绪”等），在顶部输出栏组合表达短语。
2. 点击顶部输出栏，使用设备内置的浏览器语音（Web Speech）直接朗读——访客预览模式 100% 离线可用。
3. 点击顶部工具栏的锁形图标解锁照护者编辑模式，可新增或修改卡片、调整网格布局、切换界面与朗读语言，或导入导出 `.obf` / `.obz` 及 Cboard JSON 沟通板备份。

## 可选 Nimi AI 能力

在 Nimi Center 连接您的 Nimi PC 后，可按需启用以下 AI 辅助能力：

- **AI 自然语句扩展（`composer` 槽位，AI 核心能力）：** 将简略的符号序列（例如“我 想要 喝水 请”）按当前语言与语气（自然、礼貌、儿童友好、紧急）实时流式扩展为完整自然的口语句子，并一键朗读。
- **照护者 AI 沟通板生成器（`composer` 槽位）：** 输入日常场景（如“晨间作息”、“医院就诊”、“学校午餐”），自动生成配套图形沟通板并优先匹配内置离线 Mulberry 符号库，一键保存并切换使用。
- **神经语音朗读（`speech` 槽位，可选）：** 使用在 Nimi Center 配置的神经 TTS 语音朗读符号与扩展句子；未连接或未配置时自动平滑回退到浏览器本地 Web Speech 语音，不打断沟通。
- **自定义图标绘制（`pictogram` 槽位，可选）：** 在卡片编辑器或 AI 沟通板生成器中，为符号库里缺少的专属物品、场景或人物生成定制 AAC 插画图标。

## 数据与隐私

- **访客数据隔离：** 未连接 Nimi 时，所有自定义沟通板、卡片与设置仅保存在本地浏览器（IndexedDB）中；已移除上游远程账号登录墙、Google Analytics、Azure Telemetry 及第三方商业广告脚本。
- **Nimi PC 托管存储：** 连接 Nimi PC 后，可在 Nimi AI Studio 中按需手动保存或加载自定义沟通板与常用短语（`cboard/v1/boards.json` 及自定义图片资源）；连接或临时断开均不会覆盖本地沟通板与正在组合的语句。
- **断开与撤销清理：** 退出登录、断开连接或权限撤销时，将立即中止进行中的 AI 任务并清空已认证的内存缓存。

## 使用说明与帮助

- 安装包内置完整 Mulberry、Cboard 与核心 ARASAAC 离线符号集；在线检索扩展 ARASAAC / Global Symbols 图库需网络连接。
- 为满足精简离线包体积要求，实验性摄像头眨眼开关（MediaPipe）未打入离线包，您仍可在“设置”中使用键盘/开关扫描辅助模式。
- 反馈问题或获取帮助请访问 [github.com/nimiplatform/cboard/issues](https://github.com/nimiplatform/cboard/issues)，上游项目地址为 [github.com/cboard-org/cboard](https://github.com/cboard-org/cboard)。
