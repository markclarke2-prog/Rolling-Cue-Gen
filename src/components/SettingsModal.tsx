import React, { useState } from 'react';
import * as autocue from '../core/autocue';
import {
  AppSettings,
  DEFAULTS,
  DEFAULT_UPDATE_URL,
  LearnedStyleProfile,
  SETTINGS_KEY,
  TemplateItem,
  loadSettings,
  saveSettings,
} from '../core/settingsStore';
import {
  APP_VERSION,
  checkUpdatesOnline,
  downloadDesktopUpdateToFolder,
  resolveOnlineDownloadUrl,
  triggerOnlinePackageDownload,
} from '../core/updater';
import { isDesktopApp } from '../core/libraryLocator';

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
  onNotify: (title: string, message: string, tone?: 'info' | 'warning' | 'error') => void;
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
}) => {
  const initial = loadSettings();
  const initialMik = { ...autocue.DEFAULTS, ...(initial.mik || {}) };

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

  // Updates
  const [updateUrl, setUpdateUrl] = useState(initial.update_url ?? DEFAULT_UPDATE_URL);
  const [updateFolder, setUpdateFolder] = useState(
    initial.update_folder || DEFAULTS.update_folder
  );
  const [checkUpdates, setCheckUpdates] = useState(Boolean(initial.check_updates));

  // Import
  const [defaultBpm, setDefaultBpm] = useState(Number(initial.default_bpm || 128));
  const [importExts, setImportExts] = useState<Set<string>>(() => {
    const allowed =
      initial.import_exts && initial.import_exts.length
        ? initial.import_exts
        : AUDIO_TYPES.map(([, ext]) => ext);
    return new Set(allowed);
  });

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
  };

  const handleLearnStyleClick = async () => {
    const profile = await onLearnStyle();
    if (profile) {
      setLearnedStyle(profile);
      setUseStyle(true);
    }
  };

  const handleCheckNow = async () => {
    if (!updateUrl.trim()) {
      onNotify('Updates', 'Put the update.json address in first, or click "Use GitHub URL".', 'info');
      return;
    }
    const res = await checkUpdatesOnline(updateUrl);
    if (!res.ok) {
      onNotify('Updates', res.error || 'Update check failed.', 'warning');
      return;
    }
    const dlUrl = resolveOnlineDownloadUrl(res, updateUrl);
    const activeFolder = savedBrowserUpdateName || updateFolder.trim() || DEFAULTS.update_folder;
    if (!res.newer) {
      onNotify(
        'Updates',
        `You have the latest version (v${APP_VERSION}).\n\nGitHub version: v${res.version}\nUpdate folder: ${activeFolder}${dlUrl ? `\nGitHub package: ${dlUrl}` : ''}`,
        'info'
      );
      return;
    }

    if (dlUrl && isDesktopApp()) {
      const saved = await downloadDesktopUpdateToFolder(dlUrl, updateFolder.trim(), res.sha256);
      if (saved?.ok && saved.filePath) {
        onNotify(
          'Updates',
          `Downloaded v${res.version} to your update folder:\n${saved.filePath}\n\nClick "Update from folder..." to install or open it.`,
          'info'
        );
        return;
      }
    }

    if (dlUrl) {
      await triggerOnlinePackageDownload(dlUrl);
    }
    onNotify(
      'Updates',
      `A newer version is available: v${res.version}\n\n${res.notes || ''}${
        dlUrl ? `\n\nDownloaded from: ${dlUrl}\nUpdate folder: ${activeFolder}` : ''
      }`,
      'info'
    );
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
      max_cues: maxCues,
      phrase_bars: mikBars,
      start_bar: startBar,
      snap,
      min_gap_bars: minGapBars,
      naming,
      colour_by: colourBy as AppSettings['mik']['colour_by'],
      main_cue: mainCue,
      energy_weighted: energyWeighted,
      template: parsedTpl.template,
      breakdown_min_bars: brkMinBars,
    };
    cfg.read_audio = readAudio;
    cfg.preview_before_write = previewBeforeWrite;
    cfg.fluid_beatgrid = fluidBeatgrid;
    cfg.phrase_sync = phraseSync;
    cfg.tracksense_auto = tracksenseAuto;
    cfg.update_url = updateUrl.trim();
    cfg.update_folder = updateFolder.trim() || DEFAULTS.update_folder;
    cfg.check_updates = checkUpdates;
    cfg.cue_prefix = cuePrefix.trim() || 'Energy';
    const labels = cueLabels.split(',').map((s) => s.trim());
    while (labels.length && !labels[labels.length - 1]) labels.pop();
    cfg.cue_labels = labels.slice(0, 8);
    const isDefaultColors = cueColours.every((c, i) => c.toLowerCase() === defaultHexes[i].toLowerCase());
    cfg.cue_colours = isDefaultColors ? [] : cueColours;
    cfg.cue_font_size = cueFontSize >= 0 && cueFontSize <= 18 ? cueFontSize : 0;
    cfg.preset = preset in autocue.PRESETS ? preset : 'custom';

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
    'bg-[#ffffff] border border-[#cbd5e1] rounded px-2.5 py-1 text-[#141b26] focus:outline-none focus:border-[#0891b2]';
  const secBtnCls =
    'px-3 py-1 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] cursor-pointer transition-colors';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-[900px] max-h-[90vh] bg-[#f4f6fa] border border-[#d6deea] rounded-lg shadow-xl flex flex-col overflow-hidden">
        <div className="px-5 py-3 bg-[#ffffff] border-b border-[#e2e8f0] flex items-center justify-between">
          <h2 className="text-[16px] font-semibold text-[#141b26]">
            Rollin Cue Generator settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-[#4b586e] hover:text-[#141b26] text-sm px-2 py-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Customise cues pinned at top */}
        <div className="px-5 pt-3 pb-2 bg-[#ffffff] border-b border-[#e2e8f0]">
          <fieldset className="border border-[#d6deea] bg-[#f8fafc] rounded p-3">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">
              Customise cues
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-[150px_1fr] gap-y-2.5 gap-x-3 items-center text-[13px]">
              <label className="text-[#141b26]">Cue names:</label>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={cuePrefix}
                  onChange={(e) => setCuePrefix(e.target.value)}
                  className={`w-36 ${inputCls}`}
                />
                <span className="text-[12px] text-[#4b586e]">{prefixNote}</span>
              </div>

              <label className="text-[#141b26]">Cue colours:</label>
              <div className="flex flex-wrap items-center gap-2">
                {cueColours.map((hex, i) => (
                  <label
                    key={i}
                    className="relative w-8 h-6 rounded-[3px] flex items-center justify-center text-[11px] font-bold cursor-pointer border border-slate-900/25 shadow-2xs hover:scale-105 transition-transform"
                    style={{ backgroundColor: hex, color: padTextInk(hex) }}
                    title={`Colour for pad ${i + 1}`}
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
                  onClick={() => setCueColours([...defaultHexes])}
                  className={`ml-2 px-2.5 py-1 text-[12px] rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] cursor-pointer`}
                >
                  Engine colours
                </button>
              </div>

              <label className="text-[#141b26]">Own names, pad 1-8:</label>
              <div className="flex flex-col gap-1">
                <input
                  type="text"
                  value={cueLabels}
                  onChange={(e) => setCueLabels(e.target.value)}
                  placeholder="Optional: Intro, Build, Drop, Break, Outro..."
                  className={`w-full max-w-[460px] ${inputCls}`}
                />
                <span className="text-[11px] text-[#4b586e]">
                  Separate with commas - blank pads keep the names above.
                </span>
              </div>

              <label className="text-[#141b26]">Text size:</label>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  min={0}
                  max={18}
                  value={cueFontSize}
                  onChange={(e) => setCueFontSize(parseInt(e.target.value || '0', 10))}
                  className={`w-16 font-mono-num ${inputCls}`}
                />
                <span className="text-[12px] text-[#4b586e]">
                  0 = the app&apos;s own size (10). Applies to the track list and playlists.
                </span>
                <button
                  type="button"
                  onClick={resetCustom}
                  className={`ml-auto px-2.5 py-1 text-[12px] rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] cursor-pointer`}
                >
                  Back to the default cues
                </button>
              </div>
            </div>
          </fieldset>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3 text-[13px] text-[#141b26]">
          {/* Library */}
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">Library</legend>
            <div>Engine DJ database (m.db):</div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={dbPath}
                onChange={(e) => setDbPath(e.target.value)}
                className={`flex-1 ${inputCls}`}
              />
              <button type="button" onClick={onBrowseDb} className={secBtnCls}>
                Browse...
              </button>
            </div>
            <label className="flex items-center gap-2 cursor-pointer pt-1">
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
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">
              Cue generation
            </legend>
            <div className="grid grid-cols-[160px_1fr] gap-2 items-center">
              <label>Mode:</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value)}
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
                className={`w-20 font-mono-num ${inputCls}`}
              />
            </div>

            <label className="flex items-center gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Overwrite cues on tracks that already have them</span>
            </label>
            <div className="text-[12px] text-[#4b586e]">
              Leave this off and tracks with cues are always skipped.
            </div>

            {/* Learn my style... & Use my style */}
            <div className="pt-2 mt-2 border-t border-[#e2e8f0] space-y-1.5">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleLearnStyleClick}
                  className="px-3 py-1 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] border border-[#7dd3fc] text-[#0c4a6e] font-semibold cursor-pointer transition-colors"
                >
                  Learn my style...
                </button>
                <label className="flex items-center gap-2 cursor-pointer">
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
              <div className="text-[12px] text-[#4b586e]">{styleSummary}</div>
            </div>
          </fieldset>

          {/* djay Pro 6 Intelligence */}
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">
              djay Pro 6 Engine (TrackSense, Fluid Beatgrid, Phrase Sync)
            </legend>
            <label className="flex items-center gap-2 cursor-pointer">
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
            <label className="flex items-center gap-2 cursor-pointer">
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
            <label className="flex items-center gap-2 cursor-pointer">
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

          {/* Mixed In Key 11 style cues */}
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">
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
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span className="text-[12px] text-[#4b586e]">(Mixed In Key sets up to 8)</span>

              <label>One candidate cue every (bars):</label>
              <input
                type="number"
                min={1}
                max={64}
                value={mikBars}
                onChange={(e) => setMikBars(parseInt(e.target.value || '8', 10))}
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
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span />

              <label>Snap cues to:</label>
              <select
                value={snap}
                onChange={(e) => setSnap(e.target.value as 'bar' | 'beat')}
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
                className={`w-16 font-mono-num ${inputCls}`}
              />
              <span />

              <label>Name cues:</label>
              <select
                value={naming}
                onChange={(e) => setNaming(e.target.value as 'energy' | 'cue')}
                className={`w-24 ${inputCls}`}
              >
                <option value="energy">energy</option>
                <option value="cue">cue</option>
              </select>
              <span className="text-[12px] text-[#4b586e]">
                &quot;energy&quot; = Energy 1-8, &quot;cue&quot; = Cue 1-8
              </span>

              <label>Colour cues by:</label>
              <select
                value={colourBy}
                onChange={(e) => setColourBy(e.target.value)}
                className={`w-24 ${inputCls}`}
              >
                <option value="energy">energy</option>
                <option value="cue">cue</option>
              </select>
              <span />

              <label>Main cue:</label>
              <select
                value={mainCue}
                onChange={(e) => setMainCue(e.target.value as 'first' | 'start')}
                className={`w-24 ${inputCls}`}
              >
                <option value="first">first</option>
                <option value="start">start</option>
              </select>
              <span className="text-[12px] text-[#4b586e]">
                &quot;first&quot; = on the first cue, &quot;start&quot; = on the track start
              </span>
            </div>

            <div className="pt-2 space-y-1.5">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={energyWeighted}
                  onChange={(e) => setEnergyWeighted(e.target.checked)}
                  className="accent-[#0891b2]"
                />
                <span>Pick cues at the biggest energy rises (intro and outro covered)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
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
              <label className="flex items-center gap-2 cursor-pointer">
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
              onClick={applyMikPreset}
              className="mt-2 px-3 py-1.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] cursor-pointer"
            >
              Use Mixed In Key 11 defaults
            </button>
          </fieldset>

          {/* DJ software presets */}
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">
              DJ software presets
            </legend>
            <div className="flex items-center gap-3">
              <label className="w-40">Preset:</label>
              <select
                value={preset}
                onChange={(e) => applyPreset(e.target.value)}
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
            <div className="text-[12px] text-[#4b586e]">
              Cues are placed relative to anchors found in the audio (start, drop, breakdown, second drop, fade-out).
            </div>
            <div className="text-[12px] text-[#141b26]">{presetNote}</div>
            <div className="flex items-center gap-3 pt-1">
              <label>Breakdown must be at least (bars):</label>
              <input
                type="number"
                min={2}
                max={128}
                value={brkMinBars}
                onChange={(e) => setBrkMinBars(parseInt(e.target.value || '16', 10))}
                className={`w-16 font-mono-num ${inputCls}`}
              />
            </div>
            <div className="pt-1">
              <label className="block mb-1">Cue template (label - anchor - beats offset):</label>
              <textarea
                rows={6}
                value={tplText}
                onChange={(e) => setTplText(e.target.value)}
                className={`w-full p-2 font-mono-num text-[12px] ${inputCls}`}
              />
              <div className="text-[11px] text-[#4b586e] mt-1">
                Anchors: start, drop, breakdown, drop2, fade. One cue per line: label, anchor, beats (e.g. Build, drop, -32)
              </div>
            </div>
          </fieldset>

          {/* Updates */}
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2.5">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">Updates</legend>
            <div>Update address (update.json):</div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={updateUrl}
                onChange={(e) => setUpdateUrl(e.target.value)}
                placeholder={DEFAULT_UPDATE_URL}
                className={`flex-1 min-w-[240px] ${inputCls}`}
              />
              <button
                type="button"
                onClick={() => setUpdateUrl(DEFAULT_UPDATE_URL)}
                className={`${secBtnCls} whitespace-nowrap`}
              >
                Use GitHub URL
              </button>
            </div>

            <div className="pt-1">Update folder path (USB stick / local folder):</div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={updateFolder}
                onChange={(e) => setUpdateFolder(e.target.value)}
                placeholder="Rollin Cue Generator Updates"
                className={`flex-1 min-w-[240px] ${inputCls}`}
              />
              <button
                type="button"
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
                onClick={async () => {
                  const created = await onCreateUpdateFolder(updateFolder);
                  if (created) {
                    setUpdateFolder(created);
                  }
                }}
                className="px-3 py-1 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] border border-[#7dd3fc] text-[#0c4a6e] font-medium cursor-pointer whitespace-nowrap transition-colors"
              >
                Create folder...
              </button>
              <button
                type="button"
                onClick={() => onOpenUpdateFolder(updateFolder)}
                className={`${secBtnCls} whitespace-nowrap`}
              >
                Show / open folder
              </button>
            </div>
            <div className="rounded bg-[#f8fafc] border border-[#d6deea] px-2.5 py-1.5 text-[12px] text-[#4b586e] space-y-0.5">
              <div>
                <span className="font-medium text-[#141b26]">Active update folder: </span>
                <span className="font-mono-num text-[#0891b2] break-all">
                  {savedBrowserUpdateName || updateFolder || DEFAULTS.update_folder}
                </span>
              </div>
              {!isDesktopApp() && (
                <div className="text-[11px] text-[#64748b]">
                  Windows desktop default: Documents\Rollin Cue Generator Updates (or your chosen USB / local folder).
                </div>
              )}
            </div>
            <div className="text-[12px] text-[#4b586e]">
              When using &ldquo;Update from a USB stick / folder...&rdquo;, the app checks this path first for a setup file (.exe, .msi, .zip) or update.json.
            </div>

            <label className="flex items-center gap-2 cursor-pointer pt-0.5">
              <input
                type="checkbox"
                checked={checkUpdates}
                onChange={(e) => setCheckUpdates(e.target.checked)}
                className="accent-[#0891b2]"
              />
              <span>Check once a day for a newer version</span>
            </label>
            <div className="text-[12px] text-[#4b586e]">
              Empty = no checking. The check is a plain download of that small file - nothing about you is sent.
            </div>
          </fieldset>

          {/* Adding audio files */}
          <fieldset className="border border-[#d6deea] bg-[#ffffff] rounded p-3 space-y-2">
            <legend className="px-1.5 text-[13px] font-semibold text-[#0891b2]">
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
                className={`w-20 font-mono-num ${inputCls}`}
              />
            </div>
            <div className="flex items-start gap-4 pt-1">
              <span className="pt-0.5">File types offered:</span>
              <div className="grid grid-cols-3 gap-x-4 gap-y-1.5">
                {AUDIO_TYPES.map(([name, ext]) => (
                  <label key={ext} className="flex items-center gap-1.5 cursor-pointer">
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
            <div className="text-[12px] text-[#4b586e]">
              A beat grid is built from each file&apos;s BPM, first beat on sample 0.
            </div>
          </fieldset>
        </div>

        {/* Bottom action bar */}
        <div className="px-5 py-2.5 border-t border-[#e2e8f0] bg-[#ffffff] space-y-1.5">
          <div className="text-[11px] text-[#64748b]">
            Saved to browser storage ({SETTINGS_KEY})
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={restoreDefaults}
                className="px-3 py-1.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Restore defaults
              </button>
              <button
                type="button"
                onClick={handleCheckNow}
                className="px-3 py-1.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Check for updates
              </button>
              <button
                type="button"
                onClick={() => {
                  const current = loadSettings();
                  current.update_folder = updateFolder.trim() || DEFAULTS.update_folder;
                  saveSettings(current);
                  onClose();
                  onUsbUpdate(current.update_folder);
                }}
                className="px-3 py-1.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Update from folder...
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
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
