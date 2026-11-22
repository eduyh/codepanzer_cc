import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  Lock,
  Mail,
  Save,
  ShieldAlert,
  Swords,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { cpuIdForGridSize } from '../data/parts';
import { PRESET_ENEMIES } from '../data/presets';
import {
  ChallengePackage,
  ChatCardFormat,
  RulePackage,
  ShareRuleConfig,
  TankBlueprint,
} from '../types/game';
import {
  CURRENT_GAME_VERSION,
  looksLikePythonSource,
  MAX_BATTLE_TANKS,
  parsePythonSourceWithAutoSize,
  sanitizeAuthorName,
  sanitizeAuthorUuid,
  sanitizeTankName,
} from '../utils/codeParser';
import {
  buildMailtoLink,
  decodeShareCode,
  deleteBlueprintFromStorage,
  exportTankJsonFile,
  extractShareCodesFromText,
  formatChallengeCardText,
  formatTankSubmissionText,
  loadSavedBlueprints,
  normalizeShareRuleConfig,
  saveBlueprintToStorage,
  validateAndNormalizeBlueprint,
} from '../utils/share';

interface ShareModalProps {
  playerBlueprint: TankBlueprint;
  enemyBlueprint: TankBlueprint;
  onImportAsPlayer: (bp: TankBlueprint) => void;
  onImportAsEnemy: (bp: TankBlueprint) => void;
  onAddAsEnemy?: (bp: TankBlueprint) => void;
  onAddMultipleEnemies?: (bps: TankBlueprint[]) => void;
  onAcceptChallenge?: (pkg: ChallengePackage) => void;
  onApplyRulePackage?: (pkg: RulePackage) => void;
  currentTestRule?: Partial<ShareRuleConfig>;
  canAddEnemy?: boolean;
  maxBattleTanks?: number;
  maxEnemySlots?: number;
  onClose: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  playerBlueprint,
  enemyBlueprint,
  onImportAsPlayer,
  onImportAsEnemy,
  onAddAsEnemy,
  onAddMultipleEnemies,
  onAcceptChallenge,
  onApplyRulePackage,
  currentTestRule,
  canAddEnemy = true,
  maxBattleTanks = MAX_BATTLE_TANKS,
  maxEnemySlots = MAX_BATTLE_TANKS - 1,
  onClose,
}) => {
  const [shareTarget, setShareTarget] = useState<'player' | 'enemy'>('player');
  const [exportMode, setExportMode] = useState<'tank' | 'challenge'>('tank');
  const [battleOnlyExport, setBattleOnlyExport] = useState(false);
  const [exportFormat, setExportFormat] = useState<ChatCardFormat>('chat');
  const [exportTeamName, setExportTeamName] = useState('');
  const [exportComment, setExportComment] = useState('');

  const [savedList, setSavedList] = useState<TankBlueprint[]>(() => loadSavedBlueprints());
  const partnerCandidates = useMemo<Array<{ key: string; label: string; bp: TankBlueprint }>>(() => {
    const unlockedSaved = savedList
      .filter((bp) => !bp.battleOnly)
      .map((bp) => ({
        key: `saved:${bp.id}`,
        label: `[保存] ${bp.name} (${bp.program.gridSize}×${bp.program.gridSize})`,
        bp,
      }));
    const presets = PRESET_ENEMIES.map((bp) => ({
      key: `preset:${bp.id}`,
      label: `[標準] ${bp.name} (${bp.program.gridSize}×${bp.program.gridSize})`,
      bp,
    }));
    return [...unlockedSaved, ...presets];
  }, [savedList]);

  const [challengePairMode, setChallengePairMode] = useState<'solo' | 'pair'>('solo');
  const [challengePartnerKey, setChallengePartnerKey] = useState<string>(() => {
    const dlSupport = partnerCandidates.find((c) => c.bp.id === 'enemy_dl_alpha_support');
    return dlSupport?.key ?? partnerCandidates[0]?.key ?? '';
  });
  const [challengeBattleOnly, setChallengeBattleOnly] = useState(false);
  const [challengeIncludeRule, setChallengeIncludeRule] = useState(true);

  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'saved' | 'preset'>('all');

  const cloneBp = (bp: TankBlueprint): TankBlueprint =>
    JSON.parse(JSON.stringify(bp)) as TankBlueprint;

  const activeBp = shareTarget === 'player' ? playerBlueprint : enemyBlueprint;
  const activeIsLocked = Boolean(activeBp.battleOnly);

  const tankShareOutput = useMemo(() => {
    if (activeIsLocked) return '';
    return formatTankSubmissionText(activeBp, {
      battleOnly: battleOnlyExport,
      teamName: exportTeamName,
      format: exportFormat,
      comment: exportComment,
    });
  }, [activeBp, activeIsLocked, battleOnlyExport, exportTeamName, exportFormat, exportComment]);

  const tankMailto = useMemo(
    () =>
      buildMailtoLink(
        `[CodePanzer] 戦車提出: ${activeBp.name}${battleOnlyExport ? ' (対戦専用)' : ''}`,
        tankShareOutput
      ),
    [activeBp.name, battleOnlyExport, tankShareOutput]
  );

  const challengeOutput = useMemo(() => {
    if (playerBlueprint.battleOnly) return '';
    const challengers: TankBlueprint[] = [
      { ...cloneBp(playerBlueprint), ...(challengeBattleOnly ? { battleOnly: true } : {}) },
    ];
    if (challengePairMode === 'pair') {
      const partner = partnerCandidates.find((p) => p.key === challengePartnerKey)?.bp;
      if (partner) {
        challengers.push({
          ...cloneBp(partner),
          ...(challengeBattleOnly ? { battleOnly: true } : {}),
        });
      }
    }
    const pkg: ChallengePackage = {
      kind: 'challenge',
      version: 2,
      gameVersion: CURRENT_GAME_VERSION,
      title:
        challengers.length === 2
          ? `${challengers[0].name} & ${challengers[1].name}`
          : `${challengers[0].name} からの挑戦状`,
      ...(exportComment.trim() ? { comment: exportComment.trim() } : {}),
      ...(exportTeamName.trim() ? { teamName: exportTeamName.trim() } : {}),
      challengers,
      ...(challengeIncludeRule && currentTestRule
        ? { rule: normalizeShareRuleConfig(currentTestRule) }
        : {}),
    };
    return formatChallengeCardText(pkg, exportFormat);
  }, [
    playerBlueprint,
    challengeBattleOnly,
    challengePairMode,
    partnerCandidates,
    challengePartnerKey,
    exportComment,
    exportTeamName,
    challengeIncludeRule,
    currentTestRule,
    exportFormat,
  ]);

  const challengeMailto = useMemo(
    () => buildMailtoLink(`[CodePanzer] 挑戦状: ${playerBlueprint.name}`, challengeOutput),
    [playerBlueprint.name, challengeOutput]
  );

  const importAnalysis = useMemo(() => {
    const trimmed = importText.trim();
    if (!trimmed) return null;

    if (looksLikePythonSource(trimmed)) {
      return { kind: 'python' as const };
    }

    const extracted = extractShareCodesFromText(importText);
    if (extracted.rules.length > 0) {
      return { kind: 'rule' as const, rule: extracted.rules[0], extraCount: extracted.rules.length - 1 };
    }
    if (extracted.challenges.length > 0) {
      return { kind: 'challenge' as const, challenge: extracted.challenges[0] };
    }
    if (extracted.replays.length > 0) {
      return { kind: 'replay' as const, replay: extracted.replays[0] };
    }
    if (extracted.tanks.length >= 2) {
      return {
        kind: 'multi_tanks' as const,
        tanks: extracted.tanks,
        warnings: extracted.warnings,
      };
    }
    if (extracted.tanks.length === 1) {
      return {
        kind: 'single_tank' as const,
        candidate: extracted.tanks[0],
        warnings: extracted.warnings,
      };
    }
    if (extracted.warnings.length > 0) {
      return { kind: 'warning' as const, reason: extracted.warnings[0].reason };
    }
    if (trimmed.startsWith('{')) {
      try {
        const bp = validateAndNormalizeBlueprint(JSON.parse(trimmed));
        return {
          kind: 'single_tank' as const,
          candidate: {
            blueprint: bp,
            code: trimmed,
            sourceKind: 'vst1' as const,
            battleOnly: Boolean(bp.battleOnly),
            fromChallenge: false,
            orderIndex: 0,
          },
          warnings: [],
        };
      } catch (err) {
        return {
          kind: 'warning' as const,
          reason: err instanceof Error ? err.message : 'JSON形式が不正です',
        };
      }
    }
    return null;
  }, [importText]);

  const singleImportBattleOnly =
    importAnalysis?.kind === 'single_tank' && importAnalysis.candidate.battleOnly;

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setImportError('クリップボードへのコピーに失敗しました。手動で選択してコピーしてください。');
    }
  };

  const handleImportCode = (dest: 'player' | 'enemy' | 'add_enemy') => {
    try {
      setImportError(null);
      const targetBase = dest === 'player' ? playerBlueprint : enemyBlueprint;
      if (looksLikePythonSource(importText)) {
        const parsed = parsePythonSourceWithAutoSize(
          importText,
          targetBase.program.gridSize,
          targetBase.program.coordinateMode
        );
        if (!parsed.ok) {
          setImportError(parsed.error);
          return;
        }
        const nextAuthor =
          parsed.authorName ??
          (targetBase.author ? sanitizeAuthorName(targetBase.author, '') || undefined : undefined);
        const nextUuid =
          parsed.authorUuid ??
          (targetBase.authorUuid
            ? sanitizeAuthorUuid(targetBase.authorUuid, '') || undefined
            : undefined);
        const updatedBp: TankBlueprint = {
          ...targetBase,
          name: parsed.tankName ?? sanitizeTankName(targetBase.name),
          ...(nextAuthor ? { author: nextAuthor } : {}),
          ...(nextUuid ? { authorUuid: nextUuid } : {}),
          assembly: {
            ...targetBase.assembly,
            cpu: cpuIdForGridSize(parsed.program.gridSize),
            chassis: parsed.chassisId ?? targetBase.assembly.chassis,
            radar: parsed.radarId ?? targetBase.assembly.radar,
            mainGun: parsed.mainGunId ?? targetBase.assembly.mainGun,
            subWeapon: parsed.subWeaponId ?? targetBase.assembly.subWeapon,
          },
          program: parsed.program,
        };
        if (dest === 'player') onImportAsPlayer(updatedBp);
        else if (dest === 'add_enemy' && onAddAsEnemy) onAddAsEnemy(updatedBp);
        else onImportAsEnemy(updatedBp);
        onClose();
        return;
      }

      if (importAnalysis?.kind === 'single_tank') {
        const bp = importAnalysis.candidate.blueprint;
        if (dest === 'player' && bp.battleOnly) {
          setImportError(
            '🔒 対戦専用機体（VST2B-）のため自機エディタへ読み込めません。相手1または対戦相手へ追加してください。'
          );
          return;
        }
        if (dest === 'player') onImportAsPlayer(bp);
        else if (dest === 'add_enemy' && onAddAsEnemy) onAddAsEnemy(bp);
        else onImportAsEnemy(bp);
        onClose();
        return;
      }

      const bp = decodeShareCode(importText);
      if (dest === 'player' && bp.battleOnly) {
        setImportError(
          '🔒 対戦専用機体（VST2B-）のため自機エディタへ読み込めません。相手1または対戦相手へ追加してください。'
        );
        return;
      }
      if (dest === 'player') {
        onImportAsPlayer(bp);
      } else if (dest === 'add_enemy' && onAddAsEnemy) {
        onAddAsEnemy(bp);
      } else {
        onImportAsEnemy(bp);
      }
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '読み込みに失敗しました');
    }
  };

  const handleApplyDetectedRule = () => {
    if (importAnalysis?.kind !== 'rule') return;
    if (onApplyRulePackage) {
      onApplyRulePackage(importAnalysis.rule);
    }
    onClose();
  };

  const handleAcceptDetectedChallenge = () => {
    if (importAnalysis?.kind !== 'challenge') return;
    const pkg = importAnalysis.challenge;
    if (onAcceptChallenge) {
      onAcceptChallenge(pkg);
      onClose();
      return;
    }
    if (pkg.challengers.length > 0) {
      onImportAsEnemy(pkg.challengers[0]);
      if (pkg.challengers.length > 1) {
        if (onAddMultipleEnemies) onAddMultipleEnemies(pkg.challengers.slice(1));
        else if (onAddAsEnemy) onAddAsEnemy(pkg.challengers[1]);
      }
    }
    onClose();
  };

  const handleImportMultipleEnemies = () => {
    if (importAnalysis?.kind !== 'multi_tanks') return;
    const bps = importAnalysis.tanks.map((t) => t.blueprint);
    if (onAddMultipleEnemies) {
      onAddMultipleEnemies(bps);
    } else {
      bps.slice(0, maxEnemySlots).forEach((bp, i) => {
        if (i === 0) onImportAsEnemy(bp);
        else if (onAddAsEnemy) onAddAsEnemy(bp);
      });
    }
    onClose();
  };

  const parseFileToBlueprint = (text: string, baseBp: TankBlueprint): TankBlueprint => {
    const trimmed = text.trim();
    if (looksLikePythonSource(trimmed)) {
      const parsed = parsePythonSourceWithAutoSize(
        trimmed,
        baseBp.program.gridSize,
        baseBp.program.coordinateMode
      );
      if (!parsed.ok) {
        throw new Error(parsed.error);
      }
      const nextAuthor =
        parsed.authorName ??
        (baseBp.author ? sanitizeAuthorName(baseBp.author, '') || undefined : undefined);
      const nextUuid =
        parsed.authorUuid ??
        (baseBp.authorUuid ? sanitizeAuthorUuid(baseBp.authorUuid, '') || undefined : undefined);
      return {
        ...baseBp,
        id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: parsed.tankName ?? sanitizeTankName(baseBp.name),
        ...(nextAuthor ? { author: nextAuthor } : {}),
        ...(nextUuid ? { authorUuid: nextUuid } : {}),
        assembly: {
          ...baseBp.assembly,
          cpu: cpuIdForGridSize(parsed.program.gridSize),
          chassis: parsed.chassisId ?? baseBp.assembly.chassis,
          radar: parsed.radarId ?? baseBp.assembly.radar,
          mainGun: parsed.mainGunId ?? baseBp.assembly.mainGun,
          subWeapon: parsed.subWeaponId ?? baseBp.assembly.subWeapon,
        },
        program: parsed.program,
      };
    }
    return trimmed.startsWith('{')
      ? validateAndNormalizeBlueprint(JSON.parse(trimmed))
      : decodeShareCode(trimmed);
  };

  const handleFilesUpload = async (files: FileList, dest: 'player' | 'enemy' | 'add_enemy') => {
    try {
      setImportError(null);
      const fileArr = Array.from(files);
      const collectedEnemies: TankBlueprint[] = [];
      for (let i = 0; i < fileArr.length; i++) {
        const text = await fileArr[i].text();
        const bp = parseFileToBlueprint(
          text,
          dest === 'player' ? playerBlueprint : enemyBlueprint
        );
        if (dest === 'player') {
          if (bp.battleOnly) {
            setImportError(
              '🔒 対戦専用機体（VST2B-）のため自機エディタには読み込めません。相手として読み込んでください。'
            );
            return;
          }
          onImportAsPlayer(bp);
          onClose();
          return;
        }
        collectedEnemies.push(bp);
      }
      if (dest === 'add_enemy') {
        if (onAddMultipleEnemies) onAddMultipleEnemies(collectedEnemies);
        else if (onAddAsEnemy && collectedEnemies[0]) onAddAsEnemy(collectedEnemies[0]);
      } else if (collectedEnemies.length > 0) {
        onImportAsEnemy(collectedEnemies[0]);
        if (collectedEnemies.length > 1) {
          if (onAddMultipleEnemies) onAddMultipleEnemies(collectedEnemies.slice(1));
          else if (onAddAsEnemy) collectedEnemies.slice(1).forEach((bp) => onAddAsEnemy(bp));
        }
      }
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'ファイルの解析に失敗しました');
    }
  };

  const handleSaveToBrowser = () => {
    const bpToSave: TankBlueprint = {
      ...playerBlueprint,
      id: playerBlueprint.id.startsWith('saved_')
        ? playerBlueprint.id
        : `saved_${Date.now()}`,
      name: sanitizeTankName(playerBlueprint.name),
    };
    const updated = saveBlueprintToStorage(bpToSave);
    setSavedList(updated);
    onImportAsPlayer(bpToSave);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>プログラムの保存・共有 / 挑戦状・ルール (V2)</h3>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-content share-layout">
          {/* Export Section */}
          <section className="share-card">
            <div className="share-card-head">
              <h4>エクスポート（チャット・メール共有）</h4>
              <div className="seg-group">
                <button
                  type="button"
                  className={`seg-btn ${exportMode === 'tank' ? 'active' : ''}`}
                  onClick={() => setExportMode('tank')}
                >
                  戦車提出 (VST2)
                </button>
                <button
                  type="button"
                  className={`seg-btn ${exportMode === 'challenge' ? 'active' : ''}`}
                  onClick={() => setExportMode('challenge')}
                >
                  <Swords size={12} /> 挑戦状 (VSC2)
                </button>
              </div>
            </div>

            {exportMode === 'tank' ? (
              <>
                <div className="share-meta-row">
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${shareTarget === 'player' ? 'active' : ''}`}
                      onClick={() => setShareTarget('player')}
                    >
                      自機 ({playerBlueprint.name})
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${shareTarget === 'enemy' ? 'active' : ''}`}
                      onClick={() => setShareTarget('enemy')}
                    >
                      {enemyBlueprint.battleOnly ? '🔒 ' : ''}相手 ({enemyBlueprint.name})
                    </button>
                  </div>

                  {!activeIsLocked && (
                    <div className="seg-group">
                      <button
                        type="button"
                        className={`seg-btn ${!battleOnlyExport ? 'active' : ''}`}
                        onClick={() => setBattleOnlyExport(false)}
                        title="通常の学習・ソース閲覧可能なコード (VST2-)"
                      >
                        通常 (VST2)
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${battleOnlyExport ? 'active' : ''}`}
                        onClick={() => setBattleOnlyExport(true)}
                        title="相手機・大会提出用：自機エディタへの読込とソース閲覧をロックします (VST2B-)"
                      >
                        <Lock size={11} /> 対戦専用 (VST2B)
                      </button>
                    </div>
                  )}
                </div>

                {activeIsLocked ? (
                  <div className="share-lock-banner">
                    <Lock size={16} />
                    <div>
                      <strong>🔒 対戦専用機体（読み取りガード中）</strong>
                      <p>
                        相手機は <code>VST2B-</code> 対戦専用機体として保護されているため、シェアコード表示・ファイル書き出しはロックされています。対戦相手としてのテスト・模擬戦はそのまま実行できます。
                      </p>
                    </div>
                  </div>
                ) : (
                  <>
                    {battleOnlyExport && (
                      <div className="share-guard-note">
                        🔒 <strong>対戦専用モード:</strong> 受け取った側はテストグラウンドや大会での対戦のみ可能で、「自機に読込」・ブロック/Python閲覧・再出力はロックされます（※授業・大会運営上の閲覧抑止ガードです）。
                      </div>
                    )}

                    <div className="share-meta-row">
                      <label className="share-inline-field">
                        <span>チーム名 (任意)</span>
                        <input
                          type="text"
                          maxLength={24}
                          placeholder="例: A班"
                          value={exportTeamName}
                          onChange={(e) => setExportTeamName(e.target.value)}
                        />
                      </label>
                      <label className="share-inline-field">
                        <span>コメント (任意)</span>
                        <input
                          type="text"
                          maxLength={80}
                          placeholder="例: 改良版"
                          value={exportComment}
                          onChange={(e) => setExportComment(e.target.value)}
                        />
                      </label>
                    </div>

                    <div className="share-meta-row">
                      <span className="share-sub-label">出力形式:</span>
                      <div className="seg-group">
                        <button
                          type="button"
                          className={`seg-btn ${exportFormat === 'chat' ? 'active' : ''}`}
                          onClick={() => setExportFormat('chat')}
                        >
                          チャットカード
                        </button>
                        <button
                          type="button"
                          className={`seg-btn ${exportFormat === 'email' ? 'active' : ''}`}
                          onClick={() => setExportFormat('email')}
                        >
                          メール折返
                        </button>
                        <button
                          type="button"
                          className={`seg-btn ${exportFormat === 'compact' ? 'active' : ''}`}
                          onClick={() => setExportFormat('compact')}
                        >
                          1行コード
                        </button>
                      </div>
                      <span className="share-char-count">{tankShareOutput.length} 文字</span>
                    </div>

                    <div className="share-field">
                      <textarea readOnly rows={4} value={tankShareOutput} />
                      <div className="share-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => handleCopy(tankShareOutput, 'code')}
                        >
                          {copiedKey === 'code' ? <Check size={14} /> : <Copy size={14} />}
                          {copiedKey === 'code' ? 'コピー済' : '提出テキストをコピー'}
                        </button>
                        {exportFormat === 'email' && (
                          <a
                            className={`btn-secondary ${tankMailto.tooLongForMailto ? 'disabled-link' : ''}`}
                            href={tankMailto.tooLongForMailto ? undefined : tankMailto.url}
                            onClick={(e) => {
                              if (tankMailto.tooLongForMailto) e.preventDefault();
                            }}
                            title={
                              tankMailto.tooLongForMailto
                                ? '文字数が mailto URL 上限を超えているためコピー＆ペーストをご利用ください'
                                : '既定のメールアプリで提出メールを作成します'
                            }
                          >
                            <Mail size={14} />
                            {tankMailto.tooLongForMailto ? 'メール長超過(コピー推奨)' : 'メール作成を開く'}
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="share-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => exportTankJsonFile(activeBp)}
                      >
                        <Download size={15} /> .vstank.json ファイル保存
                      </button>
                      <button type="button" className="btn-secondary" onClick={handleSaveToBrowser}>
                        <Save size={15} /> 自機をブラウザに保存
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                <div className="share-meta-row">
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${challengePairMode === 'solo' ? 'active' : ''}`}
                      onClick={() => setChallengePairMode('solo')}
                    >
                      1機ソロ (自機)
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${challengePairMode === 'pair' ? 'active' : ''}`}
                      onClick={() => setChallengePairMode('pair')}
                    >
                      2機ペア (自機＋相棒)
                    </button>
                  </div>

                  <label className="share-check-inline">
                    <input
                      type="checkbox"
                      checked={challengeBattleOnly}
                      onChange={(e) => setChallengeBattleOnly(e.target.checked)}
                    />
                    <span>🔒 対戦専用</span>
                  </label>
                </div>

                {challengePairMode === 'pair' && (
                  <div className="share-field">
                    <label>相棒機体 (2番機・データリンク連携等に)</label>
                    <select
                      className="share-select"
                      value={challengePartnerKey}
                      onChange={(e) => setChallengePartnerKey(e.target.value)}
                    >
                      {partnerCandidates.map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="share-meta-row">
                  <label className="share-inline-field">
                    <span>チーム名 (任意)</span>
                    <input
                      type="text"
                      maxLength={24}
                      placeholder="例: A班"
                      value={exportTeamName}
                      onChange={(e) => setExportTeamName(e.target.value)}
                    />
                  </label>
                  <label className="share-inline-field">
                    <span>挑戦コメント</span>
                    <input
                      type="text"
                      maxLength={80}
                      placeholder="例: この陣形を破ってみろ！"
                      value={exportComment}
                      onChange={(e) => setExportComment(e.target.value)}
                    />
                  </label>
                </div>

                <div className="share-meta-row">
                  <label className="share-check-inline">
                    <input
                      type="checkbox"
                      checked={challengeIncludeRule}
                      onChange={(e) => setChallengeIncludeRule(e.target.checked)}
                    />
                    <span>現在のテストグラウンド環境を同梱</span>
                  </label>
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${exportFormat === 'chat' ? 'active' : ''}`}
                      onClick={() => setExportFormat('chat')}
                    >
                      カード
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${exportFormat === 'email' ? 'active' : ''}`}
                      onClick={() => setExportFormat('email')}
                    >
                      メール
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${exportFormat === 'compact' ? 'active' : ''}`}
                      onClick={() => setExportFormat('compact')}
                    >
                      1行
                    </button>
                  </div>
                </div>

                <div className="share-field">
                  <textarea readOnly rows={4} value={challengeOutput} />
                  <div className="share-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!challengeOutput}
                      onClick={() => handleCopy(challengeOutput, 'challenge')}
                    >
                      {copiedKey === 'challenge' ? <Check size={14} /> : <Copy size={14} />}
                      {copiedKey === 'challenge' ? 'コピー済' : '挑戦状をコピー'}
                    </button>
                    {exportFormat === 'email' && (
                      <a
                        className={`btn-secondary ${challengeMailto.tooLongForMailto ? 'disabled-link' : ''}`}
                        href={challengeMailto.tooLongForMailto ? undefined : challengeMailto.url}
                        onClick={(e) => {
                          if (challengeMailto.tooLongForMailto) e.preventDefault();
                        }}
                      >
                        <Mail size={14} />
                        {challengeMailto.tooLongForMailto ? 'メール長超過' : 'メール作成'}
                      </a>
                    )}
                    <span className="share-char-count">{challengeOutput.length} 文字</span>
                  </div>
                </div>
              </>
            )}
          </section>

          {/* Import Section */}
          <section className="share-card">
            <h4>インポート（戦車 / 挑戦状 / 大会ルール）</h4>
            <div className="share-field">
              <label>
                シェアコード (<code>VST2-</code> / <code>VST2B-</code> / <code>VSR2-</code> /{' '}
                <code>VSC2-</code> / <code>VST1-</code>)・チャットカード・JSON・Python を貼り付け
              </label>
              <textarea
                rows={4}
                placeholder=">>>VST2-...<<< や VSR2-... / VSC2-... / メール全文 / Pythonソースを貼り付け"
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value);
                  setImportError(null);
                }}
              />

              {/* Live detection preview box */}
              {importAnalysis?.kind === 'rule' && (
                <div className="share-preview-box share-preview-rule">
                  <div>
                    <strong>📋 大会ルールを検出: {importAnalysis.rule.title}</strong>
                    <small>
                      CPU規定: {importAnalysis.rule.rule.cpuRegulation} / サイズ:{' '}
                      {importAnalysis.rule.rule.arenaSize} / 障害物:{' '}
                      {importAnalysis.rule.rule.obstacleMode} / データリンク:{' '}
                      {importAnalysis.rule.rule.enableDataLink ? 'ON' : 'OFF'}
                    </small>
                    {importAnalysis.rule.comment && <small>備考: {importAnalysis.rule.comment}</small>}
                  </div>
                  <button type="button" className="btn-primary" onClick={handleApplyDetectedRule}>
                    テストグラウンドにこのルールを適用
                  </button>
                </div>
              )}

              {importAnalysis?.kind === 'challenge' && (
                <div className="share-preview-box share-preview-challenge">
                  <div>
                    <strong>
                      ⚔ 挑戦状を検出: {importAnalysis.challenge.title} (
                      {importAnalysis.challenge.challengers.length === 2 ? '2機ペア' : '1機ソロ'})
                    </strong>
                    <small>
                      相手:{' '}
                      {importAnalysis.challenge.challengers
                        .map((c) => `${c.battleOnly ? '🔒' : ''}${c.name}`)
                        .join(' & ')}
                      {importAnalysis.challenge.teamName
                        ? ` | チーム: ${importAnalysis.challenge.teamName}`
                        : ''}
                    </small>
                    {importAnalysis.challenge.comment && (
                      <small>一言: {importAnalysis.challenge.comment}</small>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={handleAcceptDetectedChallenge}
                  >
                    挑戦状を受けて対戦セット
                  </button>
                </div>
              )}

              {importAnalysis?.kind === 'replay' && (
                <div className="share-preview-box">
                  <div>
                    <strong>🎬 試合リプレイコード (VSM2-) を検出: {importAnalysis.replay.title}</strong>
                    <small>
                      バトルフィールド画面上部の「🎬 リプレイ観戦」または「テキスト一括取込」から再現観戦できます。
                    </small>
                  </div>
                </div>
              )}

              {importAnalysis?.kind === 'multi_tanks' && (
                <div className="share-preview-box">
                  <div>
                    <strong>📦 {importAnalysis.tanks.length}機の戦車コードを検出</strong>
                    <small>
                      {importAnalysis.tanks
                        .map((t) => `${t.battleOnly ? '🔒' : ''}${t.blueprint.name}`)
                        .join(', ')}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!canAddEnemy}
                    onClick={handleImportMultipleEnemies}
                  >
                    + まとめて対戦相手に追加 (最大{maxBattleTanks}台)
                  </button>
                </div>
              )}

              {singleImportBattleOnly && importAnalysis?.kind === 'single_tank' && (
                <div className="share-preview-box share-preview-locked">
                  <ShieldAlert size={15} />
                  <div>
                    <strong>
                      🔒 対戦専用機体: {importAnalysis.candidate.blueprint.name}
                    </strong>
                    <small>
                      読み取りガード付き (VST2B-) のため自機エディタへは読み込めません。相手1または対戦相手へ追加して対戦できます。
                    </small>
                  </div>
                </div>
              )}

              {importAnalysis?.kind === 'warning' && (
                <div className="error-box">{importAnalysis.reason}</div>
              )}

              {importAnalysis?.kind !== 'rule' &&
                importAnalysis?.kind !== 'challenge' &&
                importAnalysis?.kind !== 'replay' &&
                importAnalysis?.kind !== 'multi_tanks' && (
                  <div className="share-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!importText.trim() || singleImportBattleOnly}
                      title={
                        singleImportBattleOnly
                          ? '🔒 対戦専用機体 (VST2B-) のため自機エディタへ読み込めません'
                          : undefined
                      }
                      onClick={() => handleImportCode('player')}
                    >
                      {singleImportBattleOnly ? '🔒 自機読込不可' : '自機として読み込む'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!importText.trim()}
                      onClick={() => handleImportCode('enemy')}
                    >
                      相手1に入替
                    </button>
                    {onAddAsEnemy && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!importText.trim() || !canAddEnemy}
                        title={
                          canAddEnemy
                            ? `対戦相手として追加（合計${maxBattleTanks}台まで）`
                            : `最大${maxBattleTanks}台に達しています`
                        }
                        onClick={() => handleImportCode('add_enemy')}
                      >
                        + 相手に追加
                      </button>
                    )}
                  </div>
                )}
            </div>

            <div
              className="drop-zone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length > 0) {
                  void handleFilesUpload(
                    e.dataTransfer.files,
                    onAddAsEnemy && canAddEnemy ? 'add_enemy' : 'enemy'
                  );
                }
              }}
            >
              <Upload size={18} />
              <span>
                .vstank.json / .py ファイルをドロップ（配布版の tanks_sample/・tanks_import/ 等のファイルも読込可・最大
                {maxBattleTanks}台対戦）
              </span>
              <div className="file-btn-row">
                <label className="mini-btn file-label">
                  自機として選択
                  <input
                    type="file"
                    accept=".json,.vstank.json,.py,.txt"
                    hidden
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        void handleFilesUpload(e.target.files, 'player');
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="mini-btn file-label">
                  相手として読込(複数可)
                  <input
                    type="file"
                    multiple
                    accept=".json,.vstank.json,.py,.txt"
                    hidden
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        void handleFilesUpload(
                          e.target.files,
                          onAddAsEnemy ? 'add_enemy' : 'enemy'
                        );
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>

            {importError && <div className="error-box">{importError}</div>}
          </section>

          {/* Unified Library: Browser Saved Slots + Test Ground Presets */}
          <section className="share-card share-card-full">
            <div className="library-header">
              <h4>
                <FolderOpen size={15} /> 機体ライブラリ（保存済み {savedList.length} ＋ 標準敵機 {PRESET_ENEMIES.length}）
              </h4>
              <div className="seg-group">
                <button
                  type="button"
                  className={`seg-btn ${libraryFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setLibraryFilter('all')}
                >
                  すべて ({savedList.length + PRESET_ENEMIES.length})
                </button>
                <button
                  type="button"
                  className={`seg-btn ${libraryFilter === 'saved' ? 'active' : ''}`}
                  onClick={() => setLibraryFilter('saved')}
                >
                  保存済み ({savedList.length})
                </button>
                <button
                  type="button"
                  className={`seg-btn ${libraryFilter === 'preset' ? 'active' : ''}`}
                  onClick={() => setLibraryFilter('preset')}
                >
                  標準敵機 ({PRESET_ENEMIES.length})
                </button>
              </div>
            </div>

            {libraryFilter === 'saved' && savedList.length === 0 ? (
              <p className="muted-text">
                まだ保存された機体はありません。「自機をブラウザに保存」でローカル保存できます。
              </p>
            ) : (
              <div className="saved-grid">
                {(libraryFilter === 'all' || libraryFilter === 'saved') &&
                  savedList.map((bp) => {
                    const isLocked = Boolean(bp.battleOnly);
                    return (
                      <div key={`saved_${bp.id}`} className="saved-slot">
                        <div className="saved-info">
                          <span
                            className="color-dot"
                            style={{ backgroundColor: bp.color }}
                          />
                          <div>
                            <div className="saved-title-line">
                              <strong>
                                {isLocked ? '🔒 ' : ''}
                                {bp.name}
                              </strong>
                              <span
                                className={`library-badge ${isLocked ? 'badge-locked' : 'badge-saved'}`}
                              >
                                {isLocked ? '対戦専用' : '保存済'}
                              </span>
                            </div>
                            <small>
                              {bp.program.gridSize}×{bp.program.gridSize} /{' '}
                              {bp.program.coordinateMode === 'relative' ? '相対座標' : '絶対座標'}
                            </small>
                          </div>
                        </div>
                        <div className="saved-btns">
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={isLocked}
                            title={
                              isLocked
                                ? '対戦専用機体のため自機エディタへ読み込めません'
                                : undefined
                            }
                            onClick={() => {
                              if (isLocked) return;
                              onImportAsPlayer(cloneBp(bp));
                              onClose();
                            }}
                          >
                            自機へ
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => {
                              onImportAsEnemy(cloneBp(bp));
                              onClose();
                            }}
                          >
                            相手1へ
                          </button>
                          {onAddAsEnemy && (
                            <button
                              type="button"
                              className="mini-btn"
                              disabled={!canAddEnemy}
                              title={
                                canAddEnemy ? '対戦相手に追加' : `最大${maxBattleTanks}台に達しています`
                              }
                              onClick={() => {
                                onAddAsEnemy(cloneBp(bp));
                                onClose();
                              }}
                            >
                              +追加
                            </button>
                          )}
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={isLocked}
                            title={
                              isLocked
                                ? '対戦専用機体のため .json 出力不可'
                                : '.vstank.json ファイルとして保存'
                            }
                            onClick={() => !isLocked && exportTankJsonFile(bp)}
                          >
                            .json
                          </button>
                          <button
                            type="button"
                            className="icon-btn-danger"
                            onClick={() => setSavedList(deleteBlueprintFromStorage(bp.id))}
                            title="削除"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                {(libraryFilter === 'all' || libraryFilter === 'preset') &&
                  PRESET_ENEMIES.map((bp) => (
                    <div key={`preset_${bp.id}`} className="saved-slot">
                      <div className="saved-info">
                        <span
                          className="color-dot"
                          style={{ backgroundColor: bp.color }}
                        />
                        <div>
                          <div className="saved-title-line">
                            <strong>{bp.name}</strong>
                            <span className="library-badge badge-preset">標準敵機</span>
                          </div>
                          <small>
                            {bp.program.gridSize}×{bp.program.gridSize} /{' '}
                            {bp.assembly.chassis} / {bp.assembly.mainGun}
                          </small>
                        </div>
                      </div>
                      <div className="saved-btns">
                        <button
                          type="button"
                          className="mini-btn"
                          title="この敵機のプログラムを自機に読み込んで確認・改造する"
                          onClick={() => {
                            onImportAsPlayer(cloneBp(bp));
                            onClose();
                          }}
                        >
                          自機へ
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => {
                            onImportAsEnemy(cloneBp(bp));
                            onClose();
                          }}
                        >
                          相手1へ
                        </button>
                        {onAddAsEnemy && (
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={!canAddEnemy}
                            title={canAddEnemy ? '対戦相手に追加' : `最大${maxBattleTanks}台に達しています`}
                            onClick={() => {
                              onAddAsEnemy(cloneBp(bp));
                              onClose();
                            }}
                          >
                            +追加
                          </button>
                        )}
                        <button
                          type="button"
                          className="mini-btn"
                          title=".vstank.json ファイルとして保存"
                          onClick={() => exportTankJsonFile(bp)}
                        >
                          .json
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
