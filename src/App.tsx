import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  GraduationCap,
  HelpCircle,
  Menu,
  Pause,
  Play,
  RotateCcw,
  Share2,
  SkipForward,
  Swords,
  Upload,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { BattleCanvas3D } from './components/BattleCanvas3D';
import { GridEditor } from './components/GridEditor';
import { ShareModal } from './components/ShareModal';
import {
  LEARNING_MISSIONS,
  LESSON_TITLES,
  resolveMissionVariant,
} from './data/learningMissions';
import {
  CHASSIS_SPECS,
  cpuIdForGridSize,
  getAllowedRegistersForGridSize,
  SUB_WEAPON_SPECS,
} from './data/parts';
import { validateAndRepairBlueprint } from './utils/blueprintGatekeeper';
import {
  buildProgram,
  DEFAULT_PLAYER_BLUEPRINT,
  ENEMY_DUMMY,
  PRESET_ENEMIES,
  TUTORIAL_SECTION_TITLES,
  TUTORIAL_STAGES,
} from './data/presets';
import {
  generateBattlefieldZones,
  GRAVITY_PRESET_SPECS,
  SANDSTORM_PRESET_SPECS,
} from './engine/battlefield';
import {
  ARENA_SIZE_SPECS,
  cloneBattleStateForStep,
  createBattleState,
  generateArenaObstacles,
  stepBattleTick,
} from './engine/simulator';
import {
  ArenaSizeId,
  BattleState,
  CameraMode,
  ChallengePackage,
  ChassisId,
  ChipProgram,
  ClearUnitId,
  LearningAttemptRecord,
  MainGunId,
  ObstacleMode,
  RadarId,
  LearningMission,
  RulePackage,
  ShareRuleConfig,
  StageClearTelemetry,
  SubWeaponId,
  TankBlueprint,
  UiFontScale,
  UserEnvironmentDump,
  UserProfile,
} from './types/game';
import {
  CURRENT_GAME_VERSION,
  getAutoTankColor,
  looksLikePythonSource,
  MAX_AUTHOR_NAME_LENGTH,
  MAX_BATTLE_TANKS,
  MAX_TANK_NAME_LENGTH,
  parsePythonSourceWithAutoSize,
  sanitizeAuthorName,
  sanitizeAuthorUuid,
  sanitizeTankName,
  truncateToMaxChars,
} from './utils/codeParser';
import {
  applyUserEnvironmentDump,
  buildUnitClearCode,
  buildUserEnvironmentDump,
  checkBlueprintAgainstRule,
  decodeShareCode,
  encodeUserEnvironmentDump,
  exportUserEnvironmentFile,
  extractEnemyFromUrl,
  extractShareCodesFromText,
  loadClearTelemetry,
  loadLearningAttempts,
  loadLearningClears,
  loadSavedBlueprints,
  loadTutorialClears,
  loadUserProfile,
  markLearningCleared,
  markLearningModelAnswerOpened,
  markTutorialCleared,
  MIN_BLOCKS_FOR_FAILURE_ATTEMPT,
  normalizeShareRuleConfig,
  recordLearningFailedAttempt,
  recordStageClearTelemetry,
  REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER,
  saveUserName,
  STORAGE_KEY_UI_FONT_SCALE,
  validateAndNormalizeBlueprint,
  verifyDailyUnlockCode,
} from './utils/share';

function arePrevLessonMissionsCleared(
  missionId: string,
  lessonNumber: number,
  clearedIds: string[]
): boolean {
  const lessonMissions = LEARNING_MISSIONS.filter((m) => m.lessonNumber === lessonNumber);
  const posInLesson = lessonMissions.findIndex((m) => m.id === missionId);
  return (
    posInLesson <= 0 ||
    lessonMissions.slice(0, posInLesson).every((m) => clearedIds.includes(m.id))
  );
}

function arePrevSectionStagesCleared(
  stageId: string,
  sectionNumber: number,
  clearedIds: string[]
): boolean {
  const sectionStages = TUTORIAL_STAGES.filter((s) => (s.section ?? 1) === sectionNumber);
  const posInSection = sectionStages.findIndex((s) => s.id === stageId);
  return (
    posInSection <= 0 ||
    sectionStages.slice(0, posInSection).every((s) => clearedIds.includes(s.id))
  );
}

const BASE_TPS = 20;
const MAX_MOBILE_BATTLE_TANKS = 4;
type LayoutPreset = 'mobile' | 'code' | 'balanced' | 'battle';

function getInitialLayoutPreset(): LayoutPreset {
  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
    return 'mobile';
  }
  return 'balanced';
}

function loadUiFontScale(): UiFontScale {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_UI_FONT_SCALE);
    if (raw === 'normal' || raw === 'large' || raw === 'xlarge') return raw;
  } catch {
    // ignore storage errors
  }
  return 'normal';
}

function cloneBlueprint(bp: TankBlueprint): TankBlueprint {
  return validateAndRepairBlueprint(bp).blueprint;
}

function createBlankTutorialBlueprint(stageBp: TankBlueprint): TankBlueprint {
  const cloned = cloneBlueprint(stageBp);
  return {
    ...cloned,
    program: buildProgram(
      cloned.program.gridSize,
      cloned.program.coordinateMode,
      [{ x: 0, y: 0, type: 'start', next: null }]
    ),
  };
}

export function App() {
  const urlEnemy = useMemo(() => extractEnemyFromUrl(), []);
  const [layoutPreset, setLayoutPreset] = useState<LayoutPreset>(() => getInitialLayoutPreset());
  const isMobileLayout = layoutPreset === 'mobile';
  const maxBattleTanks = isMobileLayout ? MAX_MOBILE_BATTLE_TANKS : MAX_BATTLE_TANKS;
  const maxEnemySlots = maxBattleTanks - 1;

  const [gameMode, setGameMode] = useState<'learning' | 'tutorial' | 'free'>(() =>
    urlEnemy || getInitialLayoutPreset() === 'mobile' ? 'free' : 'learning'
  );
  const [learningIndex, setLearningIndex] = useState(0);
  const [learningVariantIndex, setLearningVariantIndex] = useState(0);
  const [passedLearningVariants, setPassedLearningVariants] = useState<number[]>([]);
  const shouldAutoAdvanceVariantRef = useRef<boolean>(false);
  const variantTimerRef = useRef<number | null>(null);
  const [clearedLearnings, setClearedLearnings] = useState<string[]>(() =>
    loadLearningClears()
  );
  const [tutorialIndex, setTutorialIndex] = useState(0);
  const [clearedTutorials, setClearedTutorials] = useState<string[]>(() =>
    loadTutorialClears()
  );
  const [clearTelemetry, setClearTelemetry] = useState<Record<string, StageClearTelemetry>>(() =>
    loadClearTelemetry()
  );
  const [learningAttempts, setLearningAttempts] = useState<Record<string, LearningAttemptRecord>>(
    () => loadLearningAttempts()
  );
  const [usedSolutionInStage, setUsedSolutionInStage] = useState(false);
  const [showSolutionConfirm, setShowSolutionConfirm] = useState(false);
  const [solutionLockNotice, setSolutionLockNotice] = useState<string | null>(null);
  const [copiedClearUnit, setCopiedClearUnit] = useState<string | null>(null);
  const [clearCodeToast, setClearCodeToast] = useState<string | null>(null);
  const clearToastTimerRef = useRef<number | null>(null);
  const recordedFinishRef = useRef<boolean>(false);

  const [userProfile, setUserProfile] = useState<UserProfile>(() => loadUserProfile());
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [userNameDraft, setUserNameDraft] = useState<string>(() => userProfile.userName);
  const [envCodeCopied, setEnvCodeCopied] = useState(false);
  const [envRestoreText, setEnvRestoreText] = useState('');
  const [envNotice, setEnvNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [isDemoUnlocked, setIsDemoUnlocked] = useState(false);
  const [unlockCodeInput, setUnlockCodeInput] = useState('');
  const [unlockNotice, setUnlockNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null
  );
  const [savedTanksCount, setSavedTanksCount] = useState<number>(() => loadSavedBlueprints().length);
  const userMenuRef = useRef<HTMLDivElement | null>(null);
  const envFileInputRef = useRef<HTMLInputElement | null>(null);

  const [freePlayerBp, setFreePlayerBp] = useState<TankBlueprint>(() => ({
    ...cloneBlueprint(DEFAULT_PLAYER_BLUEPRINT),
    author: userProfile.userName,
    authorUuid: userProfile.userId,
  }));
  const [freeEnemies, setFreeEnemies] = useState<TankBlueprint[]>(() => [
    urlEnemy ? cloneBlueprint(urlEnemy) : cloneBlueprint(ENEMY_DUMMY),
  ]);
  const [freeArenaSize, setFreeArenaSize] = useState<ArenaSizeId>('medium');
  const [obstacleMode, setObstacleMode] = useState<ObstacleMode>('none');
  const [mapSeed, setMapSeed] = useState<number>(-1);
  const [freeTeamBattle, setFreeTeamBattle] = useState<boolean>(false);
  const [freeEnableDataLink, setFreeEnableDataLink] = useState<boolean>(false);
  const [appliedRulePack, setAppliedRulePack] = useState<RulePackage | null>(null);
  const [activeChallengePack, setActiveChallengePack] = useState<ChallengePackage | null>(null);
  const [freeMatchSeed, setFreeMatchSeed] = useState<number | undefined>(undefined);
  const enemyFileInputRef = useRef<HTMLInputElement | null>(null);

  const activeLearningMission = LEARNING_MISSIONS[learningIndex];
  const [learningPlayerBp, setLearningPlayerBp] = useState<TankBlueprint>(() =>
    createBlankTutorialBlueprint(LEARNING_MISSIONS[0].playerStarter)
  );
  const activeStage = TUTORIAL_STAGES[tutorialIndex];
  const [tutorialPlayerBp, setTutorialPlayerBp] = useState<TankBlueprint>(() =>
    createBlankTutorialBlueprint(TUTORIAL_STAGES[0].playerStarter)
  );

  const freeEnemyBp = freeEnemies[0] ?? ENEMY_DUMMY;
  const activeFreeRule = appliedRulePack?.rule ?? null;
  const currentTestRule = useMemo<ShareRuleConfig>(
    () =>
      normalizeShareRuleConfig({
        ...(activeFreeRule ?? {}),
        arenaSize: freeArenaSize,
        obstacleMode,
        obstacleSeed: mapSeed,
        format: freeTeamBattle ? 'team_match' : 'battle_royale',
        enableDataLink: freeEnableDataLink,
      }),
    [activeFreeRule, freeArenaSize, obstacleMode, mapSeed, freeTeamBattle, freeEnableDataLink]
  );
  const playerRuleCompliance = useMemo(
    () => (appliedRulePack ? checkBlueprintAgainstRule(freePlayerBp, appliedRulePack.rule) : null),
    [appliedRulePack, freePlayerBp]
  );
  const currentPlayerBp =
    gameMode === 'learning'
      ? learningPlayerBp
      : gameMode === 'tutorial'
        ? tutorialPlayerBp
        : freePlayerBp;
  const playerBpForIo = useMemo<TankBlueprint>(
    () => ({
      ...currentPlayerBp,
      author: currentPlayerBp.author ?? userProfile.userName,
      authorUuid: currentPlayerBp.authorUuid ?? userProfile.userId,
    }),
    [currentPlayerBp, userProfile]
  );
  const currentEnemyList = useMemo(
    () =>
      gameMode === 'learning'
        ? activeLearningMission.enemies ?? []
        : gameMode === 'tutorial'
          ? activeStage.enemies && activeStage.enemies.length > 0
            ? activeStage.enemies
            : [activeStage.enemy]
          : freeEnemies,
    [
      gameMode,
      activeLearningMission.enemies,
      activeStage.enemies,
      activeStage.enemy,
      freeEnemies,
    ]
  );
  const currentEnemyBp = currentEnemyList[0] ?? activeStage.enemy;

  const clearVariantTimer = useCallback(() => {
    if (variantTimerRef.current !== null) {
      window.clearTimeout(variantTimerRef.current);
      variantTimerRef.current = null;
    }
  }, []);

  const buildMissionBattle = useCallback(
    (
      mission: LearningMission,
      playerBp: TankBlueprint,
      variantIdx: number,
      enemiesOverride?: TankBlueprint[]
    ): BattleState => {
      const resolved = resolveMissionVariant(mission, variantIdx);
      const mEnemies =
        enemiesOverride && enemiesOverride.length > 0 ? enemiesOverride : resolved.enemies;
      return createBattleState({
        player: cloneBlueprint(playerBp),
        enemies: mEnemies.map(cloneBlueprint),
        arenaSize: resolved.arenaSize,
        obstacles: resolved.obstacles,
        tiles: resolved.tiles,
        targets: resolved.targets,
        learningRule: mission.goalRule,
        maxTicks: mission.maxTicks,
        playerSpawn: resolved.playerSpawn,
        enemySpawns: resolved.enemySpawns,
        teamBattle: false,
      });
    },
    []
  );

  const buildFreeArenaBattle = useCallback(
    (params: {
      playerBp: TankBlueprint;
      enemies: TankBlueprint[];
      arenaSize: ArenaSizeId;
      obsMode: ObstacleMode;
      seed: number;
      teamBattle: boolean;
      enableDataLink: boolean;
      ruleSpec?: ShareRuleConfig | null;
      matchSeed?: number;
    }): BattleState => {
      const obstacles = generateArenaObstacles(params.obsMode, params.seed, params.arenaSize);
      const ruleSpec = params.ruleSpec ?? null;
      const zones =
        ruleSpec && ruleSpec.zoneMode !== 'none'
          ? generateBattlefieldZones(ruleSpec.zoneMode, params.seed, params.arenaSize, obstacles)
          : [];
      const gravityMult = ruleSpec
        ? (GRAVITY_PRESET_SPECS[ruleSpec.gravityPreset]?.speedMult ?? 1.0)
        : undefined;
      const radarMult = ruleSpec
        ? (SANDSTORM_PRESET_SPECS[ruleSpec.sandstormPreset]?.radarMult ?? 1.0)
        : undefined;

      return createBattleState({
        player: cloneBlueprint(params.playerBp),
        enemies: params.enemies.map(cloneBlueprint),
        arenaSize: params.arenaSize,
        obstacles,
        ...(zones.length > 0 ? { tiles: zones } : {}),
        ...(ruleSpec ? { maxTicks: Math.max(200, Math.round(ruleSpec.maxSeconds * 20)) } : {}),
        teamBattle: params.teamBattle && params.enemies.length > 1,
        enableDataLink:
          params.teamBattle && params.enemies.length > 1 && params.enableDataLink,
        ...(ruleSpec
          ? {
              disableWeapons: ruleSpec.disableWeapons,
              disableSubWeapons: ruleSpec.disableWeapons || ruleSpec.disableSubWeapons,
              outerWallMode: ruleSpec.outerWallMode,
              gravitySpeedMult: gravityMult,
              radarRangeMult: radarMult,
            }
          : {}),
        ...(params.matchSeed !== undefined ? { matchSeed: params.matchSeed } : {}),
      });
    },
    []
  );

  const buildInitialBattle = useCallback(
    (playerBp: TankBlueprint, enemiesInput: TankBlueprint[]): BattleState => {
      if (gameMode === 'learning') {
        return buildMissionBattle(
          LEARNING_MISSIONS[learningIndex],
          playerBp,
          learningVariantIndex,
          enemiesInput
        );
      }
      if (gameMode === 'tutorial') {
        const st = TUTORIAL_STAGES[tutorialIndex];
        const stEnemies =
          enemiesInput.length > 0
            ? enemiesInput
            : st.enemies && st.enemies.length > 0
              ? st.enemies
              : [st.enemy];
        return createBattleState({
          player: cloneBlueprint(playerBp),
          enemies: stEnemies.map(cloneBlueprint),
          arenaSize: st.arenaSize ?? 'large',
          obstacles: st.obstacles,
          maxTicks: st.maxTicks ?? 4800,
          playerSpawn: st.playerSpawn,
          enemySpawn: st.enemySpawn,
          enemySpawns: st.enemySpawns,
          enemyHpScale: st.enemyHpScale,
          teamBattle: Boolean(st.enemies && st.enemies.length > 1),
        });
      }
      const cappedEnemies = enemiesInput.slice(0, maxEnemySlots);
      return buildFreeArenaBattle({
        playerBp,
        enemies: cappedEnemies,
        arenaSize: freeArenaSize,
        obsMode: obstacleMode,
        seed: mapSeed,
        teamBattle: freeTeamBattle,
        enableDataLink: freeEnableDataLink,
        ruleSpec: activeFreeRule,
        matchSeed: freeMatchSeed,
      });
    },
    [
      gameMode,
      learningIndex,
      learningVariantIndex,
      buildMissionBattle,
      tutorialIndex,
      buildFreeArenaBattle,
      obstacleMode,
      mapSeed,
      freeArenaSize,
      freeTeamBattle,
      freeEnableDataLink,
      activeFreeRule,
      freeMatchSeed,
      maxEnemySlots,
    ]
  );

  const [battleState, setBattleState] = useState<BattleState>(() =>
    buildInitialBattle(currentPlayerBp, currentEnemyList)
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(0.5);
  const [cameraMode, setCameraMode] = useState<CameraMode>('tactical');
  const [battleZoom, setBattleZoom] = useState<number>(1.0);
  const [splitRatio, setSplitRatio] = useState<number>(55);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const [showDebugOverlay, setShowDebugOverlay] = useState(true);
  const [showHints, setShowHints] = useState(false);
  const [uiFontScale, setUiFontScale] = useState<UiFontScale>(() => loadUiFontScale());

  const handleChangeUiFontScale = (scale: UiFontScale) => {
    setUiFontScale(scale);
    try {
      window.localStorage.setItem(STORAGE_KEY_UI_FONT_SCALE, scale);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    if (!userMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [userMenuOpen]);

  const handleSaveUserProfile = (e?: React.FormEvent) => {
    e?.preventDefault();
    const updated = saveUserName(userNameDraft);
    setUserProfile(updated);
    setUserNameDraft(updated.userName);
    setFreePlayerBp((prev) => ({
      ...prev,
      author: updated.userName,
      authorUuid: updated.userId,
    }));
  };

  const currentEnvDump = useMemo<UserEnvironmentDump>(
    () =>
      buildUserEnvironmentDump({
        currentBlueprint: {
          ...freePlayerBp,
          author: freePlayerBp.author ?? userProfile.userName,
          authorUuid: freePlayerBp.authorUuid ?? userProfile.userId,
        },
        fontScale: uiFontScale,
      }),
    [freePlayerBp, userProfile, uiFontScale, clearedLearnings, clearedTutorials, savedTanksCount]
  );

  const currentEnvCode = useMemo(
    () => (userMenuOpen ? encodeUserEnvironmentDump(currentEnvDump) : ''),
    [userMenuOpen, currentEnvDump]
  );

  const handleCopyEnvCode = async () => {
    try {
      await navigator.clipboard.writeText(currentEnvCode);
      setEnvCodeCopied(true);
      window.setTimeout(() => setEnvCodeCopied(false), 1800);
    } catch {
      setEnvNotice({
        type: 'error',
        text: 'コピーに失敗しました。コード欄を選択して手動でコピーしてください。',
      });
    }
  };

  const handleExportEnvFile = () => {
    exportUserEnvironmentFile(currentEnvDump);
    setEnvNotice({ type: 'ok', text: '環境ダンプファイル (.json) を保存しました。' });
  };

  const applyRestoredEnvironment = (rawInput: string | UserEnvironmentDump) => {
    const restored = applyUserEnvironmentDump(rawInput);
    setUserProfile(restored.userProfile);
    setUserNameDraft(restored.userProfile.userName);
    setClearedLearnings(restored.learningClears);
    setClearedTutorials(restored.tutorialClears);
    setClearTelemetry(restored.clearTelemetry ?? loadClearTelemetry());
    setLearningAttempts(restored.learningAttempts ?? loadLearningAttempts());
    setSavedTanksCount(restored.savedBlueprints.length);
    if (restored.uiSettings?.fontScale) {
      setUiFontScale(restored.uiSettings.fontScale);
    }
    if (restored.currentBlueprint) {
      const nextBp = cloneBlueprint(restored.currentBlueprint);
      setFreePlayerBp(nextBp);
      if (gameMode === 'free') {
        setIsPlaying(false);
        setBattleState(buildInitialBattle(nextBp, freeEnemies));
      }
    }
    setEnvRestoreText('');
    setEnvNotice({
      type: 'ok',
      text: `環境を復元しました（${restored.userProfile.userName} / 課題学習 ${restored.learningClears.length}件 / 開発訓練 ${restored.tutorialClears.length}件 / 保存機体 ${restored.savedBlueprints.length}機）`,
    });
  };

  const handleRestoreEnvFromText = () => {
    try {
      setEnvNotice(null);
      applyRestoredEnvironment(envRestoreText);
    } catch (err) {
      setEnvNotice({
        type: 'error',
        text: err instanceof Error ? err.message : '環境の復元に失敗しました',
      });
    }
  };

  const handleRestoreEnvFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setEnvNotice(null);
      const text = await file.text();
      applyRestoredEnvironment(text);
    } catch (err) {
      setEnvNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'ダンプファイルの復元に失敗しました',
      });
    }
  };

  const unitClearSummaries = useMemo(() => {
    const UNIT_MEDAL_ICONS = ['🥉', '🥈', '🥇', '🏆'] as const;
    const learningUnits = ([1, 2, 3, 4] as const).map((n) => ({
      unitId: `L${n}` as ClearUnitId,
      label: `課題学習 第${n}回`,
      badgeLabel: `${UNIT_MEDAL_ICONS[n - 1]}第${n}回`,
      stageIds: LEARNING_MISSIONS.filter((m) => m.lessonNumber === n).map((m) => m.id),
      clearedIds: clearedLearnings,
    }));
    const tutorialUnits = ([1, 2, 3, 4] as const).map((n) => ({
      unitId: `T${n}` as ClearUnitId,
      label: `開発訓練 第${n}部`,
      badgeLabel: `${UNIT_MEDAL_ICONS[n - 1]}第${n}部`,
      stageIds: TUTORIAL_STAGES.filter((s) => (s.section ?? 1) === n).map((s) => s.id),
      clearedIds: clearedTutorials,
    }));
    return [...learningUnits, ...tutorialUnits].map((u) => {
      const clearedCount = u.stageIds.filter((id) => u.clearedIds.includes(id)).length;
      const totalCount = u.stageIds.length;
      const isComplete = totalCount > 0 && clearedCount === totalCount;
      const clearCode = isComplete
        ? buildUnitClearCode({
            unitId: u.unitId,
            stageIds: u.stageIds,
            clearedIds: u.clearedIds,
            telemetry: clearTelemetry,
            userId: userProfile.userId,
            gameVersion: CURRENT_GAME_VERSION,
          })
        : null;
      return {
        unitId: u.unitId,
        label: u.label,
        badgeLabel: u.badgeLabel,
        stageIds: u.stageIds,
        clearedCount,
        totalCount,
        isComplete,
        clearCode,
      };
    });
  }, [clearedLearnings, clearedTutorials, clearTelemetry, userProfile.userId]);

  const handleCopyClearCode = async (code: string, key: string) => {
    if (clearToastTimerRef.current !== null) {
      window.clearTimeout(clearToastTimerRef.current);
      clearToastTimerRef.current = null;
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopiedClearUnit(key);
      setClearCodeToast('クリップボードにクリアコードをコピーしました');
    } catch {
      setClearCodeToast('クリップボードへのコピーに失敗しました');
    }
    clearToastTimerRef.current = window.setTimeout(() => {
      clearToastTimerRef.current = null;
      setCopiedClearUnit((prev) => (prev === key ? null : prev));
      setClearCodeToast(null);
    }, 2400);
  };

  const renderUnitMedalBar = (units: typeof unitClearSummaries) => {
    if (isDemoUnlocked) {
      return (
        <div className="unit-medal-bar" aria-label="アンロック状態表示">
          <span className="demo-unlock-status-badge" role="status">
            🔓 アンロック中（達成度は記録されません）
          </span>
        </div>
      );
    }
    return (
      <div className="unit-medal-bar" aria-label="単元クリアバッジ">
        {units.map((u) => (
          <button
            key={u.unitId}
            type="button"
            className={`unit-medal-badge ${u.isComplete ? 'unlocked' : 'locked'} ${
              copiedClearUnit === u.unitId ? 'copied' : ''
            }`}
            disabled={!u.isComplete || !u.clearCode}
            onClick={() => u.clearCode && handleCopyClearCode(u.clearCode, u.unitId)}
            title={
              u.isComplete
                ? `${u.label} 修了（${u.clearedCount}/${u.totalCount}問）— タップしてクリアコードをコピー`
                : `${u.label}（達成 ${u.clearedCount}/${u.totalCount}問）— 全問クリアでクリアコード発行`
            }
          >
            {u.badgeLabel}
          </button>
        ))}
        {clearCodeToast && (
          <span className="unit-medal-toast" role="status">
            {clearCodeToast}
          </span>
        )}
      </div>
    );
  };

  const handleApplyUnlockCode = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (verifyDailyUnlockCode(unlockCodeInput)) {
      setIsDemoUnlocked(true);
      setUnlockCodeInput('');
      setUnlockNotice(null);
      setShowSolutionConfirm(false);
      setSolutionLockNotice(null);
    } else {
      setUnlockNotice({
        type: 'error',
        text: 'アンロックコードが一致しません。',
      });
    }
  };

  const handleDisableDemoUnlock = () => {
    setIsDemoUnlocked(false);
    setUnlockCodeInput('');
    setUnlockNotice(null);
    setShowSolutionConfirm(false);
    setSolutionLockNotice(null);
    setUsedSolutionInStage(false);
    if (gameMode === 'learning') {
      const blank = createBlankTutorialBlueprint(activeLearningMission.playerStarter);
      setLearningPlayerBp(blank);
      setPassedLearningVariants([]);
      setLearningVariantIndex(0);
      resetBattleWith(blank, currentEnemyList);
    } else if (gameMode === 'tutorial') {
      const blank = createBlankTutorialBlueprint(activeStage.playerStarter);
      setTutorialPlayerBp(blank);
      resetBattleWith(blank, currentEnemyList);
    }
  };

  const [showShareModal, setShowShareModal] = useState(false);
  const [showResultOverlay, setShowResultOverlay] = useState(false);
  const [mobileBattleDetailsOpen, setMobileBattleDetailsOpen] = useState(false);
  const [requestedSidebarTab, setRequestedSidebarTab] = useState<{
    mode: 'palette' | 'code';
    nonce: number;
  } | null>(null);

  // Sync battle reset when switching stages/enemies/obstacles
  const resetBattleWith = useCallback(
    (playerBp: TankBlueprint, enemyOrList: TankBlueprint | TankBlueprint[]) => {
      const list = Array.isArray(enemyOrList) ? enemyOrList : [enemyOrList];
      clearVariantTimer();
      shouldAutoAdvanceVariantRef.current = false;
      setIsPlaying(false);
      setBattleState(buildInitialBattle(playerBp, list));
    },
    [buildInitialBattle, clearVariantTimer]
  );

  const handleSelectLearning = (idx: number) => {
    clearVariantTimer();
    shouldAutoAdvanceVariantRef.current = false;
    const mission = LEARNING_MISSIONS[idx];
    const starter = createBlankTutorialBlueprint(mission.playerStarter);
    const resolved = resolveMissionVariant(mission, 0);
    if (resolved.enemies.length === 0 && cameraMode === 'chase_p2') {
      setCameraMode('tactical');
    }
    setGameMode('learning');
    setLearningIndex(idx);
    setLearningVariantIndex(0);
    setPassedLearningVariants([]);
    setUsedSolutionInStage(false);
    setShowSolutionConfirm(false);
    setSolutionLockNotice(null);
    setLearningPlayerBp(starter);
    setShowHints(false);
    setIsPlaying(false);
    setBattleState(buildMissionBattle(mission, starter, 0));
  };

  const handleSelectLearningVariant = (variantIdx: number, autoPlay = false) => {
    clearVariantTimer();
    shouldAutoAdvanceVariantRef.current = autoPlay;
    setLearningVariantIndex(variantIdx);
    setIsPlaying(autoPlay);
    setBattleState(buildMissionBattle(activeLearningMission, learningPlayerBp, variantIdx));
  };

  const handleSelectTutorial = (idx: number) => {
    const stage = TUTORIAL_STAGES[idx];
    const starter = createBlankTutorialBlueprint(stage.playerStarter);
    const stEnemies = stage.enemies && stage.enemies.length > 0 ? stage.enemies : [stage.enemy];
    setGameMode('tutorial');
    setTutorialIndex(idx);
    setUsedSolutionInStage(false);
    setShowSolutionConfirm(false);
    setSolutionLockNotice(null);
    setTutorialPlayerBp(starter);
    setShowHints(false);
    setIsPlaying(false);
    setBattleState(
      createBattleState({
        player: cloneBlueprint(starter),
        enemies: stEnemies.map(cloneBlueprint),
        arenaSize: stage.arenaSize ?? 'large',
        obstacles: stage.obstacles,
        maxTicks: stage.maxTicks ?? 4800,
        playerSpawn: stage.playerSpawn,
        enemySpawn: stage.enemySpawn,
        enemySpawns: stage.enemySpawns,
        enemyHpScale: stage.enemyHpScale,
        teamBattle: Boolean(stage.enemies && stage.enemies.length > 1),
      })
    );
  };

  const handleLoadStarterSolution = () => {
    setUsedSolutionInStage(true);
    setShowSolutionConfirm(false);
    setSolutionLockNotice(null);
    const solution = cloneBlueprint(
      gameMode === 'learning' ? activeLearningMission.playerStarter : activeStage.playerStarter
    );
    const targetId = gameMode === 'learning' ? activeLearningMission.id : activeStage.id;
    if (!isDemoUnlocked) {
      const nextAttempts = markLearningModelAnswerOpened(targetId);
      setLearningAttempts(nextAttempts);
    }
    if (gameMode === 'learning') {
      setLearningPlayerBp(solution);
    } else {
      setTutorialPlayerBp(solution);
    }
    resetBattleWith(solution, currentEnemyList);
  };

  const buildFreeBattle = (opts?: {
    enemies?: TankBlueprint[];
    obsMode?: ObstacleMode;
    seed?: number;
    arenaSize?: ArenaSizeId;
    teamBattle?: boolean;
    enableDataLink?: boolean;
    ruleOverride?: ShareRuleConfig | null;
    matchSeedOverride?: number | undefined;
  }): BattleState => {
    const maxSlots = opts?.enemies ? Math.min(opts.enemies.length, MAX_BATTLE_TANKS - 1) : maxEnemySlots;
    const capped = (opts?.enemies ?? freeEnemies).slice(0, maxSlots);
    const nextObsMode = opts?.obsMode ?? obstacleMode;
    const nextSeed = opts?.seed ?? mapSeed;
    const nextSize = opts?.arenaSize ?? freeArenaSize;
    const nextTeam = opts?.teamBattle ?? freeTeamBattle;
    const nextDataLink = opts?.enableDataLink ?? freeEnableDataLink;
    const nextRule = opts && 'ruleOverride' in opts ? opts.ruleOverride : activeFreeRule;
    const nextMatchSeed =
      opts && 'matchSeedOverride' in opts ? opts.matchSeedOverride : freeMatchSeed;
    return buildFreeArenaBattle({
      playerBp: freePlayerBp,
      enemies: capped,
      arenaSize: nextSize,
      obsMode: nextObsMode,
      seed: nextSeed,
      teamBattle: nextTeam,
      enableDataLink: nextDataLink,
      ruleSpec: nextRule,
      matchSeed: nextMatchSeed,
    });
  };

  const handleSwitchToFree = () => {
    setGameMode('free');
    setIsPlaying(false);
    setBattleState(buildFreeBattle());
  };

  const handleSelectLayoutPreset = (preset: LayoutPreset) => {
    setLayoutPreset(preset);
    if (preset === 'mobile') {
      const mobileMaxSlots = MAX_MOBILE_BATTLE_TANKS - 1;
      const trimmedEnemies = freeEnemies.slice(0, mobileMaxSlots);
      const didTrim = trimmedEnemies.length !== freeEnemies.length;
      if (didTrim) {
        setFreeEnemies(trimmedEnemies);
      }
      if (gameMode !== 'free' || didTrim) {
        setGameMode('free');
        setIsPlaying(false);
        setBattleState(buildFreeBattle({ enemies: trimmedEnemies }));
      }
      return;
    }
    if (preset === 'code') setSplitRatio(64);
    else if (preset === 'balanced') setSplitRatio(55);
    else if (preset === 'battle') setSplitRatio(38);
  };

  const scrollToMobileSection = (
    sectionId: string,
    sidebarTab?: 'palette' | 'code'
  ) => {
    if (sidebarTab) {
      setRequestedSidebarTab((prev) => ({
        mode: sidebarTab,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    }
    window.requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleSelectFreeEnemy = (enemy: TankBlueprint, slotIndex = 0) => {
    const cloned = cloneBlueprint(enemy);
    const nextList = [...freeEnemies];
    nextList[slotIndex] = cloned;
    const capped = nextList.slice(0, maxEnemySlots);
    setFreeEnemies(capped);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ enemies: capped }));
  };

  const handleAddFreeEnemy = (enemy: TankBlueprint) => {
    if (freeEnemies.length >= maxEnemySlots) return;
    const nextList = [...freeEnemies, cloneBlueprint(enemy)].slice(0, maxEnemySlots);
    setGameMode('free');
    setFreeEnemies(nextList);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ enemies: nextList }));
  };

  const handleAddFreeEnemies = (enemies: TankBlueprint[]) => {
    if (enemies.length === 0) return;
    const nextList = [...freeEnemies, ...enemies.map(cloneBlueprint)].slice(0, maxEnemySlots);
    setGameMode('free');
    setFreeEnemies(nextList);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ enemies: nextList }));
  };

  const handleApplyRulePackage = (pkg: RulePackage) => {
    const r = pkg.rule;
    const wantsTeam = r.format === 'team_match' || r.teamUnitSize === 2;
    setAppliedRulePack(pkg);
    setGameMode('free');
    setFreeArenaSize(r.arenaSize);
    setObstacleMode(r.obstacleMode);
    setMapSeed(r.obstacleSeed);
    setFreeTeamBattle(wantsTeam);
    setFreeEnableDataLink(Boolean(r.enableDataLink));
    setIsPlaying(false);
    setBattleState(
      buildFreeBattle({
        arenaSize: r.arenaSize,
        obsMode: r.obstacleMode,
        seed: r.obstacleSeed,
        teamBattle: wantsTeam,
        enableDataLink: Boolean(r.enableDataLink),
        ruleOverride: r,
      })
    );
  };

  const handleClearAppliedRule = () => {
    setAppliedRulePack(null);
    setIsPlaying(false);
    setBattleState(
      buildFreeBattle({
        ruleOverride: null,
      })
    );
  };

  const handleAcceptChallenge = (pkg: ChallengePackage) => {
    const challengers = pkg.challengers.slice(0, maxEnemySlots).map(cloneBlueprint);
    if (challengers.length === 0) return;
    const nextTeam =
      challengers.length >= 2 ||
      pkg.rule?.format === 'team_match' ||
      pkg.rule?.teamUnitSize === 2;
    const hasDatalink = challengers.some((c) => c.assembly.subWeapon === 'datalink');
    const nextDataLink = pkg.rule
      ? Boolean(pkg.rule.enableDataLink)
      : hasDatalink && challengers.length >= 2;
    const nextSize = pkg.rule?.arenaSize ?? freeArenaSize;
    const nextObs = pkg.rule?.obstacleMode ?? obstacleMode;
    const nextSeed = pkg.rule?.obstacleSeed ?? mapSeed;
    const ruleFromChallenge: RulePackage | null = pkg.rule
      ? {
          kind: 'rule',
          version: 2,
          gameVersion: pkg.gameVersion,
          title: `${pkg.title} (挑戦状ルール)`,
          rule: pkg.rule,
        }
      : appliedRulePack;

    setActiveChallengePack(pkg);
    setFreeMatchSeed(pkg.matchSeed);
    if (pkg.rule) {
      setAppliedRulePack(ruleFromChallenge);
      setFreeArenaSize(nextSize);
      setObstacleMode(nextObs);
      setMapSeed(nextSeed);
    }
    setFreeTeamBattle(nextTeam);
    setFreeEnableDataLink(nextDataLink);
    setGameMode('free');
    setFreeEnemies(challengers);
    setIsPlaying(false);
    setBattleState(
      buildFreeBattle({
        enemies: challengers,
        arenaSize: nextSize,
        obsMode: nextObs,
        seed: nextSeed,
        teamBattle: nextTeam,
        enableDataLink: nextDataLink,
        ruleOverride: pkg.rule ?? appliedRulePack?.rule ?? null,
        matchSeedOverride: pkg.matchSeed,
      })
    );
  };

  const handleClearActiveChallenge = () => {
    setActiveChallengePack(null);
    setFreeMatchSeed(undefined);
    setIsPlaying(false);
    setBattleState(
      buildFreeBattle({
        ruleOverride: appliedRulePack?.rule ?? null,
        matchSeedOverride: undefined,
      })
    );
  };

  const handleRemoveFreeEnemy = (slotIndex: number) => {
    if (freeEnemies.length <= 1) return;
    const nextList = freeEnemies.filter((_, idx) => idx !== slotIndex);
    setFreeEnemies(nextList);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ enemies: nextList }));
  };

  const handleLoadMultiEnemyFiles = async (files: FileList) => {
    const maxSlots = maxEnemySlots;
    const available = maxSlots - freeEnemies.length;
    if (available <= 0) return;
    const nextList = [...freeEnemies];
    const baseEnemy = freeEnemies[0] ?? ENEMY_DUMMY;
    for (const file of Array.from(files).slice(0, available)) {
      try {
        const text = (await file.text()).trim();
        if (!text) continue;
        let loaded: TankBlueprint | null = null;
        if (looksLikePythonSource(text)) {
          const parsed = parsePythonSourceWithAutoSize(
            text,
            baseEnemy.program.gridSize,
            baseEnemy.program.coordinateMode
          );
          if (parsed.ok) {
            loaded = {
              ...baseEnemy,
              id: `enemy_file_${Date.now()}_${nextList.length}`,
              name: parsed.tankName ?? sanitizeTankName(file.name.replace(/\.[^.]+$/, '')),
              ...(parsed.authorName ? { author: parsed.authorName } : {}),
              ...(parsed.authorUuid ? { authorUuid: parsed.authorUuid } : {}),
              assembly: {
                ...baseEnemy.assembly,
                cpu: cpuIdForGridSize(parsed.program.gridSize),
                chassis: parsed.chassisId ?? baseEnemy.assembly.chassis,
                radar: parsed.radarId ?? baseEnemy.assembly.radar,
                mainGun: parsed.mainGunId ?? baseEnemy.assembly.mainGun,
                subWeapon: parsed.subWeaponId ?? baseEnemy.assembly.subWeapon,
              },
              program: parsed.program,
            };
          }
        } else if (text.startsWith('{')) {
          loaded = validateAndNormalizeBlueprint(JSON.parse(text));
        } else {
          const bulk = extractShareCodesFromText(text);
          if (bulk.tanks.length > 0) {
            bulk.tanks.forEach((cand) => {
              if (nextList.length < maxSlots) {
                nextList.push(cand.blueprint);
              }
            });
          } else {
            loaded = decodeShareCode(text);
          }
        }
        if (loaded) {
          nextList.push(loaded);
        }
      } catch {
        // skip invalid file
      }
    }
    if (nextList.length !== freeEnemies.length) {
      const capped = nextList.slice(0, maxSlots);
      setGameMode('free');
      setFreeEnemies(capped);
      setIsPlaying(false);
      setBattleState(buildFreeBattle({ enemies: capped }));
    }
  };

  const handleChangeObstacleSettings = (nextMode: ObstacleMode, nextSeed: number) => {
    setObstacleMode(nextMode);
    setMapSeed(nextSeed);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ obsMode: nextMode, seed: nextSeed }));
  };

  const handleChangeFreeArenaSize = (nextSize: ArenaSizeId) => {
    setFreeArenaSize(nextSize);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ arenaSize: nextSize }));
  };

  const handleChangeFreeTeamBattle = (nextTeamBattle: boolean) => {
    setFreeTeamBattle(nextTeamBattle);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ teamBattle: nextTeamBattle }));
  };

  const handleChangeFreeEnableDataLink = (nextEnable: boolean) => {
    setFreeEnableDataLink(nextEnable);
    setIsPlaying(false);
    setBattleState(buildFreeBattle({ enableDataLink: nextEnable }));
  };

  const updatePlayerBlueprint = (nextBp: TankBlueprint, resetMatch: boolean) => {
    if (nextBp.battleOnly) return;
    if (gameMode === 'learning') {
      clearVariantTimer();
      shouldAutoAdvanceVariantRef.current = false;
      setPassedLearningVariants([]);
      setLearningVariantIndex(0);
      setLearningPlayerBp(nextBp);
    } else if (gameMode === 'tutorial') {
      setTutorialPlayerBp(nextBp);
    } else {
      setFreePlayerBp(nextBp);
    }
    if (resetMatch || battleState.tick > 0 || battleState.status === 'finished') {
      resetBattleWith(nextBp, currentEnemyList);
    } else {
      // Live update chip program & hardware inside battle state
      const nextChassis = CHASSIS_SPECS[nextBp.assembly.chassis];
      const nextSub = SUB_WEAPON_SPECS[nextBp.assembly.subWeapon];
      setBattleState((prev) => ({
        ...prev,
        tanks: prev.tanks.map((t) => {
          if (t.team !== 'player') return t;
          return {
            ...t,
            maxHp: nextChassis.maxHp,
            hp: prev.tick === 0 ? nextChassis.maxHp : Math.min(t.hp, nextChassis.maxHp),
            subAmmo: prev.tick === 0 ? nextSub.maxAmmo : Math.min(t.subAmmo, nextSub.maxAmmo),
            moveState: null,
            sleepState: null,
            turnState: null,
            fireState: null,
            halted: false,
            tileEdgeState: {},
            lastAimAngle: null,
            lastAimTick: -999,
            loopStack: [],
            blueprint: { ...cloneBlueprint(nextBp), color: getAutoTankColor(0) },
          };
        }),
      }));
    }
  };

  const handleChangeProgram = (
    nextProgram: ChipProgram,
    nextTankName?: string,
    nextRadarId?: RadarId,
    nextChassisId?: ChassisId,
    nextMainGunId?: MainGunId,
    nextSubWeaponId?: SubWeaponId,
    nextAuthorName?: string,
    nextAuthorUuid?: string
  ) => {
    const nextCpu = cpuIdForGridSize(nextProgram.gridSize);
    const updated: TankBlueprint = {
      ...currentPlayerBp,
      name:
        nextTankName !== undefined
          ? sanitizeTankName(nextTankName, currentPlayerBp.name)
          : currentPlayerBp.name,
      ...(nextAuthorName !== undefined
        ? { author: sanitizeAuthorName(nextAuthorName, userProfile.userName) }
        : {}),
      ...(nextAuthorUuid !== undefined
        ? { authorUuid: sanitizeAuthorUuid(nextAuthorUuid, userProfile.userId) }
        : {}),
      assembly: {
        ...currentPlayerBp.assembly,
        cpu: nextCpu,
        chassis: nextChassisId ?? currentPlayerBp.assembly.chassis,
        radar: nextRadarId ?? currentPlayerBp.assembly.radar,
        mainGun: nextMainGunId ?? currentPlayerBp.assembly.mainGun,
        subWeapon: nextSubWeaponId ?? currentPlayerBp.assembly.subWeapon,
      },
      program: nextProgram,
    };
    updatePlayerBlueprint(updated, false);
  };

  const handleChangePlayerName = (nextName: string) => {
    const updated: TankBlueprint = {
      ...currentPlayerBp,
      name: truncateToMaxChars(nextName, MAX_TANK_NAME_LENGTH),
    };
    updatePlayerBlueprint(updated, false);
  };

  const handleChangePlayerChassis = (nextChassis: ChassisId) => {
    const updated: TankBlueprint = {
      ...currentPlayerBp,
      assembly: {
        ...currentPlayerBp.assembly,
        chassis: nextChassis,
      },
    };
    updatePlayerBlueprint(validateAndRepairBlueprint(updated).blueprint, false);
  };

  const handleChangePlayerRadar = (nextRadar: RadarId) => {
    const updated: TankBlueprint = {
      ...currentPlayerBp,
      assembly: {
        ...currentPlayerBp.assembly,
        radar: nextRadar,
      },
    };
    updatePlayerBlueprint(updated, false);
  };

  const handleChangePlayerMainGun = (nextMainGun: MainGunId) => {
    const updated: TankBlueprint = {
      ...currentPlayerBp,
      assembly: {
        ...currentPlayerBp.assembly,
        mainGun: nextMainGun,
      },
    };
    updatePlayerBlueprint(updated, false);
  };

  const handleChangePlayerSubWeapon = (nextSubWeapon: SubWeaponId) => {
    const updated: TankBlueprint = {
      ...currentPlayerBp,
      assembly: {
        ...currentPlayerBp.assembly,
        subWeapon: nextSubWeapon,
      },
    };
    updatePlayerBlueprint(updated, false);
  };

  const handleStartResizeSplit = (e: React.PointerEvent) => {
    e.preventDefault();
    const onMove = (ev: PointerEvent) => {
      if (!workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      const nextPct = Math.max(30, Math.min(72, Math.round(pct)));
      setSplitRatio(nextPct);
      setLayoutPreset(nextPct >= 60 ? 'code' : 'balanced');
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Simulation loop at BASE_TPS (20 TPS) scaled by speedMultiplier
  const accumulatorRef = useRef(0);
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTime = performance.now();

    const loop = (now: number) => {
      const dt = Math.min(100, now - lastTime);
      lastTime = now;
      accumulatorRef.current += (dt / 1000) * BASE_TPS * speedMultiplier;

      const steps = Math.min(8, Math.floor(accumulatorRef.current));
      if (steps > 0) {
        accumulatorRef.current -= steps;
        setBattleState((prev) => {
          if (prev.status === 'finished') return prev;
          const next = cloneBattleStateForStep(prev);
          for (let i = 0; i < steps; i++) {
            stepBattleTick(next);
            if (next.status === 'finished') break;
          }
          return next;
        });
      }
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, speedMultiplier]);

  // Stop playback & record mission / tutorial clear when finished
  useEffect(() => {
    if (battleState.status !== 'finished') {
      recordedFinishRef.current = false;
      return;
    }
    setIsPlaying(false);
    if (recordedFinishRef.current) return;
    recordedFinishRef.current = true;

    if (gameMode === 'learning') {
      if (battleState.winnerId === 'player' && battleState.winType === 'mission') {
        const variants = activeLearningMission.variants;
        if (!variants || variants.length <= 1) {
          if (!isDemoUnlocked) {
            const updated = markLearningCleared(activeLearningMission.id);
            setClearedLearnings(updated);
            const nextTel = recordStageClearTelemetry({
              stageId: activeLearningMission.id,
              clearTicks: Math.max(1, battleState.tick),
              program: learningPlayerBp.program,
              usedModelAnswer: usedSolutionInStage,
              starterProgram: activeLearningMission.playerStarter.program,
            });
            setClearTelemetry(nextTel);
          }
          setSolutionLockNotice(null);
        } else {
          const nextPassed = Array.from(new Set([...passedLearningVariants, learningVariantIndex]));
          setPassedLearningVariants(nextPassed);
          if (nextPassed.length >= variants.length) {
            if (!isDemoUnlocked) {
              const updated = markLearningCleared(activeLearningMission.id);
              setClearedLearnings(updated);
              const nextTel = recordStageClearTelemetry({
                stageId: activeLearningMission.id,
                clearTicks: Math.max(1, battleState.tick),
                program: learningPlayerBp.program,
                usedModelAnswer: usedSolutionInStage,
                starterProgram: activeLearningMission.playerStarter.program,
              });
              setClearTelemetry(nextTel);
            }
            setSolutionLockNotice(null);
            shouldAutoAdvanceVariantRef.current = false;
          } else if (shouldAutoAdvanceVariantRef.current) {
            const nextVarIdx = variants.findIndex((_, i) => !nextPassed.includes(i));
            if (nextVarIdx >= 0) {
              clearVariantTimer();
              variantTimerRef.current = window.setTimeout(() => {
                variantTimerRef.current = null;
                setLearningVariantIndex(nextVarIdx);
                setBattleState(
                  buildMissionBattle(activeLearningMission, learningPlayerBp, nextVarIdx)
                );
                setIsPlaying(true);
              }, 1900);
            }
          }
        }
      } else if (
        !isDemoUnlocked &&
        arePrevLessonMissionsCleared(
          activeLearningMission.id,
          activeLearningMission.lessonNumber,
          clearedLearnings
        )
      ) {
        const nextAttempts = recordLearningFailedAttempt({
          missionId: activeLearningMission.id,
          program: learningPlayerBp.program,
          hintsOpen: showHints,
        });
        setLearningAttempts(nextAttempts);
      }
    } else if (gameMode === 'tutorial') {
      if (battleState.winnerId === 'player' && battleState.winType === 'elimination') {
        if (!isDemoUnlocked) {
          const updated = markTutorialCleared(activeStage.id);
          setClearedTutorials(updated);
          const nextTel = recordStageClearTelemetry({
            stageId: activeStage.id,
            clearTicks: Math.max(1, battleState.tick),
            program: tutorialPlayerBp.program,
            usedModelAnswer: usedSolutionInStage,
            starterProgram: activeStage.playerStarter.program,
          });
          setClearTelemetry(nextTel);
        }
        setSolutionLockNotice(null);
      } else if (
        !isDemoUnlocked &&
        arePrevSectionStagesCleared(activeStage.id, activeStage.section ?? 1, clearedTutorials)
      ) {
        const nextAttempts = recordLearningFailedAttempt({
          missionId: activeStage.id,
          program: tutorialPlayerBp.program,
          hintsOpen: showHints,
        });
        setLearningAttempts(nextAttempts);
      }
    }
  }, [
    battleState.status,
    battleState.winnerId,
    battleState.winType,
    battleState.tick,
    gameMode,
    activeLearningMission,
    learningVariantIndex,
    passedLearningVariants,
    learningPlayerBp,
    tutorialPlayerBp,
    usedSolutionInStage,
    showHints,
    clearedLearnings,
    clearedTutorials,
    isDemoUnlocked,
    buildMissionBattle,
    clearVariantTimer,
    activeStage,
  ]);

  // Delay showing result overlay by 1 second so the finishing moment is clear
  useEffect(() => {
    if (battleState.status !== 'finished') {
      setShowResultOverlay(false);
      return;
    }
    const timerId = window.setTimeout(() => {
      setShowResultOverlay(true);
    }, 1000);
    return () => window.clearTimeout(timerId);
  }, [battleState.status]);

  useEffect(
    () => () => {
      clearVariantTimer();
      if (clearToastTimerRef.current !== null) {
        window.clearTimeout(clearToastTimerRef.current);
      }
    },
    [clearVariantTimer]
  );

  const handleTogglePlay = () => {
    clearVariantTimer();
    if (battleState.status === 'finished') {
      if (
        gameMode === 'learning' &&
        activeLearningMission.variants &&
        activeLearningMission.variants.length > 1 &&
        passedLearningVariants.length >= activeLearningMission.variants.length
      ) {
        setPassedLearningVariants([]);
        setLearningVariantIndex(0);
        shouldAutoAdvanceVariantRef.current = true;
        setBattleState(buildMissionBattle(activeLearningMission, learningPlayerBp, 0));
        setIsPlaying(true);
        return;
      }
      shouldAutoAdvanceVariantRef.current = true;
      const fresh = buildInitialBattle(currentPlayerBp, currentEnemyList);
      setBattleState(fresh);
      setIsPlaying(true);
    } else {
      setIsPlaying((p) => {
        const nextPlay = !p;
        shouldAutoAdvanceVariantRef.current = nextPlay;
        return nextPlay;
      });
    }
  };

  const handleStepOnce = () => {
    clearVariantTimer();
    shouldAutoAdvanceVariantRef.current = false;
    setIsPlaying(false);
    setBattleState((prev) => {
      if (prev.status === 'finished') return prev;
      return stepBattleTick(cloneBattleStateForStep(prev));
    });
  };

  const playerTank = battleState.tanks.find((t) => t.team === 'player');
  const enemyTank = battleState.tanks.find((t) => t.team === 'enemy');

  return (
    <div className={`app-shell ui-scale-${uiFontScale} ${isMobileLayout ? 'mobile-layout' : ''}`}>
      {/* Top Navigation */}
      <header className="top-nav">
        <div className="brand">
          <div className="brand-logo">CP</div>
          <div>
            <h1 className="brand-title-row">
              <span>CodePanzer.py</span>
              <span className="brand-ver">v{CURRENT_GAME_VERSION}</span>
            </h1>
            <span className="brand-sub">Code Your Tank, Command the Arena.</span>
          </div>
        </div>

        {!isMobileLayout && (
          <div className="mode-switcher">
            <button
              type="button"
              className={`nav-tab ${gameMode === 'learning' ? 'active' : ''}`}
              onClick={() => handleSelectLearning(learningIndex)}
            >
              <GraduationCap size={15} /> 課題学習
            </button>
            <button
              type="button"
              className={`nav-tab ${gameMode === 'tutorial' ? 'active' : ''}`}
              onClick={() => handleSelectTutorial(tutorialIndex)}
            >
              <BookOpen size={15} /> 開発訓練
            </button>
            <button
              type="button"
              className={`nav-tab ${gameMode === 'free' ? 'active' : ''}`}
              onClick={handleSwitchToFree}
            >
              <Wrench size={15} /> 機体開発
            </button>
            <a
              href="./battlefield.html"
              className="nav-tab"
              title="バトルフィールドへ移動"
            >
              <Swords size={15} /> バトル
            </a>
          </div>
        )}

        <div className="nav-actions">
          {!isMobileLayout && (
            <div className="layout-presets" title="全体の文字サイズを切り替え">
              <span className="nav-scale-label">文字</span>
              {(
                [
                  { id: 'normal', label: '標準' },
                  { id: 'large', label: '大' },
                  { id: 'xlarge', label: '特大' },
                ] as Array<{ id: UiFontScale; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`mini-btn ${uiFontScale === opt.id ? 'active' : ''}`}
                  onClick={() => handleChangeUiFontScale(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          <div className="layout-presets" title="画面レイアウト切替">
            {(
              [
                { id: 'mobile', label: 'スマホ' },
                { id: 'code', label: 'コード' },
                { id: 'balanced', label: '標準' },
                // { id: 'battle', label: 'バトル' },
              ] as Array<{ id: LayoutPreset; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`mini-btn ${layoutPreset === opt.id ? 'active' : ''}`}
                onClick={() => handleSelectLayoutPreset(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => setShowShareModal(true)}
          >
            <Share2 size={15} /> 共有・読込
          </button>

          <div ref={userMenuRef} className="user-menu-wrap">
            <button
              type="button"
              className={`hamburger-btn ${userMenuOpen ? 'active' : ''}`}
              onClick={() => {
                setUserNameDraft(userProfile.userName);
                setSavedTanksCount(loadSavedBlueprints().length);
                setEnvNotice(null);
                setUnlockNotice(null);
                setUserMenuOpen((v) => !v);
              }}
              aria-label="ユーザーメニュー"
              aria-expanded={userMenuOpen}
              title={`ユーザー設定 (${userProfile.userName})`}
            >
              <Menu size={17} />
            </button>

            {userMenuOpen && (
              <div className="user-menu-popover">
                <div className="user-menu-head">
                  <div className="user-menu-title-row">
                    <strong>ユーザー設定</strong>
                    <span className="user-menu-version-badge" title="現在のゲームバージョン">
                      v{CURRENT_GAME_VERSION}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setUserMenuOpen(false)}
                    title="閉じる"
                  >
                    <X size={14} />
                  </button>
                </div>

                <form className="user-menu-form" onSubmit={handleSaveUserProfile}>
                  <label className="user-menu-field">
                    <span>ユーザーネーム（最大{MAX_AUTHOR_NAME_LENGTH}文字）</span>
                    <div className="user-menu-input-row">
                      <input
                        type="text"
                        value={userNameDraft}
                        maxLength={MAX_AUTHOR_NAME_LENGTH}
                        placeholder="Player"
                        onChange={(e) =>
                          setUserNameDraft(truncateToMaxChars(e.target.value, MAX_AUTHOR_NAME_LENGTH))
                        }
                      />
                      <button type="submit" className="btn-primary">
                        登録
                      </button>
                    </div>
                  </label>
                </form>

                <div className="user-menu-field">
                  <span>UUID</span>
                  <div className="user-menu-uuid-row">
                    <input
                      type="text"
                      readOnly
                      value={userProfile.userId}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  </div>
                </div>

                <div className="user-menu-divider" />

                <div className="user-menu-section">
                  <div className="user-menu-subhead">
                    <strong>環境バックアップ＆リストア</strong>
                  </div>

                  <div className="user-menu-stats" aria-label="現在のクリア状況と保存機体数">
                    <span className="user-menu-stat-pill">
                      課題学習 {clearedLearnings.length}/{LEARNING_MISSIONS.length}
                    </span>
                    <span className="user-menu-stat-pill">
                      開発訓練 {clearedTutorials.length}/{TUTORIAL_STAGES.length}
                    </span>
                    <span className="user-menu-stat-pill">
                      保存機体 {savedTanksCount}機
                    </span>
                  </div>

                  <div className="user-menu-field">
                    <span>環境ダンプコード（VSE1- / 全環境データ）</span>
                    <div className="user-menu-uuid-row">
                      <input
                        type="text"
                        readOnly
                        value={currentEnvCode}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={handleCopyEnvCode}
                        title="環境ダンプコードをコピー"
                      >
                        {envCodeCopied ? <Check size={13} /> : <Copy size={13} />}
                        {envCodeCopied ? 'コピー済' : 'コピー'}
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn-secondary user-menu-full-btn"
                    onClick={handleExportEnvFile}
                  >
                    <Download size={14} /> 環境ダンプをファイル保存 (.json)
                  </button>

                  <div className="user-menu-field">
                    <span>環境の取り込み（リストア・上書き復元）</span>
                    <div className="user-menu-input-row">
                      <input
                        type="text"
                        value={envRestoreText}
                        onChange={(e) => setEnvRestoreText(e.target.value)}
                        placeholder="VSE1-... コードまたはJSONを貼付"
                      />
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={handleRestoreEnvFromText}
                        disabled={!envRestoreText.trim()}
                      >
                        復元
                      </button>
                    </div>
                  </div>

                  <input
                    ref={envFileInputRef}
                    type="file"
                    accept=".json,.txt,application/json,text/plain"
                    style={{ display: 'none' }}
                    onChange={handleRestoreEnvFromFile}
                  />
                  <button
                    type="button"
                    className="btn-secondary user-menu-full-btn"
                    onClick={() => envFileInputRef.current?.click()}
                  >
                    <Upload size={14} /> ダンプファイルから復元 (.json)
                  </button>

                  {envNotice && (
                    <div className={`user-menu-notice ${envNotice.type}`} role="status">
                      {envNotice.text}
                    </div>
                  )}
                </div>

                <div className="user-menu-divider" />

                <div className="user-menu-section">
                  <div className="user-menu-subhead">
                    <strong>アンロックコード</strong>
                  </div>
                  {isDemoUnlocked ? (
                    <div className="user-menu-unlock-active" role="status">
                      <span>🔓 アンロック中（達成度は記録されません）</span>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={handleDisableDemoUnlock}
                      >
                        アンロック解除
                      </button>
                    </div>
                  ) : (
                    <form className="user-menu-form" onSubmit={handleApplyUnlockCode}>
                      <div className="user-menu-input-row">
                        <input
                          type="password"
                          inputMode="numeric"
                          maxLength={8}
                          value={unlockCodeInput}
                          onChange={(e) => setUnlockCodeInput(e.target.value)}
                          placeholder="アンロックコードを入力"
                          aria-label="アンロックコード"
                        />
                        <button
                          type="submit"
                          className="btn-secondary"
                          disabled={!unlockCodeInput.trim()}
                        >
                          解除
                        </button>
                      </div>
                      {unlockNotice && (
                        <div className={`user-menu-notice ${unlockNotice.type}`} role="status">
                          {unlockNotice.text}
                        </div>
                      )}
                    </form>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {isMobileLayout && (
        <div className="mobile-sticky-bar">
          <div className="mobile-sticky-playback">
            <button type="button" className="btn-play mobile-play-btn" onClick={handleTogglePlay}>
              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
              {isPlaying ? '停止' : battleState.status === 'finished' ? '再戦' : '開始'}
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={handleStepOnce}
              disabled={battleState.status === 'finished'}
              title="1 Tick (1/20秒) 進む"
            >
              1Tick
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => resetBattleWith(currentPlayerBp, currentEnemyList)}
              title="リセット"
            >
              <RotateCcw size={12} />
            </button>
          </div>

          <div className="mobile-sticky-jumps">
            <button
              type="button"
              className="mini-btn"
              onClick={() => scrollToMobileSection('mobile-board-section')}
            >
              盤面
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => scrollToMobileSection('mobile-inspector-section')}
            >
              編集
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => scrollToMobileSection('mobile-code-section', 'palette')}
            >
              パレット
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => scrollToMobileSection('mobile-code-section', 'code')}
            >
              Python
            </button>
            <button
              type="button"
              className="mini-btn active"
              onClick={() => scrollToMobileSection('mobile-battle-section')}
            >
              バトル
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workspace */}
      <main
        ref={workspaceRef}
        className="workspace"
        style={
          isMobileLayout
            ? undefined
            : {
                gridTemplateColumns: `minmax(360px, ${splitRatio}%) 6px minmax(340px, 1fr)`,
              }
        }
      >
        {/* Left Pane: Mission Info (if learning/tutorial) + 2D Chip Grid Editor */}
        <section className="pane-left">
          {!isMobileLayout && (gameMode === 'learning' || gameMode === 'tutorial') && (() => {
            const isLearning = gameMode === 'learning';
            const badgeText = isLearning
              ? `LESSON ${activeLearningMission.lessonNumber} · ${activeLearningMission.missionCode}`
              : `STAGE ${activeStage.number}`;
            const titleText = isLearning ? activeLearningMission.title : activeStage.title;
            const subText = isLearning ? activeLearningMission.subtitle : activeStage.subtitle;
            const descText = isLearning
              ? activeLearningMission.description
              : activeStage.description;
            const goalText = isLearning
              ? activeLearningMission.goalDescription
              : activeStage.goalDescription;
            const hintList = isLearning ? activeLearningMission.hints : activeStage.hints;
            const targetId = isLearning ? activeLearningMission.id : activeStage.id;
            const targetClearedIds = isLearning ? clearedLearnings : clearedTutorials;
            const attemptRec = learningAttempts[targetId];
            const failCount = attemptRec?.failedFingerprints.length ?? 0;
            const prevMissionsCleared = isLearning
              ? arePrevLessonMissionsCleared(
                  activeLearningMission.id,
                  activeLearningMission.lessonNumber,
                  clearedLearnings
                )
              : arePrevSectionStagesCleared(
                  activeStage.id,
                  activeStage.section ?? 1,
                  clearedTutorials
                );
            const isSelfCleared =
              targetClearedIds.includes(targetId) &&
              clearTelemetry[targetId]?.usedModelAnswer !== true &&
              !attemptRec?.openedModelAnswer;
            const isAlreadyOpened = Boolean(attemptRec?.openedModelAnswer);
            const isSolutionUnlocked =
              isDemoUnlocked ||
              isSelfCleared ||
              isAlreadyOpened ||
              (prevMissionsCleared &&
                showHints &&
                failCount >= REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER);

            const handleClickSolutionButton = () => {
              if (isDemoUnlocked || isSelfCleared || isAlreadyOpened) {
                handleLoadStarterSolution();
                return;
              }
              if (isSolutionUnlocked) {
                setShowSolutionConfirm(true);
                setSolutionLockNotice(null);
                return;
              }
              if (!prevMissionsCleared) {
                setSolutionLockNotice(
                  `${isLearning ? 'この回の前の課題' : 'この部の前のステージ'}をすべてクリアすると、模範解答の試行カウントが有効になります。`
                );
              } else if (!showHints) {
                setSolutionLockNotice(
                  `まず「ヒント」を開き、${MIN_BLOCKS_FOR_FAILURE_ATTEMPT}ブロック以上の異なる配線で${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER}回挑戦（現在 ${failCount}/${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER}回）すると模範解答が解放されます。`
                );
              } else {
                setSolutionLockNotice(
                  `${MIN_BLOCKS_FOR_FAILURE_ATTEMPT}ブロック以上の異なる配線で${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER}回挑戦して失敗（現在 ${failCount}/${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER}回）すると模範解答が解放されます（同じ配線の連続実行は1回分のみ計上）。`
                );
              }
            };

            return (
              <div className="tutorial-banner">
                <div className="tut-head">
                  <div className="tut-title-block">
                    <div className="tut-title-row">
                      <span className="tut-badge">{badgeText}</span>
                      <strong>{titleText}</strong>
                    </div>
                    <div className="tut-sub">{subText}</div>
                  </div>
                  <div className="tut-btns">
                    <button
                      type="button"
                      className={`mini-btn ${showHints ? 'active' : ''}`}
                      onClick={() => setShowHints((v) => !v)}
                    >
                      <HelpCircle size={12} /> ヒント
                    </button>
                    <button
                      type="button"
                      className={`mini-btn ${!isSolutionUnlocked ? 'locked-solution-btn' : ''}`}
                      onClick={handleClickSolutionButton}
                      title={
                        isDemoUnlocked
                          ? 'アンロック中：確認なしで模範解答を読み込みます'
                          : isSelfCleared
                            ? 'クリア済みの模範解答と自分の解法を比較します（自力達成記録は維持されます）'
                            : isAlreadyOpened
                              ? '閲覧済みの模範解答を読み込みます'
                              : isSolutionUnlocked
                                ? '模範解答を読み込む（使用すると提出用クリアコードの自力達成から除外されます）'
                                : `ロック中：${isLearning ? '前の課題' : '前のステージ'}をクリアし、ヒントを開いた状態で${MIN_BLOCKS_FOR_FAILURE_ATTEMPT}ブロック以上の異なる配線で${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER}回挑戦すると解放（現在 ${failCount}/${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER}回）`
                      }
                    >
                      {isDemoUnlocked
                        ? '🔓 模範解答'
                        : isSelfCleared
                          ? '模範解答（復習）'
                          : isAlreadyOpened
                            ? '模範解答（閲覧済）'
                            : isSolutionUnlocked
                              ? '🔓 模範解答'
                              : `🔒 模範解答 (${failCount}/${REQUIRED_DISTINCT_FAILURES_FOR_MODEL_ANSWER})`}
                    </button>
                  </div>
                </div>
                <div className="tut-body">
                  <div className="tut-section">
                    <span className="tut-label tut-label-task">タスク</span>
                    <p className="tut-desc">{descText}</p>
                  </div>
                  <div className="tut-section tut-goal-row">
                    <span className="tut-label tut-label-goal">ゴール</span>
                    <p className="tut-goal">{goalText}</p>
                  </div>
                  {showHints && (
                    <div className="tut-section tut-hints-row">
                      <span className="tut-label tut-label-hint">ヒント</span>
                      <ul className="tut-hints">
                        {hintList.map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {solutionLockNotice && (
                    <div className="tut-lock-notice" role="status">
                      <span>{solutionLockNotice}</span>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => setSolutionLockNotice(null)}
                      >
                        閉じる
                      </button>
                    </div>
                  )}
                  {showSolutionConfirm && (
                    <div className="tut-solution-confirm" role="alertdialog">
                      <p>
                        <strong>模範解答を読み込みますか？</strong>
                        <br />
                        未クリア状態で模範解答を開くと、その後に盤面を変更・リセットしても提出用クリアコード上は
                        <strong>「模範解答使用（自力クリア外）」</strong>として記録されます。
                      </p>
                      <div className="tut-solution-confirm-actions">
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => setShowSolutionConfirm(false)}
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          className="mini-btn active"
                          onClick={handleLoadStarterSolution}
                        >
                          模範解答を読み込む
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          <GridEditor
            program={currentPlayerBp.program}
            cpuId={currentPlayerBp.assembly.cpu}
            chassisId={currentPlayerBp.assembly.chassis}
            radarId={currentPlayerBp.assembly.radar}
            mainGunId={currentPlayerBp.assembly.mainGun}
            subWeaponId={currentPlayerBp.assembly.subWeapon}
            tankName={currentPlayerBp.name}
            authorName={playerBpForIo.author}
            authorUuid={playerBpForIo.authorUuid}
            trace={playerTank?.trace}
            isPlaying={isPlaying}
            allowLearningChips={!isMobileLayout && gameMode === 'learning'}
            allowedChips={
              !isMobileLayout
                ? gameMode === 'learning'
                  ? activeLearningMission.allowedChips
                  : gameMode === 'tutorial'
                    ? activeStage.allowedChips
                    : undefined
                : undefined
            }
            mobileMode={isMobileLayout}
            requestedSidebarTab={requestedSidebarTab}
            onChangeProgram={handleChangeProgram}
            onChangeTankName={handleChangePlayerName}
            onChangeChassis={handleChangePlayerChassis}
            onChangeRadar={handleChangePlayerRadar}
            onChangeMainGun={handleChangePlayerMainGun}
            onChangeSubWeapon={handleChangePlayerSubWeapon}
            onImportBlueprint={(bp) => updatePlayerBlueprint(cloneBlueprint(bp), true)}
          />
        </section>

        {!isMobileLayout && (
          <div
            className="pane-resizer"
            onPointerDown={handleStartResizeSplit}
            title="左右にドラッグして画面比率を調整"
          />
        )}

        {/* Right Pane: 3D Battle Viewport & Telemetry */}
        <section id="mobile-battle-section" className="pane-right">
          {!isMobileLayout && gameMode === 'learning' && (
            <div className="battle-top-controls tutorial-top-controls">
              <button
                type="button"
                className="mini-btn"
                disabled={learningIndex <= 0}
                onClick={() => handleSelectLearning(learningIndex - 1)}
                title="前のミッションへ"
              >
                <ChevronLeft size={13} /> 前へ
              </button>

              <label className="battle-ctrl-item tutorial-select-wrap">
                <select
                  aria-label="学習ミッション選択"
                  value={learningIndex}
                  onChange={(e) => handleSelectLearning(Number(e.target.value))}
                >
                  {([1, 2, 3, 4] as const)
                    .filter((lesson) =>
                      LEARNING_MISSIONS.some((m) => m.lessonNumber === lesson)
                    )
                    .map((lesson) => (
                      <optgroup key={lesson} label={LESSON_TITLES[lesson]}>
                        {LEARNING_MISSIONS.map((m, idx) => {
                          if (m.lessonNumber !== lesson) return null;
                          const cleared = clearedLearnings.includes(m.id);
                          const cleanTitle = m.title.replace(/\s*\(\d+×\d+\)$/, '');
                          return (
                            <option key={m.id} value={idx}>
                              {cleared ? '✓ ' : ''}
                              {m.missionCode} ({m.playerStarter.program.gridSize}×
                              {m.playerStarter.program.gridSize}): {cleanTitle}
                            </option>
                          );
                        })}
                      </optgroup>
                    ))}
                </select>
              </label>

              <button
                type="button"
                className="mini-btn"
                disabled={learningIndex >= LEARNING_MISSIONS.length - 1}
                onClick={() => handleSelectLearning(learningIndex + 1)}
                title="次のミッションへ"
              >
                次へ <ChevronRight size={13} />
              </button>

              <span className="arena-size-badge" title={LESSON_TITLES[activeLearningMission.lessonNumber]}>
                広さ: {ARENA_SIZE_SPECS[activeLearningMission.arenaSize].label}
              </span>

              {renderUnitMedalBar(unitClearSummaries.slice(0, 4))}

              {activeLearningMission.variants && activeLearningMission.variants.length > 1 && (
                <div className="variant-pill-group">
                  {activeLearningMission.variants.map((v, vIdx) => {
                    const isPassed = passedLearningVariants.includes(vIdx);
                    const isCur = learningVariantIndex === vIdx;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        className={`mini-btn ${isCur ? 'active' : ''}`}
                        onClick={() => handleSelectLearningVariant(vIdx)}
                        title={`${v.label} を表示・確認`}
                      >
                        {isPassed ? '✓ ' : ''}
                        {v.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!isMobileLayout && gameMode === 'tutorial' && (
            <div className="battle-top-controls tutorial-top-controls">
              <button
                type="button"
                className="mini-btn"
                disabled={tutorialIndex <= 0}
                onClick={() => handleSelectTutorial(tutorialIndex - 1)}
                title="前のステージへ"
              >
                <ChevronLeft size={13} /> 前へ
              </button>

              <label className="battle-ctrl-item tutorial-select-wrap">
                <select
                  aria-label="ステージ選択"
                  value={tutorialIndex}
                  onChange={(e) => handleSelectTutorial(Number(e.target.value))}
                >
                  {([1, 2, 3, 4] as const)
                    .filter((sec) =>
                      TUTORIAL_STAGES.some((st) => (st.section ?? 1) === sec)
                    )
                    .map((sec) => (
                      <optgroup key={sec} label={TUTORIAL_SECTION_TITLES[sec]}>
                        {TUTORIAL_STAGES.map((st, idx) => {
                          if ((st.section ?? 1) !== sec) return null;
                          const cleared = clearedTutorials.includes(st.id);
                          const cleanTitle = st.title.replace(/\s*\(\d+×\d+\)$/, '');
                          return (
                            <option key={st.id} value={idx}>
                              {cleared ? '✓ ' : ''}St.{st.number} ({st.playerStarter.program.gridSize}×
                              {st.playerStarter.program.gridSize}): {cleanTitle}
                            </option>
                          );
                        })}
                      </optgroup>
                    ))}
                </select>
              </label>

              <button
                type="button"
                className="mini-btn"
                disabled={tutorialIndex >= TUTORIAL_STAGES.length - 1}
                onClick={() => handleSelectTutorial(tutorialIndex + 1)}
                title="次のステージへ"
              >
                次へ <ChevronRight size={13} />
              </button>

              <span
                className="arena-size-badge"
                title="このステージに最適な戦場サイズ"
              >
                広さ: {ARENA_SIZE_SPECS[activeStage.arenaSize ?? 'large'].label}
              </span>

              {renderUnitMedalBar(unitClearSummaries.slice(4, 8))}

              {currentEnemyList.length > 1 && (
                <span className="team-battle-badge">
                  ⚔ 1 vs {currentEnemyList.length} 敵チーム戦
                </span>
              )}
            </div>
          )}

          {(isMobileLayout || gameMode === 'free') && (
            <div className="battle-top-controls">
              <label className="battle-ctrl-item battle-enemy-primary">
                <span>対戦相手1:</span>
                <select
                  value={
                    PRESET_ENEMIES.some((e) => e.id === freeEnemyBp.id)
                      ? freeEnemyBp.id
                      : '__custom__'
                  }
                  onChange={(e) => {
                    const found = PRESET_ENEMIES.find((p) => p.id === e.target.value);
                    if (found) handleSelectFreeEnemy(found, 0);
                  }}
                >
                  {PRESET_ENEMIES.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.program.gridSize}×{e.program.gridSize})
                    </option>
                  ))}
                  {!PRESET_ENEMIES.some((e) => e.id === freeEnemyBp.id) && (
                    <option value="__custom__">
                      {freeEnemyBp.battleOnly ? '🔒 対戦専用: ' : '読込機体: '}
                      {freeEnemyBp.name}
                    </option>
                  )}
                </select>
              </label>

              <button
                type="button"
                className="mini-btn"
                disabled={Boolean(freeEnemyBp.battleOnly)}
                title={
                  freeEnemyBp.battleOnly
                    ? '🔒 対戦専用機体（VST2B-）のため自機エディタへ読み込めません'
                    : '選択中の対戦相手1のプログラムを自機エディタに読み込んで中身を確認・改造します'
                }
                onClick={() => updatePlayerBlueprint(cloneBlueprint(freeEnemyBp), true)}
              >
                <Download size={12} /> {freeEnemyBp.battleOnly ? '読込不可(🔒)' : '自機に読込'}
              </button>

              {isMobileLayout && (
                <button
                  type="button"
                  className={`mini-btn ${mobileBattleDetailsOpen ? 'active' : ''}`}
                  onClick={() => setMobileBattleDetailsOpen((v) => !v)}
                >
                  詳細({1 + freeEnemies.length}台·{ARENA_SIZE_SPECS[freeArenaSize].label})
                  {mobileBattleDetailsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              )}

              {(!isMobileLayout || mobileBattleDetailsOpen) && (
                <>
                  <label
                    className="battle-ctrl-item"
                    title={`対戦相手を追加（自機を含め最大${maxBattleTanks}台まで・自動色覚対応カラー割当）`}
                  >
                    <span>参加 {1 + freeEnemies.length}/{maxBattleTanks}台:</span>
                    <select
                      value=""
                      disabled={freeEnemies.length >= maxEnemySlots}
                      onChange={(e) => {
                        const found = PRESET_ENEMIES.find((p) => p.id === e.target.value);
                        if (found) handleAddFreeEnemy(found);
                      }}
                    >
                      <option value="">
                        {freeEnemies.length >= maxEnemySlots
                          ? `上限 (${maxBattleTanks}台)`
                          : '+ 相手を追加...'}
                      </option>
                      {PRESET_ENEMIES.map((e) => (
                        <option key={e.id} value={e.id}>
                          + {e.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <button
                    type="button"
                    className="mini-btn"
                    disabled={freeEnemies.length >= maxEnemySlots}
                    onClick={() => enemyFileInputRef.current?.click()}
                    title={`複数ファイル(.vstank.json / .py)から対戦相手を追加（最大${maxBattleTanks}台まで）`}
                  >
                    <Upload size={12} /> 相手読込
                  </button>
                  <input
                    ref={enemyFileInputRef}
                    type="file"
                    multiple
                    accept=".json,.vstank.json,.py,.txt"
                    hidden
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        handleLoadMultiEnemyFiles(e.target.files);
                      }
                      e.target.value = '';
                    }}
                  />

                  <label className="battle-ctrl-item">
                    <span>広さ:</span>
                    <select
                      value={freeArenaSize}
                      onChange={(e) => handleChangeFreeArenaSize(e.target.value as ArenaSizeId)}
                    >
                      {(Object.keys(ARENA_SIZE_SPECS) as ArenaSizeId[]).map((sizeKey) => (
                        <option key={sizeKey} value={sizeKey}>
                          {ARENA_SIZE_SPECS[sizeKey].label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="battle-ctrl-item">
                    <span>遮蔽物:</span>
                    <select
                      value={obstacleMode}
                      onChange={(e) =>
                        handleChangeObstacleSettings(e.target.value as ObstacleMode, mapSeed)
                      }
                    >
                      <option value="none">遮蔽物なし</option>
                      <option value="few">少なめ</option>
                      <option value="many">多め</option>
                      <option value="maze">迷路</option>
                    </select>
                  </label>

                  <div className="battle-ctrl-item">
                    <span>Seed:</span>
                    <input
                      type="number"
                      className="seed-input"
                      value={mapSeed}
                      title="マップ生成シード (-1 で標準配置)"
                      onChange={(e) => {
                        const parsed = Number.parseInt(e.target.value, 10);
                        handleChangeObstacleSettings(
                          obstacleMode,
                          Number.isFinite(parsed) ? parsed : -1
                        );
                      }}
                    />
                    <button
                      type="button"
                      className="mini-btn"
                      title="ランダムシードを生成"
                      onClick={() =>
                        handleChangeObstacleSettings(
                          obstacleMode,
                          Math.floor(Math.random() * 99999) + 1
                        )
                      }
                    >
                      🎲
                    </button>
                    {mapSeed !== -1 && (
                      <button
                        type="button"
                        className="mini-btn"
                        title="標準シード (-1) に戻す"
                        onClick={() => handleChangeObstacleSettings(obstacleMode, -1)}
                      >
                        -1
                      </button>
                    )}
                  </div>

                  {freeEnemies.length > 1 && (
                    <label className="battle-ctrl-item" title="複数機参加時の対戦ルールを選択">
                      <span>ルール:</span>
                      <select
                        value={freeTeamBattle ? 'team' : 'ffa'}
                        onChange={(e) => handleChangeFreeTeamBattle(e.target.value === 'team')}
                      >
                        <option value="ffa">バトルロイヤル (乱戦)</option>
                        <option value="team">1 vs 敵チーム ({freeEnemies.length}台協力)</option>
                      </select>
                    </label>
                  )}

                  {freeEnemies.length > 1 && freeTeamBattle && (
                    <label
                      className="battle-ctrl-item"
                      title="ONにすると、SP「データリンク受信機」装備機が味方の捕捉敵・被弾座標を受信します"
                    >
                      <input
                        type="checkbox"
                        checked={freeEnableDataLink}
                        onChange={(e) => handleChangeFreeEnableDataLink(e.target.checked)}
                      />
                      <span>📡 データリンク</span>
                    </label>
                  )}

                  {freeEnemies.length > 1 && (
                    <div className="opponent-chip-bar">
                      <span className="opponent-chip">
                        <span
                          className="color-dot"
                          style={{ backgroundColor: getAutoTankColor(0) }}
                        />
                        <strong>{currentPlayerBp.name}</strong>
                      </span>
                      {freeEnemies.map((ep, idx) => (
                        <span key={`${ep.id}_${idx}`} className="opponent-chip">
                          <span
                            className="color-dot"
                            style={{ backgroundColor: getAutoTankColor(idx + 1) }}
                          />
                          <span>
                            {ep.battleOnly ? '🔒 ' : ''}
                            {ep.name}
                          </span>
                          <button
                            type="button"
                            className="chip-remove-btn"
                            title="この相手を外す"
                            onClick={() => handleRemoveFreeEnemy(idx)}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {gameMode === 'free' && (appliedRulePack || activeChallengePack) && (
            <div className="test-env-banners">
              {appliedRulePack && playerRuleCompliance && (
                <div
                  className={`test-rule-banner ${playerRuleCompliance.compliant ? '' : 'has-errors'}`}
                >
                  <div className="test-env-info">
                    <div>
                      <strong>📋 大会ルール適用中: {appliedRulePack.title}</strong>
                      <span
                        className={
                          playerRuleCompliance.compliant ? 'test-rule-ok' : 'test-rule-ng'
                        }
                      >
                        {playerRuleCompliance.compliant
                          ? '✓ 自機規定適合'
                          : `⚠ ${playerRuleCompliance.errors.join(' / ')}`}
                      </span>
                    </div>
                    <small>
                      CPU規定: {appliedRulePack.rule.cpuRegulation} / サイズ:{' '}
                      {appliedRulePack.rule.arenaSize} / 外周:{appliedRulePack.rule.outerWallMode} /
                      時間: {appliedRulePack.rule.maxSeconds}秒 / データリンク:{' '}
                      {appliedRulePack.rule.enableDataLink ? 'ON' : 'OFF'}
                      {playerRuleCompliance.notes.length > 0
                        ? ` ｜ 注意: ${playerRuleCompliance.notes.join('・')}`
                        : ''}
                    </small>
                  </div>
                  <button type="button" className="mini-btn" onClick={handleClearAppliedRule}>
                    ルール解除
                  </button>
                </div>
              )}

              {activeChallengePack && (
                <div className="test-challenge-banner">
                  <div className="test-env-info">
                    <div>
                      <strong>
                        ⚔ 挑戦状対戦中: {activeChallengePack.title} (
                        {activeChallengePack.challengers.length === 2 ? '2機ペア' : '1機ソロ'})
                      </strong>
                      {activeChallengePack.teamName && (
                        <small> チーム: {activeChallengePack.teamName}</small>
                      )}
                    </div>
                    {activeChallengePack.comment && (
                      <small>コメント: {activeChallengePack.comment}</small>
                    )}
                  </div>
                  <button type="button" className="mini-btn" onClick={handleClearActiveChallenge}>
                    挑戦状解除
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Combatant Telemetry HUD */}
          {battleState.tanks.length <= 2 ? (
            <div className="battle-hud">
              <div className="hud-tank hud-player">
                <div className="hud-name-row">
                  <span
                    className="color-dot"
                    style={{
                      backgroundColor: playerTank?.blueprint.color ?? getAutoTankColor(0),
                    }}
                  />
                  <strong>{currentPlayerBp.name}</strong>
                  <span className="hp-num">
                    {playerTank ? `${Math.ceil(playerTank.hp)} / ${playerTank.maxHp}` : '0'}
                  </span>
                </div>
                <div className="hp-track">
                  <div
                    className="hp-fill player-hp"
                    style={{
                      width: playerTank
                        ? `${Math.max(0, (playerTank.hp / playerTank.maxHp) * 100)}%`
                        : '0%',
                      background: playerTank?.blueprint.color ?? getAutoTankColor(0),
                    }}
                  />
                </div>
                <div className="hud-substats">
                  <span>main_cd: {playerTank ? playerTank.gunHeat.toFixed(2) : '0.00'}</span>
                  <span>sp_cd: {playerTank ? playerTank.subCooldown : 0}t</span>
                  <span>
                    CNT{' '}
                    {getAllowedRegistersForGridSize(
                      playerTank?.blueprint.program.gridSize ?? currentPlayerBp.program.gridSize
                    )
                      .map((reg) => {
                        const raw = playerTank?.counters[reg] ?? 0;
                        const val = Number.isInteger(raw) ? raw : Number(raw.toFixed(1));
                        return `${reg}:${val}`;
                      })
                      .join(' ')}
                  </span>
                  <span>M:{playerTank?.mode ?? 0}</span>
                </div>
              </div>

              <div className="hud-clock">
                <div className="clock-time">
                  {((battleState.arena.maxTicks - battleState.tick) / BASE_TPS).toFixed(1)}s
                </div>
                <div className="clock-tick">Tick {battleState.tick}</div>
              </div>

              {gameMode === 'learning' && !enemyTank ? (
                <div className="hud-tank hud-enemy">
                  <div className="hud-name-row">
                    <span className="hp-num">
                      {playerTank?.halted
                        ? 'stop() 停止'
                        : playerTank?.turnState
                          ? '旋回待機中'
                          : playerTank?.fireState
                            ? '冷却待機中'
                            : playerTank?.moveState
                              ? '移動中'
                              : '実行中'}
                    </span>
                    <strong>ミッション {activeLearningMission.missionCode}</strong>
                  </div>
                  <div className="hud-substats">
                    {(battleState.arena.targets?.length ?? 0) > 0 && (
                      <span>
                        🎈 風船:{' '}
                        {(battleState.arena.targets ?? []).filter((t) => t.popped).length}/
                        {battleState.arena.targets!.length}
                      </span>
                    )}
                    {(battleState.arena.tiles ?? []).some((t) => t.kind === 'checkpoint') && (
                      <span>
                        🚩 CP:{' '}
                        {
                          (battleState.arena.tiles ?? []).filter(
                            (t) => t.kind === 'checkpoint' && t.visited
                          ).length
                        }
                        /
                        {(battleState.arena.tiles ?? []).filter((t) => t.kind === 'checkpoint').length}
                      </span>
                    )}
                    {activeLearningMission.goalRule.reachGoalTile && (
                      <span>
                        🏁 ゴール:{' '}
                        {(battleState.arena.tiles ?? []).some(
                          (t) =>
                            t.kind === 'goal' &&
                            playerTank &&
                            playerTank.x >= t.x &&
                            playerTank.x <= t.x + t.width &&
                            playerTank.y >= t.y &&
                            playerTank.y <= t.y + t.height
                        )
                          ? '到達'
                          : '未到達'}
                      </span>
                    )}
                    <span>
                      🧱 壁接触: {playerTank?.stats.wallHits ?? 0}
                      {activeLearningMission.goalRule.maxWallHits !== undefined
                        ? `/${activeLearningMission.goalRule.maxWallHits}`
                        : ''}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="hud-tank hud-enemy">
                  <div className="hud-name-row">
                    <span className="hp-num">
                      {enemyTank ? `${Math.ceil(enemyTank.hp)} / ${enemyTank.maxHp}` : '0'}
                    </span>
                    <strong>{currentEnemyBp.name}</strong>
                    <span
                      className="color-dot"
                      style={{
                        backgroundColor: enemyTank?.blueprint.color ?? getAutoTankColor(1),
                      }}
                    />
                  </div>
                  <div className="hp-track">
                    <div
                      className="hp-fill enemy-hp"
                      style={{
                        width: enemyTank
                          ? `${Math.max(0, (enemyTank.hp / enemyTank.maxHp) * 100)}%`
                          : '0%',
                        background: enemyTank?.blueprint.color ?? getAutoTankColor(1),
                      }}
                    />
                  </div>
                  <div className="hud-substats">
                    <span>{enemyTank?.radarLock ? '⚠ ロック中' : '索敵中'}</span>
                    <span>main_cd: {enemyTank ? enemyTank.gunHeat.toFixed(2) : '0.00'}</span>
                    <span>sp_cd: {enemyTank ? enemyTank.subCooldown : 0}t</span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="battle-hud-multi">
              <div className="hud-clock hud-clock-compact">
                <div className="clock-time">
                  {((battleState.arena.maxTicks - battleState.tick) / BASE_TPS).toFixed(1)}s
                </div>
                <div className="clock-tick">
                  T{battleState.tick} · 生存 {battleState.tanks.filter((t) => t.hp > 0).length}/
                  {battleState.tanks.length}
                </div>
              </div>
              <div className="hud-multi-grid">
                {battleState.tanks.map((t) => (
                  <div
                    key={t.id}
                    className={`hud-mini-card ${t.hp <= 0 ? 'ko' : ''} ${
                      t.team === 'player' ? 'is-player' : ''
                    }`}
                  >
                    <div className="hud-mini-top">
                      <span
                        className="color-dot"
                        style={{ backgroundColor: t.blueprint.color }}
                      />
                      <span className="hud-mini-name">{t.blueprint.name}</span>
                      <span className="hud-mini-hp">
                        {t.hp > 0 ? Math.ceil(t.hp) : 'KO'}
                      </span>
                    </div>
                    <div className="hp-track hp-track-sm">
                      <div
                        className="hp-fill"
                        style={{
                          width: `${Math.max(0, (t.hp / t.maxHp) * 100)}%`,
                          background: t.blueprint.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3D Canvas Container */}
          <div className="viewport-frame">
            <BattleCanvas3D
              battleState={battleState}
              cameraMode={cameraMode}
              showDebugOverlay={showDebugOverlay}
              zoomLevel={battleZoom}
              onChangeZoom={setBattleZoom}
            />

            {/* Floating Camera & Debug Toolbar */}
            <div className="viewport-overlay-top">
              <div className="cam-switcher">
                <Camera size={13} />
                {(
                  [
                    { id: 'tactical', label: '俯瞰' },
                    { id: 'chase_p1', label: '自機追従' },
                    { id: 'chase_p2', label: '相手追従' },
                    { id: 'orbit', label: 'フリー視点' },
                  ] as Array<{ id: CameraMode; label: string }>
                )
                  .filter((cam) => cam.id !== 'chase_p2' || Boolean(enemyTank))
                  .map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    className={`cam-btn ${cameraMode === cam.id ? 'active' : ''}`}
                    onClick={() => setCameraMode(cam.id)}
                  >
                    {cam.label}
                  </button>
                ))}
              </div>

              <div className="viewport-right-controls">
                {cameraMode === 'tactical' && (
                  <div className="zoom-controls" title="バトルマップの表示倍率">
                    <button
                      type="button"
                      className="cam-btn"
                      onClick={() =>
                        setBattleZoom((z) => Math.max(0.55, Number((z - 0.15).toFixed(2))))
                      }
                      title="縮小"
                    >
                      <ZoomOut size={13} />
                    </button>
                    <button
                      type="button"
                      className="cam-btn"
                      onClick={() => setBattleZoom(1.0)}
                      title="全体表示に戻す"
                    >
                      {Math.round(battleZoom * 100)}%
                    </button>
                    <button
                      type="button"
                      className="cam-btn"
                      onClick={() =>
                        setBattleZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))
                      }
                      title="拡大"
                    >
                      <ZoomIn size={13} />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className={`cam-btn overlay-pill-btn ${showDebugOverlay ? 'active' : ''}`}
                  onClick={() => setShowDebugOverlay((v) => !v)}
                  title="レーダー扇形・照準線の表示切替"
                >
                  {showDebugOverlay ? <Eye size={13} /> : <EyeOff size={13} />}
                  レーダー可視化
                </button>
              </div>
            </div>

            {cameraMode === 'orbit' && (
              <div className="orbit-hint">
                {isMobileLayout
                  ? '指ドラッグで視点回転 / 2本指ピンチで拡大縮小'
                  : 'マウスドラッグで視点回転 / ホイールでズーム'}
              </div>
            )}

            {/* Match Result Overlay */}
            {battleState.status === 'finished' && showResultOverlay && (() => {
              const isLearning = gameMode === 'learning';
              const variants = activeLearningMission.variants;
              const hasVariants = isLearning && Boolean(variants && variants.length > 1);
              const nextUnpassedVarIdx = hasVariants
                ? variants!.findIndex((_, i) => !passedLearningVariants.includes(i))
                : -1;
              const isAllVariantsCleared = !hasVariants || nextUnpassedVarIdx < 0;
              const isPlayerWin = battleState.winnerId === 'player';
              const isMissionWin = isLearning && isPlayerWin && battleState.winType === 'mission';
              const isEliminationWin = isPlayerWin && battleState.winType === 'elimination';
              const isTutorialDecisionOnly =
                gameMode === 'tutorial' && isPlayerWin && !isEliminationWin;
              const titleClass =
                (isPlayerWin && !isTutorialDecisionOnly) || isMissionWin
                  ? 'win'
                  : battleState.winnerId === 'draw' && !isLearning
                    ? 'draw'
                    : isTutorialDecisionOnly
                      ? 'draw'
                      : 'lose';
              const titleText = isMissionWin
                ? isAllVariantsCleared
                  ? 'MISSION CLEAR!'
                  : 'PATTERN CLEAR!'
                : isLearning
                  ? 'TRY AGAIN'
                  : isEliminationWin
                    ? 'VICTORY!'
                    : isPlayerWin
                      ? gameMode === 'tutorial'
                        ? 'TIME UP'
                        : 'DECISION WIN!'
                      : battleState.winnerId === 'draw'
                        ? 'DRAW'
                        : 'DEFEAT';
              const resultReasonText =
                isMissionWin && hasVariants
                  ? isAllVariantsCleared
                    ? `全${variants!.length}パターンの検証をクリアしました！`
                    : `${variants![learningVariantIndex].label} 合格！ 続いて別パターンをテストします…`
                  : battleState.endReason;
              let currentUnitSummary: (typeof unitClearSummaries)[number] | undefined;
              let isLastStageOfUnit = false;
              if (isLearning && isMissionWin && isAllVariantsCleared) {
                currentUnitSummary = unitClearSummaries.find(
                  (u) => u.unitId === (`L${activeLearningMission.lessonNumber}` as ClearUnitId)
                );
                const lessonMissions = LEARNING_MISSIONS.filter(
                  (m) => m.lessonNumber === activeLearningMission.lessonNumber
                );
                isLastStageOfUnit =
                  lessonMissions[lessonMissions.length - 1]?.id === activeLearningMission.id;
              } else if (gameMode === 'tutorial' && isEliminationWin) {
                const secNum = activeStage.section ?? 1;
                currentUnitSummary = unitClearSummaries.find(
                  (u) => u.unitId === (`T${secNum}` as ClearUnitId)
                );
                const sectionStages = TUTORIAL_STAGES.filter(
                  (s) => (s.section ?? 1) === secNum
                );
                isLastStageOfUnit =
                  sectionStages[sectionStages.length - 1]?.id === activeStage.id;
              }
              return (
                <div className="result-overlay">
                  <div className="result-card">
                    <div className={`result-title ${titleClass}`}>{titleText}</div>
                    <p className="result-reason">
                      {resultReasonText}
                      {isTutorialDecisionOnly
                        ? '（チュートリアル達成には敵機の撃破が必要です）'
                        : ''}
                    </p>

                    {playerTank && (
                      <div className="result-stats">
                        {isLearning ? (
                          <>
                            <div>
                              <span>クリア時間</span>
                              <strong>
                                {(battleState.tick / BASE_TPS).toFixed(1)}s ({battleState.tick}t)
                              </strong>
                            </div>
                            <div>
                              <span>壁・障害物接触</span>
                              <strong>{playerTank.stats.wallHits}回</strong>
                            </div>
                            <div>
                              <span>発射数</span>
                              <strong>{playerTank.stats.shotsFired}</strong>
                            </div>
                          </>
                        ) : (
                          <>
                            <div>
                              <span>発射数</span>
                              <strong>{playerTank.stats.shotsFired}</strong>
                            </div>
                            <div>
                              <span>命中率</span>
                              <strong>
                                {playerTank.stats.shotsFired > 0
                                  ? `${Math.round(
                                      (playerTank.stats.shotsHit / playerTank.stats.shotsFired) *
                                        100
                                    )}%`
                                  : '0%'}
                              </strong>
                            </div>
                            <div>
                              <span>与ダメージ</span>
                              <strong>{playerTank.stats.damageDealt.toFixed(1)}</strong>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {isDemoUnlocked &&
                    ((isLearning && isMissionWin && isAllVariantsCleared) ||
                      (gameMode === 'tutorial' && isEliminationWin)) ? (
                      <div className="result-clear-code-pending">
                        🔓 アンロック中のため達成度およびクリアコードは記録されません。
                      </div>
                    ) : currentUnitSummary?.isComplete && currentUnitSummary.clearCode ? (
                      <div className="result-clear-code-box">
                        <div className="result-clear-code-head">
                          {currentUnitSummary.label} 修了！ 提出用クリアコード
                        </div>
                        <div className="result-clear-code-row">
                          <input
                            type="text"
                            readOnly
                            value={currentUnitSummary.clearCode}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() =>
                              handleCopyClearCode(currentUnitSummary!.clearCode!, 'result')
                            }
                            title="クリアコードをコピー"
                          >
                            {copiedClearUnit === 'result' ? (
                              <Check size={14} />
                            ) : (
                              <Copy size={14} />
                            )}
                            {copiedClearUnit === 'result' ? 'コピー済' : 'コピー'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      currentUnitSummary &&
                      !currentUnitSummary.isComplete &&
                      isLastStageOfUnit && (
                        <div className="result-clear-code-pending">
                          {currentUnitSummary.label} の未クリア課題があと{' '}
                          {currentUnitSummary.totalCount - currentUnitSummary.clearedCount} 問あります（全問達成で提出用クリアコードが発行されます）。
                        </div>
                      )
                    )}

                    <div className="result-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          if (isLearning && hasVariants && isAllVariantsCleared) {
                            setPassedLearningVariants([]);
                            handleSelectLearningVariant(0, false);
                          } else {
                            resetBattleWith(currentPlayerBp, currentEnemyList);
                          }
                        }}
                      >
                        <RotateCcw size={15} /> {isLearning ? 'もう一度挑戦' : 'もう一度戦う'}
                      </button>
                      {isLearning &&
                        isMissionWin &&
                        !isAllVariantsCleared &&
                        nextUnpassedVarIdx >= 0 && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => handleSelectLearningVariant(nextUnpassedVarIdx, true)}
                          >
                            次パターンをテスト ({variants![nextUnpassedVarIdx].label}){' '}
                            <ChevronRight size={15} />
                          </button>
                        )}
                      {isLearning &&
                        isMissionWin &&
                        isAllVariantsCleared &&
                        learningIndex < LEARNING_MISSIONS.length - 1 && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => handleSelectLearning(learningIndex + 1)}
                          >
                            次のミッションへ <ChevronRight size={15} />
                          </button>
                        )}
                      {isLearning &&
                        isMissionWin &&
                        isAllVariantsCleared &&
                        learningIndex === LEARNING_MISSIONS.length - 1 && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => handleSelectTutorial(0)}
                          >
                            開発訓練へ進む <ChevronRight size={15} />
                          </button>
                        )}
                      {gameMode === 'tutorial' &&
                        isEliminationWin &&
                        tutorialIndex < TUTORIAL_STAGES.length - 1 && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => handleSelectTutorial(tutorialIndex + 1)}
                          >
                            次のステージへ <ChevronRight size={15} />
                          </button>
                        )}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Playback Controls Bar */}
          <div className="playback-bar">
            <div className="playback-left">
              <button
                type="button"
                className="btn-play"
                onClick={handleTogglePlay}
              >
                {isPlaying ? <Pause size={16} /> : <Play size={16} />}
                {isPlaying
                  ? '一時停止'
                  : battleState.status === 'finished'
                    ? gameMode === 'learning'
                      ? '再実行'
                      : '再戦スタート'
                    : gameMode === 'learning'
                      ? '実行スタート'
                      : 'バトル開始'}
              </button>

              <button
                type="button"
                className="btn-secondary"
                onClick={handleStepOnce}
                disabled={battleState.status === 'finished'}
                title="1 Tick (1/20秒) だけ進めてチップ実行を確認"
              >
                <SkipForward size={15} /> 1 Tick進む
              </button>

              <button
                type="button"
                className="btn-secondary"
                onClick={() => resetBattleWith(currentPlayerBp, currentEnemyList)}
                title="バトルを初期状態にリセット"
              >
                <RotateCcw size={15} /> リセット
              </button>
            </div>

            <div className="speed-controls">
              <Cpu size={14} />
              <span>再生速度:</span>
              {[
                { value: 0.25, label: 'slow' },
                { value: 0.5, label: 'normal' },
                { value: 1.0, label: 'high' },
                { value: 2.0, label: 'rapid' },
              ].map((spd) => (
                <button
                  key={spd.value}
                  type="button"
                  className={`spd-btn ${speedMultiplier === spd.value ? 'active' : ''}`}
                  onClick={() => setSpeedMultiplier(spd.value)}
                >
                  {spd.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      </main>

      {showShareModal && (
        <ShareModal
          playerBlueprint={playerBpForIo}
          enemyBlueprint={currentEnemyBp}
          onImportAsPlayer={(bp) => updatePlayerBlueprint(cloneBlueprint(bp), true)}
          onImportAsEnemy={(bp) => {
            setGameMode('free');
            handleSelectFreeEnemy(bp, 0);
          }}
          onAddAsEnemy={handleAddFreeEnemy}
          onAddMultipleEnemies={handleAddFreeEnemies}
          onAcceptChallenge={handleAcceptChallenge}
          onApplyRulePackage={handleApplyRulePackage}
          currentTestRule={currentTestRule}
          canAddEnemy={freeEnemies.length < maxEnemySlots}
          maxBattleTanks={maxBattleTanks}
          maxEnemySlots={maxEnemySlots}
          onClose={() => {
            setSavedTanksCount(loadSavedBlueprints().length);
            setShowShareModal(false);
          }}
        />
      )}
    </div>
  );
}

export default App;
