"""Speaker clustering helpers for multi-speaker dubbing.

Tier 1: neural speaker embeddings (resemblyzer, then speechbrain ECAPA) when importable.
Tier 2: numpy-only MFCC + pitch features.
Both tiers cluster with k-means (k-means++ init, several restarts) and pick the number of speakers
automatically from the silhouette score (1..max_speakers). Everything here needs numpy; the caller
falls back to the Node pitch-only splitter when numpy is missing.
"""

import os

import numpy as np

SR = 16000
MIN_CUE_SEC = 0.35


# ---------------------------------------------------------------- audio input


def read_audio_16k(path, ffmpeg_bin="ffmpeg"):
    """Mono float32 @16 kHz. 16-bit PCM .wav is read with the stdlib (no FFmpeg needed)."""
    if path.lower().endswith(".wav"):
        try:
            import wave

            with wave.open(path, "rb") as w:
                sr = w.getframerate()
                ch = w.getnchannels()
                sw = w.getsampwidth()
                raw = w.readframes(w.getnframes())
            if sw == 2:
                a = np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0
                if ch > 1:
                    a = a.reshape(-1, ch).mean(axis=1)
                if sr != SR and len(a) > 1:
                    pos = np.arange(0, len(a) - 1, sr / float(SR))
                    a = np.interp(pos, np.arange(len(a)), a).astype(np.float32)
                return a
        except Exception:
            pass
    import subprocess

    cmd = [ffmpeg_bin or "ffmpeg", "-nostdin", "-i", path, "-vn", "-f", "s16le", "-ac", "1", "-acodec", "pcm_s16le", "-ar", str(SR), "-"]
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        raise RuntimeError("Không tìm thấy FFmpeg để giải mã âm thanh (kiểm tra đường dẫn FFmpeg trong Thiết lập chung).")
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError("FFmpeg giải mã âm thanh thất bại: " + proc.stderr.decode("utf-8", errors="ignore")[-300:])
    return np.frombuffer(proc.stdout, np.int16).astype(np.float32) / 32768.0


def cue_slices(audio, cues):
    out = []
    n = len(audio)
    for c in cues:
        s = max(0, int(float(c.get("start", 0)) * SR))
        e = min(n, int(float(c.get("end", 0)) * SR))
        out.append(audio[s:e] if e - s >= int(MIN_CUE_SEC * SR) else None)
    return out


# ---------------------------------------------------------------- features


def frame_signal(x, frame, hop):
    if len(x) < frame:
        x = np.pad(x, (0, frame - len(x)))
    n = 1 + (len(x) - frame) // hop
    idx = np.arange(frame)[None, :] + hop * np.arange(n)[:, None]
    return x[idx]


_MEL_CACHE = {}


def mel_filterbank(n_fft=512, n_mels=26, fmin=60.0, fmax=7600.0, sr=SR):
    key = (n_fft, n_mels, fmin, fmax, sr)
    if key in _MEL_CACHE:
        return _MEL_CACHE[key]

    def hz2mel(h):
        return 2595.0 * np.log10(1.0 + h / 700.0)

    def mel2hz(m):
        return 700.0 * (10.0 ** (m / 2595.0) - 1.0)

    hz = mel2hz(np.linspace(hz2mel(fmin), hz2mel(fmax), n_mels + 2))
    bins = np.floor((n_fft + 1) * hz / sr).astype(int)
    nb = n_fft // 2 + 1
    fb = np.zeros((n_mels, nb))
    for i in range(1, n_mels + 1):
        l, c, r = bins[i - 1], bins[i], bins[i + 1]
        c = max(c, l + 1)
        r = max(r, c + 1)
        for k in range(l, min(c, nb)):
            fb[i - 1, k] = (k - l) / float(c - l)
        for k in range(c, min(r, nb)):
            fb[i - 1, k] = (r - k) / float(r - c)
    _MEL_CACHE[key] = fb
    return fb


def mfcc(x, n_mfcc=13):
    x = np.append(x[0], x[1:] - 0.97 * x[:-1])
    frames = frame_signal(x, 400, 160) * np.hamming(400)
    spec = (np.abs(np.fft.rfft(frames, 512)) ** 2) / 512.0
    energy = spec.sum(axis=1)
    mel = np.log(np.maximum(spec @ mel_filterbank().T, 1e-10))
    n = mel.shape[1]
    dct = np.cos(np.pi / n * (np.arange(n)[None, :] + 0.5) * np.arange(n_mfcc)[:, None])
    feats = mel @ dct.T
    if len(energy) > 4:
        feats = feats[energy >= np.percentile(energy, 30)]
    return feats


def pitch_track(x, sr=SR):
    """Per-frame F0 (Hz) of voiced frames using normalised autocorrelation, 70..400 Hz."""
    frame, hop = 800, 320
    frames = frame_signal(x, frame, hop)
    frames = frames - frames.mean(axis=1, keepdims=True)
    rms = np.sqrt((frames ** 2).mean(axis=1))
    if rms.max() <= 1e-4:
        return np.array([])
    gate = max(0.004, 0.25 * np.percentile(rms, 90))
    nfft = 2048
    spec = np.fft.rfft(frames * np.hanning(frame), nfft)
    ac = np.fft.irfft(np.abs(spec) ** 2, nfft)[:, :frame]
    ac = ac / (ac[:, :1] + 1e-9)
    lo, hi = int(sr / 400), int(sr / 70)
    seg = ac[:, lo : hi + 1]
    peak = seg.max(axis=1)
    # Prefer the shortest lag close to the max peak: avoids sub-harmonic (octave-down) errors.
    lags = np.array([int(np.argmax(row >= 0.9 * row.max())) for row in seg]) + lo
    voiced = (peak > 0.4) & (rms > gate)
    return sr / lags[voiced].astype(np.float64)


def median_pitch(x):
    if x is None:
        return 0.0
    f0 = pitch_track(x)
    return float(np.median(f0)) if len(f0) >= 3 else 0.0


def mfcc_features(slices, pitches):
    rows, valid = [], []
    for i, x in enumerate(slices):
        if x is None:
            continue
        m = mfcc(x)
        if len(m) < 5:
            continue
        logp = np.log(pitches[i]) if pitches[i] > 0 else np.nan
        rows.append(np.concatenate([m[:, 1:].mean(axis=0), m[:, 1:].std(axis=0), [logp]]))
        valid.append(i)
    if not rows:
        return np.zeros((0, 1)), []
    X = np.array(rows, dtype=np.float64)
    pcol = X[:, -1]
    if np.all(np.isnan(pcol)):
        X = X[:, :-1]
    else:
        pcol[np.isnan(pcol)] = np.nanmedian(pcol)
        X[:, -1] = pcol
    std = X.std(axis=0)
    std[std < 1e-9] = 1.0
    X = (X - X.mean(axis=0)) / std
    if X.shape[1] == 25:  # 12 means + 12 stds + pitch: pitch is the most speaker-specific cue here
        X[:, -1] *= 3.0
    return X, valid


def embed_resemblyzer(slices):
    from resemblyzer import VoiceEncoder, preprocess_wav

    try:
        enc = VoiceEncoder(verbose=False)
    except TypeError:
        enc = VoiceEncoder()
    rows, valid = [], []
    for i, x in enumerate(slices):
        if x is None:
            continue
        wav = preprocess_wav(x.astype(np.float32), source_sr=SR)
        if len(wav) < int(0.3 * SR):
            continue
        rows.append(enc.embed_utterance(wav))
        valid.append(i)
    return np.array(rows, dtype=np.float64), valid


def embed_speechbrain(slices, model_dir=""):
    import torch

    try:
        from speechbrain.inference.speaker import EncoderClassifier
    except Exception:
        from speechbrain.pretrained import EncoderClassifier
    savedir = os.path.join(model_dir, "spkrec-ecapa-voxceleb") if model_dir and os.path.isdir(model_dir) else None
    clf = EncoderClassifier.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb", savedir=savedir, run_opts={"device": "cpu"})
    rows, valid = [], []
    with torch.no_grad():
        for i, x in enumerate(slices):
            if x is None:
                continue
            emb = clf.encode_batch(torch.tensor(x, dtype=torch.float32).unsqueeze(0))
            rows.append(emb.squeeze().cpu().numpy())
            valid.append(i)
    return np.array(rows, dtype=np.float64), valid


def l2norm(X):
    return X / (np.linalg.norm(X, axis=1, keepdims=True) + 1e-9)


# ---------------------------------------------------------------- clustering


def kmeans(X, k, seed=7, iters=60, restarts=6):
    rng = np.random.default_rng(seed)
    best = None
    n = len(X)
    for _ in range(restarts):
        centers = [X[rng.integers(n)]]
        for _j in range(1, k):
            d = np.min(((X[:, None, :] - np.array(centers)[None]) ** 2).sum(-1), axis=1)
            tot = d.sum()
            centers.append(X[rng.choice(n, p=d / tot)] if tot > 0 else X[rng.integers(n)])
        C = np.array(centers)
        lab = np.zeros(n, dtype=int)
        for _it in range(iters):
            D = ((X[:, None, :] - C[None]) ** 2).sum(-1)
            lab = D.argmin(axis=1)
            newC = np.array([X[lab == j].mean(axis=0) if np.any(lab == j) else C[j] for j in range(k)])
            if np.allclose(newC, C):
                break
            C = newC
        D = ((X[:, None, :] - C[None]) ** 2).sum(-1)
        lab = D.argmin(axis=1)
        inertia = float(D[np.arange(n), lab].sum())
        if best is None or inertia < best[0]:
            best = (inertia, lab)
    return best[1]


def silhouette(X, lab):
    D = np.sqrt(np.maximum(((X[:, None, :] - X[None]) ** 2).sum(-1), 0.0))
    ks = np.unique(lab)
    if len(ks) < 2:
        return -1.0
    s = np.zeros(len(X))
    for i in range(len(X)):
        same = lab == lab[i]
        if same.sum() <= 1:
            s[i] = 0.0
            continue
        a = D[i, same].sum() / (same.sum() - 1)
        b = min(D[i, lab == k].mean() for k in ks if k != lab[i])
        s[i] = (b - a) / max(a, b, 1e-9)
    return float(s.mean())


def pitch_separated(lab, row_pitches, min_ratio=1.12):
    """True when every pair of clusters differs in median pitch by at least min_ratio (~2 semitones)."""
    meds = []
    for k in np.unique(lab):
        p = np.array([row_pitches[i] for i in range(len(lab)) if lab[i] == k and row_pitches[i] > 0])
        if len(p) == 0:
            return False
        meds.append(float(np.median(p)))
    meds.sort()
    return all(b / a >= min_ratio for a, b in zip(meds, meds[1:]))


def choose_clusters(X, max_speakers=4, min_silhouette=0.15, accept=None):
    """Returns (labels, k, silhouette). k=1 when no split is convincing.
    accept(lab, s) can veto a split (used by the MFCC tier, whose z-scored features always look separable)."""
    n = len(X)
    if n < 4:
        return np.zeros(n, dtype=int), 1, 0.0
    best_lab, best_k, best_s = np.zeros(n, dtype=int), 1, -1.0
    min_size = max(2, int(round(0.04 * n)))
    for k in range(2, min(max_speakers, n - 1) + 1):
        lab = kmeans(X, k)
        if np.bincount(lab, minlength=k).min() < min_size:
            continue
        s = silhouette(X, lab)
        if accept is not None and not accept(lab, s):
            continue
        if s > best_s + 0.02:  # only accept more speakers when clearly better
            best_lab, best_k, best_s = lab, k, s
    if best_s < min_silhouette:
        return np.zeros(n, dtype=int), 1, max(best_s, 0.0)
    return best_lab, best_k, best_s


def relabel_by_appearance(labels):
    mapping, out = {}, []
    for l in labels:
        if l < 0:
            out.append(-1)
            continue
        if l not in mapping:
            mapping[l] = len(mapping)
        out.append(mapping[l])
    return out


def fill_unlabeled(labels):
    """Cues too short to analyse inherit the previous labelled cue (or the next one)."""
    out = list(labels)
    last = -1
    for i, l in enumerate(out):
        if l >= 0:
            last = l
        elif last >= 0:
            out[i] = last
    nxt = -1
    for i in range(len(out) - 1, -1, -1):
        if out[i] >= 0:
            nxt = out[i]
        elif nxt >= 0:
            out[i] = nxt
    return [l if l >= 0 else 0 for l in out]


def diarize(audio, cues, max_speakers=4, model_dir="", prefer=("resemblyzer", "speechbrain", "mfcc")):
    slices = cue_slices(audio, cues)
    pitches = [median_pitch(x) for x in slices]
    notes = []
    X, valid, provider, min_sil = None, [], "", 0.15
    for tier in prefer:
        try:
            if tier == "resemblyzer":
                X, valid = embed_resemblyzer(slices)
                provider, min_sil = "resemblyzer-embedding", 0.10
            elif tier == "speechbrain":
                X, valid = embed_speechbrain(slices, model_dir)
                provider, min_sil = "speechbrain-ecapa", 0.10
            else:
                X, valid = mfcc_features(slices, pitches)
                provider, min_sil = "mfcc-pitch-kmeans", 0.15
            if len(valid) == 0:
                raise RuntimeError("không có đoạn thoại đủ dài để phân tích")
            if tier != "mfcc":
                X = l2norm(X)
            break
        except ImportError:
            continue
        except Exception as e:  # model download failure, bad audio, ...
            notes.append(f"{tier}: {str(e)[:160]}")
            X, valid = None, []
            continue
    if X is None or len(valid) == 0:
        return {"labels": [0] * len(cues), "pitches": pitches, "provider": "none", "k": 1, "silhouette": 0.0, "notes": notes}
    accept = None
    if provider == "mfcc-pitch-kmeans":
        row_pitches = [pitches[i] for i in valid]
        # Strong timbre separation, or a clear pitch gap between every pair of clusters.
        accept = lambda lab, s: s >= 0.45 or pitch_separated(lab, row_pitches)
    lab, k, s = choose_clusters(X, max_speakers=max_speakers, min_silhouette=min_sil, accept=accept)
    labels = [-1] * len(cues)
    for row, idx in enumerate(valid):
        labels[idx] = int(lab[row])
    labels = fill_unlabeled(relabel_by_appearance(labels))
    return {"labels": labels, "pitches": pitches, "provider": provider, "k": int(k), "silhouette": round(float(s), 3), "notes": notes}
