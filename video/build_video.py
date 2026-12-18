"""Build the Vouch Trade walkthrough film from recorded live-app footage,
neural narration, generated ambient music, and word-chunk captions."""
import json, os, subprocess, textwrap, wave, math
from pathlib import Path
import numpy as np

VID = Path('/root/vouch-trade/video')
OUT = Path('/root/vouch-trade/public')
OUT.mkdir(exist_ok=True)
SCENES = json.loads((VID / 'scenes.json').read_text())['scenes']

def probe_dur(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(path)], capture_output=True, text=True, check=True)
    return float(r.stdout.strip())

def run(cmd, name):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print('FAILED', name)
        print(r.stderr[-3000:])
        raise SystemExit(1)

def stamp(sec):
    ms = round(sec * 1000)
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms = divmod(rem, 1000)
    return f'{h:02}:{m:02}:{s:02}.{ms:03}'

# 1. Ghost edit: real flow trimmed and sped up in the countdown segment.
ghost_pre = VID / 'prep' / 's6_pre.mp4'
if not ghost_pre.exists():
    fc = (
        "[0:v]trim=start=0:end=20,setpts=PTS-STARTPTS[a];"
        "[0:v]trim=start=20:end=48,setpts=(PTS-STARTPTS)/8[b];"
        "[0:v]trim=start=48:end=55.24,setpts=(PTS-STARTPTS)/1.15[c];"
        "[a][b][c]concat=n=3:v=1:a=0,fps=30,format=yuv420p[out]"
    )
    run(['ffmpeg', '-y', '-v', 'error', '-i', str(VID / 'raw/s6-ghost.webm'), '-filter_complex', fc, '-map', '[out]',
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', str(ghost_pre)], 'ghost pre')

# 2. Targets & captions
scene_data = []
offset = 0.0
for s in SCENES:
    audio = VID / 'narration' / f"{s['id']}.mp3"
    adur = probe_dur(audio)
    gap = 1.6 if s['id'] == 's8' else 0.9
    target = round(adur + gap, 2)
    if s['id'] == 's0':
        target = round(adur + 1.2, 2)
    if s['id'] == 's8':
        target = max(target, 10.5)
    scene_data.append({**s, 'audioDur': adur, 'target': target, 'start': offset})
    offset += target
TOTAL = offset
print('TOTAL', round(TOTAL, 2), 'seconds')
for sd in scene_data:
    print(sd['id'], 'audio', round(sd['audioDur'], 2), 'target', sd['target'], 'start', round(sd['start'], 2))

# ASS captions (explicit 1920x1080 coordinate space)
def astamp(sec):
    cs = round(sec * 100)
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, cs = divmod(rem, 100)
    return f'{h}:{m:02}:{s:02}.{cs:02}'
ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,DejaVu Sans,38,&H00FFFFFF,&H00FFFFFF,&H780B1410,&H780B1410,1,0,0,0,100,100,0.4,0,3,9,0,2,80,80,90,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
]
for sd in scene_data:
    words = sd['text'].split()
    delay = 0.25
    cursor = sd['start'] + delay
    step = 9
    for i in range(0, len(words), step):
        chunk = words[i:i + step]
        length = sd['audioDur'] * len(chunk) / len(words)
        endt = min(cursor + length, sd['start'] + sd['target'] - 0.05)
        lines = textwrap.wrap(' '.join(chunk), 56)
        text = r'\N'.join(lines).replace('{', '(').replace('}', ')')
        ass.append('Dialogue: 0,' + astamp(cursor) + ',' + astamp(endt) + ',Default,,0,0,0,,{\fad(120,100)}' + text)
        cursor += length
(VID / 'captions.ass').write_text('\n'.join(ass))

# 3. Scene clips
scene_files = []
for sd in scene_data:
    out = VID / 'prep' / f"{sd['id']}.mp4"
    target = sd['target']
    audio = VID / 'narration' / f"{sd['id']}.mp3"
    fade_out = max(0.0, target - 0.35)
    if sd['kind'] == 'still':
        img = str(VID / sd['image'])
        zoom = "min(zoom+0.00022,1.055)"
        vf = (
            f"scale=2400:-1,zoompan=z='{zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps=30,"
            f"trim=duration={target},fps=30,format=yuv420p,"
            f"fade=t=in:st=0:d=0.35,fade=t=out:st={fade_out}:d=0.35"
        )
        cmd = ['ffmpeg', '-y', '-v', 'error', '-loop', '1', '-framerate', '30', '-t', str(target), '-i', img, '-i', str(audio)]
    else:
        src = ghost_pre if sd['kind'] == 'ghost' else VID / sd['clip']
        raw = probe_dur(src)
        factor = min(1.25, target / raw)
        extra = ''
        if sd['id'] == 's6':
            extra = (
                ",drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:"
                "text='Real 30-second expiry  ·  countdown playback sped up':fontcolor=white:fontsize=30:"
                "box=1:boxcolor=0x14161c@0.82:boxborderw=14:x=(w-text_w)/2:y=120:enable='between(t,13.7,17.2)'"
            )
        vf = (
            f"setpts={factor:.9f}*(PTS-STARTPTS),fps=30,scale=1920:1080,"
            f"tpad=stop_mode=clone:stop_duration={target + 2},trim=duration={target},setpts=PTS-STARTPTS,"
            f"format=yuv420p{extra},"
            f"fade=t=in:st=0:d=0.3,fade=t=out:st={fade_out}:d=0.35"
        )
        cmd = ['ffmpeg', '-y', '-v', 'error', '-i', str(src), '-i', str(audio)]
    cmd += ['-vf', vf, '-af', f"adelay=250|250,apad,atrim=0:{target},afade=t=in:st=0:d=0.12,afade=t=out:st={max(0, target - 0.4)}:d=0.4",
            '-t', str(target), '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', str(out)]
    run(cmd, f"scene {sd['id']}")
    scene_files.append(out)
    print('scene built', sd['id'], 'factor/type', 'still' if sd['kind'] == 'still' else round(min(1.25, target / probe_dur(ghost_pre if sd['kind'] == 'ghost' else VID / sd['clip'])), 3))

# 4. Concat
concat_txt = VID / 'prep' / 'concat.txt'
concat_txt.write_text(''.join(f"file '{f.name}'\n" for f in scene_files))
joined = VID / 'prep' / 'joined.mp4'
run(['ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', str(concat_txt), '-c', 'copy', str(joined)], 'concat')

# 5. Music bed
def make_music(duration):
    sr = 44100
    n = int(duration * sr)
    t = np.arange(n) / sr
    out = np.zeros(n)
    bpm = 104.0
    beat = 60.0 / bpm
    bar = beat * 4
    chords = [
        [146.83, 174.61, 220.00, 261.63, 329.63],  # Dm9-ish
        [116.54, 146.83, 174.61, 220.00, 261.63],  # Bbmaj7
        [87.31, 110.00, 130.81, 164.81, 196.00],   # F
        [130.81, 164.81, 196.00, 246.94, 293.66],  # Cadd9
    ]
    # pads
    for b in range(0, int(duration / bar) + 2):
        start = int(b * bar * sr)
        end = min(n, int((b + 1) * bar * sr))
        if end <= start: break
        chord = chords[b % len(chords)]
        seg_t = np.arange(end - start) / sr
        L = end - start
        env = np.minimum(1.0, seg_t / 1.2) * np.minimum(1.0, (seg_t[-1] - seg_t) / 1.0 + 0.0001)
        env = np.clip(env, 0, 1)
        sig = np.zeros(L)
        for idx, f in enumerate(chord):
            for det in [-0.004, 0.004]:
                sig += np.sin(2 * math.pi * f * (1 + det) * seg_t + idx) * 0.055
            sig += np.sin(2 * math.pi * f * 2 * seg_t) * 0.012
        out[start:end] += sig * env
    # sub bass + kick + hat + pluck
    rng = np.random.default_rng(7)
    total_beats = int(duration / beat) + 1
    for bi in range(total_beats):
        bt = bi * beat
        if bt >= duration: break
        # soft kick on beats 1 and 3
        if bi % 4 == 0 or bi % 4 == 2:
            kt = np.arange(int(0.22 * sr)) / sr
            kick = np.sin(2 * math.pi * (52 + 60 * np.exp(-kt * 28)) * kt) * np.exp(-kt * 16) * 0.22
            s = int(bt * sr); e = min(n, s + len(kick)); out[s:e] += kick[:e - s]
        # sub bass every beat root
        chord = chords[(bi // 4) % len(chords)]
        root = chord[0] / 2
        bt_len = int(beat * 0.9 * sr)
        st = np.arange(bt_len) / sr
        bass = np.sin(2 * math.pi * root * st) * np.exp(-st * 3.5) * 0.14
        s = int(bt * sr); e = min(n, s + bt_len); out[s:e] += bass[:e - s]
        # hat ticks on offbeats
        if bi % 2 == 1:
            ht_len = int(0.04 * sr)
            noise = rng.normal(0, 1, ht_len)
            noise = np.diff(noise, prepend=0)
            hat = noise * np.exp(-np.arange(ht_len) / sr * 90) * 0.05
            s = int(bt * sr); e = min(n, s + ht_len); out[s:e] += hat[:e - s]
        # pluck arp on 8ths
        for sub in range(2):
            pt = bt + sub * beat / 2
            if pt >= duration: break
            note = chord[(bi * 2 + sub) % len(chord)] * (2 if sub == 0 else 4)
            pl_len = int(0.34 * sr)
            st = np.arange(pl_len) / sr
            pl = (np.sin(2 * math.pi * note * st) + 0.3 * np.sin(2 * math.pi * note * 2 * st)) * np.exp(-st * 11) * 0.035
            s = int(pt * sr); e = min(n, s + pl_len)
            out[s:e] += pl[:e - s]
    # gentle feedback delay
    d = int(beat * 0.75 * sr)
    out[d:] += 0.28 * out[:-d]
    # normalize to modest level
    out = out / (np.max(np.abs(out)) + 1e-9) * 0.55
    # stereo with slight width
    left = out
    right = np.roll(out, int(0.011 * sr)) * 0.96
    stereo = np.stack([left, right], axis=1)
    pcm = (np.clip(stereo, -1, 1) * 32767).astype(np.int16)
    path = VID / 'prep' / 'music.wav'
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return path

music = make_music(TOTAL + 2)

# 6. Final pass with footer bar + burned captions + music mix
footer = "Vouch Trade  ·  live on CKB Pudge testnet  ·  Fibt has no real-money value  ·  demo counterparties"
final = OUT / 'vouch-trade-demo.mp4'
vf = (
    f"drawbox=x=0:y=ih-56:w=iw:h=56:color=0x0d1512@0.94:t=fill,"
    f"drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='{footer}':fontcolor=0xd7e4db:fontsize=21:x=34:y=h-36,"
    f"ass={VID / 'captions.ass'}"
)
fc = (
    f"[0:v]{vf}[v];"
    f"[1:a]volume=0.22,afade=t=in:st=0:d=1.5,afade=t=out:st={max(0, TOTAL - 3.2):.2f}:d=3[m];"
    f"[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]"
)
run(['ffmpeg', '-y', '-v', 'error', '-i', str(joined), '-i', str(music), '-filter_complex', fc,
     '-map', '[v]', '-map', '[a]', '-t', f'{TOTAL:.2f}', '-r', '30',
     '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
     '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', str(final)], 'final pass')

# 7. Poster frame at the completed order moment (start of s5)
s5 = [x for x in scene_data if x['id'] == 's5'][0]
poster_t = s5['start'] + 2.2
run(['ffmpeg', '-y', '-v', 'error', '-ss', f'{poster_t:.2f}', '-i', str(final), '-frames:v', '1', '-q:v', '2', str(OUT / 'vouch-trade-demo-poster.jpg')], 'poster')
print('FINAL', final, final.stat().st_size, 'bytes; duration', round(probe_dur(final), 2))
