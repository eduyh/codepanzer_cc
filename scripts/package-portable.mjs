import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const assetsDir = path.join(distDir, 'assets');
const indexPath = path.join(distDir, 'index.html');
const battlefieldPath = path.join(distDir, 'battlefield.html');
const readmePath = path.join(distDir, 'README.txt');
const distTanksDir = path.join(distDir, 'tanks_sample');
const workspaceTanksDir = path.join(rootDir, 'tanks_sample');
const zipPath = path.join(rootDir, 'codepanzer-portable.zip');

if (!fs.existsSync(indexPath)) {
  throw new Error(`dist/index.html not found at ${indexPath}. Run npm run build first.`);
}

let html = fs.readFileSync(indexPath, 'utf8');
const assetFiles = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];

const cssFile = assetFiles.find((f) => f.endsWith('.css'));
const jsFile = assetFiles.find((f) => f.endsWith('.js'));

if (!jsFile) {
  throw new Error('Built JS asset not found in dist/assets');
}

if (cssFile) {
  const cssContent = fs.readFileSync(path.join(assetsDir, cssFile), 'utf8');
  const safeCss = cssContent.replace(/<\/style/gi, '<\\/style');
  const cssLinkRegex = new RegExp(
    `<link[^>]+href=["']\\.?\\/?assets\\/${cssFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`,
    'i'
  );
  if (cssLinkRegex.test(html)) {
    html = html.replace(cssLinkRegex, () => `<style>${safeCss}</style>`);
  } else {
    html = html.replace('</head>', () => `<style>${safeCss}</style>\n</head>`);
  }
}

const jsContent = fs.readFileSync(path.join(assetsDir, jsFile), 'utf8');
const safeJs = jsContent.replace(/<\/script/gi, '<\\/script');
const jsScriptRegex = new RegExp(
  `<script[^>]+src=["']\\.?\\/?assets\\/${jsFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>\\s*<\\/script>`,
  'i'
);

if (jsScriptRegex.test(html)) {
  // Move inline script to end of body so #root exists regardless of module/classic timing
  html = html.replace(jsScriptRegex, () => '');
  html = html.replace(
    '</body>',
    () => `<script type="module">${safeJs}</script>\n</body>`
  );
} else {
  throw new Error(`Could not locate script tag for ${jsFile} in dist/index.html`);
}

fs.writeFileSync(indexPath, html, 'utf8');

let battlefieldHtml = html.replace(/<html([^>]*)>/i, (_full, attrs) =>
  /data-app-mode/i.test(attrs) ? `<html${attrs}>` : `<html${attrs} data-app-mode="battlefield">`
);
battlefieldHtml = battlefieldHtml
  .replace(
    /<title>[^<]*<\/title>/i,
    '<title>CodePanzer.py - BATTLEFIELD | 大会・観戦アリーナ</title>'
  )
  .replace(/%2306b6d4/gi, '%23f59e0b')
  .replace(/%233b82f6/gi, '%23ef4444');
fs.writeFileSync(battlefieldPath, battlefieldHtml, 'utf8');

const readmeContent = `==================================================
  CodePanzer.py - Code Your Tank, Command the Arena. (配布用)
==================================================

■ 動作環境
  ・Windows / Mac 両対応
  ・Google Chrome / Microsoft Edge / Safari / Firefox などの Webブラウザ
  ※ Python や Node.js、追加ソフトのインストールは不要です。
  ※ インターネット接続がなくてもオフラインで動作します。

■ 起動方法
  1. この ZIP ファイルをフォルダに解凍（展開）してください。
  2. 用途に応じて解凍したフォルダ内のファイルを開いてください：
     ・index.html       … 課題学習・開発訓練・機体プログラミング画面
     ・battlefield.html … 複数機体読込・チャットログ一括取込・大人数大会（トーナメント/短縮リーグ）専用バトルフィールド画面
     （ダブルクリックすると自動的にブラウザが開き、ゲームが起動します）

■ フォルダ構成と機体・リプレイの整理
  ※ Webブラウザの仕様上、「保存」時に自動保存先フォルダを指定できないため、原則として
     OS の「ダウンロード」フォルダに保存されます。以下のフォルダは用途別の整理・保管用として
     ご活用ください（移動または「名前を付けて保存」で格納するとアップデートの引き継ぎも安全です）。
  ・tanks_sample/          … 付属サンプル戦車（全35機 / 更新時は最新版で上書きされます）
  ・tanks_user/            … ご自身で作成した戦車（.vstank.json / .py）の保管用
  ・tanks_import/          … 他人から受け取った戦車（.vstank.json / .py）の保管用
                               （サンプルやリプレイと分けているため全選択ドロップが安全です）
  ・tanks_import/replays/  … 試合リプレイファイル（.vsreplay.json）の保管用

■ 機体の保存と学内ツールでの共有方法（Ver 2.0）
  ・画面右上の「共有・読込」ボタン、またはエディタ・テストグラウンド上部の「読込」ボタンから操作できます。
  ・作成した戦車の保存：
    「.vstank.json ファイル保存」または「自機をブラウザに保存」
  ・メール・Slack・Teams 等での共有コード（外部サーバー不要）：
    - VST2-         : 通常シェアコード（自機読込・中身閲覧可 / チームタグ付与可）
    - VST2B-        : 対戦専用コード（読み取りガード付き / 対戦のみ許可・中身非公開）
    - VSR2-         : 大会ルール・環境設定の配布コード
    - VSC2-         : 挑戦状コード（1機または前衛＋後衛の2機ペア）
    - VSM2-         : 試合リプレイ完全再現コード（長文時は .vsreplay.json 保存）
    ※ 旧 Ver 1.x の「VST1-...」コードとも互換性があります。
  ・バトルフィールドでの一括回収・観戦：
    「テキスト一括取込」にチャットやメールのログ全文をそのまま貼り付けると、複数人分の戦車コード・
    チーム名タグ・重複整理を自動処理して大人数プールへ登録できます。試合後は VSM2- や
    「.vsreplay.json」ファイルを「🎬 リプレイ観戦」で読み込んで名勝負を完全再現できます。

■ 謝辞 (Acknowledgments)
  本作は、プログラミング戦車バトルの先駆作「Robocode」および
  グリッドチップ型思考設計ゲームの名作「Carnage Heart（カルネージハート）」から
  多大な着想と影響を受けて制作されました。両作品に深い感謝と敬意を表します。
`;

fs.writeFileSync(readmePath, '\uFEFF' + readmeContent, 'utf8');

async function exportTankPresetFiles() {
  const esbuildBin = path.join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild'
  );
  const presetsSrc = path.join(rootDir, 'src', 'data', 'presets.ts');
  const tmpBundle = path.join(os.tmpdir(), `codepanzer-presets-${process.pid}-${Date.now()}.mjs`);

  try {
    execFileSync(esbuildBin, [
      presetsSrc,
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${tmpBundle}`,
    ]);
    const mod = await import(pathToFileURL(tmpBundle).href);
    const list = [mod.DEFAULT_PLAYER_BLUEPRINT, ...(mod.PRESET_ENEMIES ?? [])].filter(Boolean);
    const fileNumbers = mod.PRESET_FILE_NUMBERS ?? {};

    for (const dir of [distTanksDir, workspaceTanksDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      list.forEach((bp, idx) => {
        const num = fileNumbers[bp.id] ?? idx;
        const prefix = String(num).padStart(2, '0');
        const safeName =
          String(bp.name || bp.id || 'tank')
            .replace(/[^\w\u3040-\u30ff\u4e00-\u9faf\uff10-\uff19-]+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_|_$/g, '') || 'tank';
        const gridSize = bp.program?.gridSize ?? 6;
        const fileName = `${prefix}_${safeName}_${gridSize}x${gridSize}.vstank.json`;
        fs.writeFileSync(path.join(dir, fileName), JSON.stringify(bp, null, 2), 'utf8');
      });
    }
    return list.length;
  } finally {
    if (fs.existsSync(tmpBundle)) {
      fs.unlinkSync(tmpBundle);
    }
  }
}

const FOLDER_READMES = [
  {
    segments: ['tanks_user'],
    content: `【tanks_user/ - 自作戦車の保管フォルダ】

ご自身で作成・書き出した戦車データ（.vstank.json / .py）を整理・保管するためのフォルダです。

※ Webブラウザの仕様上、アプリから「保存」ボタンを押したときは原則として
   OS の「ダウンロード」フォルダに保存されます。ダウンロードしたファイルをここへ
   移動（または保存時にこのフォルダを指定）しておくと、サンプル戦車や受領データと
   混ざらずに管理でき、新版 ZIP を上書き展開した際にも安全に引き継げます。
`,
  },
  {
    segments: ['tanks_import'],
    content: `【tanks_import/ - 外部・受領戦車の保管フォルダ】

クラスメイトや教員など、他者から受け取った戦車データ（.vstank.json / .py）を
保管するためのフォルダです。

・サンプル戦車（../tanks_sample/）やリプレイ（./replays/）とフォルダを分けているため、
  バトルフィールド画面へ戦車ファイルだけを全選択（Ctrl+A / Cmd+A）して
  ドラッグ＆ドロップする際も、他のファイルを誤って巻き込まずに読み込めます。
・リプレイファイル（.vsreplay.json）はサブフォルダ「replays/」へ整理してください。
`,
  },
  {
    segments: ['tanks_import', 'replays'],
    content: `【tanks_import/replays/ - 試合リプレイの保管フォルダ】

受け取ったリプレイファイルや保存したリプレイファイル（.vsreplay.json）を
整理・保管するためのフォルダです。

・バトルフィールド画面（battlefield.html）上部の「🎬 リプレイ観戦」ボタン、
  または画面へのドラッグ＆ドロップで読み込むと、当時のシード値・ルール・勝敗まで
  1Tick の狂いなく完全再現して観戦できます。
`,
  },
];

function prepareUserAndImportFolders() {
  // dist/ 側は配布用 ZIP にユーザー私物が入らないよう毎回クリーンに初期化
  for (const top of ['tanks_user', 'tanks_import']) {
    fs.rmSync(path.join(distDir, top), { recursive: true, force: true });
  }
  for (const item of FOLDER_READMES) {
    const distTargetDir = path.join(distDir, ...item.segments);
    fs.mkdirSync(distTargetDir, { recursive: true });
    fs.writeFileSync(path.join(distTargetDir, 'README.txt'), '\uFEFF' + item.content, 'utf8');

    // ワークスペース側は既存の個人ファイルを絶対に消さず、案内 README.txt のみ作成・更新
    const wsTargetDir = path.join(rootDir, ...item.segments);
    fs.mkdirSync(wsTargetDir, { recursive: true });
    fs.writeFileSync(path.join(wsTargetDir, 'README.txt'), '\uFEFF' + item.content, 'utf8');
  }
}

const exportedTankCount = await exportTankPresetFiles();
prepareUserAndImportFolders();

if (fs.existsSync(zipPath)) {
  fs.unlinkSync(zipPath);
}

execFileSync(
  'zip',
  ['-r', zipPath, 'index.html', 'battlefield.html', 'README.txt', 'tanks_sample', 'tanks_user', 'tanks_import'],
  {
    cwd: distDir,
    stdio: 'inherit',
  }
);

const htmlSizeKb = (fs.statSync(indexPath).size / 1024).toFixed(1);
const bfSizeKb = (fs.statSync(battlefieldPath).size / 1024).toFixed(1);
const zipSizeKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(`Portable index.html: ${htmlSizeKb} KB`);
console.log(`Portable battlefield.html: ${bfSizeKb} KB`);
console.log(`Exported ${exportedTankCount} tank files to tanks_sample/ and dist/tanks_sample/`);
console.log(`Created archive: ${zipPath} (${zipSizeKb} KB)`);
