/** 发给外部 AI 的提示词：把稿子或现成的分镜变成 flipbook.shotlist/1 JSON。 */

export const SHOTLIST_EXAMPLE = `{
  "format": "flipbook.shotlist/1",
  "project": { "name": "项目名", "aspect": "16:9", "style": "全片风格锚，如：黑白 16mm 胶片颗粒，高对比，暗角" },
  "characters": [ { "name": "角色名", "description": "年代地点：…；外观：…", "image_prompt": "角色版提示词" } ],
  "locations": [ { "name": "地点名", "description": "年代地点：…；环境：…", "image_prompt": "场景图提示词" } ],
  "props": [ { "name": "道具名", "description": "年代地点：…；外观：…", "image_prompt": "道具图提示词" } ],
  "styles": [ { "name": "风格 / 版式名", "description": "用在哪些镜头：…；画面：…", "image_prompt": "风格图提示词" } ],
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
          "styles": [],
          "dialogue": [ { "character": "角色名或旁白", "line": "台词或旁白原文" } ],
          "sfx": "音效",
          "link": "new",
          "start_state": "开始时：谁在画面哪里、朝向、手里拿什么，门窗等状态",
          "end_state": "结束时：这些变成了什么样（下一镜接着它）",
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
- description 是镜头唯一必填的字段，用中文写画面
- characters 里的名字要和顶部 characters 列表完全一致；同一地点用同一个 location 名字
- props 只列需要参考图来保持一致的关键道具（反复出现、或外观很具体的），名字和顶部 props 列表一致；没有就空数组
- styles 列这个镜头的风格 / 版式设定：没有人物、场景、道具可参考的镜头（空镜、字幕卡、抽象画面、档案照片、地图、图表等）必须至少列一个，比如「字幕卡·白字黑底」「抽象暖色流体」「70 年代湾区手绘地图」；同类镜头共用同一个名字，名字和顶部 styles 列表一致；普通镜头可以空数组
- 顶部 characters / locations / props / styles 里每一项的 image_prompt 是设定图提示词（角色版 / 场景图 / 道具图 / 风格图），写法见上面的提示词写法
- 台词、旁白写进 dialogue：[{"character": "说话人", "line": "原文"}]，旁白的说话人写「旁白」
- link 只能是 continuous / match / cut / new（含义见「接戏」）；start_state、end_state 各一两句
- 场号 code 如 1-1；镜头号 code 用 S01、S02……每场重新计数
- 没有的信息留空字符串、空数组或 null，不要编造

JSON 格式：
${SHOTLIST_EXAMPLE}`;


/** 专业提示词写法：设定图 + 镜头画面（首帧图）+ 视频，都要写 */
export const PROMPT_RULES = `提示词写法（用中文，写成完整的句子，不要堆关键词）：

【通用】
- 年代和地点必须写明：每条提示词里的场景、道具、服装，都要让只看这一条的人知道是什么年代、哪个国家和地点。不写「旧木桌」，写「1976 年美国加州车库里的旧橡木工作台」；不写「教室」，写「九十年代中国县城中学的教室」。
- 设定的 description 也要先写年代和地点再写外观，格式：「年代地点：…；外观：…」。同类东西在不同年代或地点出现时，名字里带区分，如「木桌·1976 车库」「木桌·2020 教室」。稿子没写年代地点时，从上下文判断，不要留空。
- 时长、画幅、帧率、清晰度（如「5 秒」「16:9」「24fps」「超高清」）不写进提示词：时长填 duration，画幅填 project.aspect。
- 全片风格锚：先把整体风格写成一句固定的描述（例：「黑白 16mm 胶片颗粒，高对比，暗角，画面里唯一的彩色是 XX」），每条镜头提示词末尾原样带上；某一段换色调时，把这一段的色调写进这一段的每条。
- 字幕、标题、日期、数字跳动、图标弹出等后期加的东西，不写进提示词，排除里写「无文字」；纯文字镜头只写背景画面。
- 真实人物不写成可辨认的真人面孔：用背影、剪影、局部表达，排除里加「面部不可见」。

【设定图提示词】写在顶部 characters / locations / props / styles 每一项的 image_prompt 里，用来生成之后当参考素材用的设定图。背景干净、光线平、信息全，不追求花哨构图；质感与全片风格一致。
- 角色版：中性浅灰纯色背景，柔和均匀的平光；同一个角色的正面、侧面、背面三张全身像并排站立，另加一个面部特写（需要时再加 2～3 个表情）；写清年龄感、体型、脸型、发型发色、服装（款式、材质、颜色、磨损）、鞋、随身小物，三个视图外观完全一致；自然站立，双臂略微离开身体；排除：无场景、无其他人物、无文字标注、无水印。真实人物不画正脸：版式改成背面、侧面剪影，加服装和随身物件的局部（手、鞋、眼镜等）；群体角色写一个有代表性的人物。
- 场景图：空镜全景，没有人物。写清年代、国家、城市、具体地点，室内还是室外，时间和天气；前景 / 中景 / 背景各有什么，门窗和主要陈设在哪；墙面、地面、器物的材质、颜色、新旧；光源、方向、色温；广角 24～35mm，景深较深；排除：无人物、无文字。
- 道具图：纯色背景上同一件道具的正面、侧面、45 度三个角度，再加一个关键细节特写（纹理、磨损、标识）；写清年代和产地、大小（如「手掌大小」「A4 纸大小」）、材质、颜色、新旧；柔和平光；排除：无手、无背景杂物；道具上本来就有的字（书名、标牌）写进外观，其他文字不要。
- 风格图：一张能代表这类镜头的画面样张，定下构图方式、色调、质感、字体（字幕卡写清字的颜色、底色、字体风格、位置，不写具体文字内容）；写清年代感；不出现具体人物。

【镜头 image_prompt 画面提示词】用来生成首帧 / 关键帧图片，交给外部生图工具，它看不到设定，所以不写 @引用，主体外观和场景年代直接写全。只写静态，不写运动。150～300 字，按顺序：
1. 主体：是谁 / 是什么；年龄感、发型、服装的材质和颜色；姿态和神情；在画面里的位置
2. 场景：年代 + 地点；前景 / 中景 / 背景各有什么；陈设、时间、天气
3. 景别、机位角度和构图：主体位置、留白；要给字幕留白时写明留在哪
4. 光线：光源是什么、从哪个方向来、软还是硬、什么时间
5. 色彩与质感：本段色调 + 全片风格锚
6. 镜头：焦段、景深
7. 排除：无文字、无水印
不要只复述 description，要把它展开成能直接画出来的具体细节。

【镜头 prompt 视频提示词】用来生成视频。写成连贯的段落，不写成清单，200～400 字，按顺序：
1. 素材说明：这个镜头的 characters、props、styles 和所在场景的 location 列出了哪些设定，就为每个设定写一行「@[设定名]：作为【用途】参考，用来确定【什么】，保持【什么】不变。」（用途如：人物参考、场景参考、道具参考、风格参考）。设定名和设定列表里的名字完全一致，不要自己写「图1」，站点会按参考顺序换成图1、图2；不同素材各管各的，不串；有多个素材时末尾加一句「素材优先级：人物身份与外观 > 动作 > 场景 > 镜头 > 风格修饰。」没有列设定的镜头跳过这一步。
2. 主体：是谁，外观要点，在画面里的位置（有素材说明时写关键特征即可）
3. 场景：年代 + 地点，环境，时间和天气
4. 动作时间线：开始状态 → 核心动作 → 结束状态，按先后写；一个镜头只写一个核心动作；风、烟、尘、光影变化、背景人群等环境动态一并写
5. 镜头语言：景别、机位角度、运镜（方向、速度、从哪到哪）、焦点落在哪
6. 光影风格：光源和方向、明暗、主色调，加全片风格锚
7. 连贯性：人物外观、服装、道具、场景保持一致，动作自然连贯，镜头平滑不跳切（按这个镜头实际有什么写）
8. 排除：无文字、无字幕、无水印，再加这个镜头容易出的问题（面部变形、多余肢体、画面闪烁、背景扭曲）；真实人物加「面部不可见」

示例：
角色版（设定「长发青年」）：角色设定图，中性浅灰纯色背景，柔和均匀的平光。同一个年轻男子的正面、侧面、背面三张全身像并排站立，另加一个面部特写。1976 年美国加州的嬉皮风青年，二十岁出头，身形瘦高，及肩深色直发，脸颊清瘦；穿洗旧的米白色 T 恤和膝盖破洞的蓝色牛仔裤，赤脚。三个视图外观完全一致，自然站立，双臂略微离开身体。黑白 16mm 胶片颗粒质感。无场景、无其他人物、无文字标注、无水印。

description：光脚长发的年轻人剪影背对镜头，面前一台老式电脑屏幕亮起
image_prompt：画面中央偏左是一个长发赤脚的年轻人背影剪影，穿洗旧的 T 恤和破洞牛仔裤，盘腿坐在水泥地上，面前一台七十年代米色外壳的老式电脑，屏幕是房间里唯一的光源。1976 年美国加州郊区的车库，前景是地面上拖着的几根电线，背景是堆着木箱和旧电路板的货架，墙上隐约有手绘海报。全景，略低机位平视。屏幕的冷绿色光从正前方打亮人物的头发轮廓，其余部分沉在暗处。黑白 16mm 胶片颗粒，高对比，暗角，只有屏幕绿光保留颜色。35mm 焦段，浅景深。无文字、无水印。
prompt：@[长发青年]：作为人物参考，取其长发赤脚的背影剪影和衣着，保持不变。@[米色老式电脑]：作为道具参考，保持外壳形状和米色。@[1976 加州车库]：作为场景参考，保持空间布局和陈设。素材优先级：人物身份与外观 > 动作 > 场景 > 镜头 > 风格修饰。长发赤脚的青年背对镜头，盘腿坐在 1976 年加州车库的水泥地上，面前是那台米色老式电脑，四周堆着木箱和旧电路板，夜里。他一动不动，电脑屏幕由暗慢慢亮起，绿光逐渐勾出他的发丝轮廓，屏幕上的光标开始闪烁，光里有微尘缓缓飘动。全景，略低机位，镜头从人物身后缓慢向前推近，焦点落在屏幕和人物轮廓上。屏幕冷绿光是唯一光源，黑白 16mm 胶片颗粒，高对比，暗角，只有屏幕绿光保留颜色。人物外观、服装和车库陈设全程保持一致，镜头平稳不跳切。无文字、无字幕、无水印，人物面部不可见。`;

/** 接戏：镜头之间要接得上（和 skill 里的规则一致） */
export const CONTINUITY_RULES = `接戏（镜头之间要接得上，观众看的是连起来的片子）：
- 每个镜头写 start_state 和 end_state：在场的每个人在画面哪里（画左 / 画右 / 门外 / 背景）、朝向和视线、手里拿什么、在做什么；门、窗、车、灯这类会变的东西是什么状态；光线和时间。只写看得见的事实，一两句。
- 每个镜头写 link，说明和上一镜怎么接：
  continuous 动作连续：同一个动作接着拍（跑向车库 → 冲进车库）
  match 同一时刻换机位：同一瞬间换个角度（门外敲门 → 门内看门被打开）
  cut 同场跳切：同一场景，时间略跳
  new 换场：新场景、新时间，或者全片第一个镜头
- link 不是 new 时，这一镜的 start_state 必须接得上上一镜的 end_state：上一镜在场的人，这一镜要么还在（写明在哪），要么写清怎么离开的；换机位时左右关系按 180 度轴线换算，不能无故对调。
- 人物进出画面要写过程：新出现的人写从哪进来（从画左走入、从门后出现、一开始就坐在背景里）；离开的人写往哪走出画面。不能突然出现或消失。
- 不重做上一镜已经做完的动作，也不跳过必要的中间动作：敲门之后的开门镜头，门外一定站着敲门的人；跑向车库之后，下一镜是他跑进来或已经在里面，车库里原本有谁要在场景设定或前面镜头里交代过。
- link 是 continuous 或 match 时：prompt 素材说明的第一行写「@[上一镜尾帧]：作为位置和人物关系参考，人物站位、朝向、服装、光线和场景状态从这里接着往下，不要重置。」，动作时间线开头写「承接上一镜：」加上 start_state；image_prompt 也按 start_state 写人物位置。（这张图是用户从上一镜成片截的尾帧，或用户自己放的参考图。）
- 全部镜头写完后，按顺序把相邻两镜对一遍：人数、站位和左右方向、服装道具、门窗等状态、光线和时间是否接得上；有人凭空出现或消失、动作重复或跳步，就改掉再输出。`;

/** 只有稿子：让 AI 拆分镜、写设定和提示词 */
export const PROMPT_FROM_SCRIPT = `请把最后附上的稿子拆成视频分镜，按下面的 JSON 格式输出。

拆分规则：
- 忠于原稿：不增删情节，不改旁白和台词，不调换顺序
- 一个镜头只做一件事：一个主要动作或一个信息点
- 旁白类按意群切，中文约每秒 4 字估时长；每镜 2～10 秒，duration 写秒数
- camera 写景别和运镜，如「特写 / 缓推」
- 稿子里的真实人物，不要写成还原真人面孔，用背影、剪影、局部、道具表达
- 先写顶部的 characters / locations / props / styles 设定：每一项都要有写了年代和地点的 description，以及设定图提示词 image_prompt
- 每个镜头都要写 image_prompt 和 prompt，不能留空
- 镜头很多时分几次回复：每次输出一到几场的完整 JSON（含提示词），回复末尾说明还剩哪些场，我说「继续」再输出下一批；第一批带 project 和全部设定，后面几批只带 scenes

${PROMPT_RULES}

${CONTINUITY_RULES}

${FORMAT_RULES}

稿子：
（在这里贴你的稿子）`;

/** 已经有分镜：只转格式 */
export const PROMPT_CONVERT = `请把最后附上的分镜原样转成下面的 JSON 格式。

转换规则：
- 只转格式，不改内容：不增删镜头，画面描述、台词、提示词都照抄
- 原来的视频提示词放进 prompt，画面 / 图片提示词放进 image_prompt，原样保留，不翻译不润色
- 原来有设定（角色、场景、道具、风格）的说明和设定图提示词，放进顶部对应项的 description 和 image_prompt，照抄
- 原来没有提示词的，填 null，不要自己编
- 原来没写时长的，duration 填 null；没写景别运镜的，camera 留空
- 原来写了和上一镜的接法、开始 / 结束状态的，转成 link、start_state、end_state；没写的填 null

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

/** 粘贴后马上预检：能不能解析、识别到多少场 / 镜头 / 角色。
 * merging：合并进已有项目时，只带镜头号、不带画面描述的镜头是「只更新这几个字段」，不算错 */
export function previewShotlist(text: string, merging = false): Preview | null {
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
  const ents = [doc.characters, doc.locations, doc.props, doc.styles].flatMap((xs: any) => (Array.isArray(xs) ? xs : []));
  const withSheet = ents.filter((e: any) => e?.image_prompt).length;
  // 新建项目时每个镜头都要有画面描述；全都没有，多半是给已有项目补提示词的补丁
  const bare = doc.scenes.flatMap((s: any, i: number) => (Array.isArray(s?.shots) ? s.shots : [])
    .map((sh: any, j: number) => ({ sh, where: `${s?.code || i + 1} ${sh?.code || `S${String(j + 1).padStart(2, '0')}`}` })))
    .filter(({ sh }: any) => !String(sh?.description ?? '').trim());
  if (!merging && bare.length === shots && shots > 0) {
    return { ok: false, message: '这份 JSON 的镜头都没有画面描述（description），像是给已有项目补提示词、接法的补丁。请打开要更新的项目，在左侧镜头列表底部点「合并分镜」再贴进来。' };
  }
  if (!merging && bare.length) {
    const list = bare.slice(0, 5).map((b: any) => b.where).join('、');
    return { ok: false, message: `有 ${bare.length} 个镜头没写画面描述（description）：${list}${bare.length > 5 ? ' 等' : ''}。新建项目时每个镜头都要写；只想更新已有项目的话，到项目里用「合并分镜」。` };
  }
  const parts = [`${doc.scenes.length} 场`, `${shots} 个镜头`];
  if (secs) parts.push(`约 ${Math.round(secs)} 秒`);
  if (chars) parts.push(`${chars} 个角色`);
  parts.push(withPrompt === shots ? '都有提示词' : `${withPrompt} 个有提示词`);
  if (ents.length) parts.push(withSheet === ents.length ? '设定都有设定图提示词' : `${withSheet}/${ents.length} 个设定有设定图提示词`);
  if (merging && bare.length) parts.push(`${bare.length} 个只更新写了的字段（镜头号要和项目里的对上）`);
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

