# Flipbook 工作台

自用的 AI 影片工作台：管理镜头和 Take，统一接入自建 ComfyUI、aigate、即梦等模型。
架构说明见项目文档《Flipbook 工作台 · 技术架构》。

当前进度：**路线第 2 步**——后端（数据库、任务 worker、Mock / ComfyUI 本地 / aigate 三个适配器、命令行、API）加上网页界面（首页、分镜导入、镜头工作区、Take 对比与选定、实时进度、深浅两套主题）。

## 准备

- Python 3.11 或更高
- Node.js 18 或更高（前端）
- ffmpeg（加入 PATH）。Mock 模型用它生成测试视频，入库时用 ffprobe 读尺寸和时长

## 一键启动（Windows）

双击仓库根目录的 **start.bat**。第一次会自动建 Python 环境、装前后端依赖、生成 config.toml（几分钟），以后再双击就直接启动。
它会打开两个黑色窗口（后端 8700、前端 5173），并自动打开浏览器。用的时候这两个窗口不要关；关掉窗口就停止服务。

## 手动安装（Windows PowerShell）

```powershell
cd D:\workspace\Project\flipbook\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy config.example.toml config.toml
```

macOS / Linux 把激活命令换成 `source .venv/bin/activate`，复制命令换成 `cp`。

## 先用 Mock 跑通

```powershell
python -m app.cli providers
python -m app.cli gen --provider mock --prompt "low angle, a beetle chewing a leaf" --count 2
```

几秒后会打印两条 Take 的视频路径（在 `backend/data/storage/blobs/` 下）。

## 接自己的 ComfyUI

1. 在 ComfyUI 里「导出 (API)」工作流，放到 `backend/workflows/`。
2. 按 `backend/workflows/README.md` 写映射 YAML（可以照着 `minimax_i2v.yaml` 改节点号）。
3. 在 `config.toml` 里把对应的 `[[providers]]` 改成 `enabled = true`。
4. 检查连接并试一条：

```powershell
python -m app.cli providers
python -m app.cli gen --provider minimax_local --prompt "..." --first-frame D:\ref\k2.png
```

aigate 同理：填好 `token`、`app_id`，并把 `workflows/aigate_i2v.allow_input.json` 换成 aigate 导出的真实 allowInput 结构。

## 启动 API

```powershell
uvicorn app.main:app --port 8700
```

浏览器打开 http://127.0.0.1:8700/docs 可以直接试所有接口。进度事件在 `ws://127.0.0.1:8700/api/v1/events`。

## 打开界面

后端保持运行，另开一个终端：

```powershell
cd D:\workspace\Project\flipbook\frontend
npm install
npm run dev
```

浏览器打开 http://localhost:5173 。开发模式下 `/api` 会自动转发到 8700 端口，不用填后端地址。

- **导入分镜**：首页「导入分镜 JSON」，粘贴或选文件，也可以把 .json 直接拖到首页。让外部 AI 生成分镜的提示词在 `schemas/外部AI拆分镜提示词.md`，示例在 `schemas/shotlist.example.json`。
- **生成与挑选**：进项目后选镜头 → 右侧选模型、时长、画幅 → 底部写提示词点「生成」（Ctrl/⌘ + Enter）→ 点 Take 放到播放器 →「选用这条」。
- **生成图片**：先在「模型与密钥」添加「阿里云百炼 · 生图」（填百炼 API Key，选 qwen-image / Z-Image 型号）。之后镜头的首帧、尾帧、参考图，设定的「角色版提示词」旁边，素材库顶部，都有「AI 生成」：同一个弹窗，生成的图全进素材库，点「用这张」放到对应位置。
- **手机或另一台电脑访问**：后端用 `uvicorn app.main:app --host 0.0.0.0 --port 8700` 启动，前端 `npm run dev -- --host`，再在设置里填后端地址，并把前端地址加进 config.toml 的 `cors_origins`。

## 测试

```powershell
pytest
```

`tests/test_e2e.py` 会用 Mock 走一遍完整流程（数据库、worker、API），需要依赖和 ffmpeg 都装好。

## 目录

```
frontend/
  src/
    api/         请求、类型、WebSocket 事件
    platform/    平台差异（以后桌面端、手机端各换一个实现）
    theme/       深色 / 浅色变量与通用样式
    features/    home（首页、导入）、shots（镜头工作区）、settings
schemas/         分镜 JSON 的 Schema、示例、给外部 AI 的提示词
backend/
  app/
    api/         REST 接口与 WebSocket
    db/          数据表
    domain/      资产入库、发起生成
    jobs/        worker、下载、事件
    providers/   模型适配器：mock、comfy_local、comfy_aigate、aigate_studio、bailian_image（百炼生图）；workflow.py 是映射逻辑
    storage/     本地存储（S3 在路线第 6 步）
    media/       ffprobe
    cli.py       命令行
  workflows/     工作流映射 YAML
  tests/
```

## 下一步（路线第 3 步）

素材库、角色 / 场景 / 风格设定、参考图拖进槽位（首帧、尾帧、角色……）、缩略图和低码率代理、来历链。

还欠着的：ComfyUI 的 /ws 实时进度（现在是轮询，进度只有开始和结束）、Alembic 迁移（现在新增列会自动补上）。
