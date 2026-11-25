/** 发给外部 AI 的提示词：把稿子或现成的分镜变成 flipbook.shotlist/1 JSON。 */

export const SHOTLIST_EXAMPLE = `{
  "format": "flipbook.shotlist/1",
  "project": { "name": "项目名", "aspect": "16:9", "style": "整体画面风格，如：16mm 胶片，暖绿调" },
  "characters": [ { "name": "角色名", "description": "外貌、服装" } ],
  "locations": [ { "name": "地点名", "description": "环境" } ],
  "props": [ { "name": "道具名", "description": "外观" } ],
  "scenes": [
    {
      "code": "1-1", "time": "日", "interior": false, "location": "地点名",
      "shots": [
        {
          "code": "S01",
          "duration": 4,
          "camera": "远景 / 缓推",
          "description": "画面内容（中文，必填）",
          "characters": ["角色名"],
          "props": ["道具名"],
          "dialogue": [ { "character": "角色名或旁白", "line": "台词或旁白原文" } ],
          "sfx": "音效",
          "image_prompt": "画面提示词（静态首帧图）",
          "prompt": "视频提示词",
          "negative": null
        }
      ]
    }
  ]
}`;

const FORMAT_RULES = `格式要求：
- 只输出 JSON，不要任何解释文字
- description 是唯一必填字段，用中文写画面
- characters 里的名字要和顶部 characters 列表完全一致；同一地点用同一个 location 名字
- props 只列需要参考图来保持一致的关键道具（反复出现、或外观很具体的），名字和顶部 props 列表一致；没有就空数组
- 台词、旁白写进 dialogue：[{"character": "说话人", "line": "原文"}]，旁白的说话人写「旁白」
- 场号 code 如 1-1；镜头号 code 用 S01、S02……每场重新计数
- 没有的信息留空字符串、空数组或 null，不要编造

JSON 格式：
${SHOTLIST_EXAMPLE}`;


/** 专业提示词写法：画面（首帧图）+ 视频，两条都写 */
export const PROMPT_RULES = `提示词写法（每个镜头两条，都用中文，写成完整的句子，不要堆关键词）：

【全片风格锚】先把整体风格写成一句固定的描述（例：「黑白 16mm 胶片颗粒，高对比，暗角，画面里唯一的彩色是 XX」），每条提示词末尾原样带上。某一段换色调时，把这一段的色调写进这一段的每条提示词。

【image_prompt 画面提示词】用来生成首帧 / 关键帧图片，只写静态画面，不写任何运动。按顺序写：
1. 画幅与构图：主体在画面哪个位置，前景 / 中景 / 背景各有什么，需要给字幕留白时写明留在哪
2. 景别与机位角度（平视 / 低机位 / 俯拍 / 过肩……）
3. 主体：外观写具体（年龄感、发型、服装、材质、颜色）；真实人物只写剪影、背影或局部
4. 场景与时代细节（器物、陈设、天气、时间）
5. 光线：光源是什么、从哪个方向来、软还是硬、什么时间
6. 色彩与质感：本段色调 + 全片风格锚
7. 镜头：焦段、景深

【prompt 视频提示词】用来生成视频，60～150 字。按顺序写：
1. 镜头：景别 + 机位角度 + 运镜（方向、速度、从哪到哪）
2. 主体与动作：动作从开始到结束的过程和节奏；一个镜头只写一个主要动作
3. 环境里的动态：风、烟、尘、光影变化、背景人群
4. 光线与色调（和画面提示词一致）
5. 全片风格锚
6. 排除：无文字、无字幕、无水印；真实人物再加「面部不可见」

【后期元素】字幕、标题、日期、数字跳动、图标弹出等后期加的东西，不写进两条提示词，排除里写「无文字」；纯文字镜头只写背景画面。

示例：
description：光脚长发的年轻人剪影背对镜头，面前一台老式电脑屏幕亮起
image_prompt：16:9，画面中央偏左是一个长发赤脚的年轻人背影剪影，盘腿坐在木地板上，面前一台七十年代米色外壳的老式电脑，屏幕是房间里唯一的光源。全景，略低机位平视。昏暗的房间，墙上隐约有手绘海报。屏幕的冷绿色光从正前方打亮人物的头发轮廓。黑白 16mm 胶片颗粒，高对比，暗角，只有屏幕绿光保留颜色。35mm 焦段，浅景深。
prompt：全景，略低机位，镜头从人物身后缓慢向前推近。长发赤脚的年轻人背影一动不动，面前的老式电脑屏幕由暗慢慢亮起，绿光逐渐照亮他的头发轮廓，屏幕上的光标开始闪烁。光里有微尘缓缓飘动。黑白 16mm 胶片颗粒，高对比，暗角，只有屏幕绿光保留颜色。无文字、无字幕，人物面部不可见。`;

/** 只有稿子：让 AI 拆分镜、写提示词 */
export const PROMPT_FROM_SCRIPT = `请把最后附上的稿子拆成视频分镜，按下面的 JSON 格式输出。

拆分规则：
- 忠于原稿：不增删情节，不改旁白和台词，不调换顺序
- 一个镜头只做一件事：一个主要动作或一个信息点
- 旁白类按意群切，中文约每秒 4 字估时长；每镜 2～10 秒，duration 写秒数
- camera 写景别和运镜，如「特写 / 缓推」
- 稿子里的真实人物，不要写成还原真人面孔，用背影、剪影、局部、道具表达
- 每个镜头都要写 image_prompt 和 prompt，不能留空
- 镜头很多时分几次回复：每次输出一到几场的完整 JSON（含提示词），回复末尾说明还剩哪些场，我说「继续」再输出下一批

${PROMPT_RULES}

${FORMAT_RULES}

稿子：
（在这里贴你的稿子）`;

/** 已经有分镜：只转格式 */
export const PROMPT_CONVERT = `请把最后附上的分镜原样转成下面的 JSON 格式。

转换规则：
- 只转格式，不改内容：不增删镜头，画面描述、台词、提示词都照抄
- 原来的视频提示词放进 prompt，画面 / 图片提示词放进 image_prompt，原样保留，不翻译不润色
- 原来没有提示词的，填 null，不要自己编
- 原来没写时长的，duration 填 null；没写景别运镜的，camera 留空

${FORMAT_RULES}

分镜：
（在这里贴你的分镜表、镜头列表或提示词）`;

/** AI 回复里常带说明文字或 \`\`\`json 包裹，取出最外层的 JSON */
export function extractJson(text: string): string {
  const t = text.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  const body = fence ? fence[1] : t;
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  return a >= 0 && b > a ? body.slice(a, b + 1) : body;
}

export interface Preview {
  ok: boolean;
  message: string;
}

/** 粘贴后马上预检：能不能解析、识别到多少场 / 镜头 / 角色 */
export function previewShotlist(text: string): Preview | null {
  if (!text.trim()) return null;
  const json = extractJson(text);
  let doc: any;
  try {
    doc = JSON.parse(json);
  } catch (e) {
    const m = /position (\d+)/.exec(String(e));
    if (m) {
      const pos = Number(m[1]);
      const line = json.slice(0, pos).split('\n').length;
      return { ok: false, message: `不是合法的 JSON：第 ${line} 行附近有错（常见原因：少了逗号、引号是中文引号、末尾多了逗号）` };
    }
    return { ok: false, message: '不是合法的 JSON。确认粘贴的是 AI 回复里完整的 JSON 部分。' };
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.scenes) || doc.scenes.length === 0) {
    return { ok: false, message: '没找到 scenes。确认 AI 是按上面的格式输出的。' };
  }
  const shots = doc.scenes.reduce((n: number, s: any) => n + (Array.isArray(s?.shots) ? s.shots.length : 0), 0);
  const secs = doc.scenes.flatMap((s: any) => s?.shots ?? []).reduce((n: number, sh: any) => n + (Number(sh?.duration) || 0), 0);
  const chars = Array.isArray(doc.characters) ? doc.characters.length : 0;
  const withPrompt = doc.scenes.flatMap((s: any) => s?.shots ?? []).filter((sh: any) => sh?.prompt).length;
  const parts = [`${doc.scenes.length} 场`, `${shots} 个镜头`];
  if (secs) parts.push(`约 ${Math.round(secs)} 秒`);
  if (chars) parts.push(`${chars} 个角色`);
  parts.push(withPrompt === shots ? '都有提示词' : `${withPrompt} 个有提示词`);
  return { ok: true, message: `识别到 ${parts.join(' · ')}` };
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

