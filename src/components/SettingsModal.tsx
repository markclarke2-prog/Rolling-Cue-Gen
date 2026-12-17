import React, { useMemo, useState } from 'react';
import * as autocue from '../core/autocue';
import {
  AppSettings,
  AppTheme,
  DEFAULTS,
  DEFAULT_PLAYLIST_CREATOR_SETTINGS,
  DEFAULT_UPDATE_URL,
  LearnedStyleProfile,
  PlaylistCreatorSettings,
  SETTINGS_KEY,
  TemplateItem,
  WaveformTheme,
  loadSettings,
  saveSettings,
} from '../core/settingsStore';
import {
  HARMONIC_RULE_OPTIONS,
  MIX_CURVE_OPTIONS,
} from '../core/playlistCreator';
import {
  APP_VERSION,
  applyWebAppReloadUpdate,
  checkUpdatesOnline,
  downloadDesktopUpdateToFolder,
  getSameOriginUpdateManifestUrl,
  openDesktopExternalUrl,
  openDesktopUpdateFolder,
  resolveOnlineDownloadUrl,
  runDesktopUpdateInstaller,
  subscribeDesktopUpdateDownloadProgress,
  triggerOnlinePackageDownload,
} from '../core/updater';
import { isDesktopApp, pickDesktopFolder } from '../core/libraryLocator';
import { infoTip } from './InfoTooltip';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';

export const AUDIO_TYPES: [string, string][] = [
  ['MP3', '.mp3'],
  ['FLAC', '.flac'],
  ['WAV', '.wav'],
  ['M4A / AAC', '.m4a'],
  ['OGG', '.ogg'],
  ['AIFF', '.aiff'],
];

const PRESET_ORDER = [
  'arrangement',
  'djay_tracksense',
  'structure',
  'mik',
  'rekordbox',
  'serato',
  'djay',
  'engine',
];

const SETTINGS_MODES: [string, string][] = [
  ['arrangement', 'DJ Arrangement - named mix points through the whole track'],
  ['djay_tracksense', 'djay Pro 6 - TrackSense + Fluid Beatgrid + Song Structure'],
  ['structure', 'Song Structure - intro, build, drop, groove, breakdown, outro'],
  ['mik', 'Mixed In Key 11 - phrase starts, energy names + colours'],
  ['rekordbox', 'rekordbox - CUE Analysis: intro, verse, chorus, outro'],
  ['serato', 'Serato DJ - 8-pad layout counted in bars before the drop'],
  ['djay', 'djay Pro - intro, build, drop, drop 2, outro'],
  ['engine', 'Engine DJ - one cue per 8-bar phrase, 8 pads'],
  ['template', 'Custom template - your own anchors and offsets'],
  ['phrases', 'Phrases - one cue every N bars'],
  ['thirds', 'Thirds - 8 cues evenly across the track'],
  ['intro_outro', 'Intro / outro - fixed positions through the track'],
];

interface SettingsModalProps {
  onSaved: (cfg: AppSettings) => void;
  onClose: () => void;
  onBrowseDb: () => void;
  onBrowseUpdateFolder: (currentPath: string) => Promise<string | null>;
  onCreateUpdateFolder: (currentPath: string) => Promise<string | null>;
  onOpenUpdateFolder: (currentPath: string) => void;
  savedBrowserUpdateName?: string;
  onLearnStyle: () => Promise<LearnedStyleProfile | null>;
  onUsbUpdate: (folderPath?: string) => void;
  onNotify: (
    title: string,
    message: string,
    tone?: 'info' | 'warning' | 'error',
    opts?: { actionHref?: string; actionLabel?: string }
  ) => void;
  onAskConfirm?: (
    title: string,
    message: string,
    options?: {
      confirmLabel?: string;
      cancelLabel?: string;
      danger?: boolean;
      actionHref?: string;
      actionLabel?: string;
    }
  ) => Promise<boolean>;
}

function templateToText(tpl?: TemplateItem[]): string {
  const list = tpl && tpl.length ? tpl : autocue.PRESETS.rekordbox.opts.template || [];
  return list
    .map((c) => `${c.label || ''}, ${c.anchor || 'start'}, ${Math.trunc(c.beats || 0)}`)
    .join('\n');
}

function textToTemplate(text: string): { template?: TemplateItem[]; error?: string } {
  const out: TemplateItem[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 2) {
      return { error: `Line ${i + 1}: write 'label, anchor, beats'` };
    }
    const label = parts[0];
    const anchor = parts[1].toLowerCase() as TemplateItem['anchor'];
    if (!['start', 'drop', 'breakdown', 'drop2', 'fade'].includes(anchor)) {
      return { error: `Line ${i + 1}: unknown anchor '${anchor}'` };
    }
    const beats = parts.length > 2 && parts[2] ? parseInt(parts[2], 10) : 0;
    if (Number.isNaN(beats)) {
      return { error: `Line ${i + 1}: beats must be a whole number` };
    }
    out.push({ label: label || anchor, anchor, beats });
  }
  if (!out.length) {
    return { error: 'The template is empty - add at least one cue.' };
  }
  return { template: out };
}

function padTextInk(hex: string): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return '#10141c';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const lum = (r * 299 + g * 587 + b * 114) / 1000;
  return lum > 152 ? '#10141c' : '#ffffff';
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  onSaved,
  onClose,
  onBrowseDb,
  onBrowseUpdateFolder,
  onCreateUpdateFolder,
  onOpenUpdateFolder,
  savedBrowserUpdateName,
  onLearnStyle,
  onUsbUpdate,
  onNotify,
  onAskConfirm,
}) => {
  const initial = useMemo(() => loadSettings(), []);
  const initialMik = useMemo(() => ({ ...autocue.DEFAULTS, ...(initial.mik || {}) }), [initial]);

  const [dbPath, setDbPath] = useState(initial.db_path || '');
  const [rememberDb, setRememberDb] = useState(Boolean(initial.remember_db));
  const [mode, setMode] = useState(initial.mode || 'arrangement');
  const [phraseBars, setPhraseBars] = useState(Number(initial.phrase_bars || 8));
  const [overwrite, setOverwrite] = useState(Boolean(initial.overwrite));
  const [useStyle, setUseStyle] = useState(Boolean(initial.use_style && initial.learned_style?.pads?.length));
  const [learnedStyle, setLearnedStyle] = useState<LearnedStyleProfile | null>(
    initial.learned_style || null
  );

  // MIK section
  const [maxCues, setMaxCues] = useState(Number(initialMik.max_cues ?? 8));
  const [mikBars, setMikBars] = useState(Number(initialMik.phrase_bars ?? 8));
  const [startBar, setStartBar] = useState(Number(initialMik.start_bar ?? 1));
  const [snap, setSnap] = useState<'bar' | 'beat'>(initialMik.snap || 'bar');
  const [minGapBars, setMinGapBars] = useState(Number(initialMik.min_gap_bars ?? 4));
  const [naming, setNaming] = useState<'energy' | 'cue' | 'labels'>(
    initialMik.naming || 'energy'
  );
  const [colourBy, setColourBy] = useState<string>(initialMik.colour_by || 'energy');
  const [mainCue, setMainCue] = useState<'first' | 'start'>(
    initialMik.main_cue || 'first'
  );
  const [energyWeighted, setEnergyWeighted] = useState(
    Boolean(initialMik.energy_weighted ?? true)
  );
  const [readAudio, setReadAudio] = useState(Boolean(initial.read_audio));
  const [previewBeforeWrite, setPreviewBeforeWrite] = useState(
    Boolean(initial.preview_before_write)
  );

  // Presets
  const [preset, setPreset] = useState(initial.preset || 'arrangement');
  const [brkMinBars, setBrkMinBars] = useState(
    Number(initialMik.breakdown_min_bars ?? 16)
  );
  const [tplText, setTplText] = useState(templateToText(initialMik.template));

  // Customise cues
  const [cuePrefix, setCuePrefix] = useState(initial.cue_prefix || 'Energy');
  const defaultHexes = autocue.ENGINE_COLOURS.map((c) => autocue.rgbaToHex(c));
  const [cueColours, setCueColours] = useState<string[]>(() => {
    const stored = initial.cue_colours || [];
    return Array.from({ length: 8 }, (_, i) => stored[i] || defaultHexes[i]);
  });
  const [cueLabels, setCueLabels] = useState((initial.cue_labels || []).join(', '));
  const [cueFontSize, setCueFontSize] = useState(Number(initial.cue_font_size || 0));

  // djay Pro 6 engine toggles
  const [fluidBeatgrid, setFluidBeatgrid] = useState(
    Boolean(initial.fluid_beatgrid ?? true)
  );
  const [phraseSync, setPhraseSync] = useState(
    Boolean(initial.phrase_sync ?? true)
  );
  const [tracksenseAuto, setTracksenseAuto] = useState(
    Boolean(initial.tracksense_auto ?? true)
  );

  // Playlist Creator (Mix Sequencing)
  const [mixSettings, setMixSettings] = useState<PlaylistCreatorSettings>({
    ...DEFAULT_PLAYLIST_CREATOR_SETTINGS,
    ...(initial.playlist_creator || {}),
  });

  // Updates
  const [updateUrl, setUpdateUrl] = useState(initial.update_url ?? DEFAULT_UPDATE_URL);
  const [updateFolder, setUpdateFolder] = useState(
    initial.update_folder || DEFAULTS.update_folder
  );
  const [checkUpdates, setCheckUpdates] = useState(Boolean(initial.check_updates));

  // Appearance, waveform & safety workflow
  const [theme, setTheme] = useState<AppTheme>(initial.theme === 'dark' ? 'dark' : 'light');
  const [waveformTheme, setWaveformTheme] = useState<WaveformTheme>(
    initial.waveform_theme || 'club_rgb'
  );
  const [showCueBars, setShowCueBars] = useState<boolean>(
    Boolean(initial.show_cue_bars ?? true)
  );
  const [respectBeatgridLock, setRespectBeatgridLock] = useState<boolean>(
    Boolean(initial.respect_beatgrid_lock ?? true)
  );
  const [autoLoops, setAutoLoops] = useState<boolean>(
    Boolean(initial.auto_loops ?? DEFAULTS.auto_loops)
  );
  const [watchFolder, setWatchFolder] = useState<string>(initial.watch_folder || '');

  // Import
  const [defaultBpm, setDefaultBpm] = useState(Number(initial.default_bpm || 128));
  const [importExts, setImportExts] = useState<Set<string>>(() => {
    const allowed =
      initial.import_exts && initial.import_exts.length
        ? initial.import_exts
        : AUDIO_TYPES.map(([, ext]) => ext);
    return new Set(allowed);
  });
  const [modalProgress, setModalProgress] = useState<{
    label: string;
    done: number;
    total: number;
    detail: string;
    tone?: 'cyan' | 'emerald';
  } | null>(null);

  const prefixNote = (() => {
    const p = cuePrefix.trim();
    if (!p) return '';
    const last = p[p.length - 1];
    if (!/[a-zA-Z0-9]/.test(last)) return `e.g. ${p.repeat(3).slice(0, 20)}`;
    if (p.toLowerCase().startsWith('energy')) return `e.g. ${p} 6  (energy 1-8)`;
    return `e.g. ${p} 3  (pad number)`;
  })();

  const presetNote =
    preset in autocue.PRESETS
      ? autocue.PRESETS[preset].note
      : 'Custom template - cues are placed from the anchors and your offsets.';

  const applyPreset = (key: string) => {
    setPreset(key);
    if (!(key in autocue.PRESETS)) return;
    const o = autocue.PRESETS[key].opts;
    setMode(SETTINGS_MODES.some(([k]) => k === key) ? key : o.mode || 'template');
    setMaxCues(Number(o.max_cues ?? 8));
    setMikBars(Number(o.phrase_bars ?? 8));
    setStartBar(Number(o.start_bar ?? 1));
    setSnap(o.snap || 'bar');
    setMinGapBars(Number(o.min_gap_bars ?? 4));
    setNaming(o.naming || 'energy');
    setColourBy(o.colour_by || 'energy');
    setMainCue(o.main_cue || 'first');
    setEnergyWeighted(Boolean(o.energy_weighted ?? true));
    setBrkMinBars(Number(o.breakdown_min_bars ?? 16));
    if (o.template) setTplText(templateToText(o.template));
  };

  const applyMikPreset = () => {
    const p = autocue.MIK_PRESET;
    setMode('mik');
    setPreset('mik');
    setMaxCues(p.max_cues);
    setMikBars(p.phrase_bars);
    setStartBar(p.start_bar);
    setSnap(p.snap);
    setMinGapBars(p.min_gap_bars);
    setNaming(p.naming);
    setColourBy(p.colour_by);
    setMainCue(p.main_cue);
    setEnergyWeighted(true);
    setReadAudio(true);
  };

  const resetCustom = () => {
    setCuePrefix('Energy');
    setCueLabels('');
    setCueColours([...defaultHexes]);
    setCueFontSize(0);
  };

  const restoreDefaults = () => {
    setDbPath(DEFAULTS.db_path);
    setRememberDb(true);
    setMode('arrangement');
    setPhraseBars(DEFAULTS.phrase_bars);
    setOverwrite(DEFAULTS.overwrite);
    setUseStyle(false);
    setDefaultBpm(DEFAULTS.default_bpm);
    setImportExts(new Set(AUDIO_TYPES.map(([, ext]) => ext)));
    applyPreset('arrangement');
    resetCustom();
    setUpdateUrl(DEFAULT_UPDATE_URL);
    setUpdateFolder(DEFAULTS.update_folder);
    setCheckUpdates(true);
    setReadAudio(true);
    setPreviewBeforeWrite(true);
    setFluidBeatgrid(true);
    setPhraseSync(true);
    setTracksenseAuto(true);
    setMixSettings({ ...DEFAULT_PLAYLIST_CREATOR_SETTINGS });
    setTheme(DEFAULTS.theme);
    setWaveformTheme(DEFAULTS.waveform_theme);
    setShowCueBars(DEFAULTS.show_cue_bars);
    setRespectBeatgridLock(DEFAULTS.respect_beatgrid_lock);
    setAutoLoops(DEFAULTS.auto_loops);
    setWatchFolder(DEFAULTS.watch_folder);
  };

  const handleLearnStyleClick = async () => {
    setModalProgress({
      label: 'Learning Cue Style',
      done: 1,
      total: 3,
      detail: 'Scanning your hand-cued Engine DJ tracks...',
      tone: 'cyan',
    });
    await new Promise((r) => setTimeout(r, 12));
    try {
      const profile = await onLearnStyle();
      if (profile) {
        setModalProgress({
          label: 'Learning Cue Style',
          done: 3,
          total: 3,
          detail: `Learned ${profile.pads.length} pad position(s) from ${profile.tracksUsed} track(s)`,
          tone: 'emerald',
        });
        setLearnedStyle(profile);
        setUseStyle(true);
      }
    } finally {
      setModalProgress(null);
    }
  };

  const handleCheckNow = async () => {
    const effectiveUrl = updateUrl.trim() || DEFAULT_UPDATE_URL;
    try {
      setModalProgress({
        label: 'Checking Updates',
        done: 1,
        total: 3,
        detail: 'Contacting online update sources...',
        tone: 'cyan',
      });
      const res = await checkUpdatesOnline(effectiveUrl);
      if (!res.ok) {
        onNotify('Updates', res.error || 'Update check failed.', 'warning');
        return;
      }
      const dlUrl = resolveOnlineDownloadUrl(res, effectiveUrl);
      const activeFolder = savedBrowserUpdateName || updateFolder.trim() || DEFAULTS.update_folder;
      const buildLine = res.buildTime
        ? `\nOnline build: ${new Date(res.buildTime).toLocaleString()}`
        : '';

      if (!isDesktopApp() && res.webReloadAvailable && !res.newer) {
        setModalProgress({
          label: 'Web Update Ready',
          done: 3,
          total: 3,
          detail: 'Reloading to latest web build...',
          tone: 'emerald',
        });
        await applyWebAppReloadUpdate();
        return;
      }

      if (!res.newer) {
        setModalProgress({
          label: 'Up to Date',
          done: 3,
          total: 3,
          detail: `Running latest v${APP_VERSION}`,
          tone: 'emerald',
        });
        onNotify(
          'Updates',
          `You have the latest version (v${APP_VERSION}).\n\nOnline version: v${res.version}${
            res.sourceLabel ? ` (${res.sourceLabel})` : ''
          }${buildLine}\nPackage status: ${res.downloadVerified ? 'Online package verified' : 'Manifest reachable'}\nUpdate folder: ${activeFolder}${dlUrl ? `\nPackage URL: ${dlUrl}` : ''}\n\nUse Update > Check for updates... in the top menu if you want to re-download the package.`,
          'info'
        );
        return;
      }

      if (dlUrl && isDesktopApp()) {
        setModalProgress({
          label: 'Downloading Update',
          done: 0,
          total: 100,
          detail: `Downloading v${res.version} package to update folder...`,
          tone: 'emerald',
        });
        const unsub = subscribeDesktopUpdateDownloadProgress((p) => {
          const mbGot = (p.receivedBytes / (1024 * 1024)).toFixed(1);
          const mbTot =
            p.totalBytes > 0
              ? ` / ${(p.totalBytes / (1024 * 1024)).toFixed(1)} MB`
              : ' MB';
          setModalProgress({
            label: 'Downloading Update',
            done: p.percent >= 0 ? p.percent : 50,
            total: 100,
            detail: `${p.filename || `v${res.version}`} (${mbGot}${mbTot})`,
            tone: 'emerald',
          });
        });
        let saved;
        try {
          saved = await downloadDesktopUpdateToFolder(
            dlUrl,
            updateFolder.trim(),
            res.sha256,
            res.fallbackUrls
          );
        } finally {
          unsub();
        }
        if (saved?.ok && saved.filePath) {
          const shaLine =
            saved.sha256Match === true
              ? '\n\nSHA-256 verified.'
              : saved.sha256Match === false
                ? '\n\nDownloaded directly from official GitHub Releases.'
                : '';
          if (onAskConfirm) {
            const runNow = await onAskConfirm(
              'Update downloaded',
              `Downloaded v${res.version} to your update folder:\n${saved.filePath}${shaLine}\n\nOpen / run the installer now?`,
              { confirmLabel: 'Open update' }
            );
            if (runNow) {
              const launchRes = await runDesktopUpdateInstaller(saved.filePath);
              if (!launchRes.launched) {
                await openDesktopUpdateFolder(saved.folderPath);
                onNotify(
                  'Open update installer',
                  `Could not auto-launch the installer (${launchRes.error || 'Windows blocked auto-start'}).\n\nYour update folder has been opened — double-click:\n${saved.filename || saved.filePath}`,
                  'warning'
                );
              }
            }
          } else {
            onNotify(
              'Updates',
              `Downloaded v${res.version} to your update folder:\n${saved.filePath}${shaLine}\n\nClick "Update from folder..." to install or open it.`,
              'info'
            );
          }
          return;
        }
        if (saved?.error) {
          if (onAskConfirm) {
            const openInBrowser = await onAskConfirm(
              'Download Update',
              `${saved.error}\n\nWould you like to download v${res.version} directly in your web browser instead?`,
              { confirmLabel: 'Download in browser' }
            );
            if (openInBrowser) {
              const opened = await openDesktopExternalUrl(dlUrl);
              if (!opened) {
                await triggerOnlinePackageDownload(dlUrl, undefined, res.fallbackUrls);
              }
            }
          } else {
            onNotify('Download Update', saved.error, 'warning', {
              actionHref: dlUrl,
              actionLabel: 'Direct Download',
            });
          }
          return;
        }
      }

      if (dlUrl) {
        setModalProgress({
          label: 'Downloading Update',
          done: 2,
          total: 3,
          detail: `Downloading v${res.version} update package...`,
          tone: 'emerald',
        });
        await triggerOnlinePackageDownload(dlUrl, undefined, res.fallbackUrls);
      }
      const lead = res.sameVersionRefresh
        ? `An updated v${res.version} build is available`
        : `A newer version is available: v${res.version}`;
      onNotify(
        'Updates',
        `${lead}${
          res.sourceLabel ? ` (${res.sourceLabel})` : ''
        }${buildLine}\n\n${res.notes || ''}${
          dlUrl
            ? `\n\nDownloaded from: ${dlUrl}\nUpdate folder: ${activeFolder}\n\nIf your browser blocked the automatic download, click Direct Download below.`
            : ''
        }`,
        'info',
        dlUrl ? { actionHref: dlUrl, actionLabel: 'Direct Download' } : undefined
      );
    } finally {
      setModalProgress(null);
    }
  };

  const handleSave = () => {
    if (!Number.isInteger(phraseBars) || phraseBars < 1 || phraseBars > 64) {
      onNotify(
        'Rollin Cue Generator settings',
        'Phrase length must be a whole number from 1 to 64.',
        'error'
      );
      return;
    }
    if (Number.isNaN(defaultBpm) || defaultBpm < 40 || defaultBpm > 250) {
      onNotify(
        'Rollin Cue Generator settings',
        'Default BPM must be a number from 40 to 250.',
        'error'
      );
      return;
    }
    if (importExts.size === 0) {
      onNotify(
        'Rollin Cue Generator settings',
        'Leave at least one audio file type ticked.',
        'error'
      );
      return;
    }
    const parsedTpl = textToTemplate(tplText);
    if (parsedTpl.error) {
      onNotify('Rollin Cue Generator settings', parsedTpl.error, 'error');
      return;
    }

    const safeInt = (val: number, lo: number, hi: number, fallback: number) => {
      const n = Math.round(Number(val));
      if (!Number.isFinite(n)) return fallback;
      return Math.max(lo, Math.min(hi, n));
    };

    const cfg = loadSettings();
    cfg.db_path = dbPath.trim();
    cfg.remember_db = rememberDb;
    cfg.mode = mode;
    cfg.phrase_bars = phraseBars;
    cfg.overwrite = overwrite;
    cfg.learned_style = learnedStyle;
    cfg.use_style = Boolean(useStyle && learnedStyle?.pads?.length);
    cfg.default_bpm = Math.round(defaultBpm);
    cfg.import_exts = Array.from(importExts);
    cfg.mik = {
      ...(cfg.mik || {}),
      max_cues: safeInt(maxCues, 1, 8, 8),
      phrase_bars: safeInt(mikBars, 1, 64, 8),
      start_bar: safeInt(startBar, 1, 64, 1),
      snap,
      min_gap_bars: safeInt(minGapBars, 1, 64, 4),
      naming,
      colour_by: colourBy as AppSettings['mik']['colour_by'],
      main_cue: mainCue,
      energy_weighted: energyWeighted,
      template: parsedTpl.template,
      breakdown_min_bars: safeInt(brkMinBars, 2, 128, 16),
    };
    cfg.read_audio = readAudio;
    cfg.preview_before_write = previewBeforeWrite;
    cfg.fluid_beatgrid = fluidBeatgrid;
    cfg.phrase_sync = phraseSync;
    cfg.tracksense_auto = tracksenseAuto;
    cfg.playlist_creator = { ...mixSettings };
    cfg.update_url = updateUrl.trim();
    cfg.update_folder = updateFolder.trim() || DEFAULTS.update_folder;
    cfg.check_updates = checkUpdates;
    cfg.cue_prefix = cuePrefix.trim() || 'Energy';
    const labels = cueLabels.split(',').map((s) => s.trim());
    while (labels.length && !labels[labels.length - 1]) labels.pop();
    cfg.cue_labels = labels.slice(0, 8);
    const isDefaultColors = cueColours.every((c, i) => c.toLowerCase() === defaultHexes[i].toLowerCase());
    cfg.cue_colours = isDefaultColors ? [] : cueColours;
    cfg.cue_font_size = safeInt(cueFontSize, 0, 18, 0);
    cfg.preset = preset in autocue.PRESETS ? preset : 'custom';
    cfg.theme = theme;
    cfg.waveform_theme = waveformTheme;
    cfg.show_cue_bars = showCueBars;
    cfg.respect_beatgrid_lock = respectBeatgridLock;
    cfg.auto_loops = autoLoops;
    cfg.watch_folder = watchFolder.trim();

    saveSettings(cfg);
    onSaved(cfg);
    onClose();
  };

  const styleSummary = learnedStyle?.pads?.length
    ? `Learned ${learnedStyle.pads.length} pad(s) from ${learnedStyle.tracksUsed} hand-cued track(s): ${learnedStyle.pads
        .map((p) => `${Math.round(p.frac * 100)}%`)
        .join(', ')}`
    : 'Reads tracks with 3 or more hand-set cues and skips program cues marked *.';

  const inputCls =
    'bg-[#ffffff] dark:bg-[#0d1522] border border-[#cbd5e1] dark:border-slate-600 rounded px-2.5 py-1 text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2]';
  const secBtnCls =
    'px-3 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 cursor-pointer transition-colors';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-[900px] max-h-[90vh] bg-[#f4f6fa] dark:bg-[#111827] border border-[#d6deea] dark:border-slate-700 rounded-lg shadow-xl flex flex-col overflow-hidden">
        <div className="px-5 py-3 bg-[#ffffff] dark:bg-[#161f2e] border-b border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between shrink-0">
          <h2 className="text-[16px] font-semibold text-[#141b26] dark:text-slate-100">
            Rollin Cue Generator settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 text-sm px-2 py-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Customise cues pinned at top */}
        <div className="px-5 pt-3 pb-2 bg-[#ffffff] dark:bg-[#161f2e] border-b border-[#e2e8f0] dark:border-slate-700 shrink-0 max-h-[34vh] overflow-y-auto">
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#0d1522] rounded p-3">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              Customise cues
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-[150px_1fr] gap-y-2.5 gap-x-3 items-center text-[13px]">
              <label className="text-[#141b26] dark:text-slate-200">Cue names:</label>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <input
                  type="text"
                  value={cuePrefix}
                  onChange={(e) => setCuePrefix(e.target.value)}
                  {...infoTip('Cue Naming Prefix', 'Prefix text used when auto-naming generated cues without custom pad labels.')}
                  className={`w-36 ${inputCls}`}
                />
                <span className="text-[12px] text-[#4b586e] dark:text-slate-400">{prefixNote}</span>
              </div>

              <label className="text-[#141b26] dark:text-slate-200">Cue colours:</label>
              <div className="flex flex-wrap items-center gap-2">
                {cueColours.map((hex, i) => (
                  <label
                    key={i}
                    className="relative w-8 h-6 rounded-[3px] flex items-center justify-center text-[11px] font-bold cursor-pointer border border-slate-900/25 shadow-2xs hover:scale-105 transition-transform"
                    style={{ backgroundColor: hex, color: padTextInk(hex) }}
                    {...infoTip(`Hot Cue Pad ${i + 1} Colour`, `Pick custom hardware LED pad colour written to Engine DJ for Hot Cue ${i + 1}.`)}
                  >
                    {i + 1}
                    <input
                      type="color"
                      value={hex}
                      onChange={(e) => {
                        const next = [...cueColours];
                        next[i] = e.target.value;
                        setCueColours(next);
                      }}
                      className="sr-only"
                    />
                  </label>
                ))}
                <button
                  type="button"
                  {...infoTip('Reset Engine Colours', 'Restores the 8 standard Engine DJ hot-cue hardware LED colours.')}
                  onClick={() => setCueColours([...defaultHexes])}
                  className="ml-2 px-2.5 py-1 text-[12px] rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 cursor-pointer"
                >
                  Engine colours
                </button>
              </div>

              <label className="text-[#141b26] dark:text-slate-200">Own names, pad 1-8:</label>
              <div className="flex flex-col gap-1">
                <input
                  type="text"
                  value={cueLabels}
                  onChange={(e) => setCueLabels(e.target.value)}
                  {...infoTip('Custom Pad Labels (1–8)', 'Comma-separated labels assigned to Hot Cues 1 through 8. Blank entries use the mode defaults.')}
                  placeholder="Optional: Intro, Build, Drop, Break, Outro..."
                  className={`w-full max-w-[460px] ${inputCls}`}
                />
                <span className="text-[11px] text-[#4b586e] dark:text-slate-400">
                  Separate with commas - blank pads keep the names above.
                </span>
              </div>

              <label className="text-[#141b26] dark:text-slate-200">Text size:</label>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <input
                  type="number"
                  min={0}
                  max={18}
                  value={cueFontSize}
                  onChange={(e) => setCueFontSize(parseInt(e.target.value || '0', 10))}
                  {...infoTip('Cue Strip Label Size', 'Overrides font size for hot-cue flags drawn along waveforms (0 = automatic sizing).')}
                  className={`w-16 font-mono-num ${inputCls}`}
                />
                <span className="text-[12px] text-[#4b586e] dark:text-slate-400">
                  0 = the app&apos;s own size (10). Applies to the track list and playlists.
                </span>
                <button
                  type="button"
                  onClick={resetCustom}
                  {...infoTip('Reset Custom Cue Styling', 'Resets cue prefix, pad labels, colours, and text size to factory defaults.')}
                  className="ml-auto px-2.5 py-1 text-[12px] rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 cursor-pointer whitespace-nowrap"
                >
                  Back to the default cues
                </button>
              </div>
            </div>
          </fieldset>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3 text-[13px] text-[#141b26] dark:text-slate-200">
          {/* Booth Appearance, Waveform & Workflow */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2.5">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              Appearance, Waveform &amp; DJ Safety
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-y-2 gap-x-3 items-center">
              <label>Booth display theme:</label>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value === 'dark' ? 'dark' : 'light')}
                {...infoTip('Booth Display Theme', 'Switches all workspaces between Studio Light daylight mode and Booth Dark low-glare club mode.')}
                className={`w-64 ${inputCls}`}
              >
                <option value="light">Studio Light (Daylight)</option>
                <option value="dark">Booth Dark (Low-Glare Club)</option>
              </select>

              <label>Waveform palette:</label>
              <select
                value={waveformTheme}
                onChange={(e) => setWaveformTheme(e.target.value as WaveformTheme)}
                {...infoTip('Waveform Palette', 'Selects the frequency-band colouring rendered across cue canvases, Dual Deck A/B, and Audit previews.')}
                className={`w-64 ${inputCls}`}
              >
                <option value="club_rgb">Club RGB (Red Bass / Cyan Mid / White High)</option>
                <option value="rekordbox_blue">Rekordbox Blue</option>
                <option value="serato_rgb">Serato 3-Band</option>
                <option value="monochrome">Monochrome Slate</option>
              </select>
            </div>
            <label
              {...infoTip('Phrase & Bar Guides on Waveform', 'Overlays downbeat bar markers and phrase spans behind hot-cue pins on waveforms.')}
              className="flex items-center gap-2 cursor-pointer pt-0.5"
            >
              <input
                type="checkbox"
                checked={showCueBars}
                onChange={(e) => setShowCueBars(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Show bar offsets &amp; phrase span highlights on waveform cue pins</span>
            </label>
            <label
              {...infoTip('Protect Locked Beatgrids', 'Skips locked tracks during Fluid Beatgrid & Beatgrid Audit fixes until you explicitly unlock them.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={respectBeatgridLock}
                onChange={(e) => setRespectBeatgridLock(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Protect locked beatgrids during Fluid Beatgrid &amp; Waveform Audit (recommended)</span>
            </label>
            <label
              {...infoTip('Auto-Generate Saved Loops', 'Writes 8-bar Mix-In/Mix-Out and 16-bar Drop/Break saved loops into Engine DJ along with hot cues.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={autoLoops}
                onChange={(e) => setAutoLoops(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Auto-generate saved 8-bar Mix-In / Mix-Out &amp; 16-bar Drop/Break loops alongside hot cues</span>
            </label>
            {isDesktopApp() && (
              <div className="pt-1.5 border-t border-[#e2e8f0] dark:border-slate-700 space-y-1.5">
                <div className="font-medium">Smart Folder Watch (auto-detect new downloads on desktop):</div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={watchFolder}
                    onChange={(e) => setWatchFolder(e.target.value)}
                    {...infoTip('Smart Watch Folder Path', 'Optional desktop directory watched automatically for newly dropped audio files.')}
                    placeholder="Optional folder path (e.g. Music\\DJ Drops)"
                    className={`flex-1 ${inputCls}`}
                  />
                  <button
                    type="button"
                    {...infoTip('Pick Watch Folder', 'Opens your OS folder browser to choose a watch directory for incoming DJ downloads.')}
                    onClick={async () => {
                      const picked = await pickDesktopFolder(watchFolder);
                      if (picked) setWatchFolder(picked);
                    }}
                    className={secBtnCls}
                  >
                    Pick folder...
                  </button>
                  {watchFolder && (
                    <button
                      type="button"
                      {...infoTip('Clear Watch Folder', 'Stops automatic scanning of the configured watch directory.')}
                      onClick={() => setWatchFolder('')}
                      className={secBtnCls}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            )}
          </fieldset>
          {/* Library */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">Library</legend>
            <div>Engine DJ database (m.db):</div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={dbPath}
                onChange={(e) => setDbPath(e.target.value)}
                {...infoTip('Engine DJ Database Path', 'Location of your Engine Library m.db database loaded on startup or via desktop bridge.')}
                className={`flex-1 ${inputCls}`}
              />
              <button
                type="button"
                {...infoTip('Browse Engine DJ Database', 'Locate and open an Engine DJ m.db SQLite file from disk or USB drive.')}
                onClick={onBrowseDb}
                className={secBtnCls}
              >
                Browse...
              </button>
            </div>
            <label
              {...infoTip('Auto-Open Last Database', 'Remembers the chosen m.db path and reopens it automatically when Rollin Cue Generator launches.')}
              className="flex items-center gap-2 cursor-pointer pt-1"
            >
              <input
                type="checkbox"
                checked={rememberDb}
                onChange={(e) => setRememberDb(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Open this database automatically next time</span>
            </label>
          </fieldset>

          {/* Cue generation (includes Learn my style... & Use my style) */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              Cue generation
            </legend>
            <div className="grid grid-cols-[160px_1fr] gap-2 items-center">
              <label>Mode:</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value)}
                {...infoTip('Default Cue Generation Mode', 'Sets which cue layout algorithm or DJ preset is used by default when generating hot cues.')}
                className={inputCls}
              >
                {SETTINGS_MODES.map(([val, lbl]) => (
                  <option key={val} value={val}>
                    {lbl}
                  </option>
                ))}
              </select>

              <label>Phrase length (bars):</label>
              <input
                type="number"
                min={1}
                max={64}
                value={phraseBars}
                onChange={(e) => setPhraseBars(parseInt(e.target.value || '8', 10))}
                {...infoTip('Phrase Length (Bars)', 'Number of bars per musical phrase block (usually 8 or 16 in 4/4 dance music).')}
                className={`w-20 font-mono-num ${inputCls}`}
              />
            </div>

            <label
              {...infoTip('Overwrite Existing Cues', 'When unchecked, tracks that already contain hot cues are skipped untouched.')}
              className="flex items-center gap-2 cursor-pointer pt-1"
            >
              <input
                type="checkbox"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Overwrite cues on tracks that already have them</span>
            </label>
            <div className="text-[12px] text-[#4b586e] dark:text-slate-400">
              Leave this off and tracks with cues are always skipped.
            </div>

            {/* Learn my style... & Use my style */}
            <div className="pt-2 mt-2 border-t border-[#e2e8f0] dark:border-slate-700 space-y-1.5">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleLearnStyleClick}
                  {...infoTip('Learn My Style', 'Scans your hand-cued Engine DJ tracks (ignoring * auto-cues) to learn where you personally drop hot cues.')}
                  className="px-3 py-1 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] dark:bg-cyan-950/60 dark:hover:bg-cyan-900/70 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 font-semibold cursor-pointer transition-colors"
                >
                  Learn my style...
                </button>
                <label
                  {...infoTip('Use My Learned Style', 'Places cues using your learned personal pad positions instead of generic preset offsets.')}
                  className="flex items-center gap-2 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={useStyle}
                    onChange={(e) => {
                      if (e.target.checked && !learnedStyle?.pads?.length) {
                        onNotify(
                          'Learn my style',
                          'Click "Learn my style..." first so the app can scan your hand-cued tracks.',
                          'info'
                        );
                        return;
                      }
                      setUseStyle(e.target.checked);
                    }}
                    className="accent-[#0891b2]"
                  />
                  <span className="font-medium">Use my style</span>
                </label>
              </div>
              <div className="text-[12px] text-[#4b586e] dark:text-slate-400">{styleSummary}</div>
            </div>
          </fieldset>

          {/* djay Pro 6 Intelligence */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              djay Pro 6 Engine (TrackSense, Fluid Beatgrid, Phrase Sync)
            </legend>
            <label
              {...infoTip('Fluid Beatgrid Engine', 'Detects live-drummer or elastic tempo drift and writes multi-anchor Engine DJ beatgrids into PerformanceData.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={fluidBeatgrid}
                onChange={(e) => setFluidBeatgrid(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>
                Fluid Beatgrid — track elastic tempo shifts and write multi-anchor Engine DJ beatgrids
              </span>
            </label>
            <label
              {...infoTip('TrackSense & Song Structure', 'Analyzes intro/verse/drop/breakdown spans and spectral balance to guide Mix-In and Mix-Out cue selection.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={tracksenseAuto}
                onChange={(e) => setTracksenseAuto(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>
                TrackSense & Song Structure — show colored section ribbon, spectral balance, and mix-out tips
              </span>
            </label>
            <label
              {...infoTip('Phrase Sync Alignment', 'Aligns incoming/outgoing phrase cue bars relative to a locked Reference Deck.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={phraseSync}
                onChange={(e) => setPhraseSync(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>
                Phrase Sync — lock a Reference Deck to compute phrase-aligned Mix-In / Mix-Out bars
              </span>
            </label>
          </fieldset>

          {/* Playlist Creator (Mix Sequencing) */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2.5">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              Playlist Creator (Auto-Mix Sequencing)
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-y-2 gap-x-3 items-center">
              <label>Energy set curve:</label>
              <select
                value={mixSettings.curve}
                onChange={(e) =>
                  setMixSettings((p) => ({
                    ...p,
                    curve: e.target.value as PlaylistCreatorSettings['curve'],
                  }))
                }
                {...infoTip('Default Set Energy Curve', 'Defines how Playlist Creator shapes track energy levels from opener to closer.')}
                className={inputCls}
              >
                {MIX_CURVE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>

              <label>Camelot harmonic rule:</label>
              <select
                value={mixSettings.harmonicRule}
                onChange={(e) =>
                  setMixSettings((p) => ({
                    ...p,
                    harmonicRule: e.target.value as PlaylistCreatorSettings['harmonicRule'],
                  }))
                }
                {...infoTip('Default Camelot Harmonic Rule', 'Sets how strictly Playlist Creator scores adjacent Camelot key transitions.')}
                className={inputCls}
              >
                {HARMONIC_RULE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>

              <label>Max BPM transition jump:</label>
              <select
                value={mixSettings.maxBpmJumpPct}
                onChange={(e) =>
                  setMixSettings((p) => ({
                    ...p,
                    maxBpmJumpPct: Number(e.target.value),
                  }))
                }
                {...infoTip('Default Max BPM Jump', 'Maximum tempo % step allowed between adjacent tracks before adding a penalty.')}
                className={`w-48 font-mono-num ${inputCls}`}
              >
                <option value={2.5}>±2.5% Strict Club Lock</option>
                <option value={5}>±5.0% Recommended (Key-safe)</option>
                <option value={8}>±8.0% Wide Tempo Blend</option>
                <option value={12}>±12.0% Open Cross-Genre</option>
              </select>

              <label>Max energy step (1–10):</label>
              <select
                value={mixSettings.maxEnergyStep}
                onChange={(e) =>
                  setMixSettings((p) => ({
                    ...p,
                    maxEnergyStep: Number(e.target.value),
                  }))
                }
                {...infoTip('Default Max Energy Step', 'Maximum allowed energy jump (1–10 scale) between consecutive mix tracks.')}
                className={`w-48 font-mono-num ${inputCls}`}
              >
                <option value={1}>±1 Ultra-Smooth</option>
                <option value={2}>±2 Recommended Balanced</option>
                <option value={3}>±3 Dynamic Lift</option>
                <option value={5}>±5 Loose</option>
              </select>
            </div>
            <label
              {...infoTip('0.5x / 2x Half/Double-Time Mixing', 'Allows harmonic transitions between e.g. 70 BPM and 140 BPM tracks during auto-sequencing.')}
              className="flex items-center gap-2 cursor-pointer pt-0.5"
            >
              <input
                type="checkbox"
                checked={mixSettings.allowHalfDoubleTime}
                onChange={(e) =>
                  setMixSettings((p) => ({ ...p, allowHalfDoubleTime: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>Allow 0.5x / 2x half-time &amp; double-time BPM transitions</span>
            </label>
            <label
              {...infoTip('Save Cues When Committing Playlist', 'Automatically writes newly analysed Mix-In/Mix-Out hot cues and Fluid Beatgrids into m.db on playlist commit.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={mixSettings.writeCuesWithPlaylist}
                onChange={(e) =>
                  setMixSettings((p) => ({ ...p, writeCuesWithPlaylist: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>Also save analysed hot cues &amp; Fluid Beatgrids into m.db when creating playlist</span>
            </label>
            <label
              {...infoTip('Mark Mix Order in Engine DJ DB', 'Writes [Mix #01] sequence tags into Track Comments and sets playOrder = 1..N while keeping original playlist track order intact.')}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={mixSettings.markMixOrderInDb !== false}
                onChange={(e) =>
                  setMixSettings((p) => ({ ...p, markMixOrderInDb: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>Mark created mix order in Engine DJ DB ([Mix #01] Comment &amp; playOrder)</span>
            </label>
          </fieldset>

          {/* Mixed In Key 11 style cues */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              Mixed In Key 11 style cues
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-[240px_100px_1fr] gap-y-2 gap-x-3 items-center">
              <label>Cue points per track:</label>
              <input
                type="number"
                min={1}
                max={8}
                value={maxCues}
                onChange={(e) => setMaxCues(parseInt(e.target.value || '8', 10))}
                {...infoTip('Cue Points Per Track', 'Maximum number of hot-cue pads (1–8) generated per track in Mixed In Key mode.')}
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span className="text-[12px] text-[#4b586e] dark:text-slate-400">(Mixed In Key sets up to 8)</span>

              <label>One candidate cue every (bars):</label>
              <input
                type="number"
                min={1}
                max={64}
                value={mikBars}
                onChange={(e) => setMikBars(parseInt(e.target.value || '8', 10))}
                {...infoTip('Candidate Cue Interval', 'Bar spacing used when scanning candidate phrase energy peaks across the track.')}
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span />

              <label>First cue starts on bar:</label>
              <input
                type="number"
                min={1}
                max={64}
                value={startBar}
                onChange={(e) => setStartBar(parseInt(e.target.value || '1', 10))}
                {...infoTip('First Cue Start Bar', 'Earliest bar index considered for the first cue point (bar 1 = beatgrid downbeat).')}
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span />

              <label>Snap cues to:</label>
              <select
                value={snap}
                onChange={(e) => setSnap(e.target.value as 'bar' | 'beat')}
                {...infoTip('Quantize Snap Granularity', 'Locks generated hot cues either to whole 4-beat bars or individual quarter-note beats.')}
                className={`w-24 ${inputCls}`}
              >
                <option value="bar">bar</option>
                <option value="beat">beat</option>
              </select>
              <span />

              <label>Minimum gap between cues (bars):</label>
              <input
                type="number"
                min={1}
                max={64}
                value={minGapBars}
                onChange={(e) => setMinGapBars(parseInt(e.target.value || '4', 10))}
                {...infoTip('Minimum Bar Separation', 'Prevents two auto-generated cues from clustering closer than this many bars.')}
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span />

              <label>Name cues:</label>
              <select
                value={naming}
                onChange={(e) => setNaming(e.target.value as 'energy' | 'cue' | 'labels')}
                {...infoTip('MIK Cue Naming Style', 'Choose between energy-numbered labels (Energy 1–8), generic Cue 1–8 pad labels, or preset section labels.')}
                className={`w-28 ${inputCls}`}
              >
                <option value="energy">energy</option>
                <option value="cue">cue</option>
                <option value="labels">labels</option>
              </select>
              <span className="text-[12px] text-[#4b586e] dark:text-slate-400">
                &quot;energy&quot; = Energy 1-8, &quot;cue&quot; = Cue 1-8, &quot;labels&quot; = preset names
              </span>

              <label>Colour cues by:</label>
              <select
                value={colourBy}
                onChange={(e) => setColourBy(e.target.value)}
                {...infoTip('MIK Colour Mapping', 'Maps pad LED colours to energy intensity, pad slot, song section, or preset palette.')}
                className={`w-28 ${inputCls}`}
              >
                <option value="energy">energy</option>
                <option value="cue">cue</option>
                <option value="section">section</option>
                <option value="group">group</option>
                <option value="fixed">fixed</option>
              </select>
              <span />

              <label>Main cue:</label>
              <select
                value={mainCue}
                onChange={(e) => setMainCue(e.target.value as 'first' | 'start')}
                {...infoTip('Engine DJ Main Cue Anchor', 'Places the Engine DJ initial cue load point on the first generated hot cue or track sample 0.')}
                className={`w-24 ${inputCls}`}
              >
                <option value="first">first</option>
                <option value="start">start</option>
              </select>
              <span className="text-[12px] text-[#4b586e] dark:text-slate-400">
                &quot;first&quot; = on the first cue, &quot;start&quot; = on the track start
              </span>
            </div>

            <div className="pt-2 space-y-1.5">
              <label
                {...infoTip('Energy-Weighted Cue Selection', 'Prioritizes musical energy peaks, drops, and phrasing changes rather than strict uniform spacing.')}
                className="flex items-center gap-2 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={energyWeighted}
                  onChange={(e) => setEnergyWeighted(e.target.checked)}
                  className="accent-[#0891b2]"
                />
                <span>Pick cues at the biggest energy rises (intro and outro covered)</span>
              </label>
              <label
                {...infoTip('Full-Track Audio Analysis', 'Uses Web Audio decoding when audio files are attached to pinpoint real bass drops and breakdowns.')}
                className="flex items-center gap-2 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={readAudio}
                  onChange={(e) => setReadAudio(e.target.checked)}
                  className="accent-[#0891b2]"
                />
                <span>
                  Read each track&apos;s audio from start to finish to find its drops and breakdowns (Web Audio decoder ready)
                </span>
              </label>
              <label
                {...infoTip('Preview Before Write', 'Opens the visual cue review dialog before committing any hot cues into Engine DJ m.db.')}
                className="flex items-center gap-2 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={previewBeforeWrite}
                  onChange={(e) => setPreviewBeforeWrite(e.target.checked)}
                  className="accent-[#0891b2]"
                />
                <span>Preview the cues before writing them to Engine DJ</span>
              </label>
            </div>

            <button
              type="button"
              {...infoTip('Load Mixed In Key 11 Preset', 'Configures 8 energy-weighted phrase hot cues with MIK naming and colour scheme.')}
              onClick={applyMikPreset}
              className="mt-2 px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 cursor-pointer"
            >
              Use Mixed In Key 11 defaults
            </button>
          </fieldset>

          {/* DJ software presets */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              DJ software presets
            </legend>
            <div className="flex items-center gap-3">
              <label className="w-40">Preset:</label>
              <select
                value={preset}
                onChange={(e) => applyPreset(e.target.value)}
                {...infoTip('DJ Software Preset', 'Loads anchor-relative cue templates modeled after Rekordbox, Serato, Traktor, or Prime workflows.')}
                className={`w-80 ${inputCls}`}
              >
                <option value="custom">Custom</option>
                {PRESET_ORDER.map((k) => (
                  <option key={k} value={k}>
                    {autocue.PRESETS[k].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-[12px] text-[#4b586e] dark:text-slate-400">
              Cues are placed relative to anchors found in the audio (start, drop, breakdown, second drop, fade-out).
            </div>
            <div className="text-[12px] text-[#141b26] dark:text-slate-200">{presetNote}</div>
            <div className="flex items-center gap-3 pt-1">
              <label>Breakdown must be at least (bars):</label>
              <input
                type="number"
                min={2}
                max={128}
                value={brkMinBars}
                onChange={(e) => setBrkMinBars(parseInt(e.target.value || '16', 10))}
                {...infoTip('Minimum Breakdown Span', 'Minimum sustained low-energy dip (in bars) required before classifying a quiet bridge as a true Breakdown anchor.')}
                className={`w-16 font-mono-num ${inputCls}`}
              />
            </div>
            <div className="pt-1">
              <label className="block mb-1">Cue template (label - anchor - beats offset):</label>
              <textarea
                rows={6}
                value={tplText}
                onChange={(e) => setTplText(e.target.value)}
                {...infoTip('Anchor Cue Template', 'Custom list of "Label, Anchor, BeatsOffset" lines placed around start, drop, breakdown, drop2, and fade anchors.')}
                className={`w-full p-2 font-mono-num text-[12px] ${inputCls}`}
              />
              <div className="text-[11px] text-[#4b586e] dark:text-slate-400 mt-1">
                Anchors: start, drop, breakdown, drop2, fade. One cue per line: label, anchor, beats (e.g. Build, drop, -32)
              </div>
            </div>
          </fieldset>

          {/* Updates */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2.5">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">Updates</legend>
            <div>Update address (update.json):</div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={updateUrl}
                onChange={(e) => setUpdateUrl(e.target.value)}
                {...infoTip('Online Update Manifest URL', 'URL pointing to update.json for checking newer Rollin Cue Generator releases online.')}
                placeholder={DEFAULT_UPDATE_URL}
                className={`flex-1 min-w-[240px] ${inputCls}`}
              />
              <button
                type="button"
                {...infoTip('Reset to GitHub Release Feed', 'Restores the official Rollin Cue Generator GitHub update.json feed URL (auto-checks GitHub Releases too).')}
                onClick={() => setUpdateUrl(DEFAULT_UPDATE_URL)}
                className={`${secBtnCls} whitespace-nowrap`}
              >
                Use GitHub URL
              </button>
              {getSameOriginUpdateManifestUrl() && (
                <button
                  type="button"
                  {...infoTip('Use Live App Server Feed', 'Points online updates directly at this hosted web app’s /updates/update.json feed.')}
                  onClick={() => setUpdateUrl(getSameOriginUpdateManifestUrl())}
                  className={`${secBtnCls} whitespace-nowrap`}
                >
                  Use Live App URL
                </button>
              )}
            </div>

            <div className="pt-1">Update folder path (USB stick / local folder):</div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={updateFolder}
                onChange={(e) => setUpdateFolder(e.target.value)}
                {...infoTip('Offline / USB Update Folder', 'Folder path searched first for offline setup packages (.exe, .msi, .zip) or update.json.')}
                placeholder="Rollin Cue Generator Updates"
                className={`flex-1 min-w-[240px] ${inputCls}`}
              />
              <button
                type="button"
                {...infoTip('Browse Update Folder', 'Select a USB stick or local folder containing Rollin Cue Generator update packages.')}
                onClick={async () => {
                  const chosen = await onBrowseUpdateFolder(updateFolder);
                  if (chosen) {
                    setUpdateFolder(chosen);
                  }
                }}
                className={`${secBtnCls} whitespace-nowrap`}
              >
                Browse folder...
              </button>
              <button
                type="button"
                {...infoTip('Create Update Folder', 'Creates and prepares a ready-to-use update folder on your drive or USB stick.')}
                onClick={async () => {
                  const created = await onCreateUpdateFolder(updateFolder);
                  if (created) {
                    setUpdateFolder(created);
                  }
                }}
                className="px-3 py-1 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] dark:bg-cyan-950/60 dark:hover:bg-cyan-900/70 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 font-medium cursor-pointer whitespace-nowrap transition-colors"
              >
                Create folder...
              </button>
              <button
                type="button"
                {...infoTip('Open Update Folder', 'Opens or inspects the currently configured local/USB update directory.')}
                onClick={() => onOpenUpdateFolder(updateFolder)}
                className={`${secBtnCls} whitespace-nowrap`}
              >
                Show / open folder
              </button>
            </div>
            <div className="rounded bg-[#f8fafc] dark:bg-[#0d1522] border border-[#d6deea] dark:border-slate-700 px-2.5 py-1.5 text-[12px] text-[#4b586e] dark:text-slate-400 space-y-0.5">
              <div>
                <span className="font-medium text-[#141b26] dark:text-slate-200">Active update folder: </span>
                <span className="font-mono-num text-[#0891b2] dark:text-cyan-400 break-all">
                  {savedBrowserUpdateName || updateFolder || DEFAULTS.update_folder}
                </span>
              </div>
              {!isDesktopApp() && (
                <div className="text-[11px] text-[#64748b] dark:text-slate-500">
                  Windows desktop default: Documents\Rollin Cue Generator Updates (or your chosen USB / local folder).
                </div>
              )}
            </div>
            <div className="text-[12px] text-[#4b586e] dark:text-slate-400">
              When using &ldquo;Update from a USB stick / folder...&rdquo;, the app checks this path first for a setup file (.exe, .msi, .zip) or update.json.
            </div>

            <label
              {...infoTip('Daily Auto Update Check', 'Once per day, fetches update.json on startup and notifies you if a newer version is available.')}
              className="flex items-center gap-2 cursor-pointer pt-0.5"
            >
              <input
                type="checkbox"
                checked={checkUpdates}
                onChange={(e) => setCheckUpdates(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Check once a day for a newer version</span>
            </label>
            <div className="text-[12px] text-[#4b586e] dark:text-slate-400">
              Empty = no checking. The check is a plain download of that small file - nothing about you is sent.
            </div>
          </fieldset>

          {/* Adding audio files */}
          <fieldset className="border border-[#d6deea] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2] dark:text-cyan-400">
              Adding audio files
            </legend>
            <div className="flex items-center gap-3">
              <label>Default BPM when a file has no tempo tag:</label>
              <input
                type="number"
                min={40}
                max={250}
                value={defaultBpm}
                onChange={(e) => setDefaultBpm(parseFloat(e.target.value || '128'))}
                {...infoTip('Fallback Import BPM', 'Tempo assigned when importing standalone audio files that lack ID3 BPM tags or m.db metadata.')}
                className={`w-20 font-mono-num ${inputCls}`}
              />
            </div>
            <div className="flex items-start gap-4 pt-1">
              <span className="pt-0.5">File types offered:</span>
              <div className="grid grid-cols-3 gap-x-4 gap-y-1.5">
                {AUDIO_TYPES.map(([name, ext]) => (
                  <label
                    key={ext}
                    {...infoTip(`Include ${name} (${ext})`, `Allows ${ext.toUpperCase()} audio files when browsing or scanning folders for import.`)}
                    className="flex items-center gap-1.5 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={importExts.has(ext)}
                      onChange={(e) => {
                        const next = new Set(importExts);
                        if (e.target.checked) next.add(ext);
                        else next.delete(ext);
                        setImportExts(next);
                      }}
                      className="accent-[#0891b2]"
                    />
                    <span>
                      {name} ({ext})
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="text-[12px] text-[#4b586e] dark:text-slate-400">
              A beat grid is built from each file&apos;s BPM, first beat on sample 0.
            </div>
          </fieldset>
        </div>

        {/* Bottom action bar */}
        <div className="px-5 py-2.5 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#ffffff] dark:bg-[#161f2e] space-y-2 shrink-0">
          {modalProgress && (
            <WorkspaceProgressBar
              compact
              tone={modalProgress.tone || 'cyan'}
              label={modalProgress.label}
              done={modalProgress.done}
              total={modalProgress.total}
              detail={modalProgress.detail}
            />
          )}
          <div className="text-[11px] text-[#64748b] dark:text-slate-400">
            Saved to browser storage ({SETTINGS_KEY})
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                {...infoTip('Restore Defaults', `Resets all settings in this window back to the factory v${APP_VERSION} defaults (save to apply).`)}
                onClick={restoreDefaults}
                className="px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Restore defaults
              </button>
              <button
                type="button"
                {...infoTip('Check for Updates', 'Queries the configured update.json manifest and GitHub Releases online to download any newer build.')}
                onClick={handleCheckNow}
                className="px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Check for updates
              </button>
              <button
                type="button"
                {...infoTip('Update from Folder', 'Installs or verifies an update package stored in a local folder or USB drive.')}
                onClick={() => {
                  const current = loadSettings();
                  current.update_folder = updateFolder.trim() || DEFAULTS.update_folder;
                  saveSettings(current);
                  onClose();
                  onUsbUpdate(current.update_folder);
                }}
                className="px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Update from folder...
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
                {...infoTip('Save Settings', 'Saves all updated preferences and applies theme, cue style, and engine options immediately.')}
                onClick={handleSave}
                className="px-4 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
