/**
 * Blue Editor 皮肤元数据定义、旧版皮肤兼容迁移与查询工具
 */

export type SkinId = 'porcelain' | 'paper' | 'editorial' | 'midnight' | 'obsidian' | 'dusk';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface SkinMeta {
  id: SkinId;
  name: string;
  enName: string;
  tone: 'light' | 'dark';
  desc: string;
  preview: {
    bg: string;
    panel: string;
    card: string;
    text: string;
    accent: string;
    border: string;
  };
}

export const DEFAULT_LIGHT_SKIN: SkinId = 'porcelain';

export const DEFAULT_DARK_SKIN: SkinId = 'midnight';

export const SKINS: SkinMeta[] = [
  {
    id: 'porcelain',
    name: '青瓷',
    enName: 'Porcelain Blue',
    tone: 'light',
    desc: '影青瓷釉与钴蓝墨线',
    preview: {
      bg: '#FBFDFF',
      panel: '#F1F5FB',
      card: '#FFFFFF',
      text: '#131B2E',
      accent: '#2553E8',
      border: '#DCE4F2',
    },
  },
  {
    id: 'paper',
    name: '笺纸',
    enName: 'Warm Paper',
    tone: 'light',
    desc: '温润素宣与朱砂闲章',
    preview: {
      bg: '#FAF7F0',
      panel: '#F1ECE0',
      card: '#FFFDF8',
      text: '#26221E',
      accent: '#B33F2C',
      border: '#E4DDD0',
    },
  },
  {
    id: 'editorial',
    name: '刊物',
    enName: 'Swiss Editorial',
    tone: 'light',
    desc: '独立刊物网格与克莱因蓝',
    preview: {
      bg: '#FCFBF8',
      panel: '#F2F1EC',
      card: '#FFFFFF',
      text: '#111318',
      accent: '#0B4BFF',
      border: '#DFDDD4',
    },
  },
  {
    id: 'midnight',
    name: '深靛',
    enName: 'Midnight Cobalt',
    tone: 'dark',
    desc: '深靛瓷釉与冰蓝微光',
    preview: {
      bg: '#0B101D',
      panel: '#101728',
      card: '#151E33',
      text: '#E7EEFC',
      accent: '#5792FF',
      border: '#223254',
    },
  },
  {
    id: 'obsidian',
    name: '玄石',
    enName: 'Obsidian Matte',
    tone: 'dark',
    desc: '零色偏徕卡哑光炭黑',
    preview: {
      bg: '#151517',
      panel: '#1B1B1E',
      card: '#222226',
      text: '#E7E7EB',
      accent: '#709EFF',
      border: '#2F2F35',
    },
  },
  {
    id: 'dusk',
    name: '松烟',
    enName: 'Warm Dusk',
    tone: 'dark',
    desc: '深夜台灯低蓝光松烟墨',
    preview: {
      bg: '#1A1714',
      panel: '#211D19',
      card: '#28231E',
      text: '#EAE0D2',
      accent: '#D6945A',
      border: '#383027',
    },
  },
];

// 旧版 4 套皮肤到新版 6 套的映射表，确保升级后保留原有使用习惯
const LEGACY_SKIN_MAP: Record<string, SkinId> = {
  nordic: 'porcelain',
  zen: 'paper',
  graphite: 'obsidian',
  swiss: 'editorial',
};

const SKIN_SET = new Set<SkinId>(SKINS.map((s) => s.id));

/**
 * 将原始皮肤标识（含旧版名称或空值）规范化为当前支持的 SkinId
 */
export function migrateSkinId(raw?: string | null): SkinId {
  if (!raw) return DEFAULT_LIGHT_SKIN;
  const key = raw.trim().toLowerCase();
  if (key in LEGACY_SKIN_MAP) return LEGACY_SKIN_MAP[key];
  if (SKIN_SET.has(key as SkinId)) return key as SkinId;
  return DEFAULT_LIGHT_SKIN;
}

/**
 * 根据皮肤标识获取完整元数据，未知或旧版名称会自动迁移并兜底
 */
export function getSkinMeta(id?: string | null): SkinMeta {
  const skinId = migrateSkinId(id);
  return SKINS.find((s) => s.id === skinId) || SKINS[0];
}
