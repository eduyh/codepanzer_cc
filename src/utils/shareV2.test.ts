import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAYER_BLUEPRINT,
  ENEMY_CHAMPION,
  ENEMY_DL_ALPHA_SUPPORT,
  ENEMY_DL_ALPHA_VANGUARD,
  ENEMY_DL_BETA_SUPPORT,
  ENEMY_DL_BETA_VANGUARD,
  PRESET_ENEMIES,
} from '../data/presets';
import {
  buildCompetitionUnits,
  buildMatchReport,
  BattlefieldConfig,
  BattlefieldParticipant,
  BattlefieldRosterEntry,
  buildParticipantsFromReplay,
  buildReplayPackageFromMatch,
  createBattlefieldMatchState,
  createLeagueSchedule,
  createRosterEntryFromBlueprint,
  DEFAULT_BATTLEFIELD_CONFIG,
  loadBattlefieldSession,
  parseImportedTankContent,
  saveBattlefieldSession,
  stepBattlefieldTick,
} from '../engine/battlefield';
import { createBattleState } from '../engine/simulator';
import { TankBlueprint } from '../types/game';
import { validateAndRepairBlueprint } from './blueprintGatekeeper';
import { CURRENT_GAME_VERSION, looksLikePythonSource } from './codeParser';
import {
  buildMailtoLink,
  checkBlueprintAgainstRule,
  decodeChallengeCode,
  decodeReplayCode,
  decodeRuleCode,
  decodeShareCode,
  decodeShareCodeV2,
  decodeUserEnvironmentDump,
  deduplicateExtractedTanks,
  encodeChallengeCode,
  encodeReplayCode,
  encodeRuleCode,
  encodeShareCode,
  encodeShareCodeV2,
  extractShareCodesFromText,
  formatChallengeCardText,
  formatReplayCardText,
  formatRuleCardText,
  formatTankSubmissionText,
  lzssCompress,
  lzssDecompress,
  MAX_TANK_PAYLOAD_BYTES,
  normalizeShareRuleConfig,
  parseReplayFileText,
  REPLAY_CHAT_RECOMMENDED_MAX_CHARS,
  serializeReplayFile,
  wrapCodeLines,
} from './share';

function base64UrlToUtf8Lossy(b64url: string): string {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

describe('shareV2 (V2 codes, compression, battleOnly guard, packages, and bulk parser)', () => {
  it('compresses and decompresses LZSS payloads cleanly and rejects decompression bombs / corrupt streams', () => {
    const emptyOut = lzssDecompress(lzssCompress(new Uint8Array(0)), 1024);
    expect(emptyOut.length).toBe(0);

    const shortIn = new TextEncoder().encode('hello');
    expect(lzssDecompress(lzssCompress(shortIn), 1024)).toEqual(shortIn);

    const repText = JSON.stringify(DEFAULT_PLAYER_BLUEPRINT).repeat(3);
    const repBytes = new TextEncoder().encode(repText);
    const compressed = lzssCompress(repBytes);
    expect(compressed.length).toBeLessThan(repBytes.length);
    expect(lzssDecompress(compressed, repBytes.length + 64)).toEqual(repBytes);

    // Reject oversized uncompressed header BEFORE allocation (decompression bomb defense)
    const fakeBomb = new Uint8Array([0x01, 0x08, 0x00, 0x00, 0x00, 0x00, 0x41]); // claims 134MB
    expect(() => lzssDecompress(fakeBomb, MAX_TANK_PAYLOAD_BYTES)).toThrow('安全上限');

    // Reject out-of-range back-reference distance
    const badBackref = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x05, 0x01, 0x05, 0x00]);
    expect(() => lzssDecompress(badBackref, 1024)).toThrow();
  });

  it('round-trips all 35 presets through VST2- significantly shorter than VST1- and maintains VST1- compatibility', () => {
    const allPresets: TankBlueprint[] = [DEFAULT_PLAYER_BLUEPRINT, ...PRESET_ENEMIES];
    expect(allPresets).toHaveLength(35);

    for (const bp of allPresets) {
      const v1 = encodeShareCode(bp);
      const v2 = encodeShareCodeV2(bp);
      expect(v1.startsWith('VST1-')).toBe(true);
      expect(v2.startsWith('VST2-')).toBe(true);
      expect(v2).toMatch(/^VST2-[A-Za-z0-9_-]+\.[0-9A-F]{4}$/);

      // V2 should be meaningfully shorter than V1 for all real presets (especially 6x6 / 8x8 / 12x12)
      if (bp.program.gridSize >= 6) {
        expect(v2.length, `${bp.id} v2=${v2.length} vs v1=${v1.length}`).toBeLessThan(v1.length * 0.65);
      }

      const decodedV2 = decodeShareCodeV2(v2);
      expect(decodedV2.name).toBe(bp.name);
      expect(decodedV2.assembly).toEqual(bp.assembly);
      expect(decodedV2.program.gridSize).toBe(bp.program.gridSize);
      expect(decodedV2.program.coordinateMode).toBe(bp.program.coordinateMode);
      expect(decodedV2.battleOnly).toBeUndefined();

      const gate = validateAndRepairBlueprint(decodedV2);
      expect(gate.isValid, `${bp.id} gatekeeper`).toBe(true);
      expect(gate.fixes, `${bp.id} fixes`).toEqual([]);

      // Verify decodeShareCode transparently supports VST1-, VST2-, and card-wrapped VST2-
      expect(decodeShareCode(v1).name).toBe(bp.name);
      expect(decodeShareCode(v2).name).toBe(bp.name);
    }

    // parseImportedTankContent also accepts VST2- / VST2B- / >>>...<<<
    const championV2 = encodeShareCodeV2(ENEMY_CHAMPION);
    const parsedBf = parseImportedTankContent(`>>>${wrapCodeLines(championV2, 72)}<<<`);
    expect(parsedBf.ok).toBe(true);
    if (parsedBf.ok) {
      expect(parsedBf.entry.machineName).toBe(ENEMY_CHAMPION.name);
    }
  });

  it('detects truncated or single-character corrupted V2 share codes via CRC16', () => {
    const code = encodeShareCodeV2(ENEMY_CHAMPION);
    const truncated = code.slice(0, Math.floor(code.length / 2));
    expect(() => decodeShareCodeV2(truncated)).toThrow('チェックサム');

    const corruptedChar =
      code.slice(0, 12) + (code[12] === 'A' ? 'B' : 'A') + code.slice(13);
    expect(() => decodeShareCodeV2(corruptedChar)).toThrow('チェックサムが一致しません');

    expect(() => decodeUserEnvironmentDump(code)).toThrow('単機シェアコード');
    expect(looksLikePythonSource(code)).toBe(false);
    expect(looksLikePythonSource(`【CodePanzer 戦車提出】\n>>>${code}<<<`)).toBe(false);
  });

  it('enforces battleOnly obfuscation and read-guard flag in VST2B- and gatekeeper', () => {
    const secretTank: TankBlueprint = {
      ...ENEMY_DL_ALPHA_VANGUARD,
      name: '秘密の新型機Alpha',
      author: 'SecretAuthor',
      authorUuid: '11111111-2222-4333-8444-555555555555',
    };
    const v2b = encodeShareCodeV2(secretTank, { battleOnly: true });
    expect(v2b.startsWith('VST2B-')).toBe(true);

    // Raw Base64 decode of the payload bytes must NOT leak plaintext UTF-8 tank name or chip strings
    const rawB64 = v2b.slice('VST2B-'.length, v2b.lastIndexOf('.'));
    const rawUtf8 = base64UrlToUtf8Lossy(rawB64);
    expect(rawUtf8).not.toContain('秘密の新型機Alpha');
    expect(rawUtf8).not.toContain('SecretAuthor');
    expect(rawUtf8).not.toContain('team_enemy');

    const decoded = decodeShareCode(v2b);
    expect(decoded.battleOnly).toBe(true);
    expect(decoded.name).toBe('秘密の新型機Alpha');
    expect(validateAndRepairBlueprint(decoded).blueprint.battleOnly).toBe(true);
  });

  it('encodes & decodes Rule (VSR2-) and Challenge (VSC2- solo & 2-tank datalink pair) packages cleanly', () => {
    const customRule: BattlefieldConfig = {
      ...DEFAULT_BATTLEFIELD_CONFIG,
      format: 'tournament',
      ruleId: 'bounty_hunt',
      cpuRegulation: 'pair_6x6_4x4',
      enableDataLink: true,
      outerWallMode: 'damage_bounce',
      zoneMode: 'mixed',
      gravityPreset: 'low_1',
      sandstormPreset: 'medium',
      arenaSize: 'medium',
      obstacleMode: 'maze',
      obstacleSeed: 98765,
      maxSeconds: 240,
      teamUnitSize: 2,
      seriesFormat: 'bo3',
      randomizeSeedPerMatch: true,
      pairMatchingMode: 'hybrid',
      leagueMaxRounds: 5,
    };
    const ruleCode = encodeRuleCode({
      title: '第3回 校内データリンク杯',
      comment: '6x6と4x4のペアで出場してください',
      rule: customRule,
    });
    expect(ruleCode.startsWith('VSR2-')).toBe(true);
    const decodedRule = decodeRuleCode(ruleCode);
    expect(decodedRule.title).toBe('第3回 校内データリンク杯');
    expect(decodedRule.comment).toBe('6x6と4x4のペアで出場してください');
    expect(decodedRule.rule).toEqual(customRule);
    expect(looksLikePythonSource(ruleCode)).toBe(false);

    // 1-tank solo challenge
    const soloCode = encodeChallengeCode({
      challengers: [ENEMY_CHAMPION],
      title: 'チャンピオンからの挑戦状',
      comment: '一対一で勝負！',
      rule: customRule,
      matchSeed: 424242,
    });
    expect(soloCode.startsWith('VSC2-')).toBe(true);
    const decodedSolo = decodeChallengeCode(soloCode);
    expect(decodedSolo.challengers).toHaveLength(1);
    expect(decodedSolo.challengers[0].name).toBe(ENEMY_CHAMPION.name);
    expect(decodedSolo.matchSeed).toBe(424242);

    // 2-tank datalink pair challenge with battleOnly inheritance
    const guardedVanguard: TankBlueprint = { ...ENEMY_DL_ALPHA_VANGUARD, battleOnly: true };
    const pairCode = encodeChallengeCode({
      challengers: [guardedVanguard, ENEMY_DL_ALPHA_SUPPORT],
      title: 'A班データリンク小隊',
      teamName: 'A班',
      comment: '前衛後衛連携で挑みます！',
      rule: { ...DEFAULT_BATTLEFIELD_CONFIG, format: 'team_match', enableDataLink: true, teamUnitSize: 2 },
    });
    const pairRawB64 = pairCode.slice('VSC2-'.length, pairCode.lastIndexOf('.'));
    expect(base64UrlToUtf8Lossy(pairRawB64)).not.toContain('A班データリンク小隊');

    const decodedPair = decodeChallengeCode(pairCode);
    expect(decodedPair.challengers).toHaveLength(2);
    expect(decodedPair.teamName).toBe('A班');
    expect(decodedPair.challengers[0].battleOnly).toBe(true);
    expect(decodedPair.challengers[1].battleOnly).toBeUndefined();
    expect(() => encodeChallengeCode({ challengers: [] })).toThrow();
    expect(() => encodeChallengeCode({ challengers: [ENEMY_CHAMPION, ENEMY_CHAMPION, ENEMY_CHAMPION] })).toThrow();
  });

  it('reproduces exact deterministic 2v2 datalink match outcome from VSM2- replay and .vsreplay.json', () => {
    const cfg: BattlefieldConfig = {
      ...DEFAULT_BATTLEFIELD_CONFIG,
      format: 'team_match',
      ruleId: 'elimination',
      arenaSize: 'medium',
      obstacleMode: 'few',
      obstacleSeed: 5555,
      maxSeconds: 90,
      enableDataLink: true,
    };
    const eA1 = createRosterEntryFromBlueprint({ ...ENEMY_DL_ALPHA_VANGUARD, battleOnly: true }, 'テスト');
    const eA2 = createRosterEntryFromBlueprint(ENEMY_DL_ALPHA_SUPPORT, 'テスト');
    const eB1 = createRosterEntryFromBlueprint(ENEMY_DL_BETA_VANGUARD, 'テスト');
    const eB2 = createRosterEntryFromBlueprint(ENEMY_DL_BETA_SUPPORT, 'テスト');

    const participants: BattlefieldParticipant[] = [
      { entry: eA1, teamId: 'unit_A', teamLabel: 'A班', teamColor: '#0ea5e9', slotIndex: 0 },
      { entry: eA2, teamId: 'unit_A', teamLabel: 'A班', teamColor: '#38bdf8', slotIndex: 1 },
      { entry: eB1, teamId: 'unit_B', teamLabel: 'B班', teamColor: '#f59e0b', slotIndex: 2 },
      { entry: eB2, teamId: 'unit_B', teamLabel: 'B班', teamColor: '#fb923c', slotIndex: 3 },
    ];

    const FIXED_SEED = 777123456;
    let simA = createBattlefieldMatchState(participants, cfg, FIXED_SEED);
    while (simA.status === 'running') {
      simA = stepBattlefieldTick(simA, cfg);
    }
    const reportA = buildMatchReport(simA, participants, cfg);

    const replaySpec = {
      kind: 'replay' as const,
      version: 2 as const,
      gameVersion: CURRENT_GAME_VERSION,
      title: 'A班 vs B班 データリンク決勝',
      recordedAt: '2026-11-22T15:00:00.000Z',
      matchSeed: simA.matchSeed!,
      rule: normalizeShareRuleConfig(cfg),
      participants: participants.map((p) => ({
        blueprint: p.entry.blueprint,
        playerName: p.entry.playerName,
        machineName: p.entry.machineName,
        teamId: p.teamId,
        teamLabel: p.teamLabel,
        teamColor: p.teamColor,
      })),
    };
    const directReplayCode = encodeReplayCode(replaySpec);
    const replayCard = formatReplayCardText(replaySpec);
    expect(replayCard.code).toBe(directReplayCode);

    expect(replayCard.code.startsWith('VSM2-')).toBe(true);
    expect(replayCard.recommendFile).toBe(replayCard.codeLength > REPLAY_CHAT_RECOMMENDED_MAX_CHARS);

    // .vsreplay.json must keep battleOnly tank masked inside encoded code (never plaintext tank JSON)
    const decodedReplay = parseReplayFileText(serializeReplayFile(decodeReplayCode(replayCard.code)));
    expect(serializeReplayFile(decodedReplay)).not.toContain('team_enemy_dist');
    expect(decodedReplay.participants[0].blueprint.battleOnly).toBe(true);
    expect(decodedReplay.participants[1].blueprint.battleOnly).toBeUndefined();

    // Replay simulation with decoded package matches original tick-for-tick and outcome
    const replayParts: BattlefieldParticipant[] = decodedReplay.participants.map((p, idx) => ({
      entry: {
        ...createRosterEntryFromBlueprint(p.blueprint, 'リプレイ'),
        playerName: p.playerName,
        machineName: p.machineName,
      },
      teamId: p.teamId,
      teamLabel: p.teamLabel,
      teamColor: p.teamColor,
      slotIndex: idx,
    }));
    let simB = createBattlefieldMatchState(replayParts, decodedReplay.rule, decodedReplay.matchSeed);
    while (simB.status === 'running') {
      simB = stepBattlefieldTick(simB, decodedReplay.rule);
    }
    const reportB = buildMatchReport(simB, replayParts, decodedReplay.rule);

    expect(reportB.totalTicks).toBe(reportA.totalTicks);
    expect(reportB.winnerTeamId).toBe(reportA.winnerTeamId);
    expect(reportB.winnerTankId).toBe(reportA.winnerTankId);
    expect(reportB.tankRows.map((r) => r.damageDealt)).toEqual(reportA.tankRows.map((r) => r.damageDealt));

    // Check file recommendation threshold on large 8-tank champion replay
    const heavyReplay = formatReplayCardText({
      kind: 'replay',
      version: 2,
      gameVersion: CURRENT_GAME_VERSION,
      title: '8機チャンピオン大乱戦',
      recordedAt: '2026-11-22T15:00:00.000Z',
      matchSeed: 999,
      rule: normalizeShareRuleConfig(DEFAULT_BATTLEFIELD_CONFIG),
      participants: Array.from({ length: 8 }, (_, idx) => ({
        blueprint: { ...ENEMY_CHAMPION, id: `c_${idx}`, name: `Champion_${idx}` },
        playerName: `Player_${idx}`,
        machineName: `Champion_${idx}`,
        teamId: `ffa_${idx}`,
        teamLabel: `Player_${idx}`,
        teamColor: '#0ea5e9',
      })),
    });
    expect(decodeReplayCode(heavyReplay.code).participants).toHaveLength(8);
  });

  it('bulk-extracts mixed Slack/Teams/Email threads with wraps, quotes, team tags, errors, and deduplication', () => {
    const uuidSato = 'aaaa1111-1111-4111-8111-111111111111';
    const uuidSuzuki = 'bbbb2222-2222-4222-8222-222222222222';

    const satoV1Tank: TankBlueprint = {
      ...DEFAULT_PLAYER_BLUEPRINT,
      name: '佐藤号',
      author: '佐藤',
      authorUuid: uuidSato,
    };
    const satoV2Tank: TankBlueprint = {
      ...ENEMY_CHAMPION,
      name: '佐藤号',
      author: '佐藤',
      authorUuid: uuidSato,
    };
    const suzukiVanguard: TankBlueprint = {
      ...ENEMY_DL_BETA_VANGUARD,
      name: '鈴木前衛',
      author: '鈴木',
      authorUuid: uuidSuzuki,
    };
    const suzukiSupport: TankBlueprint = {
      ...ENEMY_DL_BETA_SUPPORT,
      name: '鈴木後衛',
      author: '鈴木',
      authorUuid: uuidSuzuki,
    };

    const satoV1Card = formatTankSubmissionText(satoV1Tank, { teamName: '1班', format: 'chat' });
    const satoV2Email = formatTankSubmissionText(satoV2Tank, {
      teamName: '1班',
      battleOnly: true,
      format: 'email',
      comment: '改良版です',
    })
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');

    const bareV2Broken = encodeShareCodeV2(ENEMY_CHAMPION).slice(0, 28); // missing CRC
    const legacyV1Code = encodeShareCode(ENEMY_DL_ALPHA_VANGUARD);
    const bareChallengePair = encodeChallengeCode({
      challengers: [suzukiVanguard, suzukiSupport],
      title: '鈴木小隊',
      teamName: '2班',
    });
    const ruleText = formatRuleCardText(
      {
        kind: 'rule',
        version: 2,
        gameVersion: CURRENT_GAME_VERSION,
        title: '授業ルール',
        rule: { ...DEFAULT_SHARE_RULE_CONFIG_FOR_TEST(), enableDataLink: true },
      },
      'chat'
    );

    const mixedThread = [
      '佐藤花子 15:10',
      '提出します！',
      satoV1Card,
      '',
      '田中先生 15:12',
      'メール返信形式の再提出：',
      satoV2Email,
      '',
      '山本 15:14 (途中で切れた失敗例)',
      bareV2Broken,
      '',
      '高橋 15:15 (旧V1そのまま貼付)',
      `\`${legacyV1Code}\``,
      '',
      '鈴木 15:18 (2機ペア挑戦状)',
      bareChallengePair,
      '',
      ruleText,
    ].join('\n');

    const extracted = extractShareCodesFromText(mixedThread);
    // Tanks: satoV1 (vst2) + satoV2 (vst2b) + legacyV1 (vst1) + suzuki pair x2 (vsc2) = 5 candidates
    expect(extracted.tanks).toHaveLength(5);
    expect(extracted.rules).toHaveLength(1);
    expect(extracted.challenges).toHaveLength(1);
    expect(extracted.warnings).toHaveLength(1);
    expect(extracted.warnings[0].reason).toContain('チェックサム');

    expect(extracted.tanks[0]).toMatchObject({ sourceKind: 'vst2', teamName: '1班', battleOnly: false });
    expect(extracted.tanks[1]).toMatchObject({ sourceKind: 'vst2b', teamName: '1班', battleOnly: true });
    expect(extracted.tanks[2]).toMatchObject({ sourceKind: 'vst1', battleOnly: false });
    expect(extracted.tanks[3]).toMatchObject({
      sourceKind: 'vsc2',
      teamName: '2班',
      fromChallenge: true,
    });
    expect(extracted.tanks[4]).toMatchObject({
      sourceKind: 'vsc2',
      teamName: '2班',
      fromChallenge: true,
    });

    // Deduplicate by author+machine keeps latest 佐藤号 (battleOnly champion) AND keeps BOTH 鈴木前衛 & 鈴木後衛!
    const dedupedAuthorMachine = deduplicateExtractedTanks(extracted.tanks, 'by_author_and_machine');
    expect(dedupedAuthorMachine.supersededCount).toBe(1);
    expect(dedupedAuthorMachine.kept).toHaveLength(4);
    const keptSato = dedupedAuthorMachine.kept.find((c) => c.blueprint.name === '佐藤号');
    expect(keptSato?.battleOnly).toBe(true);
    expect(keptSato?.blueprint.program.gridSize).toBe(12);
    expect(dedupedAuthorMachine.kept.some((c) => c.blueprint.name === '鈴木前衛')).toBe(true);
    expect(dedupedAuthorMachine.kept.some((c) => c.blueprint.name === '鈴木後衛')).toBe(true);

    // Compact format has no line breaks; email mailto link respects URL limit
    const compactCard = formatTankSubmissionText(satoV2Tank, { format: 'compact', battleOnly: true });
    expect(compactCard).not.toContain('\n');
    expect(compactCard.startsWith('VST2B-')).toBe(true);

    const shortMail = buildMailtoLink('戦車提出', formatTankSubmissionText(DEFAULT_PLAYER_BLUEPRINT, { format: 'email' }));
    expect(shortMail.url.startsWith('mailto:?subject=')).toBe(true);
    expect(shortMail.tooLongForMailto).toBe(false);
    const longMail = buildMailtoLink('戦車提出', 'A'.repeat(2000));
    expect(longMail.tooLongForMailto).toBe(true);

    // Challenge card text round-trip
    const chCard = formatChallengeCardText(
      {
        kind: 'challenge',
        version: 2,
        gameVersion: CURRENT_GAME_VERSION,
        title: '挑戦テスト',
        teamName: 'C班',
        comment: 'よろしくお願いします',
        challengers: [ENEMY_DL_ALPHA_VANGUARD, ENEMY_DL_ALPHA_SUPPORT],
      },
      'email'
    );
    const chParsed = extractShareCodesFromText(chCard);
    expect(chParsed.challenges).toHaveLength(1);
    expect(chParsed.challenges[0].teamName).toBe('C班');
  });

  it('evaluates blueprint compliance against ShareRuleConfig and propagates rule physics options in createBattleState', () => {
    const championRuleCheck = checkBlueprintAgainstRule(
      ENEMY_CHAMPION,
      normalizeShareRuleConfig({ cpuRegulation: 'max_6x6', disableSubWeapons: true })
    );
    expect(championRuleCheck.compliant).toBe(false);
    expect(championRuleCheck.errors[0]).toContain('6×6以下');
    expect(championRuleCheck.notes.some((n) => n.includes('Special'))).toBe(true);

    const dlCheck = checkBlueprintAgainstRule(
      ENEMY_DL_ALPHA_VANGUARD,
      normalizeShareRuleConfig({ cpuRegulation: 'pair_6x6_4x4', enableDataLink: false })
    );
    expect(dlCheck.compliant).toBe(true);
    expect(dlCheck.errors).toEqual([]);
    expect(dlCheck.notes.some((n) => n.includes('6×6+4×4'))).toBe(true);
    expect(dlCheck.notes.some((n) => n.includes('12t'))).toBe(true);

    const testBattle = createBattleState({
      player: DEFAULT_PLAYER_BLUEPRINT,
      enemy: ENEMY_DL_ALPHA_VANGUARD,
      disableWeapons: true,
      disableSubWeapons: true,
      outerWallMode: 'damage_bounce',
      gravitySpeedMult: 1.5,
      radarRangeMult: 0.4,
      matchSeed: 12345,
    });
    expect(testBattle.arena.disableWeapons).toBe(true);
    expect(testBattle.arena.disableSubWeapons).toBe(true);
    expect(testBattle.arena.outerWallMode).toBe('damage_bounce');
    expect(testBattle.arena.gravitySpeedMult).toBe(1.5);
    expect(testBattle.arena.radarRangeMult).toBe(0.4);
    expect(testBattle.matchSeed).toBe(12345);
  });

  it('supports large-pool fixed/hybrid/auto 2-tank pairing, shortened leagues, replay round-trip, and session persistence', () => {
    // 16 tanks = 6 fixed teams (3 pairs * 2 = 6? wait: 5 fixed teams = 10 tanks) + 6 solo tanks
    const pool = [];
    for (let t = 1; t <= 5; t++) {
      const e1 = createRosterEntryFromBlueprint(ENEMY_DL_ALPHA_VANGUARD, '一括');
      e1.playerName = `Fixed${t}A`;
      e1.teamName = `Team${t}`;
      const e2 = createRosterEntryFromBlueprint(ENEMY_DL_ALPHA_SUPPORT, '一括');
      e2.playerName = `Fixed${t}B`;
      e2.teamName = `Team${t}`;
      pool.push(e1, e2);
    }
    for (let s = 1; s <= 6; s++) {
      const e = createRosterEntryFromBlueprint(
        s <= 4 ? ENEMY_DL_BETA_VANGUARD : DEFAULT_PLAYER_BLUEPRINT,
        'ソロ'
      );
      e.playerName = `Solo${s}`;
      pool.push(e);
    }

    const baseCfg: BattlefieldConfig = {
      ...DEFAULT_BATTLEFIELD_CONFIG,
      format: 'tournament',
      teamUnitSize: 2,
      enableDataLink: true,
    };

    // 1. fixed_only -> only the 5 fixed teams qualify; 6 solo entries skipped
    const fixedOnly = buildCompetitionUnits(pool, { ...baseCfg, pairMatchingMode: 'fixed_only' });
    expect(fixedOnly.fixedPairCount).toBe(5);
    expect(fixedOnly.autoPairCount).toBe(0);
    expect(fixedOnly.units).toHaveLength(5);
    expect(fixedOnly.skippedNames).toHaveLength(6);

    // 2. hybrid with shuffleUnits -> fixed 5 pairs stay intact AND 6 solos auto-pair into 3 teams (datalink-first)
    const hybrid = buildCompetitionUnits(
      pool,
      { ...baseCfg, pairMatchingMode: 'hybrid' },
      { shuffleUnits: true }
    );
    expect(hybrid.fixedPairCount).toBe(5);
    expect(hybrid.autoPairCount).toBe(3);
    expect(hybrid.units).toHaveLength(8);
    expect(hybrid.skippedNames).toHaveLength(0);
    for (let t = 1; t <= 5; t++) {
      const unit = hybrid.units.find((u) => u.unitName.startsWith(`[Team${t}]`));
      expect(unit, `Team${t} kept intact after shuffle`).toBeDefined();
      expect(unit!.entries.every((e) => e.teamName === `Team${t}`)).toBe(true);
    }

    // 3. auto_random -> ignores teamName labels and auto-pairs all 16 tanks -> 8 pairs
    const autoOnly = buildCompetitionUnits(pool, { ...baseCfg, pairMatchingMode: 'auto_random' });
    expect(autoOnly.fixedPairCount).toBe(0);
    expect(autoOnly.autoPairCount).toBe(8);
    expect(autoOnly.units).toHaveLength(8);

    // 4. Shortened league on 16 single units: maxRounds=5 -> 5 rounds * 8 matches = 40 (vs 120 full)
    const units16 = buildCompetitionUnits(pool, {
      ...DEFAULT_BATTLEFIELD_CONFIG,
      format: 'league',
      teamUnitSize: 1,
    }).units;
    expect(units16).toHaveLength(16);
    expect(createLeagueSchedule(units16, 1)).toHaveLength(120);
    const shortMatches = createLeagueSchedule(units16, 1, 5);
    expect(shortMatches).toHaveLength(40);
    for (const u of units16) {
      const count = shortMatches.filter((m) => m.unitAId === u.unitId || m.unitBId === u.unitId).length;
      expect(count).toBe(5);
    }

    // 5. buildReplayPackageFromMatch -> encodeReplayCode -> decodeReplayCode -> buildParticipantsFromReplay
    const p1 = { ...ENEMY_DL_ALPHA_VANGUARD, battleOnly: true };
    const e1 = createRosterEntryFromBlueprint(p1, '戦績');
    const e2 = createRosterEntryFromBlueprint(ENEMY_DL_BETA_VANGUARD, '戦績');
    const matchParts: BattlefieldParticipant[] = [
      { entry: e1, teamId: 'unit_A', teamLabel: 'Alpha', teamColor: '#0ea5e9', slotIndex: 0 },
      { entry: e2, teamId: 'unit_B', teamLabel: 'Beta', teamColor: '#f59e0b', slotIndex: 1 },
    ];
    const matchCfg: BattlefieldConfig = {
      ...DEFAULT_BATTLEFIELD_CONFIG,
      format: 'tournament',
      arenaSize: 'medium',
      maxSeconds: 60,
      obstacleSeed: 321,
    };
    let sim1 = createBattlefieldMatchState(matchParts, matchCfg, 8888);
    while (sim1.status === 'running') {
      sim1 = stepBattlefieldTick(sim1, matchCfg);
    }
    const replayPkg = decodeReplayCode(
      encodeReplayCode(
        buildReplayPackageFromMatch({
          participants: matchParts,
          config: matchCfg,
          matchSeed: sim1.matchSeed!,
          title: '準決勝 Replay',
        })
      )
    );
    const replayParts = buildParticipantsFromReplay(replayPkg);
    expect(replayParts[0].entry.blueprint.battleOnly).toBe(true);
    expect(replayParts[1].entry.blueprint.battleOnly).toBeUndefined();
    let sim2 = createBattlefieldMatchState(replayParts, replayPkg.rule, replayPkg.matchSeed);
    while (sim2.status === 'running') {
      sim2 = stepBattlefieldTick(sim2, replayPkg.rule);
    }
    expect(sim2.tick).toBe(sim1.tick);
    expect(sim2.winnerId).toBe(sim1.winnerId);

    // 6. Session persistence mock test for teamName, pairMatchingMode, leagueMaxRounds, battleOnly
    const memStore = new Map<string, string>();
    const origLS = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => memStore.set(k, v),
        removeItem: (k: string) => memStore.delete(k),
      },
    });
    try {
      const ok = saveBattlefieldSession({
        version: 1,
        savedAt: Date.now(),
        config: { ...baseCfg, pairMatchingMode: 'fixed_only', leagueMaxRounds: 5 },
        roster: pool,
        tournamentBracket: null,
        leagueData: null,
        activeMatchId: null,
        autoAdvance: false,
      });
      expect(ok).toBe(true);
      const loaded = loadBattlefieldSession();
      expect(loaded).not.toBeNull();
      expect(loaded!.config.pairMatchingMode).toBe('fixed_only');
      expect(loaded!.config.leagueMaxRounds).toBe(5);
      expect(loaded!.roster[0].teamName).toBe('Team1');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: origLS,
      });
    }
  });

  it('runs end-to-end closed-network class workflow: VSR2 rule -> VST2B & VSC2 submissions -> bulk extraction -> large-pool 2v2 tournament -> VSM2 replay with read-guard', () => {
    const classRuleCfg: BattlefieldConfig = {
      ...DEFAULT_BATTLEFIELD_CONFIG,
      format: 'tournament',
      teamUnitSize: 2,
      cpuRegulation: 'max_8x8',
      enableDataLink: true,
      arenaSize: 'medium',
      maxSeconds: 60,
      obstacleSeed: 42,
    };
    const ruleCard = formatRuleCardText(
      {
        kind: 'rule',
        version: 2,
        gameVersion: CURRENT_GAME_VERSION,
        title: '第1回データリンク杯 (2v2)',
        rule: normalizeShareRuleConfig(classRuleCfg),
      },
      'chat'
    );

    const extractedRule = extractShareCodesFromText(ruleCard);
    expect(extractedRule.rules).toHaveLength(1);
    const activeRule = extractedRule.rules[0].rule;
    expect(activeRule.cpuRegulation).toBe('max_8x8');
    expect(activeRule.enableDataLink).toBe(true);

    // Student compliance verification before submission
    expect(checkBlueprintAgainstRule(ENEMY_CHAMPION, activeRule).compliant).toBe(false);
    expect(checkBlueprintAgainstRule(ENEMY_DL_ALPHA_VANGUARD, activeRule).compliant).toBe(true);
    expect(checkBlueprintAgainstRule(ENEMY_DL_BETA_VANGUARD, activeRule).compliant).toBe(true);

    const group1Vanguard = {
      ...ENEMY_DL_ALPHA_VANGUARD,
      name: '1班前衛',
      author: '田中',
      authorUuid: '11111111-1111-4111-8111-111111111111',
    };
    const group1Support = {
      ...ENEMY_DL_ALPHA_SUPPORT,
      name: '1班後衛',
      author: '佐藤',
      authorUuid: '22222222-2222-4222-8222-222222222222',
    };
    const group2Vanguard = {
      ...ENEMY_DL_BETA_VANGUARD,
      name: '2班前衛',
      author: '鈴木',
      authorUuid: '33333333-3333-4333-8333-333333333333',
    };
    const group2Support = {
      ...ENEMY_DL_BETA_SUPPORT,
      name: '2班後衛',
      author: '鈴木',
      authorUuid: '33333333-3333-4333-8333-333333333333',
    };
    const soloA = {
      ...DEFAULT_PLAYER_BLUEPRINT,
      name: 'ソロA',
      author: '高橋',
      authorUuid: '44444444-4444-4444-8444-444444444444',
    };
    const soloB = {
      ...ENEMY_DL_ALPHA_VANGUARD,
      name: 'ソロB',
      author: '伊藤',
      authorUuid: '55555555-5555-4555-8555-555555555555',
    };
    const legacySoloC = {
      ...ENEMY_DL_ALPHA_SUPPORT,
      name: '旧形式ソロC',
      author: '渡辺',
      authorUuid: '66666666-6666-4666-8666-666666666666',
    };

    const classThread = [
      '【1班 提出（Slack）】',
      formatTankSubmissionText(group1Vanguard, {
        teamName: '1班',
        battleOnly: true,
        format: 'chat',
      }),
      formatTankSubmissionText(group1Support, {
        teamName: '1班',
        battleOnly: true,
        format: 'chat',
      }),
      '',
      '【2班 ペア挑戦状（メール転送引用付き）】',
      formatChallengeCardText(
        {
          kind: 'challenge',
          version: 2,
          gameVersion: CURRENT_GAME_VERSION,
          title: '2班小隊',
          teamName: '2班',
          comment: 'よろしくお願いします',
          challengers: [group2Vanguard, group2Support],
        },
        'email'
      )
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n'),
      '',
      '【ソロ提出（自動マッチング用）】',
      formatTankSubmissionText(soloA, { format: 'chat' }),
      formatTankSubmissionText(soloB, { format: 'chat' }),
      encodeShareCode(legacySoloC),
    ].join('\n');

    const extracted = extractShareCodesFromText(classThread);
    expect(extracted.warnings).toHaveLength(0);
    expect(extracted.challenges).toHaveLength(1);
    const deduped = deduplicateExtractedTanks(extracted.tanks, 'by_author_and_machine');
    expect(deduped.kept).toHaveLength(7);

    const roster: BattlefieldRosterEntry[] = deduped.kept.map((cand) => {
      const entry = createRosterEntryFromBlueprint(cand.blueprint, '一括取込', false);
      if (cand.teamName) {
        entry.teamName = cand.teamName;
      }
      return entry;
    });
    expect(roster.filter((r) => r.blueprint.battleOnly)).toHaveLength(2);

    const tournamentCfg: BattlefieldConfig = {
      ...classRuleCfg,
      ...activeRule,
      format: 'tournament',
      teamUnitSize: 2,
      pairMatchingMode: 'hybrid',
    };
    const pairing = buildCompetitionUnits(roster, tournamentCfg);
    expect(pairing.fixedPairCount).toBe(2);
    expect(pairing.autoPairCount).toBeGreaterThanOrEqual(1);
    expect(pairing.units).toHaveLength(3);

    const unit1 = pairing.units.find((u) => u.unitName.startsWith('[1班]'))!;
    const unit2 = pairing.units.find((u) => u.unitName.startsWith('[2班]'))!;
    expect(unit1).toBeDefined();
    expect(unit2).toBeDefined();

    const matchParts: BattlefieldParticipant[] = [
      ...unit1.entries.map((entry, idx) => ({
        entry,
        teamId: unit1.unitId,
        teamLabel: unit1.unitName,
        teamColor: '#0ea5e9',
        slotIndex: idx,
      })),
      ...unit2.entries.map((entry, idx) => ({
        entry,
        teamId: unit2.unitId,
        teamLabel: unit2.unitName,
        teamColor: '#f59e0b',
        slotIndex: unit1.entries.length + idx,
      })),
    ];

    let simA = createBattlefieldMatchState(matchParts, tournamentCfg, 20261122);
    while (simA.status === 'running') {
      simA = stepBattlefieldTick(simA, tournamentCfg);
    }
    const reportA = buildMatchReport(simA, matchParts, tournamentCfg);

    const replayPkg = buildReplayPackageFromMatch({
      participants: matchParts,
      config: tournamentCfg,
      matchSeed: simA.matchSeed!,
      title: '1班 vs 2班 トーナメント',
    });
    expect(replayPkg.gameVersion).toBe(CURRENT_GAME_VERSION);

    const replayFileText = serializeReplayFile(replayPkg);
    expect(replayFileText).not.toContain('team_enemy_dist');
    expect(replayFileText).not.toContain('act_fire_main');
    expect(replayFileText).not.toContain('1班前衛');

    const decodedReplay = parseReplayFileText(replayFileText);
    const replayParts = buildParticipantsFromReplay(decodedReplay);
    expect(replayParts[0].entry.blueprint.battleOnly).toBe(true);
    expect(replayParts[1].entry.blueprint.battleOnly).toBe(true);
    expect(replayParts[2].entry.blueprint.battleOnly).toBeUndefined();
    expect(replayParts[3].entry.blueprint.battleOnly).toBeUndefined();

    let simB = createBattlefieldMatchState(replayParts, decodedReplay.rule, decodedReplay.matchSeed);
    while (simB.status === 'running') {
      simB = stepBattlefieldTick(simB, decodedReplay.rule);
    }
    const reportB = buildMatchReport(simB, replayParts, decodedReplay.rule);

    expect(reportB.totalTicks).toBe(reportA.totalTicks);
    expect(reportB.winnerTeamId).toBe(reportA.winnerTeamId);
    expect(reportB.tankRows.map((r) => r.damageDealt)).toEqual(
      reportA.tankRows.map((r) => r.damageDealt)
    );
  });
});

function DEFAULT_SHARE_RULE_CONFIG_FOR_TEST() {
  return normalizeShareRuleConfig(DEFAULT_BATTLEFIELD_CONFIG);
}
