import asyncio
import json
import os
import subprocess
from pathlib import Path

import edge_tts
import numpy as np
from scipy import signal
from scipy.io import wavfile

SR = 48000
DURATION = 36.0
TOTAL_SAMPLES = int(SR * DURATION)
ROOT = Path(__file__).resolve().parent
AUDIO_DIR = ROOT / "audio"
VO_DIR = AUDIO_DIR / "vo"
OUT_WAV = AUDIO_DIR / "final_mix.wav"


def run_ffmpeg(args: list[str]) -> None:
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args], check=True)


def decode_to_mono_float(path: Path) -> np.ndarray:
    tmp_wav = path.with_suffix(".decoded.wav")
    run_ffmpeg(["-i", str(path), "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", str(tmp_wav)])
    sr, data = wavfile.read(tmp_wav)
    tmp_wav.unlink(missing_ok=True)
    assert sr == SR
    return data.astype(np.float32) / 32768.0


def apply_tempo(src_path: Path, dst_path: Path, tempo: float) -> None:
    run_ffmpeg([
        "-i", str(src_path),
        "-filter:a", f"atempo={tempo:.4f}",
        "-ar", str(SR),
        "-ac", "1",
        "-c:a", "pcm_s16le",
        str(dst_path),
    ])


def trim_silence(samples: np.ndarray, threshold: float = 0.0085, pad_ms: float = 28.0) -> np.ndarray:
    abs_s = np.abs(samples)
    active = np.where(abs_s > threshold)[0]
    if len(active) == 0:
        return samples
    pad = int(SR * pad_ms / 1000.0)
    i0 = max(0, int(active[0]) - pad)
    i1 = min(len(samples), int(active[-1]) + pad + 1)
    out = samples[i0:i1].copy()
    fade = min(int(SR * 0.012), len(out) // 4)
    if fade > 0:
        out[:fade] *= np.linspace(0.0, 1.0, fade, dtype=np.float32)
        out[-fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
    return out


async def synthesize_vo_lines(lines: list[dict], voice: str) -> None:
    VO_DIR.mkdir(parents=True, exist_ok=True)
    for line in lines:
        mp3_path = VO_DIR / f"{line['id']}.mp3"
        if mp3_path.exists() and mp3_path.stat().st_size > 200:
            continue
        comm = edge_tts.Communicate(text=line["text"], voice=voice, rate="+0%", pitch="-2Hz")
        await comm.save(str(mp3_path))


def rms_db(x: np.ndarray) -> float:
    r = float(np.sqrt(np.mean(x * x) + 1e-12))
    return 20.0 * np.log10(r + 1e-12)


def make_pink_noise(rng: np.random.Generator, n: int) -> np.ndarray:
    # Voss-style / FFT 1/f filter for silky natural rushing noise
    white = rng.standard_normal(n).astype(np.float32)
    spec = np.fft.rfft(white)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    scale = 1.0 / np.maximum(np.sqrt(freqs / 40.0), 1.0)
    pink = np.fft.irfft(spec * scale, n=n).astype(np.float32)
    peak = np.max(np.abs(pink)) + 1e-8
    return pink / peak


def make_wipe_whoosh(rng: np.random.Generator, duration: float, step_idx: int) -> np.ndarray:
    n = int(SR * duration)
    t = np.linspace(0.0, duration, n, dtype=np.float32)
    u = t / duration

    # Soft glassy airy noise swoosh swept smoothly L -> R matching the diagonal wipe
    noise_l = make_pink_noise(rng, n)
    noise_r = make_pink_noise(rng, n)

    # Multi-band dynamic sweep via three smooth blended bandpass layers
    sos_low = signal.butter(3, [260, 950], btype="bandpass", fs=SR, output="sos")
    sos_mid = signal.butter(3, [900, 2800], btype="bandpass", fs=SR, output="sos")
    sos_air = signal.butter(3, [2400, 7200], btype="bandpass", fs=SR, output="sos")

    w_low = np.exp(-((u - 0.25) / 0.22) ** 2)
    w_mid = np.exp(-((u - 0.48) / 0.21) ** 2)
    w_air = np.exp(-((u - 0.68) / 0.22) ** 2)
    env = np.maximum(0.0, np.sin(u * np.pi)) ** 1.35

    swoosh_l = (
        signal.sosfilt(sos_low, noise_l) * w_low * 0.75
        + signal.sosfilt(sos_mid, noise_l) * w_mid * 0.95
        + signal.sosfilt(sos_air, noise_l) * w_air * 0.65
    ) * env
    swoosh_r = (
        signal.sosfilt(sos_low, noise_r) * w_low * 0.75
        + signal.sosfilt(sos_mid, noise_r) * w_mid * 0.95
        + signal.sosfilt(sos_air, noise_r) * w_air * 0.65
    ) * env

    # Subtle glassy harmonic shimmer rising gently across the 8 upgrades
    pentatonic_hz = [587.33, 659.25, 739.99, 880.00, 987.77, 1174.66, 1318.51, 1479.98]
    f0 = pentatonic_hz[step_idx % len(pentatonic_hz)]
    shimmer_env = np.exp(-((u - 0.46) / 0.24) ** 2) * np.maximum(0.0, np.sin(u * np.pi))
    shimmer = (
        0.55 * np.sin(2.0 * np.pi * f0 * t)
        + 0.30 * np.sin(2.0 * np.pi * (f0 * 1.5) * t + 0.6)
        + 0.15 * np.sin(2.0 * np.pi * (f0 * 2.0) * t + 1.1)
    ) * shimmer_env * 0.14

    # Gentle left-to-right stereo pan following the wipe sweep
    pan = 0.15 + 0.70 * u
    gain_l = np.sqrt(1.0 - pan)
    gain_r = np.sqrt(pan)

    out = np.zeros((n, 2), dtype=np.float32)
    out[:, 0] = (swoosh_l * 0.42 + shimmer * 0.85) * gain_l
    out[:, 1] = (swoosh_r * 0.42 + shimmer * 0.85) * gain_r
    return out


def make_ambient_pad(rng: np.random.Generator) -> np.ndarray:
    t = np.linspace(0.0, DURATION, TOTAL_SAMPLES, dtype=np.float32)
    # Warm calm Dmaj9 documentary pad chord (soft, low-passed below 900 Hz so VO stays crystal clear)
    freqs = [146.83, 220.00, 293.66, 369.99, 440.00, 329.63]
    weights = [0.34, 0.26, 0.18, 0.12, 0.08, 0.08]
    pad_l = np.zeros(TOTAL_SAMPLES, dtype=np.float32)
    pad_r = np.zeros(TOTAL_SAMPLES, dtype=np.float32)

    for i, (f, w) in enumerate(zip(freqs, weights)):
        detune = 1.0 + (0.0022 if i % 2 == 0 else -0.0024)
        lfo = 0.82 + 0.18 * np.sin(2.0 * np.pi * (0.055 + i * 0.013) * t + i * 1.1)
        ph_l = float(rng.uniform(0.0, 2.0 * np.pi))
        ph_r = float(rng.uniform(0.0, 2.0 * np.pi))
        pad_l += np.sin(2.0 * np.pi * f * t + ph_l) * w * lfo
        pad_r += np.sin(2.0 * np.pi * (f * detune) * t + ph_r) * w * lfo

    # Very gentle low-pass warmth
    sos = signal.butter(3, 860.0, btype="lowpass", fs=SR, output="sos")
    pad_l = signal.sosfilt(sos, pad_l).astype(np.float32)
    pad_r = signal.sosfilt(sos, pad_r).astype(np.float32)

    # Smooth fade-in (1.4s) and tail fade-out (2.0s)
    env = np.ones(TOTAL_SAMPLES, dtype=np.float32)
    fi = int(SR * 1.4)
    fo = int(SR * 2.0)
    env[:fi] = np.sin(np.linspace(0.0, np.pi * 0.5, fi, dtype=np.float32))
    env[-fo:] = np.cos(np.linspace(0.0, np.pi * 0.5, fo, dtype=np.float32))

    stereo = np.stack([pad_l * env, pad_r * env], axis=1)
    stereo /= np.max(np.abs(stereo)) + 1e-8
    return stereo


def make_waterfall_ambience(rng: np.random.Generator, fade_start: float = 29.2) -> np.ndarray:
    t = np.linspace(0.0, DURATION, TOTAL_SAMPLES, dtype=np.float32)
    n_l = make_pink_noise(rng, TOTAL_SAMPLES)
    n_r = make_pink_noise(rng, TOTAL_SAMPLES)

    # Soft dual-band filtered rushing water: warm plunge body + delicate airy spray hiss
    sos_body = signal.butter(3, [140, 820], btype="bandpass", fs=SR, output="sos")
    sos_spray = signal.butter(3, [1200, 4400], btype="bandpass", fs=SR, output="sos")

    swell_l = 0.88 + 0.12 * np.sin(2.0 * np.pi * 0.21 * t)
    swell_r = 0.88 + 0.12 * np.sin(2.0 * np.pi * 0.17 * t + 1.4)

    wf_l = (signal.sosfilt(sos_body, n_l) * 0.72 + signal.sosfilt(sos_spray, n_l) * 0.36) * swell_l
    wf_r = (signal.sosfilt(sos_body, n_r) * 0.72 + signal.sosfilt(sos_spray, n_r) * 0.36) * swell_r

    env = np.zeros(TOTAL_SAMPLES, dtype=np.float32)
    i_start = int(fade_start * SR)
    i_full = int((fade_start + 1.25) * SR)
    i_end_fade = int((DURATION - 1.1) * SR)

    ramp = np.linspace(0.0, 1.0, max(1, i_full - i_start), dtype=np.float32)
    env[i_start:i_full] = ramp * ramp * (3.0 - 2.0 * ramp)
    env[i_full:i_end_fade] = 1.0
    # Slight swell on the wide pullback reveal (32–34.8s)
    pull_mask = (t >= 31.8) & (t < i_end_fade / SR)
    env[pull_mask] *= 1.0 + 0.14 * np.sin(np.clip((t[pull_mask] - 31.8) / 3.0, 0.0, 1.0) * np.pi)
    tail = np.linspace(1.0, 0.0, TOTAL_SAMPLES - i_end_fade, dtype=np.float32)
    env[i_end_fade:] = tail * tail

    stereo = np.stack([wf_l * env, wf_r * env], axis=1)
    peak = np.max(np.abs(stereo)) + 1e-8
    return stereo / peak


def main() -> None:
    script = json.loads((ROOT / "audio_script.json").read_text(encoding="utf-8"))
    events = json.loads((ROOT / "events.json").read_text(encoding="utf-8"))
    lines = script["lines"]
    voice = script.get("voice", "en-US-AndrewNeural")
    wipe_timestamps = events["wipeTimestamps"]
    wipe_dur = float(events.get("wipeDuration", 0.7))

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Generating {len(lines)} VO lines with {voice}...")
    asyncio.run(synthesize_vo_lines(lines, voice))

    vo_bus = np.zeros((TOTAL_SAMPLES, 2), dtype=np.float32)
    rng = np.random.default_rng(202608)

    # Gentle speech high-pass cleans rumble below 85 Hz
    hp_sos = signal.butter(2, 85.0, btype="highpass", fs=SR, output="sos")

    print("\nVO Timing Verification:")
    for idx, line in enumerate(lines):
        mp3_path = VO_DIR / f"{line['id']}.mp3"
        raw = trim_silence(decode_to_mono_float(mp3_path))
        start_s = float(line["start"])
        next_start = float(lines[idx + 1]["start"]) if idx + 1 < len(lines) else DURATION - 0.15
        slot_s = max(0.5, next_start - start_s - 0.10)  # preserve >= 100ms breathing gap

        dur_raw = len(raw) / SR
        tempo = 1.0
        clip = raw
        if dur_raw > slot_s:
            needed = dur_raw / slot_s
            tempo = min(1.08, max(1.01, needed))
            sped_wav = VO_DIR / f"{line['id']}_tempo.wav"
            apply_tempo(mp3_path, sped_wav, tempo)
            clip = trim_silence(decode_to_mono_float(sped_wav))
            sped_wav.unlink(missing_ok=True)

        clip = signal.sosfilt(hp_sos, clip).astype(np.float32)
        # Per-clip mild level consistency so every sentence reads evenly
        clip_rms = float(np.sqrt(np.mean(clip * clip) + 1e-12))
        if clip_rms > 1e-4:
            clip *= 0.16 / clip_rms

        # Soft limiter against transient spikes
        clip = np.tanh(clip * 1.1) / 1.1

        dur_final = len(clip) / SR
        end_s = start_s + dur_final
        i0 = int(round(start_s * SR))
        i1 = min(TOTAL_SAMPLES, i0 + len(clip))
        if i1 > i0:
            n_copy = i1 - i0
            vo_bus[i0:i1, 0] += clip[:n_copy]
            vo_bus[i0:i1, 1] += clip[:n_copy]

        status = "OK" if end_s <= next_start - 0.02 else f"OVERLAP ({end_s - next_start:+.2f}s)"
        print(
            f"  [{line['id']}] {start_s:5.2f}s -> {end_s:5.2f}s "
            f"(raw {dur_raw:.2f}s, tempo {tempo:.2f}x, slot {slot_s:.2f}s) [{status}]"
        )

    # Measure active VO RMS for accurate ~-20 dB ambient pad bed
    vo_mono = vo_bus[:, 0]
    active_samples = vo_mono[np.abs(vo_mono) > 0.015]
    vo_active_rms_db = rms_db(active_samples) if len(active_samples) > 0 else -16.0

    # Ambient pad bed (~20 dB under voice)
    pad = make_ambient_pad(rng)
    pad_target_db = vo_active_rms_db - 20.5
    pad_gain = 10.0 ** ((pad_target_db - rms_db(pad[:, 0])) / 20.0)
    pad_bus = pad * pad_gain

    # 8 soft glassy airy whoosh/shimmer SFX synced to events.json
    sfx_bus = np.zeros((TOTAL_SAMPLES, 2), dtype=np.float32)
    for idx, ts in enumerate(wipe_timestamps):
        whoosh = make_wipe_whoosh(rng, wipe_dur, idx)
        i0 = int(round(float(ts) * SR))
        i1 = min(TOTAL_SAMPLES, i0 + len(whoosh))
        if i1 > i0:
            sfx_bus[i0:i1] += whoosh[: i1 - i0]

    # Gentle filtered waterfall ambience fading in at 29.2s (Flow Map)
    wf = make_waterfall_ambience(rng, fade_start=float(wipe_timestamps[-1]))
    wf_target_db = vo_active_rms_db - 13.5
    wf_active = wf[int(30.5 * SR) : int(34.5 * SR), 0]
    wf_gain = 10.0 ** ((wf_target_db - rms_db(wf_active)) / 20.0)
    wf_bus = wf * wf_gain

    mix = vo_bus + pad_bus + sfx_bus * 0.55 + wf_bus

    # Gentle soft-knee master polish & normalize peak to -1.0 dBFS
    mix = np.tanh(mix * 1.05) / 1.05
    peak = float(np.max(np.abs(mix)) + 1e-8)
    target_peak = 10.0 ** (-1.0 / 20.0)  # -1.0 dBFS
    mix *= target_peak / peak

    # Strictly clamp to exact 36.0s length and verify zero NaNs/Infs
    mix = mix[:TOTAL_SAMPLES]
    assert np.isfinite(mix).all(), "Non-finite samples detected in final mix!"
    pcm16 = np.clip(np.round(mix * 32767.0), -32768, 32767).astype(np.int16)
    wavfile.write(OUT_WAV, SR, pcm16)

    print(f"\nExported {OUT_WAV} ({DURATION:.1f}s, {SR}Hz stereo, peak -1.0 dBFS)")
    print(
        f"  Active VO RMS: {vo_active_rms_db:.1f} dBFS | "
        f"Pad RMS: {rms_db(pad_bus[:, 0]):.1f} dBFS | "
        f"Waterfall (30.5-34.5s) RMS: {rms_db(wf_bus[int(30.5 * SR):int(34.5 * SR), 0]):.1f} dBFS"
    )


if __name__ == "__main__":
    main()
