import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Save,
  Upload,
  Plus,
  Scissors,
  Trash2,
  Lock,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  Sparkles,
  Play,
  Pause,
  X,
  Film,
  Type,
  Subtitles,
  Crop,
  Music,
  Wand2,
  Sliders,
  Undo2,
  Redo2,
  HelpCircle,
  Maximize2,
  SkipBack,
  SkipForward,
  RotateCcw,
  RotateCw,
  AudioLines,
  Copy,
  Clipboard,
  Magnet,
  FolderOpen,
  ShieldCheck,
  CheckSquare,
  ArrowUp,
  ArrowDown,
  Layers,
  Mic,
  Minimize2,
  Check,
  RefreshCw,
  SlidersHorizontal,
  LayoutTemplate,
  Files,
} from 'lucide-react';
import { useUndoHistory } from '../hooks/useUndoHistory';
import { api, DownloadedFile, EditorJob, VoiceProfile } from '../api';
import { editorExtraApi, pickPresetValues } from '../api/editorExtra';
import { WatermarkModal, WatermarkConfig, RemoveWatermarkBox, DEFAULT_WATERMARK_CONFIG } from './WatermarkModal';
import { PresetManager } from './PresetManager';
import { BatchExportModal } from './BatchExportModal';

interface Props {
  projectId?: string;
  projectName?: string;
  initialFilePath?: string;
  onBack?: () => void;
  onOpenSettings?: () => void;
}

interface EditorSubCue {
  id: string;
  index: number;
  startTc: string;
  endTc: string;
  startSec: number;
  endSec: number;
  text: string;
  audioPath?: string;
  audioName?: string;
  audioDurSec?: number;
  /** Speaker label from multi-speaker dubbing (e.g. "S1"). */
  speaker?: string;
}

type LayerKey = 'sub' | 'audio' | 'video';
type InspectorMode = 'video' | 'text' | 'layer';

const TOOL_TABS = [
  { id: 'media', label: 'Media', icon: Film },
  { id: 'text', label: 'Văn bản', icon: Type },
  { id: 'sub', label: 'Phụ đề', icon: Subtitles },
  { id: 'crop', label: 'Cắt khung', icon: Crop },
  { id: 'audio', label: 'Âm thanh', icon: Music },
  { id: 'transition', label: 'Chuyển cảnh', icon: Wand2 },
  { id: 'effect', label: 'Hiệu ứng', icon: Sparkles },
  { id: 'filter', label: 'Bộ lọc màu', icon: Sliders },
];

const FILTERS = [
  { id: 'none', label: 'Mặc định', css: '' },
  { id: 'cinema', label: 'Điện ảnh', css: 'contrast(1.14) saturate(1.18) brightness(0.97)' },
  { id: 'vivid', label: 'Rực rỡ', css: 'contrast(1.12) saturate(1.38) brightness(1.02)' },
  { id: 'warm', label: 'Ấm áp', css: 'sepia(0.18) saturate(1.15)' },
  { id: 'cold', label: 'Lạnh', css: 'hue-rotate(190deg) saturate(0.85) contrast(1.06)' },
  { id: 'bw', label: 'Đen trắng', css: 'grayscale(1) contrast(1.15)' },
  { id: 'vintage', label: 'Cổ điển', css: 'sepia(0.45) contrast(0.95)' },
  { id: 'sharpen', label: 'Hiện đại', css: 'contrast(1.08) saturate(1.08)' },
];

const EFFECTS = [
  { id: 'none', label: 'Không hiệu ứng', desc: 'Giữ nguyên khung hình gốc', grad: 'linear-gradient(135deg,#1e293b,#0f172a)' },
  { id: 'soft_blur', label: 'Soft Glow', desc: 'Tạo quầng sáng mềm quanh khung hình', grad: 'linear-gradient(135deg,#ec4899,#8b5cf6)' },
  { id: 'sharpen', label: 'Sharpen nét', desc: 'Tăng viền chi tiết sắc nét', grad: 'linear-gradient(135deg,#14b8a6,#0f766e)' },
  { id: 'neon_bloom', label: 'Neon Bloom', desc: 'Ánh sáng neon rực rỡ sống động', grad: 'linear-gradient(135deg,#f43f5e,#f59e0b)' },
  { id: 'vignette', label: 'Vignette tối viền', desc: 'Tập trung ánh nhìn vào giữa khung', grad: 'radial-gradient(circle,#475569,#020617)' },
  { id: 'film_grain', label: 'Film Grain', desc: 'Hạt phim điện ảnh cổ điển', grad: 'linear-gradient(135deg,#78716c,#292524)' },
  { id: 'glitch_rgb', label: 'Glitch RGB', desc: 'Lệch kênh màu phong cách TikTok', grad: 'linear-gradient(135deg,#06b6d4,#e11d48)' },
  { id: 'mirror_h', label: 'Lật ngang (Reup)', desc: 'Lật gương ngang chống bản quyền', grad: 'linear-gradient(135deg,#3b82f6,#1d4ed8)' },
  { id: 'mirror_v', label: 'Lật dọc', desc: 'Đảo ngược khung hình theo trục dọc', grad: 'linear-gradient(135deg,#6366f1,#4338ca)' },
];

const TRANSITIONS = [
  { id: 'none', label: 'Không chuyển cảnh', grad: 'linear-gradient(135deg,#1e293b,#0f172a)' },
  { id: 'fade_in_out', label: 'Soft Dissolve / Fade', grad: 'linear-gradient(135deg,#0ea5e9,#6366f1)' },
];

const SUB_STYLE_PRESETS = [
  { id: 'clean_white', label: 'Xin chào', color: '#ffffff', outline: '#000000', bg: 'transparent' },
  { id: 'gold_glow', label: 'Xin chào', color: '#fde047', outline: '#1c1917', bg: 'transparent' },
  { id: 'amber', label: 'Xin chào', color: '#fbbf24', outline: '#451a03', bg: 'transparent' },
  { id: 'emerald', label: 'Xin chào', color: '#4ade80', outline: '#052e16', bg: 'transparent' },
  { id: 'rose', label: 'Xin chào', color: '#fb7185', outline: '#4c0519', bg: 'transparent' },
  { id: 'lavender', label: 'Xin chào', color: '#c084fc', outline: '#2e1065', bg: 'transparent' },
  { id: 'cyan', label: 'Xin chào', color: '#38bdf8', outline: '#082f49', bg: 'transparent' },
  { id: 'mint', label: 'Xin chào', color: '#2dd4bf', outline: '#042f2e', bg: 'transparent' },
  { id: 'cinema_box', label: 'Xin chào', color: '#f8fafc', outline: '#000000', bg: 'rgba(15,23,42,0.78)' },
  { id: 'yellow_box', label: 'Xin chào', color: '#ffe500', outline: '#000000', bg: 'rgba(0,0,0,0.68)' },
];

function tcToSec(tc: string): number {
  const m = String(tc || '').match(/(\d+):(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4] || 0) / 1000;
}

function secToSrtTc(sec: number): string {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function normalizeCueDuration(c: EditorSubCue): EditorSubCue {
  const rawDur = Math.max(0.4, c.endSec - c.startSec);
  const textEst = Math.max(3.5, Math.min(14, (c.text || '').length * 0.14 + 1.6));
  const maxAllowed = c.audioDurSec && c.audioDurSec > 0 ? Math.max(c.audioDurSec + 0.5, 2.0) : textEst;
  if (rawDur > maxAllowed + 3.0) {
    const clampedEnd = Number((c.startSec + maxAllowed).toFixed(2));
    return { ...c, endSec: clampedEnd, endTc: secToSrtTc(clampedEnd) };
  }
  return c;
}

function parseSrtToEditorCues(raw: string): EditorSubCue[] {
  const blocks = String(raw || '').trim().split(/\r?\n\r?\n+/);
  const out: EditorSubCue[] = [];
  for (const b of blocks) {
    const lines = b.split(/\r?\n/);
    const tIdx = lines.findIndex((l) => l.includes('-->'));
    if (tIdx < 0) continue;
    const [startTc, endTc] = lines[tIdx].split('-->').map((x) => x.trim());
    const text = lines.slice(tIdx + 1).join(' ').trim();
    if (!text) continue;
    const startSec = tcToSec(startTc);
    const endSec = Math.max(startSec + 0.5, tcToSec(endTc));
    out.push(
      normalizeCueDuration({
        id: `cue_${out.length + 1}_${Date.now()}`,
        index: out.length + 1,
        startTc,
        endTc,
        startSec,
        endSec,
        text,
      })
    );
  }
  return out;
}

function secToMMSS(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function secToHMS(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function EditorView({ projectId = 'proj_default', projectName = 'Dự án mới', initialFilePath = '', onBack, onOpenSettings }: Props) {
  const [files, setFiles] = useState<DownloadedFile[]>([]);
  const [exportsList, setExportsList] = useState<DownloadedFile[]>([]);
  const [jobs, setJobs] = useState<EditorJob[]>([]);
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>([]);

  const [toolTab, setToolTab] = useState('media');
  const [binFilter, setBinFilter] = useState<'project' | 'video' | 'audio' | 'sub' | 'exports'>('project');
  const [selectedFile, setSelectedFile] = useState(initialFilePath);
  const [highlightedBinPath, setHighlightedBinPath] = useState(initialFilePath);
  const [voiceoverFile, setVoiceoverFile] = useState('');
  const [bgmFile, setBgmFile] = useState('');
  const [subtitleFile, setSubtitleFile] = useState('');
  const [subtitleCues, setSubtitleCues] = useState<EditorSubCue[]>([]);
  const [selectedCueId, setSelectedCueId] = useState<string | null>(null);
  const [selectAllSubs, setSelectAllSubs] = useState(false);
  const [copiedCue, setCopiedCue] = useState<EditorSubCue | null>(null);

  // Right Inspector mode: video | text | layer (matches ref_336 & ref_426!)
  const [inspectorMode, setInspectorMode] = useState<InspectorMode>('video');
  const [textInspectorTab, setTextInspectorTab] = useState<'basic' | 'advanced'>('basic');
  const [activeLayer, setActiveLayer] = useState<LayerKey>('sub');
  const [layerOrder, setLayerOrder] = useState<LayerKey[]>(['sub', 'audio', 'video']);
  const [layerNames, setLayerNames] = useState<Record<LayerKey, string>>({
    sub: 'Phụ đề tự động • Layer 1',
    audio: 'Giọng lồng • Layer 2',
    video: 'Video chính • Layer 3',
  });

  // Live Subtitle Text Style (CHI TIẾT / TEXT)
  const [subFontName, setSubFontName] = useState('Arial');
  const [subFontSize, setSubFontSize] = useState(30);
  const [subLineHeight, setSubLineHeight] = useState(1.25);
  const [subColor, setSubColor] = useState('#ffffff');
  const [subOutline, setSubOutline] = useState('#000000');
  const [subBg, setSubBg] = useState('transparent');
  const [subPresetId, setSubPresetId] = useState('clean_white');
  const [subMarginV, setSubMarginV] = useState(44);

  const [resolution, setResolution] = useState('1920x1080');
  const [aspectFill, setAspectFill] = useState<'fit' | 'fill' | 'blur_bg'>('fit');
  const [cropPreset, setCropPreset] = useState('none');
  const [filterPreset, setFilterPreset] = useState('none');
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(1.0);
  const [saturation, setSaturation] = useState(1.0);
  const [effectPreset, setEffectPreset] = useState('none');
  const [transitionPreset, setTransitionPreset] = useState('none');

  const [watermarkOn, setWatermarkOn] = useState(false);
  const [watermarkText, setWatermarkText] = useState('N3ON STUDIO');
  const [wmModalOpen, setWmModalOpen] = useState(false);
  const [wmConfig, setWmConfig] = useState<WatermarkConfig>({ ...DEFAULT_WATERMARK_CONFIG, enabled: false });
  const [removeWmOn, setRemoveWmOn] = useState(false);
  const [removeWmBoxes, setRemoveWmBoxes] = useState<RemoveWatermarkBox[]>([]);
  const [cheSubOn, setCheSubOn] = useState(false);
  const [cheSubY, setCheSubY] = useState(78);
  const [cheSubH, setCheSubH] = useState(15);
  const [showFrameGuide, setShowFrameGuide] = useState(false);

  // Text overlay
  const [overlayText, setOverlayText] = useState('');
  const [overlayFontSize, setOverlayFontSize] = useState(40);
  const [overlayColor, setOverlayColor] = useState('#ffffff');
  const [overlayY, setOverlayY] = useState(14);

  // Trim & Audio mixing (keep 25% original BGM/SFX under dubbed voice by default!)
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [muteOriginal, setMuteOriginal] = useState(false);
  const [replaceOrigAudio, setReplaceOrigAudio] = useState(false);
  const [voiceVolume, setVoiceVolume] = useState(1.25);
  const [bgmVolume, setBgmVolume] = useState(0.22);

  // Layer states
  const [subLayerHidden, setSubLayerHidden] = useState(false);
  const [subLayerLocked, setSubLayerLocked] = useState(false);
  const [layer1Muted, setLayer1Muted] = useState(false);
  const [layer1Hidden, setLayer1Hidden] = useState(false);
  const [layer1Locked, setLayer1Locked] = useState(false);
  const [layer2Hidden, setLayer2Hidden] = useState(false);
  const [layer2Locked, setLayer2Locked] = useState(false);
  const [snapOn, setSnapOn] = useState(true);

  // Right Inspector: CHI TIẾT / VIDEO
  const [speed, setSpeed] = useState(1.0);
  const [volume, setVolume] = useState(1.0);
  const [opacity, setOpacity] = useState(1.0);
  const [scale, setScale] = useState(1.0);
  const [rotate, setRotate] = useState(0);
  const [posX, setPosX] = useState(0.5);
  const [posY, setPosY] = useState(0.5);
  const [antiReup, setAntiReup] = useState(false);
  const [antiReupLevel, setAntiReupLevel] = useState<'light' | 'standard' | 'aggressive'>('standard');
  const [antiReupCut, setAntiReupCut] = useState(false);
  const [antiReupAudio, setAntiReupAudio] = useState(true);

  // Playback & Interactive Timeline
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(144);
  const [zoom, setZoom] = useState(1); // 1 = 100% (Toàn bộ), up to 6 = 600%
  const [searchBin, setSearchBin] = useState('');
  const [importingMedia, setImportingMedia] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [exportModalJobId, setExportModalJobId] = useState<string | null>(null);

  // Modal 1: Lồng tiếng AI
  const [dubOpen, setDubOpen] = useState(false);
  const [dubSourceMode, setDubSourceMode] = useState<'sub' | 'audio'>('audio');
  const [dubLayer, setDubLayer] = useState('Layer 3');
  const [dubLang, setDubLang] = useState('Tiếng Việt');
  const [dubVoice, setDubVoice] = useState('capcut-hoatngon');
  const [dubAddOrigSub, setDubAddOrigSub] = useState(false);
  const [dubAddDubSub, setDubAddDubSub] = useState(true);
  const [dubAutoCheSub, setDubAutoCheSub] = useState(true);
  const [dubKeepBg, setDubKeepBg] = useState(false);
  const [dubMultiSpeaker, setDubMultiSpeaker] = useState(false);
  const [dubOutputDir, setDubOutputDir] = useState('');

  // Export presets & batch export
  const [presetOpen, setPresetOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [dubBusy, setDubBusy] = useState(false);
  const [dubNeedsSync, setDubNeedsSync] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  // Multi-clip Video Segments + Built-in SFX library
  const [videoClips, setVideoClips] = useState<Array<{ id: string; startSec: number; endSec: number }>>([]);
  const [selectedVideoClipId, setSelectedVideoClipId] = useState<string | null>(null);
  const [sfxList, setSfxList] = useState<Array<{ name: string; filename: string; category: string; path: string; size: number; ext: string }>>([]);

  // Modal 2: Review Phim
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewSourceMode, setReviewSourceMode] = useState<'sub' | 'audio'>('audio');
  const [characterName, setCharacterName] = useState('');
  const [storyContext, setStoryContext] = useState('');
  const [reviewLang, setReviewLang] = useState('Tiếng Việt');
  const [reviewVoice, setReviewVoice] = useState('capcut-hoatngon');
  const [reviewQuote, setReviewQuote] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewScript, setReviewScript] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dubAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastDubSyncRef = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const timelineTrackWidthRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const dragCueRef = useRef<{ id: string; mode: 'move' | 'trimL' | 'trimR'; startX: number; origStart: number; origEnd: number; trackWidth: number } | null>(null);
  const dragOverlayRef = useRef<{ kind: 'chesub' | 'sub'; startY: number; origVal: number; stageH: number } | null>(null);

  // ---------- Undoable document state (also what "Lưu" persists) ----------
  const clipsFileRef = useRef<string>(initialFilePath || '');
  const docState = useMemo(
    () => ({
      selectedFile, voiceoverFile, bgmFile, subtitleFile, subtitleCues, layerOrder, layerNames,
      subFontName, subFontSize, subLineHeight, subColor, subOutline, subBg, subPresetId, subMarginV,
      resolution, aspectFill, cropPreset, filterPreset, brightness, contrast, saturation, effectPreset, transitionPreset,
      watermarkOn, watermarkText, wmConfig, removeWmOn, removeWmBoxes, cheSubOn, cheSubY, cheSubH,
      overlayText, overlayFontSize, overlayColor, overlayY, trimStart, trimEnd,
      muteOriginal, replaceOrigAudio, voiceVolume, bgmVolume,
      speed, volume, opacity, scale, rotate, posX, posY,
      antiReup, antiReupLevel, antiReupCut, antiReupAudio, videoClips,
    }),
    [
      selectedFile, voiceoverFile, bgmFile, subtitleFile, subtitleCues, layerOrder, layerNames,
      subFontName, subFontSize, subLineHeight, subColor, subOutline, subBg, subPresetId, subMarginV,
      resolution, aspectFill, cropPreset, filterPreset, brightness, contrast, saturation, effectPreset, transitionPreset,
      watermarkOn, watermarkText, wmConfig, removeWmOn, removeWmBoxes, cheSubOn, cheSubY, cheSubH,
      overlayText, overlayFontSize, overlayColor, overlayY, trimStart, trimEnd,
      muteOriginal, replaceOrigAudio, voiceVolume, bgmVolume,
      speed, volume, opacity, scale, rotate, posX, posY,
      antiReup, antiReupLevel, antiReupCut, antiReupAudio, videoClips,
    ]
  );
  type EditorDocState = typeof docState;
  const docKey = useMemo(() => JSON.stringify(docState), [docState]);

  const applyDocState = useCallback((raw: Partial<EditorDocState> | Record<string, unknown>) => {
    const s = raw as Record<string, unknown>;
    // Only accept values whose JS type matches the editor's own field (project files may be old / partial).
    const ok = (k: keyof EditorDocState) => {
      const v = s[k as string];
      if (v === undefined || v === null) return false;
      const cur = docStateRef.current[k] as unknown;
      if (Array.isArray(cur)) return Array.isArray(v);
      return typeof v === typeof cur;
    };
    const set = <K extends keyof EditorDocState>(k: K, setter: (v: EditorDocState[K]) => void) => {
      if (ok(k)) setter(s[k as string] as EditorDocState[K]);
    };
    set('selectedFile', (v) => { setSelectedFile(v); setHighlightedBinPath(v); });
    set('voiceoverFile', setVoiceoverFile);
    set('bgmFile', setBgmFile);
    set('subtitleFile', setSubtitleFile);
    set('subtitleCues', (v) => setSubtitleCues((v as EditorSubCue[]).map(normalizeCueDuration)));
    set('layerOrder', setLayerOrder);
    set('layerNames', setLayerNames);
    set('subFontName', setSubFontName);
    set('subFontSize', setSubFontSize);
    set('subLineHeight', setSubLineHeight);
    set('subColor', setSubColor);
    set('subOutline', setSubOutline);
    set('subBg', setSubBg);
    set('subPresetId', setSubPresetId);
    set('subMarginV', setSubMarginV);
    set('resolution', setResolution);
    set('aspectFill', setAspectFill);
    set('cropPreset', setCropPreset);
    set('filterPreset', setFilterPreset);
    set('brightness', setBrightness);
    set('contrast', setContrast);
    set('saturation', setSaturation);
    set('effectPreset', setEffectPreset);
    set('transitionPreset', setTransitionPreset);
    set('watermarkOn', setWatermarkOn);
    set('watermarkText', setWatermarkText);
    set('wmConfig', setWmConfig);
    set('removeWmOn', setRemoveWmOn);
    set('removeWmBoxes', setRemoveWmBoxes);
    set('cheSubOn', setCheSubOn);
    set('cheSubY', setCheSubY);
    set('cheSubH', setCheSubH);
    set('overlayText', setOverlayText);
    set('overlayFontSize', setOverlayFontSize);
    set('overlayColor', setOverlayColor);
    set('overlayY', setOverlayY);
    set('trimStart', setTrimStart);
    set('trimEnd', setTrimEnd);
    set('muteOriginal', setMuteOriginal);
    set('replaceOrigAudio', setReplaceOrigAudio);
    set('voiceVolume', setVoiceVolume);
    set('bgmVolume', setBgmVolume);
    set('speed', setSpeed);
    set('volume', setVolume);
    set('opacity', setOpacity);
    set('scale', setScale);
    set('rotate', setRotate);
    set('posX', setPosX);
    set('posY', setPosY);
    set('antiReup', setAntiReup);
    set('antiReupLevel', setAntiReupLevel);
    set('antiReupCut', setAntiReupCut);
    set('antiReupAudio', setAntiReupAudio);
    set('videoClips', (v) => {
      setVideoClips(v);
      // The restored cuts belong to the restored video: keep them when its metadata reloads.
      clipsFileRef.current = typeof s.selectedFile === 'string' ? (s.selectedFile as string) : docStateRef.current.selectedFile;
    });
    // Selections may point at cues / clips that no longer exist after an undo.
    setSelectedCueId((id) => (id && Array.isArray(s.subtitleCues) && !(s.subtitleCues as EditorSubCue[]).some((c) => c.id === id) ? null : id));
    setSelectedVideoClipId((id) => (id && Array.isArray(s.videoClips) && !(s.videoClips as Array<{ id: string }>).some((c) => c.id === id) ? null : id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const docStateRef = useRef(docState);
  docStateRef.current = docState;

  const history = useUndoHistory(docState, docKey, applyDocState, {
    limit: 150,
    isInteracting: () => Boolean(dragCueRef.current || dragOverlayRef.current),
  });

  const handleUndo = () => {
    if (history.undo()) {
      setDubNeedsSync(true);
      setMsg(`Đã hoàn tác (còn ${history.undoCount > 0 ? history.undoCount - 1 : 0} bước).`);
    } else {
      setMsg('Không còn thao tác nào để hoàn tác.');
    }
  };
  const handleRedo = () => {
    if (history.redo()) {
      setDubNeedsSync(true);
      setMsg('Đã làm lại thao tác.');
    } else {
      setMsg('Không còn thao tác nào để làm lại.');
    }
  };

  const loadAll = async () => {
    try {
      const [f, e, j, v, s, sfx] = await Promise.all([
        api.listFiles(),
        api.editorExports(),
        api.editorJobs(),
        api.listVoices(),
        api.getSettings(),
        api.listSfx().catch(() => ({ sfx: [] })),
      ]);
      const cleanVideos = f.files.filter((x) => /\.(mp4|mkv|webm|mov)$/i.test(x.ext));
      setFiles(cleanVideos);
      setExportsList(e.files);
      setJobs(j.jobs);
      setVoiceProfiles(v.voices);
      setSfxList(sfx.sfx || []);
      if (!dubOutputDir && s.downloadDir) {
        setDubOutputDir(`${s.downloadDir}\\exports\\Voiceovers\\${projectName}`);
      }
      if (!selectedFile && cleanVideos.length > 0) {
        setSelectedFile(cleanVideos[0].path);
        setHighlightedBinPath(cleanVideos[0].path);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadAll();
    if (projectId) {
      api
        .loadProjectState(projectId)
        .then(({ state }) => {
          if (!state) return;
          const restored: Record<string, unknown> = { ...state };
          if (initialFilePath) delete restored.selectedFile;
          history.absorb(1500);
          applyDocState(restored);
          setTimeout(() => history.reset(), 0);
        })
        .catch(() => {});
    }
  }, [projectId]);

  // Global mouse listeners for smooth Playhead scrubbing, Cue dragging, and Stage CheSub/Sub dragging
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (scrubbingRef.current && timelineTrackWidthRef.current) {
        const rect = timelineTrackWidthRef.current.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        seekTo(ratio * duration);
      }
      if (dragCueRef.current && !subLayerLocked) {
        const { id, mode, startX, origStart, origEnd, trackWidth } = dragCueRef.current;
        const deltaSec = ((e.clientX - startX) / Math.max(1, trackWidth)) * duration;
        const snap = (v: number) => (snapOn ? Math.round(v * 4) / 4 : v);
        let nextStart = origStart;
        let nextEnd = origEnd;
        if (mode === 'move') {
          const cueLen = Math.max(0.4, origEnd - origStart);
          nextStart = snap(Math.max(0, Math.min(duration - cueLen, origStart + deltaSec)));
          nextEnd = nextStart + cueLen;
        } else if (mode === 'trimL') {
          nextStart = snap(Math.max(0, Math.min(origEnd - 0.35, origStart + deltaSec)));
        } else if (mode === 'trimR') {
          nextEnd = snap(Math.min(duration, Math.max(origStart + 0.35, origEnd + deltaSec)));
        }
        setDubNeedsSync(true);
        setSubtitleCues((prev) =>
          prev.map((c) =>
            c.id === id
              ? { ...c, startSec: Number(nextStart.toFixed(2)), endSec: Number(nextEnd.toFixed(2)), startTc: secToSrtTc(nextStart), endTc: secToSrtTc(nextEnd) }
              : c
          )
        );
      }
      if (dragOverlayRef.current) {
        const { kind, startY, origVal, stageH } = dragOverlayRef.current;
        const dyPct = ((e.clientY - startY) / Math.max(1, stageH)) * 100;
        if (kind === 'chesub') {
          setCheSubY(Math.round(Math.max(10, Math.min(92, origVal + dyPct))));
        } else {
          const dyPx = -(e.clientY - startY) * 2.2;
          setSubMarginV(Math.round(Math.max(10, Math.min(260, origVal + dyPx))));
        }
      }
    };
    const onUp = () => {
      scrubbingRef.current = false;
      dragCueRef.current = null;
      dragOverlayRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [duration, snapOn, subLayerLocked]);

  // Keyboard shortcuts: Shift+A selects ALL subtitle blocks, Space toggles Play/Pause, Delete deletes selected cue
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
        e.preventDefault();
        if (e.key.toLowerCase() === 'y' || e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (e.shiftKey && e.key.toLowerCase() === 'a' && subtitleCues.length > 0) {
        e.preventDefault();
        setSelectAllSubs(true);
        setSelectedCueId(subtitleCues[0].id);
        setInspectorMode('text');
        setMsg(`Đã chọn toàn bộ ${subtitleCues.length} đối tượng phụ đề (Shift+A).`);
      } else if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && ((selectedCueId && !subLayerLocked) || (selectedVideoClipId && !layer2Locked))) {
        e.preventDefault();
        handleDeleteSelectedTimelineItem();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [subtitleCues, selectedCueId, subLayerLocked, selectedVideoClipId, layer2Locked, videoClips, playing, history.version, docKey]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = Math.max(0.5, Math.min(2, speed));
      const hasDub = Boolean(voiceoverFile) && !layer1Muted && !layer1Hidden;
      const effOrigVol =
        muteOriginal || (hasDub && replaceOrigAudio)
          ? 0
          : hasDub
            ? Math.min(1, volume * 0.25)
            : Math.max(0, Math.min(1, volume));
      videoRef.current.volume = effOrigVol;
    }
    if (dubAudioRef.current) {
      dubAudioRef.current.playbackRate = Math.max(0.5, Math.min(2, speed));
      dubAudioRef.current.volume = layer1Muted || layer1Hidden ? 0 : Math.max(0, Math.min(1, voiceVolume));
    }
  }, [speed, volume, muteOriginal, voiceoverFile, replaceOrigAudio, layer1Muted, layer1Hidden, voiceVolume]);

  useEffect(() => {
    // Renders may wait in the queue (max 2 concurrent, e.g. behind a batch export).
    const running = jobs.some((j) => j.status === 'running' || (j.status as string) === 'queued');
    if (!running) return;
    const t = setInterval(loadAll, 1800);
    return () => clearInterval(t);
  }, [jobs]);

  const syncDubPlay = (targetTime: number) => {
    const a = dubAudioRef.current;
    if (!a || !voiceoverFile || layer1Muted || layer1Hidden) return;
    a.muted = false;
    a.volume = Math.max(0, Math.min(1, voiceVolume));
    a.playbackRate = Math.max(0.5, Math.min(2, speed));
    try {
      if (Math.abs(a.currentTime - targetTime) > 0.3) {
        a.currentTime = targetTime;
      }
    } catch {
      // ignore if metadata not yet loaded
    }
    lastDubSyncRef.current = Date.now();
    if (a.paused) {
      a.play().catch(() => {});
    }
  };

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => {});
      setPlaying(true);
    } else {
      videoRef.current.pause();
      if (dubAudioRef.current) dubAudioRef.current.pause();
      setPlaying(false);
    }
  };

  const seekTo = (sec: number) => {
    const clamped = Math.max(0, Math.min(duration, snapOn ? Math.round(sec * 4) / 4 : sec));
    setCurrentTime(clamped);
    if (videoRef.current) videoRef.current.currentTime = clamped;
    if (dubAudioRef.current && voiceoverFile) dubAudioRef.current.currentTime = clamped;
  };

  const handleImportMediaFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setImportingMedia(true);
    setErr(null);
    try {
      const f = fileList[0];
      if (/\.srt$/i.test(f.name)) {
        handleImportSrtToTimeline(f);
        return;
      }
      const imported = await api.importLocalMedia(f);
      await loadAll();
      if (/\.(mp4|mkv|webm|mov)$/i.test(imported.ext)) {
        setSelectedFile(imported.path);
        setHighlightedBinPath(imported.path);
        setTrimStart(0);
        setTrimEnd(0);
        setInspectorMode('video');
        setMsg(`Đã nhập video: ${imported.name}`);
      } else if (/\.(mp3|wav|m4a)$/i.test(imported.ext)) {
        setVoiceoverFile(imported.path);
        setHighlightedBinPath(imported.path);
        setMsg(`Đã nhập audio vào Layer giọng lồng: ${imported.name}`);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi nhập phương tiện.');
    } finally {
      setImportingMedia(false);
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleDeleteBinItem = () => {
    if (!highlightedBinPath) return;
    // Check if highlighted item is a project dub segment
    const matchedCue = subtitleCues.find((c) => c.audioPath === highlightedBinPath);
    if (matchedCue) {
      setSubtitleCues((prev) => prev.map((c) => (c.id === matchedCue.id ? { ...c, audioPath: '' } : c)));
      setHighlightedBinPath('');
      setMsg(`Đã gỡ đoạn âm thanh #${matchedCue.index} khỏi dự án.`);
      return;
    }
    if (highlightedBinPath === voiceoverFile) {
      setVoiceoverFile('');
      setHighlightedBinPath(selectedFile);
      setMsg('Đã gỡ track giọng lồng khỏi dự án.');
      return;
    }
    if (highlightedBinPath === selectedFile) {
      setSelectedFile('');
      setVoiceoverFile('');
      setSubtitleFile('');
      setSubtitleCues([]);
      setSelectedCueId(null);
      setSelectAllSubs(false);
      setCheSubOn(false);
      setTrimStart(0);
      setTrimEnd(0);
      setPlaying(false);
      setCurrentTime(0);
      setHighlightedBinPath('');
      setMsg('Đã dọn sạch video và các layer trên timeline.');
      return;
    }
    setMsg('Chọn một tệp trong danh sách để gỡ khỏi dự án.');
  };

  const handleImportSrtToTimeline = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseSrtToEditorCues(String(reader.result || ''));
      setSubtitleCues(parsed);
      if (parsed[0]) {
        setSelectedCueId(parsed[0].id);
        setSelectAllSubs(true);
        setInspectorMode('text');
      }
      setMsg(`Đã nạp ${parsed.length} khối phụ đề vào Layer phụ đề.`);
    };
    reader.readAsText(file);
  };

  const handleExportSubtitlesSrt = () => {
    if (!subtitleCues.length) {
      setErr('Chưa có lớp chữ nào để xuất SRT.');
      return;
    }
    const content = subtitleCues.map((c, idx) => `${idx + 1}\n${c.startTc} --> ${c.endTc}\n${c.text}`).join('\n\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectName.replace(/[^\w\-]+/g, '_')}_sub.srt`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg(`Đã xuất ${subtitleCues.length} câu phụ đề ra tệp SRT.`);
  };

  const handleRemixDub = async () => {
    if (!subtitleCues.some((c) => c.audioPath)) {
      setErr('Chưa có các đoạn âm thanh lồng tiếng để đồng bộ.');
      return;
    }
    setSyncBusy(true);
    setErr(null);
    try {
      const res = await api.remixDubSegments({ cues: subtitleCues as unknown as Array<Record<string, unknown>>, outputDir: dubOutputDir || undefined });
      setVoiceoverFile(res.audioPath);
      setDubNeedsSync(false);
      const spNote = res.spedUpCount > 0 ? ` • tự co tốc độ ${res.spedUpCount} câu chống đè tiếng` : '';
      setMsg(`Đã đồng bộ lại Audio (${res.cueCount} đoạn${spNote})!`);
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi đồng bộ Audio.');
    } finally {
      setSyncBusy(false);
    }
  };

  const handleSplitAtPlayhead = () => {
    // 1. If a subtitle cue is selected & spans playhead, split that cue into 2!
    const target = selectedCueId ? subtitleCues.find((c) => c.id === selectedCueId) : null;
    if (target && currentTime > target.startSec + 0.25 && currentTime < target.endSec - 0.25 && !subLayerLocked) {
      const words = target.text.trim().split(/\s+/);
      const half = Math.max(1, Math.floor(words.length / 2));
      const leftText = words.slice(0, half).join(' ') || target.text;
      const rightText = words.slice(half).join(' ') || target.text;
      const splitSec = Number(currentTime.toFixed(2));
      const next: EditorSubCue[] = [];
      for (const c of subtitleCues) {
        if (c.id === target.id) {
          next.push({ ...c, endSec: splitSec, endTc: secToSrtTc(splitSec), text: leftText });
          next.push({
            ...c,
            id: `cue_split_${Date.now()}`,
            startSec: splitSec,
            startTc: secToSrtTc(splitSec),
            text: rightText,
            audioPath: '',
          });
        } else {
          next.push(c);
        }
      }
      setSubtitleCues(next.map((c, i) => ({ ...c, index: i + 1 })));
      setDubNeedsSync(true);
      setMsg(`Đã cắt đôi khối phụ đề #${target.index} tại ${secToMMSS(splitSec)}.`);
      return;
    }

    // 2. Real Multi-clip Video Split at playhead!
    if (selectedFile && !layer2Locked) {
      const baseClips = videoClips.length > 0 ? videoClips : [{ id: 'vclip_1', startSec: 0, endSec: duration }];
      const hit = baseClips.find((c) => currentTime > c.startSec + 0.5 && currentTime < c.endSec - 0.5);
      if (hit) {
        const splitAt = Number(currentTime.toFixed(2));
        const nextClips: Array<{ id: string; startSec: number; endSec: number }> = [];
        for (const c of baseClips) {
          if (c.id === hit.id) {
            nextClips.push({ id: c.id, startSec: c.startSec, endSec: splitAt });
            nextClips.push({ id: `vclip_${Date.now()}`, startSec: splitAt, endSec: c.endSec });
          } else {
            nextClips.push(c);
          }
        }
        setVideoClips(nextClips);
        setSelectedVideoClipId(nextClips[nextClips.length - 1].id);
        setMsg(`Đã cắt tách video thành ${nextClips.length} đoạn tại ${secToMMSS(splitAt)} (chọn 1 đoạn rồi bấm Delete để xóa đoạn thừa).`);
        return;
      }
    }

    // Fallback: set video Trim In / Out
    if (trimStart === 0 || currentTime < trimStart) {
      setTrimStart(Math.floor(currentTime));
      setMsg(`Đặt điểm cắt đầu video (In) tại ${secToMMSS(currentTime)}.`);
    } else {
      setTrimEnd(Math.ceil(currentTime));
      setMsg(`Đặt điểm cắt cuối video (Out) tại ${secToMMSS(currentTime)}.`);
    }
  };

  const handleRippleCloseGaps = () => {
    if (!subtitleCues.length || subLayerLocked) {
      setErr('Chưa có đối tượng trên Layer phụ đề để khép khoảng.');
      return;
    }
    let cursor = Math.max(0, subtitleCues[0].startSec);
    const packed = subtitleCues.map((c, i) => {
      const len = Math.max(0.8, c.endSec - c.startSec);
      const startSec = Number(cursor.toFixed(2));
      const endSec = Number((startSec + len).toFixed(2));
      cursor = endSec + 0.15;
      return { ...c, index: i + 1, startSec, endSec, startTc: secToSrtTc(startSec), endTc: secToSrtTc(endSec) };
    });
    setSubtitleCues(packed);
    setDubNeedsSync(true);
    setMsg(`Đã xóa khép khoảng cho ${packed.length} khối phụ đề — bấm "Đồng bộ Audio" để ghép lại giọng khớp giờ mới.`);
  };

  const handleDeleteSelectedTimelineItem = () => {
    if (selectedVideoClipId && videoClips.length > 1 && !layer2Locked) {
      const rest = videoClips.filter((c) => c.id !== selectedVideoClipId);
      setVideoClips(rest);
      setSelectedVideoClipId(null);
      setMsg(`Đã xóa 1 đoạn video — còn lại ${rest.length} đoạn (khi Xuất video sẽ tự nối liền các đoạn còn lại).`);
      return;
    }
    if (selectedCueId && !selectAllSubs && !subLayerLocked) {
      const removed = subtitleCues.find((c) => c.id === selectedCueId);
      const rest = subtitleCues.filter((c) => c.id !== selectedCueId).map((c, i) => ({ ...c, index: i + 1 }));
      setSubtitleCues(rest);
      setSelectedCueId(null);
      setDubNeedsSync(true);
      if (rest.length === 0) setInspectorMode('video');
      setMsg(removed ? `Đã xóa khối phụ đề #${removed.index}.` : 'Đã xóa khối đã chọn.');
      return;
    }
    if (activeLayer === 'sub' && !subLayerLocked) {
      setSubtitleCues([]);
      setSelectedCueId(null);
      setSelectAllSubs(false);
      setInspectorMode('video');
      setMsg('Đã xóa toàn bộ Layer phụ đề.');
    } else if (activeLayer === 'audio' && !layer1Locked) {
      setVoiceoverFile('');
      setSubtitleCues((prev) => prev.map((c) => ({ ...c, audioPath: '' })));
      setMsg('Đã xóa Layer giọng lồng.');
    } else {
      setTrimStart(0);
      setTrimEnd(0);
      setVideoClips(selectedFile ? [{ id: 'vclip_1', startSec: 0, endSec: duration }] : []);
      setMsg('Đã khôi phục toàn bộ video gốc.');
    }
  };

  const handleExtractAudio = async () => {
    if (!selectedFile) {
      setErr('Chưa có video để tách âm.');
      return;
    }
    setErr(null);
    setMsg('Đang tách âm thanh bằng FFmpeg...');
    try {
      const job = await api.editorRun({ action: 'extract_audio', inputPath: selectedFile });
      setMsg(`Đang tách âm: ${job.outputName}`);
      setTimeout(async () => {
        await loadAll();
        const latest = (await api.editorExports()).files.find((f) => f.name === job.outputName);
        if (latest) {
          setVoiceoverFile(latest.path);
          setMuteOriginal(true);
          setMsg(`Đã tách âm thanh vào Layer giọng lồng (${latest.name}).`);
        }
      }, 2200);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi tách âm.');
    }
  };

  const handleSaveProject = async () => {
    try {
      const res = await api.saveProjectState(projectId, { ...docState } as unknown as Record<string, unknown>);
      setMsg(`Đã lưu dự án lúc ${new Date(res.savedAt).toLocaleTimeString('vi-VN')}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi lưu dự án.');
    }
  };

  const handleExportVideo = async () => {
    if (!selectedFile) {
      setErr('Chưa chọn video nguồn.');
      return;
    }
    setErr(null);
    setMsg('Đang render xuất video đầy đủ hiệu ứng, màu, phụ đề & giọng lồng...');
    try {
      // The server maps the editor document to studio_export options (same mapping as "Xuất hàng loạt").
      const job = await editorExtraApi.exportDoc({
        inputPath: selectedFile,
        doc: docState as unknown as Record<string, unknown>,
        flags: { voiceLayerOff: layer1Muted || layer1Hidden, subLayerHidden, durationSec: duration },
      });
      setExportModalJobId(job.id);
      setMsg(`Đang render (${job.encoder || 'FFmpeg'}): ${job.outputName}`);
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi xuất video.');
    }
  };

  const handleRunDubbing = async () => {
    if (!selectedFile && !subtitleFile) {
      setErr('Cần có video hoặc phụ đề để chạy Lồng tiếng AI.');
      return;
    }
    setDubBusy(true);
    setErr(null);
    try {
      const isClone = dubVoice.startsWith('voice_');
      const res = await api.createAiDubbing({
        videoPath: selectedFile || undefined,
        sourceMode: dubSourceMode,
        subtitlePath: subtitleFile || undefined,
        targetLang: dubLang,
        voice: isClone ? undefined : dubVoice,
        provider: isClone ? 'clone' : 'capcut',
        voiceProfileId: isClone ? dubVoice : undefined,
        addOriginalSub: dubAddOrigSub,
        addDubSub: dubAddDubSub,
        autoCheSub: dubAutoCheSub,
        outputDir: dubOutputDir || undefined,
        keepBackground: dubKeepBg || undefined,
        multiSpeaker: dubMultiSpeaker || undefined,
      });
      setVoiceoverFile(res.audioPath);
      if (res.backgroundPath) {
        // Dub sits on the clean instrumental stem instead of the ducked original mix.
        setBgmFile(res.backgroundPath);
        setBgmVolume(1.0);
        setReplaceOrigAudio(true);
      }
      if (res.dubSrtPath) setSubtitleFile(res.dubSrtPath);
      const rawCues = res.cues?.length ? res.cues : parseSrtToEditorCues(res.dubbedSrt || '');
      const loadedCues = rawCues.map(normalizeCueDuration);
      if (loadedCues.length) {
        setSubtitleCues(loadedCues);
        setSelectedCueId(loadedCues[0].id);
        setSelectAllSubs(true);
        setInspectorMode('text');
        seekTo(Math.max(0, loadedCues[0].startSec - 0.25));
      }
      if (res.autoCheSub) setCheSubOn(true);
      setDubOpen(false);
      const firstAt = loadedCues[0] ? ` (câu đầu ở ${secToMMSS(loadedCues[0].startSec)})` : '';
      const bgNote = res.backgroundPath
        ? ' • đã tách nhạc nền gốc vào layer nhạc nền'
        : dubKeepBg
          ? ' • không tách được nhạc nền, giữ âm gốc nhỏ'
          : '';
      const spkNote = res.speakers?.length
        ? ` • ${res.speakers.length} người nói${res.speakerProvider ? ` (${res.speakerProvider})` : ''}: ${res.speakers.map((s) => `${s.id} → ${s.voice} (${s.cueCount} câu)`).join(', ')}`
        : '';
      setMsg(`Lồng tiếng AI xong (${res.cueCount} câu${firstAt} • ${res.ttsProvider})${bgNote}${spkNote} — bấm Play để nghe ngay!`);
      if (res.warnings?.length) setErr(`Lưu ý: ${res.warnings.join(' • ')}`);
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi chạy Lồng tiếng AI.');
    } finally {
      setDubBusy(false);
    }
  };

  const handleCreateReview = async () => {
    setReviewBusy(true);
    setErr(null);
    try {
      const isClone = reviewVoice.startsWith('voice_');
      const existingText = subtitleCues.length > 0 ? subtitleCues.map((c) => c.text).join(' ').slice(0, 3000) : undefined;
      const res = await api.createReviewPhim({
        videoPath: selectedFile || undefined,
        sourceMode: reviewSourceMode,
        sourceText: existingText,
        characterName,
        storyContext,
        language: reviewLang,
        voice: isClone ? undefined : reviewVoice,
        provider: isClone ? 'clone' : 'capcut',
        voiceProfileId: isClone ? reviewVoice : undefined,
        includeQuotes: reviewQuote,
      });
      setReviewScript(res.script);
      setVoiceoverFile(res.audioPath);
      setSubtitleFile(res.srtPath);
      const parsed = parseSrtToEditorCues(res.srtContent || '');
      if (parsed.length) {
        setSubtitleCues(parsed);
        setSelectedCueId(parsed[0].id);
        setSelectAllSubs(true);
        setInspectorMode('text');
      }
      setReviewOpen(false);
      setMsg(`Đã tạo Review phim (${res.ttsProvider}) — bấm Play để nghe & xem phụ đề khớp thời gian!`);
      loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi tạo review phim.');
    } finally {
      setReviewBusy(false);
    }
  };

  const moveLayer = (key: LayerKey, dir: -1 | 1) => {
    setLayerOrder((prev) => {
      const idx = prev.indexOf(key);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
  };

  const selectedName = selectedFile ? selectedFile.split(/[\\/]/).pop() : 'Chưa chọn tệp';
  const presetValues = pickPresetValues(docState as unknown as Record<string, unknown>);
  const batchVideos: DownloadedFile[] = (() => {
    const seen = new Set<string>();
    return [...files, ...exportsList.filter((f) => /\.(mp4|mkv|webm|mov)$/i.test(f.ext))].filter((f) => {
      if (seen.has(f.path)) return false;
      seen.add(f.path);
      return true;
    });
  })();
  const audioExports = exportsList.filter((f) => /\.(mp3|wav|m4a)$/i.test(f.ext));
  const subExports = exportsList.filter((f) => /\.(srt|ass)$/i.test(f.ext));

  // Project-scoped audio items (matches ref_336.jpg left Media Bin — clean, NO clutter!)
  const projectAudioItems: Array<{ name: string; path: string; subLabel: string; ext: string; startSec?: number }> = [];
  if (subtitleCues.some((c) => c.audioPath)) {
    for (const c of subtitleCues) {
      if (!c.audioPath) continue;
      projectAudioItems.push({
        name: `AUDIO • ${c.audioName || `AUDIO_${String(c.index).padStart(3, '0')}.mp3`}`,
        path: c.audioPath,
        subLabel: secToHMS(c.audioDurSec || Math.max(1, c.endSec - c.startSec)),
        ext: '.mp3',
        startSec: c.startSec,
      });
    }
  } else if (voiceoverFile) {
    projectAudioItems.push({
      name: `AUDIO • ${voiceoverFile.split(/[\\/]/).pop()}`,
      path: voiceoverFile,
      subLabel: 'Giọng lồng dự án',
      ext: '.mp3',
    });
  }

  const binItems: Array<{ name: string; path: string; subLabel: string; ext: string; isVideo: boolean; startSec?: number }> = (() => {
    if (binFilter === 'video') {
      return files.map((f) => ({ name: f.name, path: f.path, subLabel: `${(f.size / (1024 * 1024)).toFixed(1)} MB`, ext: f.ext, isVideo: true }));
    }
    if (binFilter === 'audio') {
      return projectAudioItems.map((a) => ({ ...a, isVideo: false }));
    }
    if (binFilter === 'sub') {
      return subExports.map((f) => ({ name: f.name, path: f.path, subLabel: `${(f.size / 1024).toFixed(1)} KB`, ext: f.ext, isVideo: false }));
    }
    if (binFilter === 'exports') {
      return audioExports.map((f) => ({ name: f.name, path: f.path, subLabel: `${(f.size / (1024 * 1024)).toFixed(2)} MB`, ext: f.ext, isVideo: false }));
    }
    // Default 'project': videos + current project dubbed segments (exact ref_336.jpg!)
    return [
      ...files.map((f) => ({ name: f.name, path: f.path, subLabel: `${(f.size / (1024 * 1024)).toFixed(1)} MB`, ext: f.ext, isVideo: true })),
      ...projectAudioItems.map((a) => ({ ...a, isVideo: false })),
    ];
  })();

  const filteredBin = binItems.filter((f) => f.name.toLowerCase().includes(searchBin.toLowerCase()));

  const baseFilterCss = FILTERS.find((f) => f.id === filterPreset)?.css || '';
  const manualCss = `brightness(${(1 + brightness).toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(${saturation.toFixed(2)})`;
  const activeFilterCss = `${baseFilterCss} ${manualCss}`.trim();
  const flipCss = effectPreset === 'mirror_h' ? ' scaleX(-1)' : effectPreset === 'mirror_v' ? ' scaleY(-1)' : '';

  // Dynamic zoom-aware ruler ticks!
  const targetTicks = Math.max(6, Math.min(48, Math.round(10 * zoom)));
  const rawStep = Math.max(1, duration / targetTicks);
  const niceSteps = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 300, 600];
  const rulerStep = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep / 60) * 60;
  const ticks: number[] = [];
  for (let t = 0; t <= duration; t += rulerStep) ticks.push(t);
  const playheadPct = Math.min(99.8, (currentTime / Math.max(1, duration)) * 100);

  const selectedCue = subtitleCues.find((c) => c.id === selectedCueId) || null;
  const liveSubtitleCue =
    !subLayerHidden && selectedFile
      ? subtitleCues.find((c) => currentTime >= c.startSec && currentTime <= c.endSec) ||
        (inspectorMode === 'text' && selectedCue ? selectedCue : null)
      : null;

  const activeLayerIndex = layerOrder.indexOf(activeLayer);
  const activeLayerLocked = activeLayer === 'sub' ? subLayerLocked : activeLayer === 'audio' ? layer1Locked : layer2Locked;
  const activeLayerHidden = activeLayer === 'sub' ? subLayerHidden : activeLayer === 'audio' ? layer1Hidden : layer2Hidden;
  const activeLayerMuted = activeLayer === 'audio' ? layer1Muted : activeLayer === 'video' ? muteOriginal : false;
  const activeLayerCount =
    activeLayer === 'sub'
      ? subtitleCues.length
      : activeLayer === 'audio'
        ? subtitleCues.filter((c) => c.audioPath).length || (voiceoverFile ? 1 : 0)
        : selectedFile
          ? 1
          : 0;

  return (
    <div className="editor-studio">
      <input
        ref={importInputRef}
        type="file"
        accept="video/*,audio/*,.srt,.ass"
        hidden
        onChange={(e) => handleImportMediaFiles(e.target.files)}
      />

      {voiceoverFile && (
        <audio
          ref={dubAudioRef}
          key={voiceoverFile}
          src={api.mediaUrl(voiceoverFile)}
          preload="auto"
          onLoadedData={() => {
            if (videoRef.current && !videoRef.current.paused) {
              syncDubPlay(videoRef.current.currentTime);
            }
          }}
        />
      )}

      {/* Row 1: Editor Header */}
      <div className="editor-topbar">
        <div className="row" style={{ gap: 10 }}>
          <button className="btn" onClick={onBack}><ChevronLeft size={14} /> Quay về</button>
          <strong>{projectName}</strong>
          <span className="muted" style={{ fontSize: 11.5 }}>• Đã lưu</span>
        </div>
        <div className="row" style={{ gap: 7 }}>
          <select className="select" value={resolution} onChange={(e) => setResolution(e.target.value)}>
            <option value="1920x1080">Tùy chỉnh • 1920 × 1080</option>
            <option value="1080x1920">Shorts / TikTok • 1080 × 1920</option>
            <option value="1280x720">HD • 1280 × 720</option>
            <option value="1080x1080">Vuông • 1080 × 1080</option>
          </select>
          <button className="btn icon-btn" title={`Hoàn tác (Ctrl+Z)${history.undoCount ? ` • ${history.undoCount} bước` : ''}`} disabled={!history.canUndo} onClick={handleUndo}>
            <Undo2 size={14} />
          </button>
          <button className="btn icon-btn" title={`Làm lại (Ctrl+Y / Ctrl+Shift+Z)${history.redoCount ? ` • ${history.redoCount} bước` : ''}`} disabled={!history.canRedo} onClick={handleRedo}>
            <Redo2 size={14} />
          </button>
          <button className="btn icon-btn" title="Đặt lại cấu hình biến đổi & màu (có thể hoàn tác)" onClick={() => { setSpeed(1); setVolume(1); setOpacity(1); setScale(1); setRotate(0); setPosX(0.5); setPosY(0.5); setBrightness(0); setContrast(1); setSaturation(1); }}>
            <SlidersHorizontal size={14} />
          </button>
          <button className="btn icon-btn" title="Làm mới danh sách tệp & job" onClick={loadAll}><RefreshCw size={14} /></button>
          <button className="btn" onClick={handleSaveProject}><Save size={14} /> Lưu</button>
          <button className="btn" onClick={() => setHelpOpen((v) => !v)}><HelpCircle size={14} /> Help</button>
          <button className="btn" title="Lưu / áp dụng mẫu xuất (khung hình, màu, watermark, phụ đề...)" onClick={() => setPresetOpen(true)}>
            <LayoutTemplate size={14} /> Mẫu xuất
          </button>
          <button className="btn" title="Áp một mẫu xuất cho nhiều video cùng lúc" onClick={() => setBatchOpen(true)}>
            <Files size={14} /> Xuất hàng loạt
          </button>
          <button className="btn btn-export" onClick={handleExportVideo}><Upload size={14} /> Xuất video</button>
        </div>
      </div>

      {/* Row 2: Tool Sub-tabs */}
      <div className="editor-subtabs">
        {TOOL_TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} className={`editor-tab ${toolTab === t.id ? 'active' : ''}`} onClick={() => setToolTab(t.id)}>
              <Icon size={13} /> {t.label}
            </button>
          );
        })}
      </div>

      {helpOpen && (
        <div className="card" style={{ padding: '8px 12px', fontSize: 12 }}>
          <strong>Phím tắt & Thao tác:</strong> <b>Space</b> Play/Pause • <b>Ctrl+Z</b> Hoàn tác • <b>Ctrl+Y</b> Làm lại • <b>Shift+A</b> chọn toàn bộ Layer phụ đề • <b>Kéo thả</b> trực tiếp khối phụ đề trên timeline, kéo vùng <b>Che Sub</b> hoặc dòng chữ ngay trên Trình phát • Click tiêu đề <b>Layer</b> để mở <b>CHI TIẾT / LAYER</b> • Dùng thanh <b>Zoom</b> để phóng to timeline.
        </div>
      )}

      {/* Row 3: 3-Column Editor Workspace */}
      <div className="editor-main-3col">
        {/* Left Panel */}
        <div className="editor-panel">
          {toolTab === 'media' && (
            <>
              <button
                className="btn btn-lavender"
                style={{ width: '100%', justifyContent: 'center', marginBottom: 10 }}
                disabled={importingMedia}
                onClick={() => importInputRef.current?.click()}
              >
                <Plus size={14} /> {importingMedia ? 'Đang nhập...' : 'Nhập phương tiện'}
              </button>
              <div className="editor-bin-list">
                {filteredBin.map((f) => {
                  const active = highlightedBinPath === f.path || (f.isVideo && selectedFile === f.path);
                  return (
                    <div
                      key={f.path}
                      className={`bin-card ${active ? 'active' : ''}`}
                      onClick={() => {
                        setHighlightedBinPath(f.path);
                        if (f.isVideo) {
                          if (selectedFile !== f.path) {
                            setSelectedFile(f.path);
                            setTrimStart(0);
                            setTrimEnd(0);
                          }
                          setSelectedCueId(null);
                          setInspectorMode('video');
                        } else if (typeof f.startSec === 'number') {
                          seekTo(f.startSec);
                          const cue = subtitleCues.find((c) => c.audioPath === f.path);
                          if (cue) {
                            setSelectedCueId(cue.id);
                            setSelectAllSubs(false);
                          }
                        } else if (/\.(mp3|wav|m4a)$/i.test(f.ext)) {
                          setVoiceoverFile(f.path);
                          setMsg(`Đã gắn giọng lồng: ${f.name}`);
                        } else {
                          setSubtitleFile(f.path);
                        }
                      }}
                    >
                      {f.isVideo ? (
                        <img className="bin-thumb-img" src={api.editorThumbUrl(f.path)} alt="" loading="lazy" />
                      ) : (
                        <div className="bin-thumb">{f.ext.replace('.', '').toUpperCase()}</div>
                      )}
                      <div style={{ overflow: 'hidden', flex: 1, minWidth: 0 }}>
                        <div className="bin-name" title={f.name}>{f.isVideo ? `VIDEO • ${f.name}` : f.name}</div>
                        <div className="muted" style={{ fontSize: 10.5 }}>{f.subLabel}</div>
                      </div>
                    </div>
                  );
                })}
                {filteredBin.length === 0 && (
                  <div className="muted" style={{ fontSize: 12, textAlign: 'center', padding: 16 }}>
                    Chưa có tệp nào. Bấm "+ Nhập phương tiện" để thêm từ máy.
                  </div>
                )}
              </div>
              <div className="row" style={{ marginTop: 'auto', paddingTop: 8, gap: 6, flexWrap: 'nowrap' }}>
                <input className="input grow" style={{ minWidth: 60 }} placeholder="Tìm..." value={searchBin} onChange={(e) => setSearchBin(e.target.value)} />
                <select className="select" style={{ width: 88 }} value={binFilter} onChange={(e) => setBinFilter(e.target.value as typeof binFilter)}>
                  <option value="project">Tất cả</option>
                  <option value="video">Video</option>
                  <option value="audio">Audio</option>
                  <option value="sub">Phụ đề</option>
                  <option value="exports">Kho Export</option>
                </select>
                <button className="btn icon-btn" title="Gỡ mục đang chọn khỏi dự án" onClick={handleDeleteBinItem}>
                  <Trash2 size={13} />
                </button>
              </div>
            </>
          )}

          {toolTab === 'text' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>VĂN BẢN CHÈN TRÊN VIDEO</div>
              <div className="field">
                <label>Tiêu đề / Chữ cố định</label>
                <input className="input" placeholder="VD: Tập 1 - Phản đòn" value={overlayText} onChange={(e) => setOverlayText(e.target.value)} />
              </div>
              <div className="field">
                <label>Cỡ chữ ({overlayFontSize}px)</label>
                <input type="range" min={18} max={84} value={overlayFontSize} onChange={(e) => setOverlayFontSize(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Vị trí dọc Y ({overlayY}%)</label>
                <input type="range" min={5} max={90} value={overlayY} onChange={(e) => setOverlayY(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Màu chữ</label>
                <input type="color" value={overlayColor} onChange={(e) => setOverlayColor(e.target.value)} />
              </div>
              <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                <label>Chữ Watermark góc phải</label>
                <input className="input" value={watermarkText} onChange={(e) => setWatermarkText(e.target.value)} />
              </div>
            </div>
          )}

          {toolTab === 'sub' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>PHỤ ĐỀ SRT</div>
              <div className="muted" style={{ fontSize: 11.5 }}>Nhập phụ đề thủ công hoặc xuất các lớp chữ</div>
              <label className="btn btn-lavender" style={{ justifyContent: 'center' }}>
                <Plus size={14} /> Nhập tệp SRT
                <input type="file" accept=".srt" hidden onChange={(e) => handleImportSrtToTimeline(e.target.files?.[0])} />
              </label>
              <button className="btn" style={{ justifyContent: 'center' }} onClick={handleExportSubtitlesSrt}>
                <Upload size={13} /> Xuất lớp chữ ra SRT
              </button>
              {subtitleCues.length > 0 && (
                <button
                  className="btn btn-purple"
                  style={{ justifyContent: 'center' }}
                  onClick={() => {
                    setSelectAllSubs(true);
                    setSelectedCueId(subtitleCues[0].id);
                    setInspectorMode('text');
                  }}
                >
                  <CheckSquare size={14} /> Chọn cả Layer ({subtitleCues.length}) • Shift+A
                </button>
              )}
              <div className="field">
                <label>Chọn file SRT có sẵn</label>
                <select className="select" value={subtitleFile} onChange={(e) => setSubtitleFile(e.target.value)}>
                  <option value="">-- Không chọn --</option>
                  {subExports.map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
                </select>
              </div>
              <div className="sidebar-section-label" style={{ padding: 0, marginTop: 4 }}>VÙNG CHE SUB GỐC</div>
              <label className="row" style={{ gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={cheSubOn} onChange={(e) => setCheSubOn(e.target.checked)} /> Bật Che Sub gốc
              </label>
              <div className="field">
                <label>Vị trí Y ({cheSubY}%)</label>
                <input type="range" min={10} max={92} value={cheSubY} onChange={(e) => setCheSubY(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Chiều cao ({cheSubH}%)</label>
                <input type="range" min={6} max={32} value={cheSubH} onChange={(e) => setCheSubH(Number(e.target.value))} />
              </div>
            </div>
          )}

          {toolTab === 'crop' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>TỶ LỆ & KHUNG HÌNH</div>
              <div className="field">
                <label>Chế độ lấp khung xuất</label>
                <select className="select" value={aspectFill} onChange={(e) => setAspectFill(e.target.value as 'fit' | 'fill' | 'blur_bg')}>
                  <option value="fit">Vừa khung (giữ nguyên tỷ lệ)</option>
                  <option value="fill">Lấp đầy khung (Crop tâm)</option>
                  <option value="blur_bg">Nền mờ 9:16 (Reup TikTok/Shorts)</option>
                </select>
              </div>
              <div className="field">
                <label>Cắt khung nguồn</label>
                <select className="select" value={cropPreset} onChange={(e) => setCropPreset(e.target.value)}>
                  <option value="none">Giữ nguyên</option>
                  <option value="9_16">Cắt dọc 9:16</option>
                  <option value="16_9">Cắt ngang 16:9</option>
                  <option value="1_1">Cắt vuông 1:1</option>
                  <option value="4_3">Cắt 4:3</option>
                </select>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={showFrameGuide} onChange={(e) => setShowFrameGuide(e.target.checked)} /> Hiện khung biên biến đổi (cyan)
              </label>
            </div>
          )}

          {toolTab === 'audio' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>TRỘN ÂM THANH & HIỆU ỨNG</div>
              <div className="field">
                <label>Giọng lồng tiếng (Layer Audio)</label>
                <select className="select" value={voiceoverFile} onChange={(e) => setVoiceoverFile(e.target.value)}>
                  <option value="">-- Không dùng --</option>
                  {voiceoverFile && !audioExports.some((f) => f.path === voiceoverFile) && (
                    <option value={voiceoverFile}>{voiceoverFile.split(/[\\/]/).pop()}</option>
                  )}
                  {audioExports.map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
                </select>
              </div>
              {voiceoverFile && (
                <div className="field">
                  <label>
                    Nghe thử trực tiếp file lồng tiếng
                    {subtitleCues[0] && subtitleCues[0].startSec >= 3 ? ` (câu đầu từ ${secToMMSS(subtitleCues[0].startSec)})` : ''}
                  </label>
                  <audio controls src={api.mediaUrl(voiceoverFile)} style={{ width: '100%', height: 32 }} />
                  {subtitleCues[0] && subtitleCues[0].startSec >= 3 && (
                    <button
                      className="btn btn-lavender"
                      style={{ marginTop: 4, justifyContent: 'center', fontSize: 11.5 }}
                      onClick={() => {
                        const startAt = Math.max(0, subtitleCues[0].startSec - 0.15);
                        seekTo(startAt);
                        if (videoRef.current) {
                          videoRef.current.currentTime = startAt;
                          videoRef.current.play().catch(() => {});
                        }
                        if (dubAudioRef.current) {
                          dubAudioRef.current.currentTime = startAt;
                          dubAudioRef.current.play().catch(() => {});
                        }
                        setPlaying(true);
                      }}
                    >
                      <Play size={12} /> Nhảy & Phát ngay từ câu đầu ({secToMMSS(subtitleCues[0].startSec)})
                    </button>
                  )}
                </div>
              )}
              <div className="field">
                <label>Âm lượng giọng lồng ({Math.round(voiceVolume * 100)}%)</label>
                <input type="range" min={0.2} max={2} step={0.05} value={voiceVolume} onChange={(e) => setVoiceVolume(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Nhạc nền BGM</label>
                <select className="select" value={bgmFile} onChange={(e) => setBgmFile(e.target.value)}>
                  <option value="">-- Không có nhạc nền --</option>
                  {audioExports.map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Âm lượng BGM ({Math.round(bgmVolume * 100)}%)</label>
                <input type="range" min={0.05} max={1} step={0.05} value={bgmVolume} onChange={(e) => setBgmVolume(Number(e.target.value))} />
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={muteOriginal} onChange={(e) => setMuteOriginal(e.target.checked)} /> Tắt tiếng gốc
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={replaceOrigAudio} onChange={(e) => setReplaceOrigAudio(e.target.checked)} /> Thay hoàn toàn tiếng gốc bằng giọng lồng
              </label>

              {sfxList.length > 0 && (
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="sidebar-section-label" style={{ padding: 0 }}>KHO SFX & NHẠC NỀN CÓ SẴN</div>
                  {sfxList.map((s) => (
                    <div key={s.path} className="sfx-mini-row">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 11.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</div>
                        <span className="muted" style={{ fontSize: 10 }}>{s.category}</span>
                      </div>
                      <button
                        className="btn icon-btn"
                        title="Nghe thử"
                        onClick={() => {
                          const a = new Audio(api.mediaUrl(s.path));
                          a.play().catch(() => {});
                        }}
                      >
                        <Play size={11} />
                      </button>
                      <button
                        className={`btn ${bgmFile === s.path ? 'btn-active-tab' : ''}`}
                        style={{ padding: '3px 7px', fontSize: 10.5 }}
                        onClick={() => {
                          setBgmFile(s.path);
                          setMsg(`Đã gắn nhạc nền / SFX: ${s.name}`);
                        }}
                      >
                        Dùng
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {toolTab === 'transition' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>CHUYỂN CẢNH</div>
              <div className="effect-card-grid">
                {TRANSITIONS.map((t) => (
                  <button key={t.id} className={`effect-visual-card ${transitionPreset === t.id ? 'active' : ''}`} onClick={() => setTransitionPreset(t.id)}>
                    <div className="effect-thumb" style={{ background: t.grad }} />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {toolTab === 'effect' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto' }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>ÁNH SÁNG & CHI TIẾT</div>
              <div className="effect-card-grid">
                {EFFECTS.map((e) => (
                  <button key={e.id} className={`effect-visual-card ${effectPreset === e.id ? 'active' : ''}`} onClick={() => setEffectPreset(e.id)}>
                    <div className="effect-thumb" style={{ background: e.grad }} />
                    <span style={{ fontWeight: 700 }}>{e.label}</span>
                    <span className="muted" style={{ fontSize: 10, fontWeight: 400 }}>{e.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {toolTab === 'filter' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto' }}>
              <div className="sidebar-section-label" style={{ padding: 0 }}>BỘ LỌC MÀU</div>
              <div className="chip-grid">
                {FILTERS.map((f) => (
                  <button key={f.id} className={`chip-btn ${filterPreset === f.id ? 'active' : ''}`} onClick={() => setFilterPreset(f.id)}>
                    {f.label}
                  </button>
                ))}
              </div>
              <div className="sidebar-section-label" style={{ padding: 0, marginTop: 6 }}>CHỈNH MÀU THỦ CÔNG</div>
              <div className="field">
                <label>Độ sáng ({brightness >= 0 ? `+${brightness.toFixed(2)}` : brightness.toFixed(2)})</label>
                <input type="range" min={-0.35} max={0.35} step={0.02} value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Tương phản ({contrast.toFixed(2)})</label>
                <input type="range" min={0.5} max={2.0} step={0.05} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Bão hòa ({saturation.toFixed(2)})</label>
                <input type="range" min={0} max={2.2} step={0.05} value={saturation} onChange={(e) => setSaturation(Number(e.target.value))} />
              </div>
              <button className="btn" onClick={() => { setFilterPreset('none'); setBrightness(0); setContrast(1); setSaturation(1); }}>
                Đặt lại màu mặc định
              </button>
            </div>
          )}
        </div>

        {/* Center: Trình phát (matches ref_336 & ref_426!) */}
        <div className="editor-canvas-panel">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, alignItems: 'center' }}>
            <div>
              <strong style={{ fontSize: 13 }}>Trình phát</strong>
              <span className="muted" style={{ fontSize: 11, marginLeft: 8 }}>Xem trước lớp hình và âm thanh đang hoạt động</span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <button
                className={`btn ${aspectFill === 'fit' ? 'btn-active-tab' : ''}`}
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                onClick={() => { setAspectFill(aspectFill === 'fit' ? 'fill' : 'fit'); setScale(1); setPosX(0.5); setPosY(0.5); }}
              >
                Vừa khung
              </button>
              <button
                className={`btn ${toolTab === 'crop' || showFrameGuide ? 'btn-active-tab' : ''}`}
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                onClick={() => { setToolTab('crop'); setShowFrameGuide((v) => !v); }}
              >
                <Crop size={12} /> Cắt khung
              </button>
              <button
                className={`btn ${antiReup ? 'btn-purple' : ''}`}
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                title="Chống trùng lặp sâu: xóa metadata, zoom quỹ đạo động, xoay/lệch tốc ngẫu nhiên & đổi vân tay âm"
                onClick={() => {
                  setAntiReup((v) => !v);
                  setInspectorMode('video');
                }}
              >
                <ShieldCheck size={12} color={antiReup ? '#fde047' : '#a78bfa'} /> Anti-Reup{antiReup ? ' • BẬT' : ''}
              </button>
              <div className="row" style={{ gap: 2, flexWrap: 'nowrap' }}>
                <button
                  className={`btn ${wmConfig.enabled || removeWmOn || watermarkOn ? 'btn-active-tab' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                  onClick={() => setWmModalOpen(true)}
                >
                  <ShieldCheck size={12} color="#34d399" /> Watermark
                </button>
                {(wmConfig.enabled || removeWmOn || watermarkOn) && (
                  <button
                    className="btn icon-btn danger"
                    style={{ padding: '4px 6px' }}
                    title="Tắt nhanh Watermark"
                    onClick={() => {
                      setWmConfig((p) => ({ ...p, enabled: false }));
                      setWatermarkOn(false);
                      setRemoveWmOn(false);
                      setMsg('Đã tắt toàn bộ Watermark.');
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <button className={`btn ${cheSubOn ? 'btn-active-tab' : ''}`} style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => setCheSubOn((v) => !v)}>
                <Subtitles size={12} /> Che Sub
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            className="editor-stage"
            onClick={() => {
              if (selectedFile) {
                setInspectorMode('video');
                setSelectedCueId(null);
              }
            }}
          >
            {selectedFile && !layer2Hidden ? (
              <div
                className={`stage-video-wrap ${showFrameGuide ? 'video-transform-frame' : ''}`}
                style={{ transform: `scale(${scale}) rotate(${rotate}deg) translate(${(posX - 0.5) * 120}px, ${(posY - 0.5) * 120}px)${flipCss}` }}
                onDoubleClick={() => setShowFrameGuide((v) => !v)}
              >
                <video
                  ref={videoRef}
                  key={selectedFile}
                  src={api.mediaUrl(selectedFile)}
                  preload="auto"
                  onPlay={() => {
                    setPlaying(true);
                    syncDubPlay(videoRef.current?.currentTime || 0);
                  }}
                  onPause={() => {
                    setPlaying(false);
                    dubAudioRef.current?.pause();
                  }}
                  onSeeked={(e) => {
                    if (dubAudioRef.current && voiceoverFile) {
                      try {
                        dubAudioRef.current.currentTime = e.currentTarget.currentTime;
                        lastDubSyncRef.current = Date.now();
                      } catch {
                        // ignore
                      }
                    }
                  }}
                  onTimeUpdate={(e) => {
                    const t = e.currentTarget.currentTime;
                    // Skip deleted video clip gaps seamlessly during preview!
                    if (videoClips.length > 0 && !e.currentTarget.paused) {
                      const inAny = videoClips.some((c) => t >= c.startSec - 0.08 && t <= c.endSec + 0.08);
                      if (!inAny) {
                        const nextClip = videoClips.find((c) => c.startSec > t);
                        if (nextClip) {
                          e.currentTarget.currentTime = nextClip.startSec;
                          setCurrentTime(nextClip.startSec);
                          return;
                        }
                        e.currentTarget.pause();
                        setPlaying(false);
                        return;
                      }
                    }
                    setCurrentTime(t);
                    const a = dubAudioRef.current;
                    if (a && voiceoverFile && !e.currentTarget.paused && !layer1Muted && !layer1Hidden) {
                      const now = Date.now();
                      if (a.paused && a.readyState >= 2 && now - lastDubSyncRef.current > 600) {
                        syncDubPlay(t);
                      } else if (!a.paused && Math.abs(a.currentTime - t) > 1.25 && now - lastDubSyncRef.current > 2500) {
                        try {
                          a.currentTime = t;
                          lastDubSyncRef.current = now;
                        } catch {
                          // ignore
                        }
                      }
                    }
                  }}
                  onLoadedMetadata={(e) => {
                    const dur = Math.max(5, Math.ceil(e.currentTarget.duration));
                    setDuration(dur);
                    const keepClips =
                      clipsFileRef.current === selectedFile &&
                      videoClips.length > 0 &&
                      videoClips.every((c) => c.startSec >= 0 && c.endSec <= dur + 0.5);
                    if (!keepClips) {
                      history.absorb();
                      setVideoClips([{ id: 'vclip_1', startSec: 0, endSec: dur }]);
                      clipsFileRef.current = selectedFile;
                    }
                    setSelectedVideoClipId(null);
                    // Skip black 00:00 fade-in frame automatically so preview is immediately visible!
                    if (e.currentTarget.currentTime === 0 && dur > 2) {
                      e.currentTarget.currentTime = 0.6;
                      setCurrentTime(0.6);
                    }
                  }}
                  onEnded={() => { setPlaying(false); dubAudioRef.current?.pause(); }}
                  style={{
                    display: 'block',
                    width: aspectFill === 'fill' ? '100%' : 'auto',
                    height: aspectFill === 'fill' ? '100%' : 'auto',
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: aspectFill === 'fill' ? 'cover' : 'contain',
                    opacity,
                    filter: activeFilterCss,
                  }}
                />
                {showFrameGuide && (
                  <>
                    <span className="frame-handle tl" />
                    <span className="frame-handle tr" />
                    <span className="frame-handle bl" />
                    <span className="frame-handle br" />
                  </>
                )}
              </div>
            ) : (
              <div className="muted" style={{ textAlign: 'center', fontSize: 13 }}>
                Chọn một video bên trái hoặc bấm <b>+ Nhập phương tiện</b> để bắt đầu dựng
              </div>
            )}

            {selectedFile && removeWmOn && removeWmBoxes.map((b) => (
              <div
                key={b.id}
                style={{
                  position: 'absolute',
                  left: `${b.x}%`,
                  top: `${b.y}%`,
                  width: `${b.w}%`,
                  height: `${b.h}%`,
                  backdropFilter: b.mode === 'blur' ? `blur(${Math.max(4, Math.round(b.strength * 0.8))}px)` : b.mode === 'mosaic' ? 'blur(6px) contrast(1.4)' : undefined,
                  background: b.mode === 'solid' ? 'rgba(0,0,0,0.92)' : 'rgba(15,23,42,0.22)',
                  borderRadius: 4,
                  pointerEvents: 'none',
                  zIndex: 4,
                }}
              />
            ))}
            {selectedFile && (wmConfig.enabled && wmConfig.text.trim() ? (
              <div
                className={`wm-live-text ${wmConfig.motion === 'marquee' ? 'wm-anim-marquee' : wmConfig.motion === 'bounce' ? 'wm-anim-bounce' : wmConfig.motion === 'pulse' ? 'wm-anim-pulse' : ''}`}
                style={{
                  left: `${wmConfig.x}%`,
                  top: `${wmConfig.y}%`,
                  fontFamily: wmConfig.font,
                  fontWeight: wmConfig.bold ? 800 : 400,
                  fontStyle: wmConfig.italic ? 'italic' : 'normal',
                  fontSize: `${Math.max(12, Math.round(wmConfig.fontSize * 0.56))}px`,
                  opacity: wmConfig.opacity / 100,
                  color: wmConfig.color,
                  background: wmConfig.bgOn ? `${wmConfig.bgColor}${Math.round((wmConfig.bgOpacity / 100) * 255).toString(16).padStart(2, '0')}` : 'transparent',
                  padding: wmConfig.bgOn ? '4px 10px' : '2px 4px',
                  borderRadius: wmConfig.bgOn ? 6 : 0,
                  textShadow: wmConfig.outlineOn
                    ? `0 0 ${wmConfig.outlineWidth + 1}px ${wmConfig.outlineColor}, 1px 1px 0 ${wmConfig.outlineColor}, -1px -1px 0 ${wmConfig.outlineColor}`
                    : 'none',
                  animationDuration: `${Math.max(1.2, 6 / Math.max(0.3, wmConfig.speed)).toFixed(1)}s`,
                }}
              >
                {wmConfig.text}
              </div>
            ) : watermarkOn ? (
              <div className="stage-watermark">{watermarkText || 'N3ON STUDIO'}</div>
            ) : null)}
            {selectedFile && overlayText && (
              <div style={{ position: 'absolute', top: `${overlayY}%`, left: '50%', transform: 'translateX(-50%)', color: overlayColor, fontSize: Math.max(14, Math.round(overlayFontSize * 0.58)), fontWeight: 800, textShadow: '0 2px 6px #000', pointerEvents: 'none', zIndex: 4 }}>
                {overlayText}
              </div>
            )}

            {/* Real frosted-glass Che Sub bar — ONLY shown when video exists, DRAGGABLE vertically! */}
            {selectedFile && cheSubOn && (
              <div
                className="stage-chesub-frosted"
                title="Kéo lên / xuống để đặt đúng vị trí che sub gốc"
                style={{ top: `${cheSubY}%`, height: `${cheSubH}%` }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  const h = stageRef.current?.getBoundingClientRect().height || 300;
                  dragOverlayRef.current = { kind: 'chesub', startY: e.clientY, origVal: cheSubY, stageH: h };
                }}
              />
            )}

            {/* Cinematic Outlined Subtitle Overlay (exact ref_426.jpg — DRAGGABLE vertically!) */}
            {liveSubtitleCue && (
              <div
                className="stage-sub-overlay"
                title="Click để chỉnh kiểu chữ • Kéo lên/xuống để đổi vị trí"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedCueId(liveSubtitleCue.id);
                  setInspectorMode('text');
                }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  const h = stageRef.current?.getBoundingClientRect().height || 300;
                  dragOverlayRef.current = { kind: 'sub', startY: e.clientY, origVal: subMarginV, stageH: h };
                }}
                style={{
                  bottom: `${Math.max(8, Math.round(subMarginV * 0.42))}px`,
                  background: subBg,
                  color: subColor,
                  fontFamily: subFontName,
                  fontSize: Math.max(14, Math.round(subFontSize * 0.68)),
                  lineHeight: subLineHeight,
                  textShadow: `0 0 4px ${subOutline}, 2px 2px 2px ${subOutline}, -2px -2px 2px ${subOutline}, 2px -2px 2px ${subOutline}, -2px 2px 2px ${subOutline}`,
                }}
              >
                {liveSubtitleCue.text}
              </div>
            )}
          </div>

          <div className="player-transport">
            <span className="muted" style={{ fontFamily: 'Consolas, monospace', fontSize: 11.5 }}>
              {secToHMS(currentTime)} / {secToHMS(duration)}
            </span>
            <div className="row" style={{ gap: 5 }}>
              <button className="btn icon-btn" title="Về đầu" onClick={() => seekTo(0)}><SkipBack size={13} /></button>
              <button className="btn" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => seekTo(currentTime - 10)}><RotateCcw size={12} /> -10s</button>
              <button className="btn btn-lavender icon-btn" onClick={togglePlay}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
              <button className="btn" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => seekTo(currentTime + 10)}>+10s <RotateCw size={12} /></button>
              <button className="btn icon-btn" title="Về cuối" onClick={() => seekTo(duration)}><SkipForward size={13} /></button>
            </div>
            <button className="btn icon-btn" title="Toàn màn hình" onClick={() => stageRef.current?.requestFullscreen?.().catch(() => {})}><Maximize2 size={13} /></button>
          </div>

          <input type="range" className="player-scrub" min={0} max={Math.max(1, duration)} step={0.1} value={currentTime} onChange={(e) => seekTo(Number(e.target.value))} />

          {(msg || err) && (
            <div style={{ fontSize: 11.5, marginTop: 2 }}>
              {msg && <span className="ok-text" style={{ margin: 0 }}>{msg}</span>}
              {err && <span className="err-text" style={{ margin: 0 }}>{err}</span>}
            </div>
          )}
        </div>

        {/* Right Inspector: 3 Real Modes — CHI TIẾT / LAYER (ref_336), CHI TIẾT / TEXT (ref_426), CHI TIẾT / VIDEO */}
        <div className="editor-panel" style={{ overflowY: 'auto' }}>
          {inspectorMode === 'layer' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div className="sidebar-section-label" style={{ padding: 0 }}>CHI TIẾT / LAYER</div>
                <div className="muted" style={{ fontSize: 11 }}>Sắp xếp và quản lý lớp đang chọn trên timeline</div>
              </div>

              <div className="layer-detail-card">
                <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <div className="layer-detail-icon"><Layers size={15} /></div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="muted" style={{ fontSize: 10 }}>LAYER 0{activeLayerIndex + 1}</div>
                    <strong style={{ fontSize: 12.5, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {layerNames[activeLayer]}
                    </strong>
                  </div>
                </div>
                <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
                  <span className="pill">{activeLayerLocked ? 'Đang khóa' : 'Đang mở'}</span>
                  <span className="muted" style={{ fontSize: 11 }}>{activeLayerCount} đối tượng</span>
                </div>
              </div>

              <div className="field">
                <label>TÊN LAYER</label>
                <input
                  className="input"
                  value={layerNames[activeLayer]}
                  onChange={(e) => setLayerNames((prev) => ({ ...prev, [activeLayer]: e.target.value }))}
                />
              </div>

              <div className="field">
                <label>TRẠNG THÁI LAYER</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <button
                    className={`btn layer-state-btn ${activeLayerLocked ? 'active' : ''}`}
                    onClick={() => {
                      if (activeLayer === 'sub') setSubLayerLocked((v) => !v);
                      else if (activeLayer === 'audio') setLayer1Locked((v) => !v);
                      else setLayer2Locked((v) => !v);
                    }}
                  >
                    <Lock size={13} /> {activeLayerLocked ? 'Đã khóa chỉnh sửa' : 'Khóa chỉnh sửa'}
                  </button>
                  <button
                    className={`btn layer-state-btn ${activeLayerHidden ? 'active' : ''}`}
                    onClick={() => {
                      if (activeLayer === 'sub') setSubLayerHidden((v) => !v);
                      else if (activeLayer === 'audio') setLayer1Hidden((v) => !v);
                      else setLayer2Hidden((v) => !v);
                    }}
                  >
                    {activeLayerHidden ? <EyeOff size={13} /> : <Eye size={13} />} {activeLayerHidden ? 'Đang ẩn layer' : 'Ẩn layer'}
                  </button>
                  {activeLayer !== 'sub' && (
                    <button
                      className={`btn layer-state-btn ${activeLayerMuted ? 'active' : ''}`}
                      onClick={() => {
                        if (activeLayer === 'audio') setLayer1Muted((v) => !v);
                        else setMuteOriginal((v) => !v);
                      }}
                    >
                      {activeLayerMuted ? <VolumeX size={13} /> : <Volume2 size={13} />} {activeLayerMuted ? 'Đang tắt âm layer' : 'Tắt âm layer'}
                    </button>
                  )}
                </div>
              </div>

              {activeLayer !== 'sub' && (
                <div className="field">
                  <label>TĂNG ÂM TOÀN LAYER ({Math.round((activeLayer === 'audio' ? voiceVolume : volume) * 100)}%)</label>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={activeLayer === 'audio' ? voiceVolume : volume}
                    onChange={(e) => (activeLayer === 'audio' ? setVoiceVolume(Number(e.target.value)) : setVolume(Number(e.target.value)))}
                  />
                </div>
              )}

              <div className="field">
                <label>THỨ TỰ TRÊN TIMELINE</label>
                <div className="row" style={{ gap: 6 }}>
                  <button className="btn grow" style={{ justifyContent: 'center' }} onClick={() => moveLayer(activeLayer, -1)}>
                    <ArrowUp size={13} /> Đưa lên
                  </button>
                  <button className="btn grow" style={{ justifyContent: 'center' }} onClick={() => moveLayer(activeLayer, 1)}>
                    <ArrowDown size={13} /> Đưa xuống
                  </button>
                </div>
                <button className="btn danger" style={{ justifyContent: 'center', marginTop: 6 }} onClick={handleDeleteSelectedTimelineItem}>
                  <Trash2 size={13} /> Xóa layer
                </button>
              </div>
            </div>
          ) : inspectorMode === 'text' && subtitleCues.length > 0 ? (
            <>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                <div className="sidebar-section-label" style={{ padding: 0 }}>
                  CHI TIẾT / TEXT • {selectAllSubs ? `${subtitleCues.length} ĐỐI TƯỢNG` : `#${selectedCue?.index || 1}`}
                </div>
                <button className="btn" style={{ padding: '2px 7px', fontSize: 10.5 }} onClick={() => setInspectorMode('video')}>Video</button>
              </div>
              <div className="muted" style={{ fontSize: 10.5, marginBottom: 8 }}>
                {selectAllSubs ? 'Thay đổi sẽ áp dụng cho toàn bộ chữ đang chọn' : 'Đang chỉnh 1 khối phụ đề (bấm Shift+A để chọn cả Layer)'}
              </div>

              <div className="row" style={{ gap: 6, marginBottom: 10 }}>
                <button className={`btn ${textInspectorTab === 'basic' ? 'btn-active-tab' : ''}`} style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => setTextInspectorTab('basic')}>
                  Cấu hình
                </button>
                <button className={`btn ${textInspectorTab === 'advanced' ? 'btn-active-tab' : ''}`} style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => setTextInspectorTab('advanced')}>
                  Nâng cao
                </button>
                <button
                  className={`btn ${selectAllSubs ? 'btn-purple' : ''}`}
                  style={{ padding: '4px 8px', fontSize: 10.5, marginLeft: 'auto' }}
                  onClick={() => setSelectAllSubs((v) => !v)}
                >
                  {selectAllSubs ? 'Cả Layer' : '1 khối'}
                </button>
              </div>

              {textInspectorTab === 'basic' ? (
                <>
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label>Cỡ chữ</label>
                    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <input type="range" min={14} max={56} value={subFontSize} onChange={(e) => setSubFontSize(Number(e.target.value))} style={{ flex: 1 }} />
                      <input type="number" className="input inspector-num-box" min={14} max={56} value={subFontSize} onChange={(e) => setSubFontSize(Number(e.target.value))} />
                    </div>
                  </div>

                  <div className="field" style={{ marginBottom: 8 }}>
                    <label>Màu chữ</label>
                    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      <input type="color" value={subColor} onChange={(e) => setSubColor(e.target.value)} style={{ width: 32, height: 28, padding: 0, border: 'none', borderRadius: 6 }} />
                      <input className="input grow" style={{ padding: '4px 8px', fontSize: 11.5 }} value={subColor.toUpperCase()} onChange={(e) => setSubColor(e.target.value)} />
                    </div>
                  </div>

                  <div className="field" style={{ marginBottom: 10 }}>
                    <label>Khoảng cách dòng</label>
                    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <input type="range" min={0.9} max={2.0} step={0.05} value={subLineHeight} onChange={(e) => setSubLineHeight(Number(e.target.value))} style={{ flex: 1 }} />
                      <input type="number" className="input inspector-num-box" min={0.9} max={2.0} step={0.05} value={subLineHeight} onChange={(e) => setSubLineHeight(Number(e.target.value))} />
                    </div>
                  </div>

                  <div className="sidebar-section-label" style={{ padding: 0, marginBottom: 6 }}>KHO KIỂU CHỮ NGHỆ THUẬT</div>
                  <div className="sub-preset-grid">
                    {SUB_STYLE_PRESETS.map((pr) => {
                      const isActive = subPresetId === pr.id;
                      return (
                        <button
                          key={pr.id}
                          className={`sub-preset-btn ${isActive ? 'active' : ''}`}
                          style={{
                            color: pr.color,
                            background: pr.bg === 'transparent' ? '#0f131d' : pr.bg,
                            textShadow: `0 0 4px ${pr.outline}, 1px 1px 2px ${pr.outline}`,
                          }}
                          onClick={() => {
                            setSubPresetId(pr.id);
                            setSubColor(pr.color);
                            setSubOutline(pr.outline);
                            setSubBg(pr.bg);
                          }}
                        >
                          {pr.label}
                          {isActive && <span className="preset-check"><Check size={10} /></span>}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <>
                  {selectedCue && (
                    <div className="field" style={{ marginBottom: 8 }}>
                      <label>Nội dung câu #{selectedCue.index} ({secToMMSS(selectedCue.startSec)} – {secToMMSS(selectedCue.endSec)})</label>
                      <textarea
                        className="input"
                        rows={3}
                        value={selectedCue.text}
                        onChange={(e) =>
                          setSubtitleCues((prev) => prev.map((c) => (c.id === selectedCue.id ? { ...c, text: e.target.value } : c)))
                        }
                      />
                    </div>
                  )}
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label>Font chữ</label>
                    <select className="select" value={subFontName} onChange={(e) => setSubFontName(e.target.value)}>
                      <option value="Arial">Arial Bold</option>
                      <option value="Segoe UI">Segoe UI</option>
                      <option value="Tahoma">Tahoma</option>
                      <option value="Impact">Impact</option>
                    </select>
                  </div>
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label>Màu viền chữ</label>
                    <input type="color" value={subOutline} onChange={(e) => setSubOutline(e.target.value)} style={{ width: '100%', height: 28, padding: 0, border: 'none' }} />
                  </div>
                  <div className="field" style={{ marginBottom: 8 }}>
                    <label>Lề dưới ({subMarginV}px)</label>
                    <input type="range" min={10} max={240} value={subMarginV} onChange={(e) => setSubMarginV(Number(e.target.value))} />
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="sidebar-section-label" style={{ padding: 0, marginBottom: 8 }}>CHI TIẾT / VIDEO</div>
              <div className="pill" style={{ alignSelf: 'flex-start', marginBottom: 10 }}>Cấu hình</div>

              <div className="muted" style={{ fontSize: 11.5, marginBottom: 10 }}>
                Tệp<br />
                <strong title={selectedName || ''} style={{ color: 'var(--text)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {selectedName}
                </strong>
              </div>

              <div className="inspector-sliders">
                {[
                  { label: 'Tốc độ', val: speed, min: 0.5, max: 2, step: 0.05, set: setSpeed },
                  { label: 'Âm lượng', val: volume, min: 0, max: 2, step: 0.05, set: setVolume },
                  { label: 'Độ mờ', val: opacity, min: 0.1, max: 1, step: 0.05, set: setOpacity },
                  { label: 'Kích thước', val: scale, min: 0.5, max: 2, step: 0.05, set: setScale },
                  { label: 'Xoay', val: rotate, min: -180, max: 180, step: 1, set: setRotate },
                  { label: 'Ngang', val: posX, min: 0, max: 1, step: 0.02, set: setPosX },
                  { label: 'Dọc', val: posY, min: 0, max: 1, step: 0.02, set: setPosY },
                ].map((s) => (
                  <div key={s.label} className="inspector-row">
                    <div className="muted" style={{ fontSize: 11.5 }}>{s.label}</div>
                    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <input type="range" min={s.min} max={s.max} step={s.step} value={s.val} onChange={(e) => s.set(Number(e.target.value))} style={{ flex: 1 }} />
                      <input type="number" className="input inspector-num-box" min={s.min} max={s.max} step={s.step} value={s.val} onChange={(e) => s.set(Number(e.target.value))} />
                    </div>
                  </div>
                ))}
              </div>

              <div
                style={{
                  marginTop: 10,
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: antiReup ? '1px solid rgba(168,85,247,0.55)' : '1px solid var(--border)',
                  background: antiReup ? 'rgba(124,58,237,0.12)' : 'rgba(255,255,255,0.02)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <label className="row" style={{ gap: 7, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                  <input type="checkbox" checked={antiReup} onChange={(e) => setAntiReup(e.target.checked)} />
                  <ShieldCheck size={13} color="#a78bfa" /> Chống trùng lặp sâu (Anti-Reup Pro)
                </label>
                {antiReup && (
                  <>
                    <div className="field">
                      <label>Cấp độ biến đổi</label>
                      <select
                        className="select"
                        value={antiReupLevel}
                        onChange={(e) => {
                          const lv = e.target.value as 'light' | 'standard' | 'aggressive';
                          setAntiReupLevel(lv);
                          if (lv === 'aggressive') setAntiReupCut(true);
                        }}
                      >
                        <option value="light">Nhẹ • Zoom thở + Xoay vi mô + Xóa Metadata</option>
                        <option value="standard">Tiêu chuẩn • + Lật gương + Lệch tốc ngẫu nhiên</option>
                        <option value="aggressive">Mạnh • + Viền tối + Cắt nhịp vi mô phá VideoDNA</option>
                      </select>
                    </div>
                    <label className="row" style={{ gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                      <input type="checkbox" checked={antiReupAudio} onChange={(e) => setAntiReupAudio(e.target.checked)} />
                      Đổi vân tay âm thanh gốc (Pitch + Lọc phổ)
                    </label>
                    <label className="row" style={{ gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                      <input type="checkbox" checked={antiReupCut} onChange={(e) => setAntiReupCut(e.target.checked)} />
                      Cắt nhịp vi mô (~110ms / 4s phá chuỗi frame)
                    </label>
                    <div className="muted" style={{ fontSize: 10.5, lineHeight: 1.35 }}>
                      Mỗi bản xuất tự sinh bộ số ngẫu nhiên riêng (đồng bộ cả phụ đề & giọng lồng).
                      {voiceoverFile && antiReupCut ? ' Đang gắn giọng lồng nên tự bỏ cắt frame để giữ tròn tiếng.' : ''}
                    </div>
                  </>
                )}
              </div>

              {jobs.length > 0 && (
                <div style={{ marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                  <div className="muted" style={{ fontSize: 11 }}>Job: <b>{jobs[0].outputName}</b> ({jobs[0].status})</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Row 4: Bottom Multi-Layer Interactive Timeline (TIMELINE / LAYER TỰ DO — exact ref_336.jpg!) */}
      <div className="editor-timeline">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <div className="row" style={{ gap: 5 }}>
            <strong style={{ fontSize: 11, marginRight: 4, color: 'var(--muted)', letterSpacing: 0.4 }}>TIMELINE / LAYER TỰ DO</strong>
            <button
              className="btn icon-btn"
              title="Sao chép khối đang chọn"
              onClick={() => {
                if (selectedCue) {
                  setCopiedCue(selectedCue);
                  setMsg(`Đã sao chép khối phụ đề #${selectedCue.index}.`);
                } else {
                  setMsg('Chọn 1 khối phụ đề để sao chép.');
                }
              }}
            >
              <Copy size={12} />
            </button>
            <button className="btn" style={{ padding: '4px 8px', fontSize: 11.5 }} title="Cắt khối tại playhead" onClick={handleSplitAtPlayhead}>
              <Scissors size={12} /> Cắt
            </button>
            <button
              className="btn"
              style={{ padding: '4px 8px', fontSize: 11.5 }}
              title="Dán khối tại vị trí playhead"
              onClick={() => {
                if (!copiedCue) {
                  setMsg('Chưa có khối nào trong bộ nhớ tạm.');
                  return;
                }
                const len = Math.max(1, copiedCue.endSec - copiedCue.startSec);
                const startSec = Number(currentTime.toFixed(2));
                const endSec = Number((startSec + len).toFixed(2));
                const clone: EditorSubCue = {
                  ...copiedCue,
                  id: `cue_paste_${Date.now()}`,
                  index: subtitleCues.length + 1,
                  startSec,
                  endSec,
                  startTc: secToSrtTc(startSec),
                  endTc: secToSrtTc(endSec),
                };
                setSubtitleCues((prev) => [...prev, clone].sort((a, b) => a.startSec - b.startSec).map((c, i) => ({ ...c, index: i + 1 })));
                setSelectedCueId(clone.id);
                setMsg(`Đã dán khối phụ đề tại ${secToMMSS(startSec)}.`);
              }}
            >
              <Clipboard size={12} /> Dán
            </button>
            <button className="btn icon-btn" title="Mở Lồng tiếng AI" onClick={() => setDubOpen(true)}>
              <Mic size={12} />
            </button>
            <button className="btn" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={handleExtractAudio}>
              <Music size={12} /> Tách âm
            </button>
            <button className="btn icon-btn" title="Xóa khối / layer đang chọn" onClick={handleDeleteSelectedTimelineItem}>
              <Trash2 size={12} />
            </button>
            <button className="btn" style={{ padding: '4px 8px', fontSize: 11.5 }} title="Đẩy sát các khối phụ đề để bỏ khoảng trống" onClick={handleRippleCloseGaps}>
              <Minimize2 size={12} /> Xóa khép khoảng
            </button>
          </div>

          <div className="row" style={{ gap: 6 }}>
            {subtitleCues.some((c) => c.audioPath) && (
              <button
                className={`btn ${dubNeedsSync ? 'btn-export' : ''}`}
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={syncBusy}
                title="Ghép lại file giọng lồng theo đúng vị trí mới kéo trên timeline (tự co tốc độ chống đè tiếng)"
                onClick={handleRemixDub}
              >
                <AudioLines size={12} /> {syncBusy ? 'Đang ghép...' : dubNeedsSync ? 'Đồng bộ Audio *' : 'Đồng bộ Audio'}
              </button>
            )}
            <button className="btn btn-dub" onClick={() => setDubOpen(true)}><AudioLines size={13} /> Lồng tiếng</button>
            <button className="btn btn-purple" onClick={() => setReviewOpen(true)}><Sparkles size={13} /> Review phim</button>
            <button className={`btn ${snapOn ? 'btn-active-tab' : ''}`} style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={() => setSnapOn((s) => !s)}>
              <Magnet size={12} /> Bắt dính
            </button>
            <span className="muted" style={{ fontSize: 11 }}>Zoom</span>
            <input type="range" min={1} max={6} step={0.25} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={{ width: 72 }} />
            <button className="btn" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={() => setZoom(1)}>Toàn bộ</button>
          </div>
        </div>

        <div className="timeline-scroll-shell">
          <div className="timeline-grid-inner" style={{ width: `${Math.round(zoom * 100)}%`, minWidth: '100%' }}>
            {/* Ruler Row */}
            <div className="layer-row ruler-row">
              <div className="layer-meta sticky-meta" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: 10 }}>LAYERS / TIME</span>
                <button className="btn icon-btn" style={{ padding: '2px 5px' }} title="Thêm phụ đề" onClick={() => setToolTab('sub')}><Plus size={11} /></button>
              </div>
              <div
                ref={timelineTrackWidthRef}
                className="editor-ruler-bar"
                onMouseDown={(e) => {
                  scrubbingRef.current = true;
                  const rect = e.currentTarget.getBoundingClientRect();
                  seekTo(Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))) * duration);
                }}
              >
                {ticks.map((t) => (
                  <span key={t} className="editor-ruler-tick" style={{ left: `${(t / Math.max(1, duration)) * 100}%` }}>
                    {secToMMSS(t)}
                  </span>
                ))}
                <div className="playhead-line" style={{ left: `${playheadPct}%` }}><span className="playhead-knob" /></div>
              </div>
            </div>

            {/* Dynamic Ordered Layers */}
            {layerOrder.map((key) => {
              if (key === 'sub' && subtitleCues.length === 0) return null;
              if (key === 'audio' && !voiceoverFile && !subtitleCues.some((c) => c.audioPath)) return null;

              const isSelectedLayer = inspectorMode === 'layer' && activeLayer === key;

              if (key === 'sub') {
                return (
                  <div key="sub" className={`layer-row ${isSelectedLayer ? 'layer-active' : ''}`}>
                    <div
                      className="layer-meta sticky-meta"
                      style={{ cursor: 'pointer' }}
                      onClick={() => { setActiveLayer('sub'); setInspectorMode('layer'); }}
                    >
                      <span className="layer-title-txt" style={{ color: '#e9d5ff' }} title={layerNames.sub}>{layerNames.sub}</span>
                      <div className="row" style={{ gap: 3 }} onClick={(e) => e.stopPropagation()}>
                        <button className="layer-icon-btn" title="Chọn tất cả (Shift+A)" onClick={() => { setSelectAllSubs(true); setSelectedCueId(subtitleCues[0]?.id || null); setInspectorMode('text'); }}><Plus size={10} /></button>
                        <button className={`layer-icon-btn ${subLayerLocked ? 'on' : ''}`} title="Khóa" onClick={() => setSubLayerLocked((v) => !v)}><Lock size={10} /></button>
                        <button className={`layer-icon-btn ${subLayerHidden ? 'on' : ''}`} title="Ẩn phụ đề" onClick={() => setSubLayerHidden((v) => !v)}><Eye size={10} /></button>
                        <button className="layer-icon-btn" title="Xóa layer" onClick={() => { if (!subLayerLocked) { setSubtitleCues([]); setSelectedCueId(null); setInspectorMode('video'); } }}><Trash2 size={10} /></button>
                      </div>
                    </div>
                    <div
                      className="layer-track"
                      style={{ opacity: subLayerHidden ? 0.35 : 1 }}
                      onClick={(e) => {
                        if (e.target !== e.currentTarget) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        seekTo(Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))) * duration);
                      }}
                    >
                      {subtitleCues.map((c) => {
                        const leftPct = Math.min(98, (c.startSec / Math.max(1, duration)) * 100);
                        const widthPct = Math.max(1.2, ((c.endSec - c.startSec) / Math.max(1, duration)) * 100);
                        const active = selectAllSubs || selectedCueId === c.id;
                        return (
                          <div
                            key={c.id}
                            className={`sub-cue-block ${active ? 'selected' : ''}`}
                            style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                            title={`${c.startTc} → ${c.endTc}\n${c.text}\n(Kéo ngang để dịch thời gian)`}
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              setSelectAllSubs(false);
                              setSelectedCueId(c.id);
                              setSelectedVideoClipId(null);
                              setInspectorMode('text');
                              seekTo(c.startSec);
                              if (!subLayerLocked && timelineTrackWidthRef.current) {
                                dragCueRef.current = {
                                  id: c.id,
                                  mode: 'move',
                                  startX: e.clientX,
                                  origStart: c.startSec,
                                  origEnd: c.endSec,
                                  trackWidth: timelineTrackWidthRef.current.getBoundingClientRect().width,
                                };
                              }
                            }}
                          >
                            <span
                              className="cue-handle-l"
                              title="Kéo mép trái để chỉnh giờ bắt đầu"
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                if (subLayerLocked || !timelineTrackWidthRef.current) return;
                                setSelectAllSubs(false);
                                setSelectedCueId(c.id);
                                dragCueRef.current = {
                                  id: c.id,
                                  mode: 'trimL',
                                  startX: e.clientX,
                                  origStart: c.startSec,
                                  origEnd: c.endSec,
                                  trackWidth: timelineTrackWidthRef.current.getBoundingClientRect().width,
                                };
                              }}
                            />
                            {c.speaker && (
                              <span
                                style={{ flexShrink: 0, fontSize: 9, fontWeight: 700, padding: '0 4px', marginRight: 4, borderRadius: 4, background: 'rgba(0,0,0,0.35)', pointerEvents: 'none' }}
                                title={`Người nói ${c.speaker}`}
                              >
                                {c.speaker}
                              </span>
                            )}
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none' }}>{c.text}</span>
                            <span
                              className="cue-handle-r"
                              title="Kéo mép phải để chỉnh độ dài"
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                if (subLayerLocked || !timelineTrackWidthRef.current) return;
                                setSelectAllSubs(false);
                                setSelectedCueId(c.id);
                                dragCueRef.current = {
                                  id: c.id,
                                  mode: 'trimR',
                                  startX: e.clientX,
                                  origStart: c.startSec,
                                  origEnd: c.endSec,
                                  trackWidth: timelineTrackWidthRef.current.getBoundingClientRect().width,
                                };
                              }}
                            />
                          </div>
                        );
                      })}
                      <div className="playhead-line" style={{ left: `${playheadPct}%` }} />
                    </div>
                  </div>
                );
              }

              if (key === 'audio') {
                return (
                  <div key="audio" className={`layer-row ${isSelectedLayer ? 'layer-active' : ''}`}>
                    <div
                      className="layer-meta sticky-meta"
                      style={{ cursor: 'pointer' }}
                      onClick={() => { setActiveLayer('audio'); setInspectorMode('layer'); }}
                    >
                      <span className="layer-title-txt" style={{ color: '#93c5fd' }} title={layerNames.audio}>{layerNames.audio}</span>
                      <div className="row" style={{ gap: 3 }} onClick={(e) => e.stopPropagation()}>
                        <button className={`layer-icon-btn ${layer1Locked ? 'on' : ''}`} onClick={() => setLayer1Locked((v) => !v)}><Lock size={10} /></button>
                        <button className={`layer-icon-btn ${layer1Hidden ? 'on' : ''}`} onClick={() => setLayer1Hidden((v) => !v)}><Eye size={10} /></button>
                        <button className={`layer-icon-btn ${layer1Muted ? 'on' : ''}`} onClick={() => setLayer1Muted((v) => !v)}>
                          {layer1Muted ? <VolumeX size={10} /> : <Volume2 size={10} />}
                        </button>
                        <button className="layer-icon-btn" onClick={() => !layer1Locked && setVoiceoverFile('')}><Trash2 size={10} /></button>
                      </div>
                    </div>
                    <div
                      className="layer-track"
                      style={{ opacity: layer1Muted || layer1Hidden ? 0.38 : 1 }}
                      onClick={(e) => {
                        if (e.target !== e.currentTarget) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        seekTo(Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))) * duration);
                      }}
                    >
                      {subtitleCues.some((c) => c.audioPath) ? (
                        subtitleCues
                          .filter((c) => c.audioPath)
                          .map((c) => {
                            const segDur = c.audioDurSec && c.audioDurSec > 0 ? c.audioDurSec : Math.min(c.endSec - c.startSec, Math.max(1.5, c.text.length * 0.12));
                            const leftPct = Math.min(98, (c.startSec / Math.max(1, duration)) * 100);
                            const widthPct = Math.max(1.2, (segDur / Math.max(1, duration)) * 100);
                            return (
                              <div
                                key={`a_${c.id}`}
                                className={`dub-seg-block ${selectedCueId === c.id ? 'selected' : ''}`}
                                style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                                title={`${c.audioName || `AUDIO_${c.index}`} (${segDur.toFixed(1)}s) — Click để nghe thử câu này`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedCueId(c.id);
                                  seekTo(c.startSec);
                                  if (c.audioPath) {
                                    const previewSeg = new Audio(api.mediaUrl(c.audioPath));
                                    previewSeg.play().catch(() => {});
                                  }
                                }}
                              >
                                ♫ {c.index}
                              </div>
                            );
                          })
                      ) : voiceoverFile ? (
                        <div className="track-clip audio">AUDIO • {voiceoverFile.split(/[\\/]/).pop()}</div>
                      ) : null}
                      <div className="playhead-line" style={{ left: `${playheadPct}%` }} />
                    </div>
                  </div>
                );
              }

              return (
                <div key="video" className={`layer-row ${isSelectedLayer ? 'layer-active' : ''}`}>
                  <div
                    className="layer-meta sticky-meta"
                    style={{ cursor: 'pointer' }}
                    onClick={() => { setActiveLayer('video'); setInspectorMode('layer'); }}
                  >
                    <span className="layer-title-txt" title={layerNames.video}>{layerNames.video}</span>
                    <div className="row" style={{ gap: 3 }} onClick={(e) => e.stopPropagation()}>
                      <button className={`layer-icon-btn ${layer2Locked ? 'on' : ''}`} onClick={() => setLayer2Locked((v) => !v)}><Lock size={10} /></button>
                      <button className={`layer-icon-btn ${layer2Hidden ? 'on' : ''}`} onClick={() => setLayer2Hidden((v) => !v)}><Eye size={10} /></button>
                      <button className={`layer-icon-btn ${muteOriginal ? 'on' : ''}`} onClick={() => setMuteOriginal((v) => !v)}>
                        {muteOriginal ? <VolumeX size={10} /> : <Volume2 size={10} />}
                      </button>
                      <button className="layer-icon-btn" onClick={() => !layer2Locked && handleDeleteBinItem()}><Trash2 size={10} /></button>
                    </div>
                  </div>
                  <div
                    className="layer-track"
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      seekTo(Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))) * duration);
                      setInspectorMode('video');
                    }}
                  >
                    {selectedFile && (videoClips.length > 0 ? videoClips : [{ id: 'vclip_1', startSec: 0, endSec: duration }]).map((vc, idx) => {
                      const leftPct = Math.min(99, (vc.startSec / Math.max(1, duration)) * 100);
                      const widthPct = Math.max(1.5, ((vc.endSec - vc.startSec) / Math.max(1, duration)) * 100);
                      const isSel = selectedVideoClipId === vc.id;
                      return (
                        <div
                          key={vc.id}
                          className={`track-clip filmstrip-clip vclip-seg ${isSel ? 'selected' : ''}`}
                          style={{
                            position: 'absolute',
                            left: `${leftPct}%`,
                            width: `${Math.min(100 - leftPct, widthPct)}%`,
                            top: 2,
                            bottom: 2,
                            backgroundImage: `url("${api.editorFilmstripUrl(selectedFile)}")`,
                          }}
                          title={`Đoạn ${idx + 1}: ${secToMMSS(vc.startSec)} – ${secToMMSS(vc.endSec)} (Bấm Cắt để tách • Delete để xóa đoạn này)`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedVideoClipId(vc.id);
                            setSelectedCueId(null);
                            setInspectorMode('video');
                            const rect = e.currentTarget.parentElement?.getBoundingClientRect();
                            if (rect) {
                              seekTo(Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))) * duration);
                            }
                          }}
                        >
                          <span className="filmstrip-label">
                            {videoClips.length > 1 ? `CLIP ${idx + 1} [${secToMMSS(vc.startSec)}–${secToMMSS(vc.endSec)}]` : `VIDEO • ${selectedName}`}
                          </span>
                        </div>
                      );
                    })}
                    <div className="playhead-line" style={{ left: `${playheadPct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* EXPORT PROGRESS MODAL (RTX NVENC GPU + live % + speed + open output) */}
      {exportModalJobId && (() => {
        const ej = jobs.find((j) => j.id === exportModalJobId);
        if (!ej) return null;
        return (
          <div className="modal-backdrop" onClick={() => ej.status !== 'running' && setExportModalJobId(null)}>
            <div className="modal-box" style={{ width: 'min(540px, 95vw)', gap: 12 }} onClick={(e) => e.stopPropagation()}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="row" style={{ gap: 10 }}>
                  <div className="hero-icon purple"><Upload size={18} /></div>
                  <div>
                    <h2 className="card-title" style={{ margin: 0 }}>
                      {ej.status === 'done' ? 'Xuất video hoàn tất!' : ej.status === 'error' ? 'Xuất video thất bại' : 'Đang xuất video...'}
                    </h2>
                    <div className="muted" style={{ fontSize: 11.5 }}>{ej.encoder || 'FFmpeg'} • {ej.outputName}</div>
                  </div>
                </div>
                <button className="btn icon-btn" onClick={() => setExportModalJobId(null)}><X size={15} /></button>
              </div>

              <div>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {ej.status === 'running'
                      ? `Tốc độ render: ${ej.speed || 'đang đo...'}`
                      : ej.status === 'done'
                        ? 'Hoàn thành 100%'
                        : (ej.status as string) === 'queued'
                          ? 'Đang chờ trong hàng đợi render...'
                          : (ej.status as string) === 'cancelled'
                            ? 'Đã huỷ'
                            : 'Có lỗi xảy ra'}
                  </span>
                  <strong style={{ fontSize: 18 }}>{ej.status === 'done' ? 100 : ej.progress}%</strong>
                </div>
                <div className="progress-bar" style={{ height: 10 }}>
                  <div
                    className="progress-fill"
                    style={{
                      width: `${ej.status === 'done' ? 100 : ej.progress}%`,
                      background: ej.status === 'error' ? '#ef4444' : ej.status === 'done' ? '#10b981' : undefined,
                    }}
                  />
                </div>
              </div>

              {ej.status === 'error' && ej.error && (
                <div className="err-text" style={{ fontSize: 11.5, margin: 0 }}>{ej.error}</div>
              )}

              {ej.status === 'done' && ej.outputPath && (
                <video controls src={api.mediaUrl(ej.outputPath)} style={{ width: '100%', maxHeight: 260, borderRadius: 8, background: '#000' }} />
              )}

              <div className="row" style={{ justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <button className="btn" onClick={() => api.openFolder(ej.outputPath)}>
                  <FolderOpen size={14} /> Mở thư mục xuất
                </button>
                <button className="btn btn-purple" onClick={() => setExportModalJobId(null)}>
                  {ej.status === 'running' ? 'Ẩn xuống nền' : 'Đóng'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <PresetManager
        open={presetOpen}
        currentValues={presetValues}
        onClose={() => setPresetOpen(false)}
        onApply={(p) => {
          // applyDocState => the change is recorded by useUndoHistory as a single undoable step.
          applyDocState(p.values);
          setMsg(`Đã áp dụng mẫu xuất "${p.name}" (Ctrl+Z để hoàn tác).`);
        }}
        onMessage={setMsg}
      />

      <BatchExportModal
        open={batchOpen}
        videos={batchVideos}
        currentValues={presetValues}
        defaultSelected={selectedFile}
        onClose={() => {
          setBatchOpen(false);
          loadAll();
        }}
        onQueued={(m) => {
          setMsg(m);
          loadAll();
        }}
      />

      {/* MODAL 3: WATERMARK STUDIO (Tạo watermark + Xóa watermark — exact Rinachi 1-to-1!) */}
      <WatermarkModal
        open={wmModalOpen}
        videoPath={selectedFile}
        currentTime={currentTime}
        initialConfig={wmConfig}
        initialRemoveOn={removeWmOn}
        initialRemoveBoxes={removeWmBoxes}
        onClose={() => setWmModalOpen(false)}
        onApply={({ config, removeOn, removeBoxes }) => {
          setWmConfig(config);
          setWatermarkOn(config.enabled);
          if (config.text) setWatermarkText(config.text);
          setRemoveWmOn(removeOn);
          setRemoveWmBoxes(removeBoxes);
          const parts = [];
          if (config.enabled && config.text) parts.push(`Watermark "${config.text}" (${config.motion})`);
          if (removeOn && removeBoxes.length) parts.push(`Xóa ${removeBoxes.length} vùng watermark`);
          setMsg(parts.length ? `Đã áp dụng: ${parts.join(' + ')}.` : 'Đã tắt Watermark.');
        }}
      />

      {/* MODAL 1: LỒNG TIẾNG AI */}
      {dubOpen && (
        <div className="modal-backdrop" onClick={() => setDubOpen(false)}>
          <div className="modal-box" style={{ width: 'min(860px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <div className="row" style={{ gap: 10 }}>
                <AudioLines size={20} color="#60a5fa" />
                <div>
                  <h2 className="card-title" style={{ margin: 0, fontSize: 18 }}>Lồng tiếng AI</h2>
                  <div className="muted" style={{ fontSize: 11.5 }}>{projectName}</div>
                </div>
              </div>
              <div className="row">
                <span className="pill">Thiết lập trước khi chạy</span>
                <button className="btn icon-btn" onClick={() => setDubOpen(false)}><X size={15} /></button>
              </div>
            </div>

            <div className="review-banner">
              <span>AI dịch lời thoại: <strong>Trực tuyến • Multi-AI / Google Translate</strong></span>
              <button className="btn" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => { setDubOpen(false); onOpenSettings?.(); }}>
                Thiết lập chung ›
              </button>
            </div>

            <div className="split-2" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 12 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontWeight: 700 }}><span className="pill">01</span> Nội dung nguồn</div>
                <div className="segmented-2">
                  <button className={dubSourceMode === 'sub' ? 'active' : ''} onClick={() => setDubSourceMode('sub')}>T Layer phụ đề</button>
                  <button className={dubSourceMode === 'audio' ? 'active' : ''} onClick={() => setDubSourceMode('audio')}>🎵 Âm thanh gốc</button>
                </div>
                <div className="field">
                  <label>{dubSourceMode === 'audio' ? 'Âm thanh để tạo phụ đề' : 'Layer phụ đề nguồn'}</label>
                  <select className="select" value={dubLayer} onChange={(e) => setDubLayer(e.target.value)}>
                    <option value="Layer 3">Video chính ({selectedName})</option>
                    <option value="Layer 2">Giọng lồng ({voiceoverFile ? voiceoverFile.split(/[\\/]/).pop() : 'Trống'})</option>
                  </select>
                </div>
                <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                  N3ON Studio sẽ nhận dạng lời thoại từ 1 đối tượng đã chọn bằng faster-whisper local, tự dịch từng câu và ghép âm thanh đúng từng mốc thời gian.
                </div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div style={{ fontWeight: 700 }}><span className="pill">02</span> Giọng đọc & đầu ra</div>
                  <span className="muted" style={{ fontSize: 11 }}>CapCut TTS • Trực tuyến</span>
                </div>
                <div className="field">
                  <label>Ngôn ngữ giọng đọc</label>
                  <select
                    className="select"
                    value={dubLang}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDubLang(next);
                      if (!dubVoice.startsWith('voice_')) {
                        if (next === 'Spanish (Latin America)') setDubVoice('capcut-es-recap');
                        else if (next === 'Spanish (Spain)') setDubVoice('es-ES-AlvaroNeural');
                        else if (next === 'Brazilian Portuguese') setDubVoice('capcut-pt-recap');
                        else if (next === 'English') setDubVoice('capcut-en-recap');
                        else setDubVoice('capcut-hoatngon');
                      }
                    }}
                  >
                    <option value="Tiếng Việt">Tiếng Việt</option>
                    <option value="English">English</option>
                    <option value="Spanish (Latin America)">Español (Latinoamérica)</option>
                    <option value="Spanish (Spain)">Español (España)</option>
                    <option value="Brazilian Portuguese">Português (Brasil)</option>
                  </select>
                </div>
                <div className="field">
                  <label>Giọng đọc</label>
                  <select className="select" value={dubVoice} onChange={(e) => setDubVoice(e.target.value)}>
                    <optgroup label="Español / Português (Tier-2 Ngoại)">
                      <option value="capcut-es-recap">Narrador Resumen Rápido - es-MX</option>
                      <option value="capcut-es-drama">Narradora Drama / Manhwa - es-MX</option>
                      <option value="es-ES-AlvaroNeural">Álvaro Documental - es-ES</option>
                      <option value="capcut-pt-recap">Narrador Resumo Rápido - pt-BR</option>
                      <option value="capcut-pt-drama">Narradora Drama / Manhwa - pt-BR</option>
                    </optgroup>
                    <optgroup label="English / Tiếng Việt">
                      <option value="capcut-en-recap">Movie Recap Narrator - en-US</option>
                      <option value="en-US-AriaNeural">Aria Expressive - en-US</option>
                      <option value="capcut-hoatngon">Cô Gái Hoạt Ngôn - vi-VN</option>
                      <option value="capcut-namreview">Nam Review Phim - vi-VN</option>
                      <option value="capcut-kechuyen">Giọng Kể Chuyện Trầm - vi-VN</option>
                    </optgroup>
                    {voiceProfiles.length > 0 && (
                      <optgroup label="Hồ sơ Giọng Clone">
                        {voiceProfiles.map((vp) => <option key={vp.id} value={vp.id}>★ {vp.name}</option>)}
                      </optgroup>
                    )}
                  </select>
                </div>
                <label className="row" style={{ gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={dubAddOrigSub} onChange={(e) => setDubAddOrigSub(e.target.checked)} /> Thêm phụ đề gốc
                </label>
                <label className="row" style={{ gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={dubAddDubSub} onChange={(e) => setDubAddDubSub(e.target.checked)} /> Phụ đề theo giọng lồng
                </label>
                <label className="row" style={{ gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={dubAutoCheSub} onChange={(e) => setDubAutoCheSub(e.target.checked)} /> Tự động che phụ đề gốc trong video
                </label>
                <label className="row" style={{ gap: 6, fontSize: 12 }} title="Tách giọng nói khỏi nhạc nền/hiệu ứng, giọng lồng sẽ nằm trên nhạc nền gốc đầy đủ thay vì âm gốc bị vặn nhỏ.">
                  <input type="checkbox" checked={dubKeepBg} onChange={(e) => setDubKeepBg(e.target.checked)} /> Giữ nhạc nền gốc (tách giọng)
                </label>
                <label className="row" style={{ gap: 6, fontSize: 12 }} title="Nhận diện từng người nói và gán cho mỗi người một giọng đọc riêng.">
                  <input type="checkbox" checked={dubMultiSpeaker} onChange={(e) => setDubMultiSpeaker(e.target.checked)} /> Nhiều giọng theo người nói
                </label>
              </div>
            </div>

            <div className="card" style={{ marginTop: 12, padding: '10px 14px' }}>
              <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>Thư mục lưu kết quả</div>
              <div className="row">
                <input className="input grow" value={dubOutputDir} onChange={(e) => setDubOutputDir(e.target.value)} />
                <button className="btn" onClick={() => api.openFolder(dubOutputDir)}><FolderOpen size={14} /> Mở thư mục</button>
              </div>
            </div>

            <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                {dubKeepBg
                  ? 'Tách nhạc nền gốc làm layer nhạc nền + giọng lồng khớp mốc thời gian & lớp phụ đề tím vào timeline.'
                  : 'Giữ nhạc nền 25% + thêm giọng lồng khớp mốc thời gian & lớp phụ đề tím vào timeline.'}
              </span>
              <div className="row">
                <button className="btn" onClick={() => setDubOpen(false)}>Hủy</button>
                <button className="btn btn-lavender" disabled={dubBusy} onClick={handleRunDubbing}>
                  <AudioLines size={14} /> {dubBusy ? 'Đang tách lời, dịch & lồng tiếng...' : 'Tạo lồng tiếng'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: REVIEW PHIM */}
      {reviewOpen && (
        <div className="modal-backdrop" onClick={() => setReviewOpen(false)}>
          <div className="modal-box" style={{ width: 'min(860px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <div className="row" style={{ gap: 10 }}>
                <Sparkles size={20} color="#c084fc" />
                <div>
                  <h2 className="card-title" style={{ margin: 0, fontSize: 18 }}>Review phim</h2>
                  <div className="muted" style={{ fontSize: 11.5 }}>{projectName}</div>
                </div>
              </div>
              <div className="row">
                <span className="pill">Tạo kịch bản & giọng đọc</span>
                <button className="btn icon-btn" onClick={() => setReviewOpen(false)}><X size={15} /></button>
              </div>
            </div>

            <div className="review-banner">
              <span>AI viết kịch bản review: <strong>Đa nhà cung cấp (OpenAI / Gemini / DeepSeek / Ollama)</strong></span>
              <button className="btn" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => { setReviewOpen(false); onOpenSettings?.(); }}>
                Thiết lập chung ›
              </button>
            </div>

            <div className="split-2" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 12 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontWeight: 700 }}><span className="pill">01</span> Nội dung nguồn</div>
                <div className="segmented-2">
                  <button className={reviewSourceMode === 'sub' ? 'active' : ''} onClick={() => setReviewSourceMode('sub')}>T Layer phụ đề</button>
                  <button className={reviewSourceMode === 'audio' ? 'active' : ''} onClick={() => setReviewSourceMode('audio')}>🎵 Âm thanh gốc</button>
                </div>
                <div className="field">
                  <label>Nhân vật chính</label>
                  <input className="input" placeholder="Tự nhận diện hoặc nhập tên muốn dùng" value={characterName} onChange={(e) => setCharacterName(e.target.value)} />
                </div>
                <div className="field">
                  <label>Ngữ cảnh cốt truyện</label>
                  <textarea className="input" rows={3} placeholder="Bổ sung cốt truyện / tóm tắt nội dung phim..." value={storyContext} onChange={(e) => setStoryContext(e.target.value)} />
                </div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontWeight: 700 }}><span className="pill">02</span> Giọng đọc & đầu ra</div>
                <div className="field">
                  <label>Ngôn ngữ giọng đọc</label>
                  <select
                    className="select"
                    value={reviewLang}
                    onChange={(e) => {
                      const next = e.target.value;
                      setReviewLang(next);
                      if (!reviewVoice.startsWith('voice_')) {
                        if (next === 'Spanish (Latin America)') setReviewVoice('capcut-es-recap');
                        else if (next === 'Spanish (Spain)') setReviewVoice('es-ES-AlvaroNeural');
                        else if (next === 'Brazilian Portuguese') setReviewVoice('capcut-pt-recap');
                        else if (next === 'English') setReviewVoice('capcut-en-recap');
                        else setReviewVoice('capcut-hoatngon');
                      }
                    }}
                  >
                    <option value="Tiếng Việt">Tiếng Việt</option>
                    <option value="English">English</option>
                    <option value="Spanish (Latin America)">Español (Latinoamérica)</option>
                    <option value="Spanish (Spain)">Español (España)</option>
                    <option value="Brazilian Portuguese">Português (Brasil)</option>
                  </select>
                </div>
                <div className="field">
                  <label>Giọng đọc (Neural / Giọng Clone)</label>
                  <select className="select" value={reviewVoice} onChange={(e) => setReviewVoice(e.target.value)}>
                    <optgroup label="Español / Português (Tier-2 Ngoại)">
                      <option value="capcut-es-recap">Narrador Resumen Rápido - es-MX</option>
                      <option value="capcut-es-drama">Narradora Drama / Manhwa - es-MX</option>
                      <option value="es-ES-AlvaroNeural">Álvaro Documental - es-ES</option>
                      <option value="capcut-pt-recap">Narrador Resumo Rápido - pt-BR</option>
                      <option value="capcut-pt-drama">Narradora Drama / Manhwa - pt-BR</option>
                    </optgroup>
                    <optgroup label="English / Tiếng Việt">
                      <option value="capcut-en-recap">Movie Recap Narrator - en-US</option>
                      <option value="en-US-AriaNeural">Aria Expressive - en-US</option>
                      <option value="capcut-hoatngon">Cô Gái Hoạt Ngôn - vi-VN</option>
                      <option value="capcut-namreview">Nam Review Phim - vi-VN</option>
                      <option value="capcut-kechuyen">Giọng Kể Chuyện Trầm - vi-VN</option>
                    </optgroup>
                    {voiceProfiles.length > 0 && (
                      <optgroup label="Hồ sơ Giọng Clone">
                        {voiceProfiles.map((vp) => <option key={vp.id} value={vp.id}>★ {vp.name}</option>)}
                      </optgroup>
                    )}
                  </select>
                </div>
                <label className="row" style={{ gap: 6, marginTop: 4 }}>
                  <input type="checkbox" checked={reviewQuote} onChange={(e) => setReviewQuote(e.target.checked)} /> Văn bản trích dẫn
                </label>
                {reviewScript && (
                  <div className="muted" style={{ fontSize: 11.5, background: '#10141d', padding: 8, borderRadius: 6, maxHeight: 100, overflowY: 'auto' }}>
                    {reviewScript}
                  </div>
                )}
              </div>
            </div>

            <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
              <span className="muted" style={{ fontSize: 12 }}>Tạo lời dẫn review & phụ đề tự động chèn vào timeline.</span>
              <div className="row">
                <button className="btn" onClick={() => setReviewOpen(false)}>Hủy</button>
                <button className="btn btn-lavender" disabled={reviewBusy} onClick={handleCreateReview}>
                  <Sparkles size={14} /> {reviewBusy ? 'Đang tạo review phim...' : 'Tạo review phim'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
