# 工作流映射

一个 YAML = 界面里一个可选的「模型」。在 `config.toml` 的 `[[providers]]` 里用 `workflow = "文件名（不带 .yaml）"` 引用。

## 自建 ComfyUI（comfy_local）

1. 在 ComfyUI 里打开工作流，菜单选 **导出 (API)**（Export (API)），存成 `workflows/xxx.json`。
2. 打开这个 JSON，找到要改的节点号：提示词所在的 `CLIPTextEncode`、种子所在的采样器、首帧的 `LoadImage`、最后保存视频的节点等。
3. 复制 `minimax_i2v.yaml`，把节点号改成你的。
4. 在 `config.toml` 里加一个 `[[providers]]`，`adapter = "comfy_local"`，`workflow = "xxx"`。
5. 运行 `python -m app.cli providers` 检查连接，再 `python -m app.cli gen --provider <id> --prompt "..."` 试一条。

字段说明：

| 字段 | 作用 |
| --- | --- |
| `step_kind` | `video` / `keyframe` / `voice` / `sfx` |
| `slots` | 槽位写到哪个节点。`max` 是最多几个；多个输入时用 `nodes: ["31", "32"]` 依次写入 |
| `params` | `prompt`、`negative`、`seed`、`duration`、`width`、`height` 写到哪。没传的参数保留工作流原值 |
| `transform` | `sec*24` 把秒换成帧数；`sec*24+1` 再加 1 帧；还有 `int`、`float`、`str` |
| `aspect_sizes` | 画幅对应的宽高，`params` 里写了 `width` / `height` 时用 |
| `outputs` | 只收这些节点的输出；不写就收全部输出 |
| `durations` / `aspects` | 界面里可选的时长和画幅；不写就不限制 |
| `max_parallel` | 同时最多提交几条（单卡一般是 1） |

## aigate（comfy_aigate）

aigate 的 `allowInput` 结构由你在 aigate 后台导出的工作流决定，所以用「模板 + 占位符」：

1. 把 aigate 给你的 allowInput 示例存成 `workflows/xxx.allow_input.json`。
2. 把要替换的值改成占位符：`"{{prompt}}"`、`"{{seed}}"`、`"{{first_frame}}"`、`"{{character.1}}"`（第二张角色图）。
   整个字符串只有一个占位符时会保留原类型（数字还是数字）。
3. YAML 里写 `allow_input: xxx.allow_input.json`，`slots` 里列出支持的槽位（只用到 `max`，不需要 `node`）。
