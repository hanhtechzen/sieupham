import argparse
import base64
import importlib.util
import json
import os
import sys
import traceback


def emit_json(obj):
    print(json.dumps(obj, ensure_ascii=True), flush=True)


def add_extra_paths(extra_paths_str: str):
    if not extra_paths_str:
        return
    dll_dirs = []
    for p in extra_paths_str.split(os.pathsep):
        p = p.strip()
        if p and os.path.isdir(p) and p not in sys.path:
            sys.path.insert(0, p)
        if p and os.path.isdir(p):
            for sub in ("nvidia/cublas/bin", "nvidia/cudnn/bin", "nvidia/cuda_runtime/bin"):
                cand = os.path.join(p, *sub.split("/"))
                if os.path.isdir(cand):
                    dll_dirs.append(cand)
    if dll_dirs:
        os.environ["PATH"] = os.pathsep.join(dll_dirs) + os.pathsep + os.environ.get("PATH", "")
        if hasattr(os, "add_dll_directory"):
            for d in dll_dirs:
                try:
                    os.add_dll_directory(d)
                except Exception:
                    pass


def has_mod(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def cmd_probe(args):
    mods = [
        "edge_tts",
        "faster_whisper",
        "ctranslate2",
        "sentencepiece",
        "rapidocr",
        "cv2",
        "onnxruntime",
        "PIL",
        "numpy",
        "vieneu",
        "chatterbox",
        "torch",
        "torchaudio",
        "demucs",
        "resemblyzer",
        "speechbrain",
    ]
    res = {m: has_mod(m) for m in mods}
    res["python_version"] = sys.version.split()[0]
    res["executable"] = sys.executable
    print(json.dumps({"ok": True, "modules": res}, ensure_ascii=False))


def fmt_srt_time(seconds: float) -> str:
    ms = max(0, int(round(seconds * 1000)))
    h = ms // 3600000
    m = (ms % 3600000) // 60000
    s = (ms % 60000) // 1000
    r = ms % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{r:03d}"


def decode_audio_ffmpeg(input_path: str, ffmpeg_bin: str = "ffmpeg"):
    import subprocess
    import numpy as np

    cmd = [
        ffmpeg_bin or "ffmpeg",
        "-nostdin",
        "-threads", "0",
        "-i", input_path,
        "-f", "s16le",
        "-ac", "1",
        "-acodec", "pcm_s16le",
        "-ar", "16000",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(f"FFmpeg decode audio thất bại: {proc.stderr.decode('utf-8', errors='ignore')[-300:]}")
    return np.frombuffer(proc.stdout, np.int16).astype(np.float32) / 32768.0


def cmd_whisper(args):
    from faster_whisper import WhisperModel

    model_name = args.model or "small"
    download_root = args.model_dir if args.model_dir and os.path.isdir(args.model_dir) else None

    # Check if local HuggingFace snapshot already exists
    local_snapshot = None
    if download_root:
        cand_dir = os.path.join(download_root, f"models--Systran--faster-whisper-{model_name}", "snapshots")
        if os.path.isdir(cand_dir):
            snaps = [os.path.join(cand_dir, d) for d in os.listdir(cand_dir) if os.path.isdir(os.path.join(cand_dir, d))]
            if snaps:
                local_snapshot = snaps[0]

    model_source = local_snapshot or model_name
    import ctranslate2

    has_cuda = False
    try:
        has_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        has_cuda = False

    cpu_threads = min(12, max(4, os.cpu_count() or 8))
    used_device = "cpu"
    model = None
    if has_cuda:
        try:
            model = WhisperModel(model_source, device="cuda", compute_type="float16", download_root=download_root)
            used_device = "cuda"
        except Exception:
            model = None
    if model is None:
        model = WhisperModel(model_source, device="cpu", compute_type="int8", cpu_threads=cpu_threads, download_root=download_root)
        used_device = "cpu"

    audio_np = decode_audio_ffmpeg(args.input, args.ffmpeg or "ffmpeg")
    lang = None if (not args.lang or args.lang == "auto") else args.lang
    total_dur = float(len(audio_np)) / 16000.0
    want_words = bool(getattr(args, "words", False))

    # Pass 1: Fast beam_size=1 + sensitive VAD (runs in ~1.5-3s on RTX CUDA, ~8s on 12-thread CPU)
    def _run_transcribe(use_vad):
        kwargs = dict(language=lang, beam_size=1, condition_on_previous_text=False)
        if want_words:
            kwargs["word_timestamps"] = True
        if use_vad:
            kwargs["vad_filter"] = True
            kwargs["vad_parameters"] = dict(threshold=0.22, min_speech_duration_ms=200, min_silence_duration_ms=900, speech_pad_ms=300)
        else:
            kwargs["vad_filter"] = False
            kwargs["no_speech_threshold"] = 0.78
            kwargs["compression_ratio_threshold"] = 2.6
        return model.transcribe(audio_np, **kwargs)

    try:
        segs_iter, info = _run_transcribe(True)
        seg_list = [s for s in segs_iter if (s.text or "").strip()]
    except Exception:
        # If CUDA runtime DLL error occurs during execution, fall back cleanly to fast multi-thread CPU!
        if used_device == "cuda":
            model = WhisperModel(model_source, device="cpu", compute_type="int8", cpu_threads=cpu_threads, download_root=download_root)
            used_device = "cpu"
            segs_iter, info = _run_transcribe(True)
            seg_list = [s for s in segs_iter if (s.text or "").strip()]
        else:
            raise

    last_end = float(seg_list[-1].end) if seg_list else 0.0

    # Pass 2: If VAD dropped music/singing/loud-BGM sections (sparse coverage or stopped early), re-run full track without VAD!
    if total_dur > 30.0 and (len(seg_list) < max(5, int(total_dur / 18.0)) or last_end < total_dur * 0.65):
        segs_iter2, info2 = _run_transcribe(False)
        seg_list2 = [s for s in segs_iter2 if (s.text or "").strip()]
        if len(seg_list2) > len(seg_list):
            seg_list = seg_list2
            info = info2

    srt_blocks = []
    words_out = []
    idx = 1
    prev_txt = ""
    for seg in seg_list:
        txt = (seg.text or "").strip()
        if not txt or txt == prev_txt:
            continue
        prev_txt = txt
        if want_words:
            for w in getattr(seg, "words", None) or []:
                wtxt = (getattr(w, "word", "") or "").strip()
                if not wtxt:
                    continue
                ws = float(getattr(w, "start", 0.0) or 0.0)
                we = float(getattr(w, "end", ws) or ws)
                words_out.append(
                    {
                        "word": wtxt,
                        "start": round(ws, 3),
                        "end": round(max(we, ws + 0.05), 3),
                        "prob": round(float(getattr(w, "probability", 0.0) or 0.0), 3),
                        "segment": idx - 1,
                    }
                )
        start_t = float(seg.start)
        raw_end = float(seg.end)
        # Clamp Whisper silence/music-stretched segments so a single line never spans 60s
        max_dur = max(3.5, min(14.0, len(txt) * 0.14 + 1.5))
        end_t = min(raw_end, start_t + max_dur)
        if end_t <= start_t + 0.35:
            end_t = start_t + 0.8
        srt_blocks.append(f"{idx}\n{fmt_srt_time(start_t)} --> {fmt_srt_time(end_t)}\n{txt}\n")
        idx += 1

    result = {
        "ok": True,
        "language": getattr(info, "language", lang or "unknown"),
        "duration": getattr(info, "duration", 0),
        "srt": "\n".join(srt_blocks).strip(),
        "provider": f"faster-whisper-{model_name}-{used_device}",
    }
    if want_words:
        result["words"] = words_out
    emit_json(result)


def cmd_m2m100(args):
    import ctranslate2
    import sentencepiece as spm

    model_dir = args.model_dir
    if not model_dir or not os.path.isdir(model_dir):
        raise RuntimeError("Không tìm thấy thư mục model M2M100 local.")

    sp_path = os.path.join(model_dir, "sentencepiece.bpe.model")
    if not os.path.isfile(sp_path):
        raise RuntimeError("Thiếu sentencepiece.bpe.model trong thư mục M2M100.")

    sp = spm.SentencePieceProcessor()
    sp.load(sp_path)
    translator = ctranslate2.Translator(model_dir, device="cpu")

    payload = json.loads(open(args.input, "r", encoding="utf-8").read())
    lines = payload.get("lines", [])
    src_lang = payload.get("src_lang", "zh")
    tgt_lang = payload.get("tgt_lang", "vi")

    src_tok = f"__{src_lang}__"
    tgt_tok = f"__{tgt_lang}__"

    encoded = [[src_tok] + sp.encode(str(line), out_type=str) + ["</s>"] for line in lines]
    target_prefixes = [[tgt_tok] for _ in lines]
    results = translator.translate_batch(encoded, target_prefix=target_prefixes, beam_size=2, max_batch_size=16)

    translated = []
    for res in results:
        tokens = [t for t in res.hypotheses[0] if t not in (tgt_tok, "</s>", "<s>")]
        translated.append(sp.decode(tokens).strip())

    print(json.dumps({"ok": True, "lines": translated, "provider": "m2m100-local"}, ensure_ascii=False))


def cmd_vieneu(args):
    from vieneu import Vieneu

    if args.model_dir and os.path.isdir(args.model_dir):
        hf_cache = os.path.join(args.model_dir, "hf-cache")
        if os.path.isdir(hf_cache):
            os.environ["HF_HOME"] = hf_cache
            os.environ["HUGGINGFACE_HUB_CACHE"] = os.path.join(hf_cache, "hub")

    payload = json.loads(open(args.input, "r", encoding="utf-8").read())
    text = payload.get("text", "").strip()
    out_path = args.output
    ref_audio = payload.get("ref_audio") or None
    ref_text = payload.get("ref_text") or ""

    tts = Vieneu()
    if ref_audio and os.path.isfile(ref_audio):
        audio = tts.infer(text=text, ref_audio=ref_audio, ref_text=ref_text)
    else:
        audio = tts.infer(text=text)
    tts.save(audio, out_path)
    print(json.dumps({"ok": True, "path": out_path, "provider": "vieneu-local"}, ensure_ascii=False))


def cmd_chatterbox(args):
    import torchaudio as ta
    from chatterbox.tts import ChatterboxTTS

    payload = json.loads(open(args.input, "r", encoding="utf-8").read())
    text = payload.get("text", "").strip()
    ref_audio = payload.get("ref_audio")
    out_path = args.output

    device = "cuda" if has_mod("torch") else "cpu"
    model = ChatterboxTTS.from_pretrained(device=device)
    wav = model.generate(text, audio_prompt_path=ref_audio)
    ta.save(out_path, wav, model.sr)
    print(json.dumps({"ok": True, "path": out_path, "provider": "chatterbox-voice-clone"}, ensure_ascii=False))


def cmd_comic_ocr(args):
    import cv2
    import numpy as np
    from rapidocr import RapidOCR

    img = cv2.imread(args.input)
    if img is None:
        raise RuntimeError("Không đọc được ảnh đầu vào.")
    h, w = img.shape[:2]

    engine = RapidOCR()
    res = engine(img)

    raw_boxes = []
    if res is not None:
        boxes = getattr(res, "boxes", None)
        txts = getattr(res, "txts", None)
        scores = getattr(res, "scores", None)
        if boxes is not None and txts is not None:
            for i in range(len(txts)):
                txt = str(txts[i] or "").strip()
                score = float(scores[i]) if scores is not None and i < len(scores) else 1.0
                if not txt or score < 0.35:
                    continue
                pts = np.array(boxes[i], dtype=np.float32)
                x1, y1 = float(np.min(pts[:, 0])), float(np.min(pts[:, 1]))
                x2, y2 = float(np.max(pts[:, 0])), float(np.max(pts[:, 1]))
                raw_boxes.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2, "text": txt, "score": score})

    # Group nearby OCR lines belonging to the same speech bubble
    raw_boxes.sort(key=lambda b: (b["y1"], b["x1"]))
    groups = []
    for b in raw_boxes:
        bw = max(1.0, b["x2"] - b["x1"])
        bh = max(1.0, b["y2"] - b["y1"])
        merged = False
        for g in groups:
            gx1, gy1, gx2, gy2 = g["x1"], g["y1"], g["x2"], g["y2"]
            # Horizontal overlap or close proximity + vertical proximity
            h_gap = max(0.0, max(b["x1"] - gx2, gx1 - b["x2"]))
            v_gap = max(0.0, max(b["y1"] - gy2, gy1 - b["y2"]))
            if h_gap < max(bw, bh) * 0.9 and v_gap < bh * 1.45:
                g["x1"] = min(gx1, b["x1"])
                g["y1"] = min(gy1, b["y1"])
                g["x2"] = max(gx2, b["x2"])
                g["y2"] = max(gy2, b["y2"])
                g["texts"].append(b["text"])
                g["boxes"].append(b)
                merged = True
                break
        if not merged:
            groups.append({
                "x1": b["x1"],
                "y1": b["y1"],
                "x2": b["x2"],
                "y2": b["y2"],
                "texts": [b["text"]],
                "boxes": [b],
            })

    # Build precise text erasure mask and inpaint cleanly with OpenCV TELEA
    mask = np.zeros((h, w), dtype=np.uint8)
    pad = max(3, int(min(w, h) * 0.005))
    for g in groups:
        for b in g["boxes"]:
            ix1 = max(0, int(b["x1"]) - pad)
            iy1 = max(0, int(b["y1"]) - pad)
            ix2 = min(w - 1, int(b["x2"]) + pad)
            iy2 = min(h - 1, int(b["y2"]) + pad)
            cv2.rectangle(mask, (ix1, iy1), (ix2, iy2), 255, -1)

    cleaned = cv2.inpaint(img, mask, 5, cv2.INPAINT_TELEA) if groups else img
    ok_enc, buf = cv2.imencode(".png", cleaned)
    if not ok_enc:
        raise RuntimeError("Không encode được ảnh inpaint.")
    cleaned_b64 = "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")

    bubbles = []
    for g in groups:
        cx = ((g["x1"] + g["x2"]) / 2.0) / w * 100.0
        cy = ((g["y1"] + g["y2"]) / 2.0) / h * 100.0
        bw_pct = max(6.0, (g["x2"] - g["x1"]) / w * 100.0 + 3.0)
        bh_pct = max(4.0, (g["y2"] - g["y1"]) / h * 100.0 + 2.5)
        original = " ".join(g["texts"]).strip()
        bubbles.append(
            {
                "original": original,
                "translated": original,
                "x": round(cx, 2),
                "y": round(cy, 2),
                "w": round(bw_pct, 2),
                "h": round(bh_pct, 2),
            }
        )

    print(
        json.dumps(
            {
                "ok": True,
                "bubbles": bubbles,
                "cleanedImageBase64": cleaned_b64,
                "width": w,
                "height": h,
                "provider": "rapidocr-opencv-local",
            },
            ensure_ascii=False,
        )
    )


def cmd_edge_tts(args):
    import asyncio
    import edge_tts

    payload = json.loads(open(args.input, "r", encoding="utf-8-sig").read())
    text = payload.get("text", "").strip()
    voice = payload.get("voice") or "vi-VN-HoaiMyNeural"
    rate = payload.get("rate") or "+0%"
    pitch = payload.get("pitch") or "+0Hz"
    out_path = args.output

    async def _run():
        try:
            comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
            await comm.save(out_path)
        except Exception:
            if pitch != "+0Hz":
                comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch="+0Hz")
                await comm.save(out_path)
            else:
                raise

    asyncio.run(_run())
    if not os.path.isfile(out_path) or os.path.getsize(out_path) == 0:
        raise RuntimeError("edge_tts không tạo được tệp âm thanh.")
    emit_json({"ok": True, "path": out_path, "provider": f"edge-tts:{voice}"})


def cmd_edge_tts_batch(args):
    import asyncio
    import edge_tts

    payload = json.loads(open(args.input, "r", encoding="utf-8-sig").read())
    items = payload.get("items", [])
    voice = payload.get("voice") or "vi-VN-HoaiMyNeural"
    rate = payload.get("rate") or "+0%"
    pitch = payload.get("pitch") or "+0Hz"
    concurrency = max(1, min(12, int(payload.get("concurrency") or 10)))

    async def _run_all():
        sem = asyncio.Semaphore(concurrency)
        results = []

        async def _one(item):
            idx = item.get("index")
            text = (item.get("text") or "").strip()
            out_path = item.get("outPath") or ""
            if not text or not out_path:
                return {"index": idx, "ok": False, "path": ""}
            async with sem:
                for attempt in range(2):
                    try:
                        use_pitch = pitch if attempt == 0 else "+0Hz"
                        comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=use_pitch)
                        await comm.save(out_path)
                        if os.path.isfile(out_path) and os.path.getsize(out_path) > 0:
                            return {"index": idx, "ok": True, "path": out_path}
                    except Exception:
                        if attempt == 0:
                            await asyncio.sleep(0.15)
                return {"index": idx, "ok": False, "path": ""}

        results = await asyncio.gather(*[_one(it) for it in items])
        return results

    results = asyncio.run(_run_all())
    emit_json({"ok": True, "results": results, "provider": f"edge-tts-batch:{voice}"})


def cmd_demucs(args):
    """Vocal / accompaniment split with Demucs (--two-stems=vocals). Emits vocals + no_vocals paths."""
    import demucs.separate

    payload = json.loads(open(args.input, "r", encoding="utf-8-sig").read())
    src = payload.get("input") or ""
    out_dir = payload.get("out_dir") or ""
    model = payload.get("model") or "htdemucs"
    if not src or not os.path.isfile(src):
        raise RuntimeError("Không tìm thấy tệp âm thanh nguồn cho Demucs.")
    os.makedirs(out_dir, exist_ok=True)

    device = "cpu"
    try:
        import torch

        if torch.cuda.is_available():
            device = "cuda"
    except Exception:
        device = "cpu"

    argv = ["--two-stems", "vocals", "-n", model, "-d", device, "-o", out_dir, src]
    try:
        demucs.separate.main(argv)
    except SystemExit as e:
        if e.code not in (0, None):
            raise RuntimeError(f"Demucs dừng với mã {e.code}")

    vocals, background = "", ""
    for root, _dirs, files in os.walk(out_dir):
        for f in files:
            stem = os.path.splitext(f)[0]
            if stem == "no_vocals":
                background = os.path.join(root, f)
            elif stem == "vocals":
                vocals = os.path.join(root, f)
    if not background:
        raise RuntimeError("Demucs chạy xong nhưng không thấy tệp no_vocals.")
    emit_json({"ok": True, "vocalsPath": vocals, "backgroundPath": background, "provider": f"demucs-{model}-{device}"})


def cmd_diarize(args):
    """Cluster dialogue cues into speakers. Needs numpy; neural embeddings are used when importable."""
    import speaker_cluster as sc

    payload = json.loads(open(args.input, "r", encoding="utf-8-sig").read())
    cues = payload.get("cues") or []
    max_speakers = max(1, min(6, int(payload.get("max_speakers") or 4)))
    audio = sc.read_audio_16k(payload.get("media") or "", args.ffmpeg or "ffmpeg")
    prefer = payload.get("prefer") or ["resemblyzer", "speechbrain", "mfcc"]
    res = sc.diarize(audio, cues, max_speakers=max_speakers, model_dir=args.model_dir or "", prefer=prefer)
    res["ok"] = True
    emit_json(res)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "task",
        choices=["probe", "edge_tts", "edge_tts_batch", "whisper", "m2m100", "vieneu", "chatterbox", "comic_ocr", "demucs", "diarize"],
    )
    parser.add_argument("--words", action="store_true")
    parser.add_argument("--input", default="")
    parser.add_argument("--output", default="")
    parser.add_argument("--model", default="small")
    parser.add_argument("--model-dir", default="")
    parser.add_argument("--lang", default="auto")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--extra-paths", default="")
    args = parser.parse_args()

    add_extra_paths(args.extra_paths)

    try:
        if args.task == "probe":
            cmd_probe(args)
        elif args.task == "edge_tts":
            cmd_edge_tts(args)
        elif args.task == "edge_tts_batch":
            cmd_edge_tts_batch(args)
        elif args.task == "whisper":
            cmd_whisper(args)
        elif args.task == "m2m100":
            cmd_m2m100(args)
        elif args.task == "vieneu":
            cmd_vieneu(args)
        elif args.task == "chatterbox":
            cmd_chatterbox(args)
        elif args.task == "comic_ocr":
            cmd_comic_ocr(args)
        elif args.task == "demucs":
            cmd_demucs(args)
        elif args.task == "diarize":
            cmd_diarize(args)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e), "trace": traceback.format_exc()}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
