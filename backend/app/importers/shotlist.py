"""分镜 JSON 导入（格式 flipbook.shotlist/1，见架构文档「分镜导入格式」）。

分两部分：
- parse_shotlist：纯校验，出错时说清楚是哪个镜头、哪个字段（可单独测试）
- apply_shotlist：写进数据库。同一项目再导入时按场号、镜头号对应，只更新文字，不动 Take 和选定
"""
from __future__ import annotations

import json
import re
import tempfile
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

FORMAT = "flipbook.shotlist/1"

# 镜头和上一镜的接法。continuous / match 需要上一镜的尾帧当参考图（提示词里写 @[上一镜尾帧]）
LINKS = {
    "continuous": "动作连续",
    "match": "同一时刻换机位",
    "cut": "同场跳切",
    "new": "换场",
}
LINK_ALIASES = {v: k for k, v in LINKS.items()} | {
    "连续": "continuous", "接上": "continuous", "换机位": "match", "跳切": "cut", "新场景": "new",
}


class _M(BaseModel):
    model_config = ConfigDict(extra="ignore")   # 外部 AI 多写的字段直接忽略


class DialogueIn(_M):
    character: str = ""
    line: str


class ShotIn(_M):
    code: str = ""
    duration: float | None = None
    camera: str = ""
    description: str = ""                                    # 新镜头必填；合并时可省略，只更新提示词
    characters: list[str] = Field(default_factory=list)
    props: list[str] = Field(default_factory=list)          # 这个镜头要用到的道具名
    styles: list[str] = Field(default_factory=list)         # 风格 / 版式设定名：字幕卡、抽象色彩、档案照片质感…
    dialogue: list[DialogueIn] = Field(default_factory=list)
    sfx: str = ""
    prompt: str | None = None                # 视频提示词
    image_prompt: str | None = None          # 画面（首帧 / 关键帧图）提示词
    negative: str | None = None
    link: Literal["continuous", "match", "cut", "new"] | None = None   # 和上一镜怎么接，见 LINKS
    start_state: str | None = None           # 开始状态：谁在哪、朝向、手里拿什么、门窗等
    end_state: str | None = None             # 结束状态：下一镜的开始状态要和它对上

    @field_validator("link", mode="before")
    @classmethod
    def _link(cls, v: Any) -> Any:
        # 容忍大小写、空串和中文写法
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        if isinstance(v, str):
            s = v.strip().lower()
            return LINK_ALIASES.get(s, s)
        return v

    @field_validator("camera", "sfx", mode="before")
    @classmethod
    def _none_to_empty(cls, v: Any) -> Any:
        return "" if v is None else v

    @field_validator("characters", "props", "styles", mode="before")
    @classmethod
    def _names(cls, v: Any) -> Any:
        # 有的 AI 会写成 [{"name": "博士"}] 或 null
        if v is None:
            return []
        if isinstance(v, list):
            return [x.get("name", "") if isinstance(x, dict) else x for x in v if x]
        return v

    @field_validator("dialogue", mode="before")
    @classmethod
    def _dialogue_strings(cls, v: Any) -> Any:
        # 有的 AI 会把台词写成字符串列表
        if isinstance(v, list):
            return [{"line": x} if isinstance(x, str) else x for x in v]
        return v


class SceneIn(_M):
    code: str = ""
    heading: str = ""
    time: str = ""
    interior: bool | None = None
    location: str | None = None
    shots: list[ShotIn] = Field(min_length=1)


class EntityIn(_M):
    name: str = Field(min_length=1)
    description: str = ""
    image_prompt: str | None = None          # 设定图提示词：角色版 / 场景图 / 道具图


class ProjectIn(_M):
    name: str = "未命名项目"
    aspect: str = "16:9"
    style: str = ""


class Shotlist(_M):
    format: Literal["flipbook.shotlist/1"] = FORMAT
    project: ProjectIn = Field(default_factory=ProjectIn)
    characters: list[EntityIn] = Field(default_factory=list)
    locations: list[EntityIn] = Field(default_factory=list)
    props: list[EntityIn] = Field(default_factory=list)
    styles: list[EntityIn] = Field(default_factory=list)
    scenes: list[SceneIn] = Field(min_length=1)

    def normalized(self) -> "Shotlist":
        """补齐空的场号和镜头号：场按 1、2、3…，镜头按 S01、S02…（每场重新计数）。"""
        doc = self.model_copy(deep=True)
        for i, sc in enumerate(doc.scenes, 1):
            if not sc.code.strip():
                sc.code = str(i)
            for j, sh in enumerate(sc.shots, 1):
                if not sh.code.strip():
                    sh.code = f"S{j:02d}"
        return doc


class ShotlistError(ValueError):
    def __init__(self, message: str, problems: list[dict[str, str]] | None = None):
        super().__init__(message)
        self.problems = problems or []


_FENCE = re.compile(r"^\s*```(?:json)?\s*\n(.*?)\n\s*```\s*$", re.S)


def parse_shotlist(data: str | bytes | dict) -> Shotlist:
    if isinstance(data, (bytes, bytearray)):
        data = data.decode("utf-8-sig")
    if isinstance(data, str):
        text = data.strip()
        m = _FENCE.match(text)          # AI 常把 JSON 包在 ```json … ``` 里
        if m:
            text = m.group(1)
        try:
            data = json.loads(text)
        except json.JSONDecodeError as e:
            raise ShotlistError(f"不是合法的 JSON：第 {e.lineno} 行第 {e.colno} 列，{e.msg}") from e
    if not isinstance(data, dict):
        raise ShotlistError("最外层应该是一个 JSON 对象 { … }")
    fmt = data.get("format")
    if fmt is not None and fmt != FORMAT:
        raise ShotlistError(f"不认识的格式 {fmt!r}，应为 {FORMAT}")
    try:
        return Shotlist.model_validate(data).normalized()
    except ValidationError as e:
        problems = [{"where": _where(err["loc"], data), "message": _msg(err)} for err in e.errors()]
        head = "；".join(f"{p['where']}：{p['message']}" for p in problems[:5])
        raise ShotlistError(f"分镜有 {len(problems)} 处问题：{head}", problems) from e


def _where(loc: tuple, data: dict) -> str:
    """把 ('scenes', 0, 'shots', 2, 'description') 说成「第 1 场（1-1）第 3 个镜头（S03）的 description」。"""
    parts: list[str] = []
    i = 0
    scene = None
    while i < len(loc):
        key = loc[i]
        if key == "scenes" and i + 1 < len(loc) and isinstance(loc[i + 1], int):
            idx = loc[i + 1]
            scene = (data.get("scenes") or [None] * (idx + 1))[idx] if idx < len(data.get("scenes") or []) else None
            code = scene.get("code") if isinstance(scene, dict) else None
            parts.append(f"第 {idx + 1} 场" + (f"（{code}）" if code else ""))
            i += 2
        elif key == "shots" and i + 1 < len(loc) and isinstance(loc[i + 1], int):
            idx = loc[i + 1]
            shots = scene.get("shots") if isinstance(scene, dict) else None
            shot = shots[idx] if isinstance(shots, list) and idx < len(shots) else None
            code = shot.get("code") if isinstance(shot, dict) else None
            parts.append(f"第 {idx + 1} 个镜头" + (f"（{code}）" if code else ""))
            i += 2
        else:
            parts.append(str(key) if not isinstance(key, int) else f"[{key}]")
            i += 1
    return " ".join(parts) or "顶层"


def _msg(err: dict) -> str:
    t = err.get("type", "")
    if t == "missing":
        return "缺少这个字段"
    if t in ("string_too_short", "too_short"):
        return "不能为空"
    if t == "literal_error":
        return f"只能是 {(err.get('ctx') or {}).get('expected', '')}"
    if t.endswith("_type") or t.endswith("_parsing"):
        return f"类型不对（{err.get('msg')}）"
    return err.get("msg", "格式不对")


def json_schema() -> dict[str, Any]:
    schema = Shotlist.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = "Flipbook 分镜导入格式 flipbook.shotlist/1"
    return schema


# ---------------- 写入数据库 ----------------

async def apply_shotlist(session, storage, doc: Shotlist, *, project_id: str | None = None,
                         raw: str | None = None) -> dict[str, Any]:
    """导入到新项目（project_id=None）或合并进已有项目。返回统计。"""
    from sqlalchemy import func, or_, select

    from app.db.models import Entity, Project, Scene, Shot
    from app.domain.assets import ingest_file

    stats = {"scenes_created": 0, "shots_created": 0, "shots_updated": 0, "entities_created": 0}

    if project_id:
        project = await session.get(Project, project_id)
        if project is None:
            raise ShotlistError("找不到要合并的项目")
    else:
        project = Project(name=doc.project.name, aspect=doc.project.aspect)
        session.add(project)
        await session.flush()
    if doc.project.style:
        project.style_lock = {**(project.style_lock or {}), "text": doc.project.style}

    async def entity(kind: str, name: str, description: str = "", image_prompt: str | None = None,
                     *, overwrite: bool = False) -> Entity:
        """找或建设定。overwrite=True（设定列表里明确写了）时，本项目的设定会被新的说明 / 设定图提示词覆盖；
        否则只在原来为空时补上，不动用户已经改过的内容。"""
        e = (await session.execute(
            select(Entity).where(Entity.kind == kind, Entity.name == name,
                                 or_(Entity.project_id == project.id, Entity.project_id.is_(None)))
            .order_by(Entity.project_id.is_(None))      # 优先本项目的，其次全局的
        )).scalars().first()
        if e is None:
            e = Entity(project_id=project.id, kind=kind, name=name, description=description,
                       image_prompt=image_prompt or None)
            session.add(e)
            await session.flush()
            stats["entities_created"] += 1
        else:
            force = overwrite and e.project_id == project.id
            if description and (force or not e.description):
                e.description = description
            if image_prompt and (force or not e.image_prompt):
                e.image_prompt = image_prompt
        return e

    for c in doc.characters:
        await entity("character", c.name, c.description, c.image_prompt, overwrite=True)
    locations = {loc.name: loc.description for loc in doc.locations}
    for loc in doc.locations:
        await entity("location", loc.name, loc.description, loc.image_prompt, overwrite=True)
    props = {p.name: p.description for p in doc.props}
    for p in doc.props:
        await entity("prop", p.name, p.description, p.image_prompt, overwrite=True)
    styles = {st.name: st.description for st in doc.styles}
    for st in doc.styles:
        await entity("style", st.name, st.description, st.image_prompt, overwrite=True)

    scene_count = (await session.execute(
        select(func.count()).select_from(Scene).where(Scene.project_id == project.id))).scalar() or 0

    for sc_in in doc.scenes:
        scene = (await session.execute(
            select(Scene).where(Scene.project_id == project.id, Scene.code == sc_in.code))).scalars().first()
        if scene is None:
            scene = Scene(project_id=project.id, order=scene_count, code=sc_in.code)
            scene_count += 1
            session.add(scene)
            stats["scenes_created"] += 1
        scene.heading = sc_in.heading or scene.heading or _heading(sc_in)
        scene.time = sc_in.time or scene.time
        if sc_in.interior is not None:
            scene.interior = sc_in.interior
        if sc_in.location:
            scene.location_entity_id = (await entity("location", sc_in.location, locations.get(sc_in.location, ""))).id
        await session.flush()

        shot_count = (await session.execute(
            select(func.count()).select_from(Shot).where(Shot.scene_id == scene.id))).scalar() or 0
        for sh_in in sc_in.shots:
            for name in sh_in.characters:
                await entity("character", name)
            for name in sh_in.props:
                await entity("prop", name, props.get(name, ""))
            for name in sh_in.styles:
                await entity("style", name, styles.get(name, ""))
            shot = (await session.execute(
                select(Shot).where(Shot.scene_id == scene.id, Shot.code == sh_in.code))).scalars().first()
            if shot is None and not sh_in.description.strip():
                if project_id:
                    msg = (f"这个项目的第 {sc_in.code} 场里没有 {sh_in.code}，要新建它得写 description（画面描述）；"
                           "只想更新已有镜头的话，检查场号、镜头号是否和项目里的一致")
                else:
                    msg = (f"第 {sc_in.code} 场 {sh_in.code} 缺少 description（画面描述），新建项目时每个镜头都要写。"
                           "如果这是给已有项目补提示词的补丁，请打开那个项目，在镜头列表底部点「合并分镜」")
                raise ShotlistError(msg, [{"where": f"第 {sc_in.code} 场 {sh_in.code}", "message": "缺少 description（画面描述）"}])
            if shot is None:
                shot = Shot(scene_id=scene.id, order=shot_count, code=sh_in.code)
                shot_count += 1
                session.add(shot)
                stats["shots_created"] += 1
            else:
                stats["shots_updated"] += 1
            # 合并时只覆盖这次写了的字段：只补提示词的 JSON 不会把描述、台词清空
            fields = sh_in.model_fields_set
            if sh_in.description.strip():
                shot.description = sh_in.description
            if "camera" in fields or shot.camera is None:
                shot.camera = sh_in.camera
            if "sfx" in fields or shot.sfx is None:
                shot.sfx = sh_in.sfx
            if "characters" in fields or shot.characters is None:
                shot.characters = list(sh_in.characters)
            if "props" in fields or shot.props is None:
                shot.props = list(sh_in.props)
            if "styles" in fields or shot.styles is None:
                shot.styles = list(sh_in.styles)
            if "dialogue" in fields or shot.dialogue is None:
                shot.dialogue = [d.model_dump() for d in sh_in.dialogue]
            if sh_in.image_prompt is not None:
                shot.image_prompt = sh_in.image_prompt
            if sh_in.duration is not None:
                shot.duration = sh_in.duration
            if sh_in.prompt is not None:
                shot.prompt = sh_in.prompt
            if sh_in.negative is not None:
                shot.negative = sh_in.negative
            if "link" in fields:
                shot.link = sh_in.link
            if sh_in.start_state is not None:
                shot.start_state = sh_in.start_state or None
            if sh_in.end_state is not None:
                shot.end_state = sh_in.end_state or None
        await session.flush()

    # 原始分镜存一份，导出时放进 01_剧本/shotlist.json
    if raw is not None:
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
            f.write(raw)
        await ingest_file(session, storage, Path(f.name), project_id=project.id, source="import",
                          name="shotlist.json", move=True)

    return {"project_id": project.id, **stats}


def _heading(sc: SceneIn) -> str:
    parts = [sc.code, sc.time, "内" if sc.interior else "外" if sc.interior is False else "", sc.location or ""]
    return " ".join(p for p in parts if p)
