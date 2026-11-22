import { CHIP_DEFINITIONS } from '../data/chips';
import {
  calculateAssemblyWeight,
  CHASSIS_SPECS,
  cpuIdForGridSize,
  MAIN_GUN_SPECS,
  RADAR_SPECS,
  SUB_WEAPON_SPECS,
} from '../data/parts';
import { createEmptyCells } from '../data/presets';
import { clamp, normalizeMatchSeed } from '../engine/math';
import {
  ArenaSizeId,
  ArenaZoneMode,
  BattlefieldFormat,
  BattlefieldRuleId,
  BulkExtractResult,
  ChallengePackage,
  ChassisId,
  ChatCardFormat,
  ChipType,
  CpuRegulationId,
  DeduplicateStrategy,
  ExtractedCodeWarning,
  ExtractedTankCandidate,
  GravityPresetId,
  GridSize,
  MainGunId,
  ObstacleMode,
  OuterWallMode,
  PairMatchingMode,
  RadarId,
  ReplayPackage,
  ReplayParticipantSpec,
  RulePackage,
  SandstormPresetId,
  ShareRuleConfig,
  SubWeaponId,
  TankBlueprint,
} from '../types/game';
import { validateAndRepairBlueprint } from './blueprintGatekeeper';
import {
  AUTO_TANK_COLORS,
  CURRENT_BLUEPRINT_VERSION,
  CURRENT_GAME_VERSION,
  isAllowedChassisId,
  isAllowedGridSize,
  isAllowedMainGunId,
  isAllowedRadarId,
  isAllowedSubWeaponId,
  sanitizeAuthorName,
  sanitizeAuthorUuid,
  sanitizeGameVersion,
  sanitizeTankName,
  STANDARD_SETUP,
} from './codeParser';

export const SHARE_V1_PREFIX = 'VST1-';
export const SHARE_V2_PREFIX = 'VST2-';
export const SHARE_V2_BATTLE_ONLY_PREFIX = 'VST2B-';
export const RULE_CODE_PREFIX = 'VSR2-';
export const CHALLENGE_CODE_PREFIX = 'VSC2-';
export const REPLAY_CODE_PREFIX = 'VSM2-';

export const MAX_TANK_PAYLOAD_BYTES = 128 * 1024;
export const MAX_RULE_PAYLOAD_BYTES = 32 * 1024;
export const MAX_CHALLENGE_PAYLOAD_BYTES = 256 * 1024;
export const MAX_REPLAY_PAYLOAD_BYTES = 1024 * 1024;

export const REPLAY_CHAT_RECOMMENDED_MAX_CHARS = 4500;
export const MAILTO_SAFE_MAX_URL_LENGTH = 1800;

const FRAME_PLAIN_FLAG = 0xa0;
const FRAME_MASKED_FLAG = 0xa1;
const OBFUSCATION_SEED_BY_PREFIX: Record<string, number> = {
  [SHARE_V2_PREFIX]: 0x5a3c96e1,
  [SHARE_V2_BATTLE_ONLY_PREFIX]: 0x5a3c96e1,
  [RULE_CODE_PREFIX]: 0x41c64e6d,
  [CHALLENGE_CODE_PREFIX]: 0x6d2b79f5,
  [REPLAY_CODE_PREFIX]: 0x3b8c4f19,
};

const VALID_FORMATS = new Set<BattlefieldFormat>([
  'battle_royale',
  'team_match',
  'tournament',
  'league',
]);
const VALID_RULE_IDS = new Set<BattlefieldRuleId>([
  'elimination',
  'ramming_derby',
  'domination',
  'balloon_hunt',
  'tank_soccer',
  'bounty_hunt',
]);
const VALID_CPU_REGS = new Set<CpuRegulationId>([
  'any',
  'only_4x4',
  'max_6x6',
  'max_8x8',
  'only_6x6',
  'only_8x8',
  'pair_6x6_4x4',
]);
const VALID_OUTER_WALLS = new Set<OuterWallMode>([
  'normal',
  'bounce',
  'damage',
  'damage_bounce',
]);
const VALID_ZONE_MODES = new Set<ArenaZoneMode>([
  'none',
  'slow',
  'no_weapon',
  'ice',
  'cooldown',
  'mixed',
]);
const VALID_GRAVITIES = new Set<GravityPresetId>([
  'high_2',
  'high_1',
  'normal',
  'low_1',
  'low_2',
]);
const VALID_SANDSTORMS = new Set<SandstormPresetId>([
  'none',
  'light',
  'medium',
  'heavy',
  'extreme',
]);
const VALID_ARENA_SIZES = new Set<ArenaSizeId>(['tiny', 'small', 'medium', 'large']);
const VALID_OBSTACLE_MODES = new Set<ObstacleMode>(['none', 'few', 'many', 'maze']);
const VALID_PAIR_MODES = new Set<PairMatchingMode>(['hybrid', 'fixed_only', 'auto_random']);

export const DEFAULT_SHARE_RULE_CONFIG: ShareRuleConfig = {
  format: 'battle_royale',
  ruleId: 'elimination',
  cpuRegulation: 'any',
  disableWeapons: false,
  disableSubWeapons: false,
  enableDataLink: false,
  outerWallMode: 'normal',
  zoneMode: 'none',
  gravityPreset: 'normal',
  sandstormPreset: 'none',
  arenaSize: 'large',
  obstacleMode: 'few',
  obstacleSeed: -1,
  maxSeconds: 180,
  teamUnitSize: 1,
  seriesFormat: 'bo1',
  randomizeSeedPerMatch: false,
};

const V2_CHIP_TYPES: readonly ChipType[] = [
  'start',
  'wire',
  'act_halt',
  'sub_def',
  'sub_call',
  'loop_while',
  'loop_for',
  'counter_op',
  'var_assign',
  'random_op',
  'mode_set',
  'cond_enemy_detected',
  'cond_enemy_dist',
  'cond_enemy_sector',
  'cond_wall_ahead',
  'cond_proximity',
  'cond_hit_from',
  'cond_gun_ready',
  'cond_sub_ready',
  'cond_hp_below',
  'cond_counter',
  'cond_var_cmp',
  'cond_incoming_shell',
  'cond_under_lock',
  'cond_mode',
  'cond_line_of_sight',
  'cond_speed',
  'cond_enemy_hp',
  'cond_enemy_facing',
  'cond_enemy_speed',
  'cond_time_left',
  'cond_sp_ammo',
  'cond_floor_tile',
  'cond_mission_state',
  'act_move',
  'act_turn_body',
  'act_turn_turret',
  'act_aim_enemy',
  'act_turn_radar',
  'act_fire',
  'act_sub_weapon',
];

const V2_CHIP_INDEX = new Map<string, number>(
  V2_CHIP_TYPES.map((t, idx) => [t, idx])
);

const CHASSIS_TO_CODE: Record<ChassisId, string> = {
  light: 'l',
  standard: 's',
  heavy: 'h',
  destroyer: 'd',
};
const CODE_TO_CHASSIS: Record<string, ChassisId> = {
  l: 'light',
  s: 'standard',
  h: 'heavy',
  d: 'destroyer',
};

const GUN_TO_CODE: Record<MainGunId, string> = {
  rapid: 'r',
  standard: 's',
  cannon: 'c',
};
const CODE_TO_GUN: Record<string, MainGunId> = {
  r: 'rapid',
  s: 'standard',
  c: 'cannon',
};

const RADAR_TO_CODE: Record<RadarId, string> = {
  wide: 'w',
  balanced: 'b',
  long: 'l',
};
const CODE_TO_RADAR: Record<string, RadarId> = {
  w: 'wide',
  b: 'balanced',
  l: 'long',
};

const SUB_TO_CODE: Record<SubWeaponId, string> = {
  none: 'n',
  missile: 'm',
  mine: 'i',
  shield: 's',
  smoke: 'k',
  boost: 'b',
  decoy: 'd',
  datalink: 'l',
};
const CODE_TO_SUB: Record<string, SubWeaponId> = {
  n: 'none',
  m: 'missile',
  i: 'mine',
  s: 'shield',
  k: 'smoke',
  b: 'boost',
  d: 'decoy',
  l: 'datalink',
};

type CompactCellTuple = [
  number,
  number,
  number | string,
  (0 | Record<string, string | number>)?,
  (0 | [number, number])?,
  (0 | [number, number])?,
  (0 | [number, number])?,
];

interface CompactTankV2 {
  v: number;
  gv?: string;
  id: string;
  n: string;
  a?: string;
  au?: string;
  c: string;
  bo?: 1;
  asm: [string, string, string, string];
  cm: 0 | 1;
  gs: GridSize;
  cells: CompactCellTuple[];
}

interface CompactRulePackageV2 {
  v: 2;
  gv?: string;
  t: string;
  cm?: string;
  r: ShareRuleConfig;
}

interface CompactChallengePackageV2 {
  v: 2;
  gv?: string;
  t: string;
  cm?: string;
  tn?: string;
  ch: CompactTankV2[];
  r?: ShareRuleConfig;
  ms?: number;
}

interface CompactReplayParticipantV2 {
  bp: CompactTankV2;
  pn: string;
  mn: string;
  tid: string;
  tl: string;
  tc: string;
}

interface CompactReplayPackageV2 {
  v: 2;
  gv?: string;
  t: string;
  ra: string;
  ms: number;
  r: ShareRuleConfig;
  ps: CompactReplayParticipantV2[];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  if (!b64url || !/^[A-Za-z0-9_-]+$/.test(b64url)) {
    throw new Error('不正な文字が含まれているか、コードが空です');
  }
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function crc16Ccitt(str: string): number {
  const bytes = new TextEncoder().encode(str);
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc & 0xffff;
}

export function formatCrc16Hex(crc: number): string {
  return (crc & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

export function xorMaskBytes(data: Uint8Array, seed = 0x5a3c96e1): Uint8Array {
  const out = new Uint8Array(data.length);
  let state = (seed >>> 0) || 1;
  for (let i = 0; i < data.length; i++) {
    state ^= (state << 13) >>> 0;
    state ^= state >>> 17;
    state ^= (state << 5) >>> 0;
    state = state >>> 0;
    const mask = (state + ((i * 73) & 0xff)) & 0xff;
    out[i] = data[i] ^ mask;
  }
  return out;
}

const LZSS_WINDOW = 4096;
const LZSS_MIN_MATCH = 3;
const LZSS_MAX_MATCH = 18;
const LZSS_HASH_SIZE = 4096;

export function lzssCompress(input: Uint8Array): Uint8Array {
  const rawLen = input.length;
  const headerLen = 5;
  const writeRaw = (): Uint8Array => {
    const out = new Uint8Array(headerLen + rawLen);
    out[0] = 0x00;
    out[1] = (rawLen >>> 24) & 0xff;
    out[2] = (rawLen >>> 16) & 0xff;
    out[3] = (rawLen >>> 8) & 0xff;
    out[4] = rawLen & 0xff;
    out.set(input, headerLen);
    return out;
  };

  if (rawLen < 16) {
    return writeRaw();
  }

  const head = new Int32Array(LZSS_HASH_SIZE).fill(-1);
  const prev = new Int32Array(rawLen).fill(-1);
  const hash3 = (p: number): number =>
    (((input[p] << 4) ^ (input[p + 1] << 2) ^ input[p + 2]) * 2654435761) >>> 20;

  const insertPos = (p: number) => {
    if (p + 2 >= rawLen) return;
    const h = hash3(p) & (LZSS_HASH_SIZE - 1);
    prev[p] = head[h];
    head[h] = p;
  };

  const chunks: number[] = [];
  let pos = 0;

  while (pos < rawLen) {
    let ctrl = 0;
    const blockBytes: number[] = [];
    for (let bit = 0; bit < 8 && pos < rawLen; bit++) {
      let bestLen = 0;
      let bestDist = 0;
      if (pos + LZSS_MIN_MATCH <= rawLen) {
        const h = hash3(pos) & (LZSS_HASH_SIZE - 1);
        let cand = head[h];
        let chainSteps = 0;
        const maxLen = Math.min(LZSS_MAX_MATCH, rawLen - pos);
        while (cand >= 0 && pos - cand <= LZSS_WINDOW && chainSteps < 32) {
          chainSteps += 1;
          if (
            input[cand] === input[pos] &&
            input[cand + 1] === input[pos + 1] &&
            input[cand + 2] === input[pos + 2]
          ) {
            let matchLen = 3;
            while (matchLen < maxLen && input[cand + matchLen] === input[pos + matchLen]) {
              matchLen += 1;
            }
            if (matchLen > bestLen) {
              bestLen = matchLen;
              bestDist = pos - cand;
              if (bestLen === maxLen) break;
            }
          }
          cand = prev[cand];
        }
      }

      if (bestLen >= LZSS_MIN_MATCH) {
        ctrl |= 1 << bit;
        const encDist = bestDist - 1;
        const encLen = bestLen - LZSS_MIN_MATCH;
        blockBytes.push((encDist >>> 4) & 0xff);
        blockBytes.push(((encDist & 0x0f) << 4) | (encLen & 0x0f));
        for (let k = 0; k < bestLen; k++) {
          insertPos(pos + k);
        }
        pos += bestLen;
      } else {
        blockBytes.push(input[pos]);
        insertPos(pos);
        pos += 1;
      }
    }
    chunks.push(ctrl, ...blockBytes);
    if (chunks.length >= rawLen) {
      return writeRaw();
    }
  }

  const compressed = new Uint8Array(headerLen + chunks.length);
  compressed[0] = 0x01;
  compressed[1] = (rawLen >>> 24) & 0xff;
  compressed[2] = (rawLen >>> 16) & 0xff;
  compressed[3] = (rawLen >>> 8) & 0xff;
  compressed[4] = rawLen & 0xff;
  compressed.set(chunks, headerLen);
  return compressed;
}

export function lzssDecompress(input: Uint8Array, maxBytes: number): Uint8Array {
  if (input.length < 5) {
    throw new Error('圧縮ヘッダーが不足しています（コードが途中で切れています）');
  }
  const flag = input[0];
  if (flag !== 0x00 && flag !== 0x01) {
    throw new Error('未対応の圧縮フラグです');
  }
  const rawLen =
    ((input[1] << 24) | (input[2] << 16) | (input[3] << 8) | input[4]) >>> 0;
  if (rawLen > maxBytes) {
    throw new Error(
      `展開後サイズ (${rawLen} bytes) が安全上限 (${maxBytes} bytes) を超えています`
    );
  }

  const out = new Uint8Array(rawLen);
  if (flag === 0x00) {
    if (input.length !== 5 + rawLen) {
      throw new Error('非圧縮データの長さが一致しません（コードが破損しています）');
    }
    out.set(input.subarray(5));
    return out;
  }

  let inPos = 5;
  let outPos = 0;
  while (outPos < rawLen) {
    if (inPos >= input.length) {
      throw new Error('圧縮データが途中で途切れています');
    }
    const ctrl = input[inPos++];
    for (let bit = 0; bit < 8 && outPos < rawLen; bit++) {
      if ((ctrl & (1 << bit)) === 0) {
        if (inPos >= input.length) {
          throw new Error('圧縮データが途中で途切れています');
        }
        out[outPos++] = input[inPos++];
      } else {
        if (inPos + 1 >= input.length) {
          throw new Error('圧縮データの参照情報が途中で途切れています');
        }
        const b0 = input[inPos++];
        const b1 = input[inPos++];
        const dist = ((b0 << 4) | (b1 >>> 4)) + 1;
        const len = (b1 & 0x0f) + LZSS_MIN_MATCH;
        if (dist < 1 || dist > outPos || outPos + len > rawLen) {
          throw new Error('不正な圧縮参照が含まれています（コードが破損しています）');
        }
        for (let k = 0; k < len; k++) {
          out[outPos] = out[outPos - dist];
          outPos += 1;
        }
      }
    }
  }
  if (inPos !== input.length) {
    throw new Error('圧縮データの末尾に余分なバイトがあります');
  }
  return out;
}

export function sanitizeWrappedCode(raw: string): string {
  let text = String(raw ?? '').trim();
  const delimMatch = text.match(/^>>>([\s\S]*?)<<<$/);
  if (delimMatch) {
    text = delimMatch[1];
  } else {
    text = text.replace(/^>>>/, '').replace(/<<<$/, '');
  }
  const strippedLines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:>+\s*)+/, '').replace(/`/g, '').trim());
  return strippedLines.join('').replace(/[\s\u200B-\u200D\uFEFF`]/g, '');
}

function encodeFrameV2(prefix: string, jsonObj: unknown, masked: boolean): string {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const compressed = lzssCompress(jsonBytes);
  const seed = OBFUSCATION_SEED_BY_PREFIX[prefix] ?? 0x5a3c96e1;
  const body = masked ? xorMaskBytes(compressed, seed) : compressed;
  const framed = new Uint8Array(1 + body.length);
  framed[0] = masked ? FRAME_MASKED_FLAG : FRAME_PLAIN_FLAG;
  framed.set(body, 1);
  const baseBody = `${prefix}${bytesToBase64Url(framed)}`;
  const crc = formatCrc16Hex(crc16Ccitt(baseBody));
  return `${baseBody}.${crc}`;
}

function decodeFrameV2(
  raw: string,
  expectedPrefix: string,
  maxBytes: number,
  requireMasked = false
): { payload: unknown; masked: boolean } {
  const cleaned = sanitizeWrappedCode(raw);
  if (!cleaned.startsWith(expectedPrefix)) {
    throw new Error(`コードは "${expectedPrefix}" で始まる必要があります`);
  }
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx <= expectedPrefix.length) {
    throw new Error('チェックサムが見つかりません（コードが途中で切れている可能性があります）');
  }
  const baseBody = cleaned.slice(0, dotIdx);
  const crcHex = cleaned.slice(dotIdx + 1).toUpperCase();
  if (!/^[0-9A-F]{4}$/.test(crcHex)) {
    throw new Error('チェックサム形式が不正です（コードが途中で切れている可能性があります）');
  }
  const expectedCrc = formatCrc16Hex(crc16Ccitt(baseBody));
  if (crcHex !== expectedCrc) {
    throw new Error('チェックサムが一致しません（コードが途中で切れているか破損しています）');
  }

  const b64 = baseBody.slice(expectedPrefix.length);
  const framed = base64UrlToBytes(b64);
  if (framed.length < 6) {
    throw new Error('コードのデータ長が不足しています');
  }
  const modeFlag = framed[0];
  if (modeFlag !== FRAME_PLAIN_FLAG && modeFlag !== FRAME_MASKED_FLAG) {
    throw new Error('未対応のフレーム形式です');
  }
  const masked = modeFlag === FRAME_MASKED_FLAG;
  if (requireMasked && !masked) {
    throw new Error('保護フラグが不正です');
  }
  const seed = OBFUSCATION_SEED_BY_PREFIX[expectedPrefix] ?? 0x5a3c96e1;
  const compBody = framed.subarray(1);
  const compressed = masked ? xorMaskBytes(compBody, seed) : compBody;
  const rawBytes = lzssDecompress(compressed, maxBytes);
  const jsonStr = new TextDecoder().decode(rawBytes);
  return { payload: JSON.parse(jsonStr), masked };
}

export function packTankV2(
  blueprint: TankBlueprint,
  options?: { battleOnly?: boolean }
): CompactTankV2 {
  const isBattleOnly = Boolean(options?.battleOnly ?? blueprint.battleOnly);
  const cleanColor = /^#[0-9a-f]{6}$/i.test(String(blueprint.color ?? '').trim())
    ? String(blueprint.color).trim().toLowerCase()
    : AUTO_TANK_COLORS[0];

  const compactCells: CompactCellTuple[] = [];
  for (let y = 0; y < blueprint.program.cells.length; y++) {
    const row = blueprint.program.cells[y];
    if (!row) continue;
    for (let x = 0; x < row.length; x++) {
      const cell = row[x];
      if (!cell) continue;
      const chipIdx = V2_CHIP_INDEX.get(cell.type);
      const chipCode: number | string = chipIdx !== undefined ? chipIdx : cell.type;
      const def = CHIP_DEFINITIONS[cell.type];
      const diff: Record<string, string | number> = {};
      let diffCount = 0;
      for (const [k, v] of Object.entries(cell.params ?? {})) {
        if (k === '_print') {
          if (Number(v) === 1) {
            diff._print = 1;
            diffCount += 1;
          }
          continue;
        }
        const defVal = def?.defaultParams?.[k];
        if (defVal === undefined || v !== defVal) {
          diff[k] = v;
          diffCount += 1;
        }
      }
      const tuple: CompactCellTuple = [x, y, chipCode];
      const diffVal: 0 | Record<string, string | number> = diffCount > 0 ? diff : 0;
      const nxVal: 0 | [number, number] = cell.next ? [cell.next.x, cell.next.y] : 0;
      const ysVal: 0 | [number, number] = cell.yes ? [cell.yes.x, cell.yes.y] : 0;
      const noVal: 0 | [number, number] = cell.no ? [cell.no.x, cell.no.y] : 0;
      if (noVal !== 0) {
        tuple.push(diffVal, nxVal, ysVal, noVal);
      } else if (ysVal !== 0) {
        tuple.push(diffVal, nxVal, ysVal);
      } else if (nxVal !== 0) {
        tuple.push(diffVal, nxVal);
      } else if (diffVal !== 0) {
        tuple.push(diffVal);
      }
      compactCells.push(tuple);
    }
  }

  const asm = blueprint.assembly;
  const packed: CompactTankV2 = {
    v: CURRENT_BLUEPRINT_VERSION,
    gv: sanitizeGameVersion(blueprint.gameVersion, CURRENT_GAME_VERSION),
    id: blueprint.id || `imported_${Date.now()}`,
    n: sanitizeTankName(blueprint.name),
    ...(blueprint.author ? { a: sanitizeAuthorName(blueprint.author, '') || undefined } : {}),
    ...(blueprint.authorUuid
      ? { au: sanitizeAuthorUuid(blueprint.authorUuid, '') || undefined }
      : {}),
    c: cleanColor,
    ...(isBattleOnly ? { bo: 1 } : {}),
    asm: [
      CHASSIS_TO_CODE[asm.chassis] ?? asm.chassis,
      RADAR_TO_CODE[asm.radar] ?? asm.radar,
      GUN_TO_CODE[asm.mainGun] ?? asm.mainGun,
      SUB_TO_CODE[asm.subWeapon] ?? asm.subWeapon,
    ],
    cm: blueprint.program.coordinateMode === 'absolute' ? 1 : 0,
    gs: blueprint.program.gridSize,
    cells: compactCells,
  };
  return packed;
}

export function unpackTankV2(
  raw: unknown,
  options?: { forceBattleOnly?: boolean }
): TankBlueprint {
  if (!raw || typeof raw !== 'object') {
    throw new Error('機体データの形式が不正です');
  }
  const obj = raw as Partial<CompactTankV2>;
  if (
    typeof obj.v !== 'number' ||
    !Number.isFinite(obj.v) ||
    obj.v < 1 ||
    !Array.isArray(obj.asm) ||
    obj.asm.length < 4 ||
    !Array.isArray(obj.cells)
  ) {
    throw new Error('V2機体コードのフォーマットが不正です');
  }

  const gsNum = Number(obj.gs);
  if (!isAllowedGridSize(gsNum)) {
    throw new Error(`未対応のグリッドサイズ (${String(obj.gs)}) です`);
  }
  const gridSize: GridSize = gsNum;
  if (obj.cells.length > gridSize * gridSize) {
    throw new Error(
      `ブロック数 (${obj.cells.length}) が ${gridSize}×${gridSize} の上限 (${gridSize * gridSize}) を超えています`
    );
  }

  const cells = createEmptyCells(gridSize);
  for (let idx = 0; idx < obj.cells.length; idx++) {
    const rawTuple: unknown = obj.cells[idx];
    if (!Array.isArray(rawTuple) || rawTuple.length < 3) {
      throw new Error(`セル定義 #${idx + 1} の形式が不正です`);
    }
    const tupleArr: unknown[] = rawTuple;
    const x = Number(tupleArr[0]);
    const y = Number(tupleArr[1]);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= gridSize || y < 0 || y >= gridSize) {
      throw new Error(`座標 (${String(tupleArr[0])}, ${String(tupleArr[1])}) が範囲外です`);
    }
    const rawChip = tupleArr[2];
    const chipType: ChipType =
      typeof rawChip === 'number'
        ? (V2_CHIP_TYPES[rawChip] ?? ('wire' as ChipType))
        : (String(rawChip) as ChipType);
    const def = CHIP_DEFINITIONS[chipType];
    const rawDiff = tupleArr[3];
    const diffParams =
      rawDiff && typeof rawDiff === 'object' && !Array.isArray(rawDiff)
        ? (rawDiff as Record<string, string | number>)
        : {};
    const nx = Array.isArray(tupleArr[4])
      ? { x: Number(tupleArr[4][0]), y: Number(tupleArr[4][1]) }
      : null;
    const ys = Array.isArray(tupleArr[5])
      ? { x: Number(tupleArr[5][0]), y: Number(tupleArr[5][1]) }
      : null;
    const no = Array.isArray(tupleArr[6])
      ? { x: Number(tupleArr[6][0]), y: Number(tupleArr[6][1]) }
      : null;

    cells[y][x] = {
      id: `imp2_${idx}_${x}_${y}`,
      type: chipType,
      params: { ...(def?.defaultParams ?? {}), ...diffParams },
      next: nx,
      yes: ys,
      no: no,
    };
  }

  const rawCh = String(obj.asm[0] ?? 's');
  const rawRd = String(obj.asm[1] ?? 'b');
  const rawGn = String(obj.asm[2] ?? 's');
  const rawSb = String(obj.asm[3] ?? 'n');
  const chassis = CODE_TO_CHASSIS[rawCh] ?? (isAllowedChassisId(rawCh) ? rawCh : STANDARD_SETUP.chassis);
  const radar = CODE_TO_RADAR[rawRd] ?? (isAllowedRadarId(rawRd) ? rawRd : STANDARD_SETUP.radar);
  const mainGun = CODE_TO_GUN[rawGn] ?? (isAllowedMainGunId(rawGn) ? rawGn : STANDARD_SETUP.mainGun);
  const subWeapon = CODE_TO_SUB[rawSb] ?? (isAllowedSubWeaponId(rawSb) ? rawSb : STANDARD_SETUP.subWeapon);

  const rawColor = typeof obj.c === 'string' ? obj.c.trim().toLowerCase() : '';
  const color = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : AUTO_TANK_COLORS[0];
  const battleOnly = Boolean(options?.forceBattleOnly || obj.bo === 1);

  const cleanAuthor = obj.a ? sanitizeAuthorName(obj.a, '') : '';
  const cleanUuid = obj.au ? sanitizeAuthorUuid(obj.au, '') : '';
  const constructed: TankBlueprint = {
    version: Number(obj.v) || CURRENT_BLUEPRINT_VERSION,
    gameVersion:
      obj.gv !== undefined ? sanitizeGameVersion(obj.gv, CURRENT_GAME_VERSION) : CURRENT_GAME_VERSION,
    id: typeof obj.id === 'string' && obj.id ? obj.id : `imported_${Date.now()}`,
    name: sanitizeTankName(typeof obj.n === 'string' ? obj.n : 'インポート戦車'),
    ...(cleanAuthor ? { author: cleanAuthor } : {}),
    ...(cleanUuid ? { authorUuid: cleanUuid } : {}),
    ...(battleOnly ? { battleOnly: true } : {}),
    color,
    assembly: {
      chassis,
      radar,
      mainGun,
      subWeapon,
      cpu: cpuIdForGridSize(gridSize),
    },
    program: {
      gridSize,
      coordinateMode: obj.cm === 1 ? 'absolute' : 'relative',
      cells,
    },
  };

  return validateAndRepairBlueprint(constructed).blueprint;
}

export function normalizeShareRuleConfig(partial?: Partial<ShareRuleConfig>): ShareRuleConfig {
  const src = partial ?? {};
  const maxSecNum = Number(src.maxSeconds);
  const seedNum = Number(src.obstacleSeed);
  const maxRoundsNum = Number(src.leagueMaxRounds);

  return {
    format: VALID_FORMATS.has(src.format as BattlefieldFormat)
      ? (src.format as BattlefieldFormat)
      : DEFAULT_SHARE_RULE_CONFIG.format,
    ruleId: VALID_RULE_IDS.has(src.ruleId as BattlefieldRuleId)
      ? (src.ruleId as BattlefieldRuleId)
      : DEFAULT_SHARE_RULE_CONFIG.ruleId,
    cpuRegulation: VALID_CPU_REGS.has(src.cpuRegulation as CpuRegulationId)
      ? (src.cpuRegulation as CpuRegulationId)
      : DEFAULT_SHARE_RULE_CONFIG.cpuRegulation,
    disableWeapons: Boolean(src.disableWeapons),
    disableSubWeapons: Boolean(src.disableSubWeapons),
    enableDataLink: Boolean(src.enableDataLink),
    outerWallMode: VALID_OUTER_WALLS.has(src.outerWallMode as OuterWallMode)
      ? (src.outerWallMode as OuterWallMode)
      : DEFAULT_SHARE_RULE_CONFIG.outerWallMode,
    zoneMode: VALID_ZONE_MODES.has(src.zoneMode as ArenaZoneMode)
      ? (src.zoneMode as ArenaZoneMode)
      : DEFAULT_SHARE_RULE_CONFIG.zoneMode,
    gravityPreset: VALID_GRAVITIES.has(src.gravityPreset as GravityPresetId)
      ? (src.gravityPreset as GravityPresetId)
      : DEFAULT_SHARE_RULE_CONFIG.gravityPreset,
    sandstormPreset: VALID_SANDSTORMS.has(src.sandstormPreset as SandstormPresetId)
      ? (src.sandstormPreset as SandstormPresetId)
      : DEFAULT_SHARE_RULE_CONFIG.sandstormPreset,
    arenaSize: VALID_ARENA_SIZES.has(src.arenaSize as ArenaSizeId)
      ? (src.arenaSize as ArenaSizeId)
      : DEFAULT_SHARE_RULE_CONFIG.arenaSize,
    obstacleMode: VALID_OBSTACLE_MODES.has(src.obstacleMode as ObstacleMode)
      ? (src.obstacleMode as ObstacleMode)
      : DEFAULT_SHARE_RULE_CONFIG.obstacleMode,
    obstacleSeed:
      Number.isFinite(seedNum) && seedNum >= 0
        ? Math.trunc(clamp(seedNum, 0, 2147483647))
        : -1,
    maxSeconds: Number.isFinite(maxSecNum)
      ? Math.trunc(clamp(maxSecNum, 30, 600))
      : DEFAULT_SHARE_RULE_CONFIG.maxSeconds,
    teamUnitSize: src.teamUnitSize === 2 ? 2 : 1,
    seriesFormat: src.seriesFormat === 'bo3' ? 'bo3' : 'bo1',
    randomizeSeedPerMatch: Boolean(src.randomizeSeedPerMatch),
    ...(src.pairMatchingMode && VALID_PAIR_MODES.has(src.pairMatchingMode)
      ? { pairMatchingMode: src.pairMatchingMode }
      : {}),
    ...(Number.isFinite(maxRoundsNum) && maxRoundsNum >= 1
      ? { leagueMaxRounds: Math.trunc(clamp(maxRoundsNum, 1, 99)) }
      : {}),
  };
}

function sanitizeShortText(raw: unknown, fallback: string, maxLen = 60): string {
  const s = typeof raw === 'string' ? raw.replace(/[\r\n]+/g, ' ').trim() : '';
  return (s || fallback).slice(0, maxLen);
}

function sanitizeOptionalComment(raw: unknown, maxLen = 200): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.replace(/\r/g, '').trim();
  return s ? s.slice(0, maxLen) : undefined;
}

export function sanitizeTeamLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.replace(/[\r\n|｜]+/g, ' ').trim();
  if (!s || s === 'なし' || s === '未設定' || s === '-' || s === 'solo') return undefined;
  return s.slice(0, 24);
}

// ==========================================
// V2 Encoders & Decoders
// ==========================================

export function encodeShareCodeV2(
  blueprint: TankBlueprint,
  options?: { battleOnly?: boolean }
): string {
  const isBattleOnly = Boolean(options?.battleOnly ?? blueprint.battleOnly);
  const prefix = isBattleOnly ? SHARE_V2_BATTLE_ONLY_PREFIX : SHARE_V2_PREFIX;
  const packed = packTankV2(blueprint, { battleOnly: isBattleOnly });
  return encodeFrameV2(prefix, packed, isBattleOnly);
}

export function decodeShareCodeV2(raw: string): TankBlueprint {
  const cleaned = sanitizeWrappedCode(raw);
  if (cleaned.startsWith(SHARE_V2_BATTLE_ONLY_PREFIX)) {
    const { payload } = decodeFrameV2(
      cleaned,
      SHARE_V2_BATTLE_ONLY_PREFIX,
      MAX_TANK_PAYLOAD_BYTES,
      false
    );
    return unpackTankV2(payload, { forceBattleOnly: true });
  }
  if (cleaned.startsWith(SHARE_V2_PREFIX)) {
    const { payload } = decodeFrameV2(
      cleaned,
      SHARE_V2_PREFIX,
      MAX_TANK_PAYLOAD_BYTES,
      false
    );
    return unpackTankV2(payload);
  }
  throw new Error('V2戦車コードは "VST2-" または "VST2B-" で始まる必要があります');
}

export function encodeRuleCode(input: {
  title: string;
  comment?: string;
  rule: Partial<ShareRuleConfig>;
  gameVersion?: string;
}): string {
  const payload: CompactRulePackageV2 = {
    v: 2,
    gv: sanitizeGameVersion(input.gameVersion, CURRENT_GAME_VERSION),
    t: sanitizeShortText(input.title, '大会ルール', 48),
    ...(sanitizeOptionalComment(input.comment) ? { cm: sanitizeOptionalComment(input.comment) } : {}),
    r: normalizeShareRuleConfig(input.rule),
  };
  return encodeFrameV2(RULE_CODE_PREFIX, payload, false);
}

export function decodeRuleCode(raw: string): RulePackage {
  const { payload } = decodeFrameV2(raw, RULE_CODE_PREFIX, MAX_RULE_PAYLOAD_BYTES, false);
  if (!payload || typeof payload !== 'object') {
    throw new Error('ルールコードの形式が不正です');
  }
  const obj = payload as Partial<CompactRulePackageV2>;
  if (obj.v !== 2 || !obj.r) {
    throw new Error('ルールコードのバージョンまたは内容が不正です');
  }
  const comment = sanitizeOptionalComment(obj.cm);
  return {
    kind: 'rule',
    version: 2,
    gameVersion: sanitizeGameVersion(obj.gv, CURRENT_GAME_VERSION),
    title: sanitizeShortText(obj.t, '大会ルール', 48),
    ...(comment ? { comment } : {}),
    rule: normalizeShareRuleConfig(obj.r),
  };
}

export function encodeChallengeCode(input: {
  challengers: TankBlueprint[];
  title?: string;
  comment?: string;
  teamName?: string;
  rule?: Partial<ShareRuleConfig>;
  matchSeed?: number;
  gameVersion?: string;
}): string {
  if (!Array.isArray(input.challengers) || input.challengers.length < 1 || input.challengers.length > 2) {
    throw new Error('挑戦状には 1機 または 2機ペア の機体が必要です');
  }
  const hasBattleOnly = input.challengers.some((bp) => Boolean(bp.battleOnly));
  const cleanTeam = sanitizeTeamLabel(input.teamName);
  const cleanComment = sanitizeOptionalComment(input.comment);
  const defaultTitle =
    input.challengers.length === 2
      ? `${input.challengers[0].name} & ${input.challengers[1].name}`
      : input.challengers[0].name;

  const payload: CompactChallengePackageV2 = {
    v: 2,
    gv: sanitizeGameVersion(input.gameVersion, CURRENT_GAME_VERSION),
    t: sanitizeShortText(input.title, defaultTitle, 48),
    ...(cleanComment ? { cm: cleanComment } : {}),
    ...(cleanTeam ? { tn: cleanTeam } : {}),
    ch: input.challengers.map((bp) => packTankV2(bp)),
    ...(input.rule ? { r: normalizeShareRuleConfig(input.rule) } : {}),
    ...(input.matchSeed !== undefined && Number.isFinite(input.matchSeed)
      ? { ms: normalizeMatchSeed(input.matchSeed) }
      : {}),
  };
  return encodeFrameV2(CHALLENGE_CODE_PREFIX, payload, hasBattleOnly);
}

export function decodeChallengeCode(raw: string): ChallengePackage {
  const { payload } = decodeFrameV2(
    raw,
    CHALLENGE_CODE_PREFIX,
    MAX_CHALLENGE_PAYLOAD_BYTES,
    false
  );
  if (!payload || typeof payload !== 'object') {
    throw new Error('挑戦状コードの形式が不正です');
  }
  const obj = payload as Partial<CompactChallengePackageV2>;
  if (obj.v !== 2 || !Array.isArray(obj.ch) || obj.ch.length < 1 || obj.ch.length > 2) {
    throw new Error('挑戦状コードの機体数が不正です（1〜2機のみ対応）');
  }
  const challengers = obj.ch.map((c) => unpackTankV2(c));
  const cleanTeam = sanitizeTeamLabel(obj.tn);
  const cleanComment = sanitizeOptionalComment(obj.cm);
  return {
    kind: 'challenge',
    version: 2,
    gameVersion: sanitizeGameVersion(obj.gv, CURRENT_GAME_VERSION),
    title: sanitizeShortText(obj.t, challengers[0].name, 48),
    ...(cleanComment ? { comment: cleanComment } : {}),
    ...(cleanTeam ? { teamName: cleanTeam } : {}),
    challengers,
    ...(obj.r ? { rule: normalizeShareRuleConfig(obj.r) } : {}),
    ...(obj.ms !== undefined && Number.isFinite(Number(obj.ms))
      ? { matchSeed: normalizeMatchSeed(Number(obj.ms)) }
      : {}),
  };
}

export function encodeReplayCode(input: {
  participants: ReplayParticipantSpec[];
  rule: Partial<ShareRuleConfig>;
  matchSeed: number;
  title?: string;
  recordedAt?: string;
  gameVersion?: string;
}): string {
  if (
    !Array.isArray(input.participants) ||
    input.participants.length < 1 ||
    input.participants.length > 8
  ) {
    throw new Error('リプレイコードは 1〜8機 の参加機体に対応しています');
  }
  const hasBattleOnly = input.participants.some((p) => Boolean(p.blueprint.battleOnly));
  const payload: CompactReplayPackageV2 = {
    v: 2,
    gv: sanitizeGameVersion(input.gameVersion, CURRENT_GAME_VERSION),
    t: sanitizeShortText(input.title, '試合リプレイ', 60),
    ra: typeof input.recordedAt === 'string' && input.recordedAt ? input.recordedAt : new Date().toISOString(),
    ms: normalizeMatchSeed(input.matchSeed),
    r: normalizeShareRuleConfig(input.rule),
    ps: input.participants.map((p, idx) => ({
      bp: packTankV2(p.blueprint),
      pn: sanitizeAuthorName(p.playerName, 'Player'),
      mn: sanitizeTankName(p.machineName || p.blueprint.name),
      tid: sanitizeShortText(p.teamId, `team_${idx}`, 32),
      tl: sanitizeShortText(p.teamLabel, `Team ${idx + 1}`, 32),
      tc: /^#[0-9a-f]{6}$/i.test(String(p.teamColor ?? ''))
        ? String(p.teamColor).toLowerCase()
        : AUTO_TANK_COLORS[idx % AUTO_TANK_COLORS.length],
    })),
  };
  return encodeFrameV2(REPLAY_CODE_PREFIX, payload, hasBattleOnly);
}

export function decodeReplayCode(raw: string): ReplayPackage {
  const { payload } = decodeFrameV2(
    raw,
    REPLAY_CODE_PREFIX,
    MAX_REPLAY_PAYLOAD_BYTES,
    false
  );
  if (!payload || typeof payload !== 'object') {
    throw new Error('リプレイコードの形式が不正です');
  }
  const obj = payload as Partial<CompactReplayPackageV2>;
  if (obj.v !== 2 || !Array.isArray(obj.ps) || obj.ps.length < 1 || obj.ps.length > 8) {
    throw new Error('リプレイコードの参加者データが不正です');
  }
  const participants: ReplayParticipantSpec[] = obj.ps.map((p, idx) => ({
    blueprint: unpackTankV2(p.bp),
    playerName: sanitizeAuthorName(p.pn, 'Player'),
    machineName: sanitizeTankName(p.mn, '戦車'),
    teamId: sanitizeShortText(p.tid, `team_${idx}`, 32),
    teamLabel: sanitizeShortText(p.tl, `Team ${idx + 1}`, 32),
    teamColor: /^#[0-9a-f]{6}$/i.test(String(p.tc ?? ''))
      ? String(p.tc).toLowerCase()
      : AUTO_TANK_COLORS[idx % AUTO_TANK_COLORS.length],
  }));

  return {
    kind: 'replay',
    version: 2,
    gameVersion: sanitizeGameVersion(obj.gv, CURRENT_GAME_VERSION),
    title: sanitizeShortText(obj.t, '試合リプレイ', 60),
    recordedAt: typeof obj.ra === 'string' && obj.ra ? obj.ra : new Date().toISOString(),
    matchSeed: normalizeMatchSeed(Number(obj.ms)),
    rule: normalizeShareRuleConfig(obj.r),
    participants,
  };
}

export function serializeReplayFile(pkg: ReplayPackage): string {
  const code = encodeReplayCode(pkg);
  return JSON.stringify(
    {
      format: 'codepanzer-replay',
      version: 2,
      title: pkg.title,
      recordedAt: pkg.recordedAt,
      matchSeed: pkg.matchSeed,
      code,
    },
    null,
    2
  );
}

export function parseReplayFileText(rawText: string): ReplayPackage {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('リプレイファイルが空です');
  }
  if (trimmed.startsWith('{')) {
    const obj = JSON.parse(trimmed) as { format?: string; code?: string; kind?: string; participants?: unknown };
    if (typeof obj.code === 'string' && obj.code.trim()) {
      return decodeReplayCode(obj.code);
    }
    if (obj.kind === 'replay' && Array.isArray(obj.participants)) {
      const rp = obj as unknown as ReplayPackage;
      return decodeReplayCode(
        encodeReplayCode({
          participants: rp.participants.map((p) => ({
            ...p,
            blueprint: validateAndRepairBlueprint(p.blueprint).blueprint,
          })),
          rule: rp.rule,
          matchSeed: rp.matchSeed,
          title: rp.title,
          recordedAt: rp.recordedAt,
          gameVersion: rp.gameVersion,
        })
      );
    }
    throw new Error('リプレイJSONの形式が不正です');
  }
  return decodeReplayCode(trimmed);
}

export function exportReplayJsonFile(pkg: ReplayPackage): void {
  const content = serializeReplayFile(pkg);
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const safeName = pkg.title
    .replace(/[^\w\u3040-\u30ff\u4e00-\u9faf\uff10-\uff19-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName || 'replay'}.vsreplay.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ==========================================
// Bulk Extraction & Deduplication
// ==========================================

function extractTeamNameFromContext(contextText: string): string | undefined {
  const lines = contextText.split(/\r?\n/).slice(-8).reverse();
  for (const rawLine of lines) {
    const line = rawLine.replace(/^\s*(?:>+\s*)+/, '').trim();
    if (!line) continue;
    const m = line.match(/(?:チーム名?|Team)\s*[:：=]\s*([^|｜/\n\r]+)/i);
    if (m) {
      const cleaned = sanitizeTeamLabel(m[1]);
      if (cleaned) return cleaned;
    }
  }
  return undefined;
}

function maskRangeWithSpaces(src: string, start: number, end: number): string {
  return src.slice(0, start) + ' '.repeat(Math.max(0, end - start)) + src.slice(end);
}

function decodeLegacyV1Fallback(rawCode: string): TankBlueprint {
  const cleaned = sanitizeWrappedCode(rawCode);
  if (!cleaned.startsWith(SHARE_V1_PREFIX)) {
    throw new Error('シェアコードは "VST1-" で始まる必要があります');
  }
  const encoded = cleaned.slice(SHARE_V1_PREFIX.length);
  const bytes = base64UrlToBytes(encoded);
  const jsonStr = new TextDecoder().decode(bytes);
  const payload = JSON.parse(jsonStr) as {
    v?: number;
    gv?: string;
    id?: string;
    n?: string;
    a?: string;
    au?: string;
    c?: string;
    asm?: TankBlueprint['assembly'];
    cm?: TankBlueprint['program']['coordinateMode'];
    gs?: number;
    cells?: Array<{
      x: number;
      y: number;
      t: string;
      p?: Record<string, string | number>;
      nx?: [number, number];
      ys?: [number, number];
      no?: [number, number];
    }>;
  };
  if (
    typeof payload.v !== 'number' ||
    !Number.isFinite(payload.v) ||
    payload.v < 1 ||
    !payload.asm ||
    !Array.isArray(payload.cells)
  ) {
    throw new Error('シェアコードのフォーマットが不正です');
  }
  const gsNum = Number(payload.gs);
  if (!isAllowedGridSize(gsNum)) {
    throw new Error(`未対応のグリッドサイズ (${payload.gs}) です`);
  }
  const gridSize: GridSize = gsNum;
  if (payload.cells.length > gridSize * gridSize) {
    throw new Error(`ブロック数 (${payload.cells.length}) が上限を超えています`);
  }
  const cells = createEmptyCells(gridSize);
  for (let idx = 0; idx < payload.cells.length; idx++) {
    const c = payload.cells[idx];
    if (c.y < 0 || c.y >= gridSize || c.x < 0 || c.x >= gridSize) {
      throw new Error(`座標 (${c.x}, ${c.y}) が範囲外です`);
    }
    cells[c.y][c.x] = {
      id: `imp_${idx}_${c.x}_${c.y}`,
      type: c.t as ChipType,
      params: c.p ?? {},
      next: c.nx ? { x: c.nx[0], y: c.nx[1] } : null,
      yes: c.ys ? { x: c.ys[0], y: c.ys[1] } : null,
      no: c.no ? { x: c.no[0], y: c.no[1] } : null,
    };
  }
  const cleanAuthor = payload.a ? sanitizeAuthorName(payload.a, '') : '';
  const cleanUuid = payload.au ? sanitizeAuthorUuid(payload.au, '') : '';
  const rawColor = typeof payload.c === 'string' ? payload.c.trim().toLowerCase() : '';
  return validateAndRepairBlueprint({
    version: payload.v,
    ...(payload.gv ? { gameVersion: sanitizeGameVersion(payload.gv, CURRENT_GAME_VERSION) } : {}),
    id: payload.id || `imported_${Date.now()}`,
    name: sanitizeTankName(payload.n ?? 'インポート戦車'),
    ...(cleanAuthor ? { author: cleanAuthor } : {}),
    ...(cleanUuid ? { authorUuid: cleanUuid } : {}),
    color: /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : AUTO_TANK_COLORS[0],
    assembly: payload.asm,
    program: {
      gridSize,
      coordinateMode: payload.cm === 'absolute' ? 'absolute' : 'relative',
      cells,
    },
  }).blueprint;
}

export function extractShareCodesFromText(
  rawText: string,
  legacyV1Decoder: (rawCode: string) => TankBlueprint = decodeLegacyV1Fallback
): BulkExtractResult {
  const tanks: ExtractedTankCandidate[] = [];
  const rules: RulePackage[] = [];
  const challenges: ChallengePackage[] = [];
  const replays: ReplayPackage[] = [];
  const warnings: ExtractedCodeWarning[] = [];

  if (!rawText || !rawText.trim()) {
    return { tanks, rules, challenges, replays, warnings };
  }

  let maskedText = rawText;

  const processCandidateToken = (
    cleanedCode: string,
    rawSnippet: string,
    orderIndex: number,
    contextTeamName?: string
  ) => {
    try {
      if (cleanedCode.startsWith(RULE_CODE_PREFIX)) {
        rules.push(decodeRuleCode(cleanedCode));
        return;
      }
      if (cleanedCode.startsWith(CHALLENGE_CODE_PREFIX)) {
        const pkg = decodeChallengeCode(cleanedCode);
        challenges.push(pkg);
        const resolvedTeam = pkg.teamName ?? contextTeamName;
        pkg.challengers.forEach((bp, idx) => {
          tanks.push({
            blueprint: bp,
            code: cleanedCode,
            sourceKind: 'vsc2',
            ...(resolvedTeam ? { teamName: resolvedTeam } : {}),
            battleOnly: Boolean(bp.battleOnly),
            fromChallenge: true,
            orderIndex: orderIndex + idx * 0.001,
          });
        });
        return;
      }
      if (cleanedCode.startsWith(REPLAY_CODE_PREFIX)) {
        replays.push(decodeReplayCode(cleanedCode));
        return;
      }
      if (cleanedCode.startsWith(SHARE_V2_BATTLE_ONLY_PREFIX)) {
        const bp = decodeShareCodeV2(cleanedCode);
        tanks.push({
          blueprint: bp,
          code: cleanedCode,
          sourceKind: 'vst2b',
          ...(contextTeamName ? { teamName: contextTeamName } : {}),
          battleOnly: true,
          fromChallenge: false,
          orderIndex,
        });
        return;
      }
      if (cleanedCode.startsWith(SHARE_V2_PREFIX)) {
        const bp = decodeShareCodeV2(cleanedCode);
        tanks.push({
          blueprint: bp,
          code: cleanedCode,
          sourceKind: 'vst2',
          ...(contextTeamName ? { teamName: contextTeamName } : {}),
          battleOnly: Boolean(bp.battleOnly),
          fromChallenge: false,
          orderIndex,
        });
        return;
      }
      if (cleanedCode.startsWith(SHARE_V1_PREFIX)) {
        const bp = legacyV1Decoder(cleanedCode);
        tanks.push({
          blueprint: bp,
          code: cleanedCode,
          sourceKind: 'vst1',
          ...(contextTeamName ? { teamName: contextTeamName } : {}),
          battleOnly: Boolean(bp.battleOnly),
          fromChallenge: false,
          orderIndex,
        });
        return;
      }
      if (/(VST|VSR|VSC|VSM)/i.test(cleanedCode)) {
        warnings.push({
          rawSnippet: rawSnippet.slice(0, 80),
          reason: '未対応または先頭プレフィックスが破損したコードです',
          orderIndex,
        });
      }
    } catch (err) {
      warnings.push({
        rawSnippet: rawSnippet.slice(0, 80),
        reason: err instanceof Error ? err.message : 'コードの解析に失敗しました',
        orderIndex,
      });
    }
  };

  // Pass 1: Delimited >>>...<<< blocks (tolerant of multi-line wrapping and email > quotes)
  const delimRe = />>>([\s\S]*?)<<</g;
  let delimMatch: RegExpExecArray | null;
  while ((delimMatch = delimRe.exec(rawText)) !== null) {
    const start = delimMatch.index;
    const end = start + delimMatch[0].length;
    maskedText = maskRangeWithSpaces(maskedText, start, end);
    const beforeSlice = rawText.slice(Math.max(0, start - 500), start);
    const contextTeam = extractTeamNameFromContext(beforeSlice);
    const cleaned = sanitizeWrappedCode(delimMatch[1]);
    if (!cleaned) continue;
    processCandidateToken(cleaned, delimMatch[0], start, contextTeam);
  }

  // Pass 2: Un-delimited V2 tokens (allowing line-wrap + optional '>' quote continuation, stopping at .CRC4)
  const v2PrefixRe = /(?:VST2B-|VST2-|VSR2-|VSC2-|VSM2-)/g;
  let v2Match: RegExpExecArray | null;
  const consumedV2Ranges: Array<[number, number]> = [];
  while ((v2Match = v2PrefixRe.exec(maskedText)) !== null) {
    const start = v2Match.index;
    let cursor = start + v2Match[0].length;
    let token = v2Match[0];
    let finishedCrc = false;

    while (cursor < maskedText.length) {
      const ch = maskedText[cursor];
      if (/[A-Za-z0-9_-]/.test(ch)) {
        token += ch;
        cursor += 1;
        continue;
      }
      if (ch === '.') {
        let crcLookahead = '';
        let scan = cursor + 1;
        let dotNewlines = 0;
        while (scan < maskedText.length && crcLookahead.length < 4) {
          const c2 = maskedText[scan];
          if (/[0-9A-Fa-f]/.test(c2)) {
            crcLookahead += c2;
            scan += 1;
          } else if (c2 === '\n') {
            dotNewlines += 1;
            if (dotNewlines >= 2) break;
            scan += 1;
          } else if (c2 === '\r' || c2 === '>' || c2 === '`' || c2 === ' ' || c2 === '\t') {
            scan += 1;
          } else {
            break;
          }
        }
        token += '.' + crcLookahead;
        cursor = scan;
        finishedCrc = crcLookahead.length === 4;
        break;
      }
      // Allow single line break with optional quote marks (`>`) or backticks if next non-wrap char continues base64url / '.'
      if (ch === '\r' || ch === '\n' || ch === '`' || ch === ' ' || ch === '\t') {
        let peek = cursor;
        let sawDoubleBreak = false;
        let newlines = 0;
        while (peek < maskedText.length) {
          const p = maskedText[peek];
          if (p === '\n') {
            newlines += 1;
            if (newlines >= 2) {
              sawDoubleBreak = true;
              break;
            }
            peek += 1;
          } else if (p === '\r' || p === ' ' || p === '\t' || p === '>' || p === '`') {
            peek += 1;
          } else {
            break;
          }
        }
        if (
          !sawDoubleBreak &&
          peek < maskedText.length &&
          /[A-Za-z0-9_.-]/.test(maskedText[peek]) &&
          !maskedText.slice(peek, peek + 6).match(/^(?:VST1-|VST2B?-|VSR2-|VSC2-|VSM2-)/)
        ) {
          cursor = peek;
          continue;
        }
        break;
      }
      break;
    }

    consumedV2Ranges.push([start, cursor]);
    v2PrefixRe.lastIndex = cursor;
    const beforeSlice = rawText.slice(Math.max(0, start - 500), start);
    const contextTeam = extractTeamNameFromContext(beforeSlice);
    const snippet = rawText.slice(start, Math.min(rawText.length, cursor));
    if (!finishedCrc && !/\.[0-9A-Fa-f]{4}$/.test(token)) {
      warnings.push({
        rawSnippet: snippet.slice(0, 80),
        reason: 'チェックサムが欠落しています（コードが途中で切れている可能性があります）',
        orderIndex: start,
      });
    } else {
      processCandidateToken(token, snippet, start, contextTeam);
    }
  }

  for (const [s, e] of consumedV2Ranges) {
    maskedText = maskRangeWithSpaces(maskedText, s, e);
  }

  // Pass 3: Un-delimited legacy VST1- tokens
  const v1Re = /VST1-[A-Za-z0-9_-]+/g;
  let v1Match: RegExpExecArray | null;
  while ((v1Match = v1Re.exec(maskedText)) !== null) {
    const start = v1Match.index;
    const beforeSlice = rawText.slice(Math.max(0, start - 500), start);
    const contextTeam = extractTeamNameFromContext(beforeSlice);
    processCandidateToken(v1Match[0], v1Match[0], start, contextTeam);
  }

  tanks.sort((a, b) => a.orderIndex - b.orderIndex);
  warnings.sort((a, b) => a.orderIndex - b.orderIndex);

  return { tanks, rules, challenges, replays, warnings };
}

export function deduplicateExtractedTanks(
  tanks: ExtractedTankCandidate[],
  strategy: DeduplicateStrategy = 'by_author_and_machine'
): { kept: ExtractedTankCandidate[]; supersededCount: number } {
  if (strategy === 'none') {
    return { kept: [...tanks], supersededCount: 0 };
  }

  const keyToLatestIdx = new Map<string, number>();
  const keysByIndex = new Map<number, string>();

  tanks.forEach((cand, idx) => {
    const uuid = cand.blueprint.authorUuid?.trim().toLowerCase();
    if (!uuid) return;
    const key =
      strategy === 'by_author'
        ? uuid
        : `${uuid}::${sanitizeTankName(cand.blueprint.name).toLowerCase()}`;
    keyToLatestIdx.set(key, idx);
    keysByIndex.set(idx, key);
  });

  const kept: ExtractedTankCandidate[] = [];
  let supersededCount = 0;

  tanks.forEach((cand, idx) => {
    const key = keysByIndex.get(idx);
    if (!key) {
      kept.push(cand);
      return;
    }
    if (keyToLatestIdx.get(key) === idx) {
      kept.push(cand);
    } else {
      supersededCount += 1;
    }
  });

  return { kept, supersededCount };
}

// ==========================================
// Chat / Email / Compact Formatting Templates
// ==========================================

export function wrapCodeLines(code: string, width = 72): string {
  const clean = code.trim();
  if (clean.length <= width) return clean;
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += width) {
    lines.push(clean.slice(i, i + width));
  }
  return lines.join('\n');
}

function summarizeAssembly(bp: TankBlueprint): string {
  const gs = `${bp.program.gridSize}×${bp.program.gridSize}`;
  const ch = CHASSIS_SPECS[bp.assembly.chassis]?.name ?? bp.assembly.chassis;
  const gun = MAIN_GUN_SPECS[bp.assembly.mainGun]?.name ?? bp.assembly.mainGun;
  const rd = RADAR_SPECS[bp.assembly.radar]?.name ?? bp.assembly.radar;
  const sub = SUB_WEAPON_SPECS[bp.assembly.subWeapon]?.name ?? bp.assembly.subWeapon;
  return `${gs} / ${ch}・${gun}・${rd}・${sub}`;
}

export function formatTankSubmissionText(
  blueprint: TankBlueprint,
  options?: {
    battleOnly?: boolean;
    teamName?: string;
    format?: ChatCardFormat;
    comment?: string;
  }
): string {
  const fmt = options?.format ?? 'chat';
  const isBattleOnly = Boolean(options?.battleOnly ?? blueprint.battleOnly);
  const code = encodeShareCodeV2(blueprint, { battleOnly: isBattleOnly });
  if (fmt === 'compact') {
    return code;
  }

  const authorLabel = blueprint.author || 'Player';
  const cleanTeam = sanitizeTeamLabel(options?.teamName);
  const gv = sanitizeGameVersion(blueprint.gameVersion, CURRENT_GAME_VERSION);
  const lockNote = isBattleOnly ? ' [🔒対戦専用]' : '';
  const bodyCode = fmt === 'email' ? wrapCodeLines(code, 72) : code;

  const lines = [
    `【CodePanzer 戦車提出${lockNote}】`,
    `機体: ${blueprint.name} (${summarizeAssembly(blueprint)})`,
    `作者: ${authorLabel}${cleanTeam ? ` | チーム: ${cleanTeam}` : ''} | v${gv}`,
  ];
  if (options?.comment?.trim()) {
    lines.push(`コメント: ${options.comment.trim()}`);
  }
  lines.push(`>>>${bodyCode}<<<`);
  return lines.join('\n');
}

export function formatRuleCardText(
  pkg: RulePackage,
  format: ChatCardFormat = 'chat'
): string {
  const code = encodeRuleCode(pkg);
  if (format === 'compact') return code;
  const r = pkg.rule;
  const bodyCode = format === 'email' ? wrapCodeLines(code, 72) : code;
  const lines = [
    `【CodePanzer 大会ルール配布】${pkg.title}`,
    `形式: ${r.format} | ルール: ${r.ruleId} | CPU上限: ${r.cpuRegulation} | 時間: ${r.maxSeconds}秒`,
    `環境: サイズ=${r.arenaSize} / 障害物=${r.obstacleMode} / データリンク=${r.enableDataLink ? 'ON' : 'OFF'}`,
  ];
  if (pkg.comment) lines.push(`備考: ${pkg.comment}`);
  lines.push(`>>>${bodyCode}<<<`);
  return lines.join('\n');
}

export function formatChallengeCardText(
  pkg: ChallengePackage,
  format: ChatCardFormat = 'chat'
): string {
  const code = encodeChallengeCode(pkg);
  if (format === 'compact') return code;
  const bodyCode = format === 'email' ? wrapCodeLines(code, 72) : code;
  const lockCount = pkg.challengers.filter((c) => c.battleOnly).length;
  const lockNote = lockCount > 0 ? ' [🔒対戦専用含む]' : '';
  const names = pkg.challengers
    .map((c) => `${c.name}(${c.program.gridSize}×${c.program.gridSize})`)
    .join(' & ');
  const lines = [
    `【CodePanzer 挑戦状${lockNote}】${pkg.title}`,
    `編成: ${pkg.challengers.length === 2 ? '2機ペア' : '1機ソロ'} (${names})${pkg.teamName ? ` | チーム: ${pkg.teamName}` : ''}`,
  ];
  if (pkg.comment) lines.push(`一言: ${pkg.comment}`);
  lines.push(`>>>${bodyCode}<<<`);
  return lines.join('\n');
}

export function formatReplayCardText(
  pkg: ReplayPackage,
  options?: { summaryText?: string; format?: ChatCardFormat }
): { text: string; code: string; codeLength: number; recommendFile: boolean } {
  const fmt = options?.format ?? 'chat';
  const code = encodeReplayCode(pkg);
  const codeLength = code.length;
  const recommendFile = codeLength > REPLAY_CHAT_RECOMMENDED_MAX_CHARS;

  if (fmt === 'compact') {
    return { text: code, code, codeLength, recommendFile };
  }

  const bodyCode = fmt === 'email' ? wrapCodeLines(code, 72) : code;
  const lines = [
    `【CodePanzer 試合リプレイ】${pkg.title}`,
    `参加: ${pkg.participants.length}機 | MatchSeed: ${pkg.matchSeed} | ルール: ${pkg.rule.ruleId}`,
  ];
  if (options?.summaryText?.trim()) {
    lines.push(options.summaryText.trim());
  }
  lines.push(`>>>${bodyCode}<<<`);
  return {
    text: lines.join('\n'),
    code,
    codeLength,
    recommendFile,
  };
}

export function buildMailtoLink(
  subject: string,
  body: string
): { url: string; tooLongForMailto: boolean } {
  const url = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return {
    url,
    tooLongForMailto: url.length > MAILTO_SAFE_MAX_URL_LENGTH,
  };
}

export function checkBlueprintAgainstRule(
  blueprint: TankBlueprint,
  rule: ShareRuleConfig
): { compliant: boolean; errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [];
  const gs = blueprint.program.gridSize;

  switch (rule.cpuRegulation) {
    case 'only_4x4':
      if (gs !== 4) errors.push(`CPU上限: 4×4限定（自機は ${gs}×${gs}）`);
      break;
    case 'max_6x6':
      if (gs > 6) errors.push(`CPU上限: 6×6以下（自機は ${gs}×${gs}）`);
      break;
    case 'max_8x8':
      if (gs > 8) errors.push(`CPU上限: 8×8以下（自機は ${gs}×${gs}）`);
      break;
    case 'only_6x6':
      if (gs !== 6) errors.push(`CPU上限: 6×6限定（自機は ${gs}×${gs}）`);
      break;
    case 'only_8x8':
      if (gs !== 8) errors.push(`CPU上限: 8×8限定（自機は ${gs}×${gs}）`);
      break;
    case 'pair_6x6_4x4':
      if (gs > 6) {
        errors.push(`CPU上限: 6×6+4×4ペア限定（${gs}×${gs}は不可）`);
      } else if (gs === 6) {
        notes.push('ペア戦 (6×6+4×4) では 4×4 の相棒機体と組む必要があります');
      }
      break;
    case 'any':
      break;
  }

  const weight = calculateAssemblyWeight(blueprint.assembly);
  if (weight.overweight) {
    notes.push(
      `総重量オーバー (${weight.totalWeight}/${weight.weightLimit}t): 移動・旋回が重くなっています`
    );
  }
  if (rule.disableWeapons) {
    notes.push('このルールは全武装禁止です（体当たり・陣取り等で戦います）');
  } else if (
    rule.disableSubWeapons &&
    blueprint.assembly.subWeapon !== 'none' &&
    blueprint.assembly.subWeapon !== 'datalink'
  ) {
    notes.push('このルールは Special 兵装禁止のため SP が無効化されます');
  }
  if (!rule.enableDataLink && blueprint.assembly.subWeapon === 'datalink') {
    notes.push('データリンク OFF のルールの場合は受信機が 12t の錘になります');
  }

  return {
    compliant: errors.length === 0,
    errors,
    notes,
  };
}
