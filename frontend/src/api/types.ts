// 与 backend/app/api/schemas.py 一一对应。以后改成从 /openapi.json 自动生成。

export interface Project {
  id: string;
  name: string;
  aspect: string;
  style_lock: Record<string, unknown>;
  status: string;
  created_at: string;
  updated_at: string;
  shot_count: number;
  selected_count: number;
  total_duration: number;
  cover_url: string | null;
}

export interface Dialogue {
  character?: string;
  line: string;
}

export type ShotLink = 'continuous' | 'match' | 'cut' | 'new';

export type ShotSource = 'ai' | 'ui' | 'post' | 'reuse';

export type GenerationMode = 'first_last' | 'first' | 'reference' | 'text';
export const GENERATION_MODES: Record<GenerationMode, string> = {
  first_last: '首尾帧', first: '首帧', reference: '参考生视频', text: '文生',
};
export interface ShotGeneration {
  mode?: GenerationMode | null;
  assets?: string;            // 用哪些素材：首帧、尾帧怎么做，挂哪些定妆图 / 底板
  seconds?: number | null;    // 生成时长（可以比成片时长长）
}

export interface Shot {
  id: string;
  scene_id: string;
  order: number;
  code: string;
  description: string;
  camera: string;
  prompt: string;
  negative: string | null;
  duration: number | null;
  sfx: string;
  dialogue: Dialogue[];
  characters: string[] | null;
  props?: string[] | null;
  styles?: string[] | null;     // 风格 / 版式设定名（字幕卡、抽象画面…）
  image_prompt?: string | null;
  end_image_prompt?: string | null;   // 尾帧图提示词（首尾帧镜头用）
  /** 生成方式：首尾帧 / 首帧 / 参考生视频 / 文生，用哪些素材，生成几秒 */
  generation?: ShotGeneration | null;
  /** 和上一镜怎么接：continuous 动作连续 / match 同一时刻换机位 / cut 同场跳切 / new 换场 */
  link?: ShotLink | null;
  start_state?: string | null;   // 开始时谁在哪、朝向、门窗等状态
  end_state?: string | null;     // 结束时的状态，下一镜要接着它
  /** 画面来源：ai 交给模型 / ui 界面动画 / post 后期包装 / reuse 复用别的镜头 */
  source?: ShotSource;
  reuse_of?: string | null;      // 复用哪个镜头（id）
  reuse_label?: string | null;   // 那个镜头的编号
  borrowed?: boolean;            // selected_* 是借原镜头的（复用镜头自己没选用成片）
  status: string;
  selected_take_id: string | null;
  selected_url: string | null;
  selected_kind?: string | null;
  selected_duration?: number | null;   // 选定成片的实际时长（秒）
  selected_thumb?: string | null;
  selected_trim_in?: number | null;    // 粗剪只用 [in, out] 这一段（秒）
  selected_trim_out?: number | null;
  take_count: number;
}

export interface Scene {
  id: string;
  project_id: string;
  order: number;
  code: string;
  heading: string;
  time: string;
  interior: boolean | null;
  location_entity_id?: string | null;
  shots: Shot[];
}

export interface Asset {
  id: string;
  project_id: string | null;
  kind: 'image' | 'video' | 'audio' | 'doc';
  mime: string;
  name: string;
  size: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  source: string;
  tags: string[];
  created_at: string;
  url: string;
  thumb_url: string | null;
}

export type TakeStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';

export interface Take {
  id: string;
  shot_id: string;
  number: number;
  step_kind: string;
  provider: string;
  workflow_version: string | null;
  params: {
    prompt?: string;
    duration?: number | null;
    aspect?: string | null;
    seed?: number | null;
    [k: string]: unknown;
  };
  seed: number | null;
  status: TakeStatus;
  job_id: string | null;
  output_asset_id: string | null;
  created_at: string;
  trim_in?: number | null;
  trim_out?: number | null;
  output: Asset | null;
  selected: boolean;
  progress: number | null;
  error_message: string | null;
}

export interface Job {
  id: string;
  kind: string;
  provider: string | null;
  status: TakeStatus;
  progress: number | null;
  external_id: string | null;
  attempts: number;
  error: { message?: string } | null;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  label: string | null;
  project_id: string | null;
  shot_id: string | null;
}

export interface Capabilities {
  step_kinds: string[];
  slots: Record<string, number>;
  durations: number[];
  aspects: string[];
  max_parallel: number;
  requires?: string[];
}

export interface Provider {
  id: string;
  name: string;
  ok: boolean;
  message: string;
  capabilities: Capabilities | null;
}

export interface GenerateBody {
  provider: string;
  count: number;
  step_kind?: string;
  prompt?: string;
  negative?: string | null;
  duration?: number | null;
  aspect?: string | null;
  seed?: number | null;
  slots?: Record<string, string[]>;
  mode?: string;
}

export interface ApiErrorBody {
  code?: string;
  message?: string;
  detail?: unknown;
}

// ---- 模型与密钥 ----

export interface Credential {
  id: string;
  kind: string;
  name: string;
  hint: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  used_by: string[];
}

export interface ProviderConfig {
  id: string;
  adapter: string;
  adapter_label: string;
  name: string;
  enabled: boolean;
  credential_id: string | null;
  credential_name: string | null;
  settings: Record<string, any>;
  order: number;
  error: string | null;
  capabilities: Capabilities | null;
  take_count: number;
}

export interface AdapterInfo {
  adapter: string;
  label: string;
  credential: string | null;
  description: string;
  /** 这种接入能出什么：video / image（以后还有 chat） */
  outputs: string[];
}

export interface BailianModel {
  id: string;
  label: string;
  refs: number;
  note: string;
}

export interface AdapterCatalog {
  adapters: AdapterInfo[];
  credential_kinds: Record<string, string>;
  credential_help: Record<string, string>;
  aigate_sources: Record<string, string>;
  bailian_models: BailianModel[];
}

// ---- 生图 ----

/** 生成的图放到哪：镜头的首帧 / 尾帧 / 参考，或某个设定；不传就只进素材库 */
export type ImageTarget =
  | { type: 'shot'; shot_id: string; slot: 'first' | 'last' | 'ref' }
  | { type: 'entity'; entity_id: string };

export interface ImageJob {
  id: string;
  provider: string | null;
  status: TakeStatus;
  progress: number | null;
  error: string | null;
  prompt: string;
  aspect: string | null;
  seed: number | null;
  target_key: string;
  created_at: string;
  outputs: Asset[];
}

export interface WorkflowField {
  key: string;
  node_key: string;
  label: string;
  type: 'string' | 'number' | 'enum' | 'image' | 'audio' | 'video';
  optional: boolean;
  default: unknown;
  enums: { label: string; value: unknown }[];
}

export interface FieldMapping {
  source: string;
  value?: unknown;
}

export interface AigateApp {
  app_id: string;
  name: string;
  intro: string;
  image_url: string | null;
  fields: WorkflowField[];
  mapping: Record<string, FieldMapping>;
  step_kind: string;
  capabilities: Capabilities;
}

// ---- 素材库 ----

export type EntityKind = 'character' | 'location' | 'style' | 'prop';

export interface EntityImage {
  asset: Asset;
  role: string;
  order: number;
}

export interface Entity {
  id: string;
  project_id: string | null;
  kind: EntityKind;
  name: string;
  description: string;
  image_prompt?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  cover_url: string | null;
  images: EntityImage[];
  shot_count: number;
}

/** 镜头参考里的一项：素材，或设定（生成时展开成它的全部图片） */
export interface InputItem {
  type: 'asset' | 'entity';
  id: string;
  name: string;
  kind: string;
  thumb_url: string | null;
  url: string | null;
  images: Asset[];
}

export interface UsageItem {
  project_id: string;
  project_name: string;
  shot_id: string;
  shot_code: string;
  take_number: number | null;
  take_id: string | null;
  asset: Asset | null;
  role: string;
}

export interface AssetDetail {
  asset: Asset;
  generated_by: UsageItem | null;
  inputs: UsageItem[];
  used_by: UsageItem[];
  referenced_in: UsageItem[];
  entities: { id: string; name: string; kind: EntityKind; role: string }[];
}

export interface LibrarySummary {
  entities: Record<EntityKind, number>;
  assets: Record<'image' | 'video' | 'audio' | 'doc', number>;
  generated: number;
  all: number;        // 全部文件
  unfiled: number;    // 没放进任何设定的文件（不含生成的成片）
  kinds: Record<EntityKind, string>;
  roles: Record<string, string>;
}

/** 分镜里写了、这个镜头需要的设定（只是提示，不会自动放进参考） */
export interface NeedItem {
  kind: EntityKind;
  name: string;
  entity_id: string | null;
  image_count: number;
  cover_url: string | null;
  in_refs: boolean;
}

/** 没有参考、分镜里也没写角色场景的镜头 */
export interface BareShot {
  id: string;
  code: string;
  description: string;
  has_prompt: boolean;
}

/** 待补清单的一行 */
export interface NeedsRow {
  kind: EntityKind;
  name: string;
  entity_id: string | null;
  image_count: number;
  cover_url: string | null;
  has_prompt: boolean;     // 写了设定图提示词，能一键生成
  shots: { id: string; code: string }[];
}
