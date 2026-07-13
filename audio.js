/**
 * 旺财的汉堡店 - 程序化音频引擎 v2
 * 全部用 Web Audio API 合成,无外部音频文件,无版权问题
 *
 * BGM:8 小节 AABA 结构,C 大调,无缝循环
 *  - A段(1-4小节): 主题旋律 I-V-vi-IV
 *  - B段(5-6小节): 桥段 ii-V,变化节奏
 *  - A'段(7-8小节): 主题再现 I-V7,末尾 V7 悬留自然接回开头 I
 *  - 用精确调度器(setInterval 25ms + lookahead)避免节奏漂移
 */
const Audio = (() => {
  let ctx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let schedulerTimer = null;
  let bgmPlaying = false;

  let volBGM = 0.22;
  let volSFX = 0.4;
  let muted = false;

  // ====== 初始化 ======
  function init() {
    if (ctx) return;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      masterGain = ctx.createGain();
      masterGain.gain.value = 1;
      masterGain.connect(ctx.destination);
      bgmGain = ctx.createGain();
      bgmGain.gain.value = volBGM;
      bgmGain.connect(masterGain);
      sfxGain = ctx.createGain();
      sfxGain.gain.value = volSFX;
      sfxGain.connect(masterGain);
    } catch (e) {
      console.warn("Web Audio API 不可用", e);
    }
  }
  function resume() {
    if (ctx && ctx.state === "suspended") return ctx.resume();
    return Promise.resolve();
  }

  // ====== 音符 ======
  const N = {
    C2:65.41, D2:73.42, E2:82.41, F2:87.31, G2:98.00, A2:110.00, B2:123.47,
    C3:130.81, D3:146.83, E3:164.81, F3:174.61, G3:196.00, A3:220.00, B3:246.94,
    C4:261.63, D4:293.66, E4:329.63, F4:349.23, G4:392.00, A4:440.00, B4:493.88,
    C5:523.25, D5:587.33, E5:659.25, F5:698.46, G5:783.99, A5:880.00, B5:987.77,
    C6:1046.50, D6:1174.66, E6:1318.51, F6:1396.91, G6:1567.98, A6:1760.00,
  };

  // ====== BGM 数据 ======
  // 8 小节,每小节 16 个 16 分音符 = 128 步
  const BPM = 108;
  const SEC_PER_16TH = 60 / BPM / 4;
  const TOTAL_STEPS = 128;

  // 旋律(高音区)—— AABA 结构,末尾 G5 悬留自然接回开头 C5
  // 0 = 休止,-1 = 延音(保持上一个音)
  const MELODY = [
    // ===== A 段 (bar 1-4): I-V-vi-IV =====
    // Bar 1: C — 主题动机 C-E-G-E | F-E-D-C
    N.C5, 0, N.E5, N.G5, 0, N.E5, N.C5, 0,
    N.A4, 0, N.C5, N.E5, 0, N.D5, N.C5, 0,
    // Bar 2: G — D-F-A-F | G-F-E-D
    N.D5, 0, N.F5, N.A5, 0, N.F5, N.D5, 0,
    N.G4, 0, N.B4, N.D5, 0, N.C5, N.B4, 0,
    // Bar 3: Am — E-G-C-G | A-G-F-E (升高,情绪推)
    N.E5, 0, N.G5, N.C6, 0, N.B5, N.G5, 0,
    N.E5, 0, N.A5, N.G5, 0, N.F5, N.E5, 0,
    // Bar 4: F — F-A-C-A | G-F-E-D (下降回落)
    N.F5, 0, N.A5, N.C6, 0, N.A5, N.F5, 0,
    N.D5, 0, N.E5, N.F5, 0, N.E5, N.D5, 0,

    // ===== B 段 (bar 5-6): ii-V 桥段,节奏变化 =====
    // Bar 5: Dm — 跳音 + 密集音符 D-F-A-F | E-D-C-D
    N.D5, N.F5, N.A5, N.F5, N.D5, N.F5, N.A5, 0,
    N.E5, 0, N.D5, N.C5, N.D5, 0, 0, 0,
    // Bar 6: G7 — 上行爬升 G-B-D-F | A-G-F-E (制造张力)
    N.G4, N.B4, N.D5, N.F5, N.G5, N.B5, N.D6, 0,
    N.A5, 0, N.G5, N.F5, N.E5, 0, N.D5, 0,

    // ===== A' 段 (bar 7-8): I-V7 再现,末尾接回 =====
    // Bar 7: C — 主题再现 C-E-G-E | F-E-D-C
    N.C5, 0, N.E5, N.G5, 0, N.E5, N.C5, 0,
    N.A4, 0, N.C5, N.E5, 0, N.D5, N.C5, 0,
    // Bar 8: G7 — B-D-G-B | A-G-F-G (末尾 G 悬留→接回 bar1 的 C)
    N.B4, 0, N.D5, N.G5, 0, N.D5, N.B4, 0,
    N.A4, 0, N.G4, N.F4, N.G4, 0, 0, 0,
  ];

  // 低音线(根音 + 五度交替,walking bass 感)
  const BASS = [
    // A 段
    // Bar 1: C
    N.C3, 0, 0, 0, N.G2, 0, 0, 0, N.C3, 0, 0, 0, N.G2, 0, N.C3, 0,
    // Bar 2: G
    N.G2, 0, 0, 0, N.D3, 0, 0, 0, N.G2, 0, 0, 0, N.D3, 0, N.G2, 0,
    // Bar 3: Am
    N.A2, 0, 0, 0, N.E3, 0, 0, 0, N.A2, 0, 0, 0, N.E3, 0, N.A2, 0,
    // Bar 4: F
    N.F2, 0, 0, 0, N.C3, 0, 0, 0, N.F2, 0, 0, 0, N.C3, 0, N.F2, 0,
    // B 段
    // Bar 5: Dm
    N.D3, 0, N.A2, 0, N.D3, 0, N.A2, 0, N.D3, 0, N.A2, 0, N.D3, 0, N.A2, 0,
    // Bar 6: G7
    N.G2, 0, N.D3, 0, N.G2, 0, N.D3, 0, N.G2, 0, N.F3, 0, N.D3, 0, N.G2, 0,
    // A' 段
    // Bar 7: C
    N.C3, 0, 0, 0, N.G2, 0, 0, 0, N.C3, 0, 0, 0, N.G2, 0, N.C3, 0,
    // Bar 8: G7 — 末尾停留在 G(属音),自然接回 bar1 的 C(主音)
    N.G2, 0, 0, 0, N.D3, 0, 0, 0, N.G2, 0, N.F3, 0, N.D3, 0, N.G2, 0,
  ];

  // 和弦(每小节一个,用三度叠加正弦垫)
  // 每项: [根音, 三音, 五音]
  const CHORDS_PER_BAR = [
    [N.C3, N.E3, N.G3],  // Bar 1: C
    [N.G2, N.B2, N.D3],  // Bar 2: G
    [N.A2, N.C3, N.E3],  // Bar 3: Am
    [N.F2, N.A2, N.C3],  // Bar 4: F
    [N.D3, N.F3, N.A3],  // Bar 5: Dm
    [N.G2, N.B2, N.D3],  // Bar 6: G7(省略七音,用三和弦)
    [N.C3, N.E3, N.G3],  // Bar 7: C
    [N.G2, N.B2, N.D3],  // Bar 8: G7
  ];

  // 琶音(中音区,8分音符,B段开始加入增加变化)
  const ARPEGGIO_ENABLED = []; // per step: 1=play
  for (let i = 0; i < TOTAL_STEPS; i++) {
    // A段(bar 0-3): 每2步一个琶音(8分音符)
    // B段(bar 4-5): 每1步一个(16分音符,更密)
    // A'段(bar 6-7): 每2步一个
    const bar = Math.floor(i / 16);
    if (bar < 4) ARPEGGIO_ENABLED[i] = (i % 2 === 0) ? 1 : 0;
    else if (bar < 6) ARPEGGIO_ENABLED[i] = (i % 1 === 0) ? 1 : 0;
    else ARPEGGIO_ENABLED[i] = (i % 2 === 0) ? 1 : 0;
  }

  // ====== 合成器:单音 ======
  function synthNote(freq, time, dur, { type='triangle', gain=0.18, attack=0.01, release=0.1, dest=null } = {}) {
    if (!ctx || freq <= 0) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(gain, time + attack);
    g.gain.setValueAtTime(gain, time + dur - release);
    g.gain.linearRampToValueAtTime(0, time + dur);
    osc.connect(g);
    g.connect(dest || bgmGain);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  // 钟铃音(多谐波,用于旋律更亮)
  function synthBell(freq, time, dur, { gain=0.14 } = {}) {
    if (!ctx || freq <= 0) return;
    [1, 2, 3].forEach((mult, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      const vol = gain / (i + 1);
      g.gain.setValueAtTime(0, time);
      g.gain.linearRampToValueAtTime(vol, time + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, time + dur);
      osc.connect(g);
      g.connect(bgmGain);
      osc.start(time);
      osc.stop(time + dur + 0.02);
    });
  }

  // ====== 调度器 ======
  let currentStep = 0;
  let nextNoteTime = 0;
  const SCHEDULE_AHEAD = 0.15; // 提前 150ms 调度

  function scheduleStep(step, time) {
    const bar = Math.floor(step / 16);
    const stepInBar = step % 16;

    // —— 旋律 ——
    const melNote = MELODY[step];
    if (melNote > 0) {
      // 旋律:三角波主体 + 正弦泛音
      synthNote(melNote, time, SEC_PER_16TH * 2.2, { type:'triangle', gain:0.16, attack:0.01, release:0.12 });
      synthBell(melNote * 2, time, SEC_PER_16TH * 1.5, { gain:0.05 });
    }

    // —— 低音 ——
    const bassNote = BASS[step];
    if (bassNote > 0) {
      synthNote(bassNote, time, SEC_PER_16TH * 3, { type:'square', gain:0.07, attack:0.01, release:0.1 });
    }

    // —— 和弦垫(每小节第1拍) ——
    if (stepInBar === 0) {
      const chord = CHORDS_PER_BAR[bar];
      chord.forEach(f => {
        synthNote(f, time, SEC_PER_16TH * 14, { type:'sine', gain:0.035, attack:0.08, release:0.3 });
      });
    }

    // —— 琶音(中音区,变化) ——
    if (ARPEGGIO_ENABLED[step]) {
      const chord = CHORDS_PER_BAR[bar];
      const arpIdx = (stepInBar / 2) % chord.length;
      // B段用16分音符琶音,翻倍
      const idx = bar >= 4 && bar < 6 ? stepInBar % chord.length : Math.floor(arpIdx);
      const arpNote = chord[idx % chord.length] * 2; // 高八度
      synthNote(arpNote, time, SEC_PER_16TH * 1.5, { type:'sine', gain:0.04, attack:0.005, release:0.08 });
    }

    // —— 轻打击(模拟鼓点,增加节奏感) ——
    // Kick: �小节第 1、9 步(1、3 拍)
    if (stepInBar === 0 || stepInBar === 8) {
      synthKick(time);
    }
    // Hi-hat: 每个反拍(3,7,11,15 步)
    if (stepInBar === 3 || stepInBar === 7 || stepInBar === 11 || stepInBar === 15) {
      synthHat(time);
    }
  }

  // 软 kick(低频正弦快速下降)
  function synthKick(time) {
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, time);
    osc.frequency.exponentialRampToValueAtTime(40, time + 0.08);
    g.gain.setValueAtTime(0.12, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
    osc.connect(g);
    g.connect(bgmGain);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  // 软 hi-hat(高频噪声短促)
  function synthHat(time) {
    if (!ctx) return;
    const bufferSize = ctx.sampleRate * 0.03;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * 0.5;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.03, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.03);
    noise.connect(filter);
    filter.connect(g);
    g.connect(bgmGain);
    noise.start(time);
    noise.stop(time + 0.04);
  }

  function scheduler() {
    if (!bgmPlaying || !ctx) return;
    const stepDur = bgmMode === 'menu' ? MENU_SEC_PER_16TH : SEC_PER_16TH;
    const totalSteps = bgmMode === 'menu' ? MENU_STEPS : TOTAL_STEPS;
    while (nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD) {
      if (bgmMode === 'menu') scheduleMenuStep(currentStep, nextNoteTime);
      else scheduleStep(currentStep, nextNoteTime);
      nextNoteTime += stepDur;
      currentStep = (currentStep + 1) % totalSteps;
    }
  }

  function startBGM() {
    if (!ctx || bgmPlaying) return;
    bgmPlaying = true;
    currentStep = 0;
    nextNoteTime = ctx.currentTime + 0.05;
    schedulerTimer = setInterval(scheduler, 25);
  }

  function stopBGM() {
    bgmPlaying = false;
    if (schedulerTimer) { clearInterval(schedulerTimer); schedulerTimer = null; }
  }

  // ====== 慢节奏 BGM(首页用,更柔和) ======
  let bgmMode = 'normal'; // 'normal' | 'menu'
  const MENU_BPM = 72; // 慢一半
  const MENU_SEC_PER_16TH = 60 / MENU_BPM / 4;

  // 慢版旋律:只用 A 段,更高八度,更空灵
  const MENU_MELODY = [
    // Bar 1: C — C-E-G-E (高八度,空灵)
    N.C5, 0, 0, N.E5, 0, 0, N.G5, 0,
    0, 0, N.E5, 0, 0, N.D5, 0, 0,
    // Bar 2: G — D-F#-A-F# (柔和)
    N.D5, 0, 0, N.F5, 0, 0, N.A5, 0,
    0, 0, N.F5, 0, 0, N.D5, 0, 0,
    // Bar 3: Am — E-G-C-G
    N.E5, 0, 0, N.G5, 0, 0, N.C6, 0,
    0, 0, N.G5, 0, 0, N.E5, 0, 0,
    // Bar 4: F — F-A-C-A
    N.F5, 0, 0, N.A5, 0, 0, N.C6, 0,
    0, 0, N.A5, 0, 0, N.F5, 0, 0,
    // Bar 5: C — 回到主音,安静收束
    N.C5, 0, 0, N.E5, 0, 0, N.G5, 0,
    0, 0, N.E5, 0, 0, N.C5, 0, 0,
    // Bar 6: G — 悬留,接回开头
    N.D5, 0, 0, N.G5, 0, 0, N.B4, 0,
    0, 0, N.G4, 0, 0, 0, 0, 0,
  ];
  const MENU_STEPS = MENU_MELODY.length;

  const MENU_BASS = [
    N.C3, 0, 0, 0, 0, 0, 0, 0, N.G2, 0, 0, 0, 0, 0, 0, 0,
    N.G2, 0, 0, 0, 0, 0, 0, 0, N.D3, 0, 0, 0, 0, 0, 0, 0,
    N.A2, 0, 0, 0, 0, 0, 0, 0, N.E3, 0, 0, 0, 0, 0, 0, 0,
    N.F2, 0, 0, 0, 0, 0, 0, 0, N.C3, 0, 0, 0, 0, 0, 0, 0,
    N.C3, 0, 0, 0, 0, 0, 0, 0, N.G2, 0, 0, 0, 0, 0, 0, 0,
    N.G2, 0, 0, 0, 0, 0, 0, 0, N.D3, 0, 0, 0, 0, 0, 0, 0,
  ];

  const MENU_CHORDS = [
    [N.C3, N.E3, N.G3],
    [N.G2, N.B2, N.D3],
    [N.A2, N.C3, N.E3],
    [N.F2, N.A2, N.C3],
    [N.C3, N.E3, N.G3],
    [N.G2, N.B2, N.D3],
  ];

  function scheduleMenuStep(step, time) {
    const bar = Math.floor(step / 16);
    const stepInBar = step % 16;

    const melNote = MENU_MELODY[step];
    if (melNote > 0) {
      // 旋律:正弦波 + 钟铃,更柔和空灵
      synthNote(melNote, time, MENU_SEC_PER_16TH * 3, { type:'sine', gain:0.12, attack:0.04, release:0.4, dest:bgmGain });
      synthBell(melNote * 2, time, MENU_SEC_PER_16TH * 2.5, { gain:0.04 });
    }

    const bassNote = MENU_BASS[step];
    if (bassNote > 0) {
      synthNote(bassNote, time, MENU_SEC_PER_16TH * 6, { type:'sine', gain:0.05, attack:0.05, release:0.5 });
    }

    if (stepInBar === 0 && bar < MENU_CHORDS.length) {
      const chord = MENU_CHORDS[bar];
      chord.forEach(f => {
        synthNote(f, time, MENU_SEC_PER_16TH * 12, { type:'sine', gain:0.025, attack:0.2, release:0.8 });
      });
    }

    // 轻柔的钟琴点缀(每小节第 8 步)
    if (stepInBar === 8 && bar < MENU_CHORDS.length) {
      const chord = MENU_CHORDS[bar];
      synthBell(chord[2] * 4, time, MENU_SEC_PER_16TH * 4, { gain:0.03 });
    }
  }

  function setBgmMode(mode) {
    bgmMode = mode;
    if (bgmPlaying) {
      // 重启以切换模式
      stopBGM();
      startBGM();
    }
  }

  // ====== 音效(保持不变) ======
  function playTone(freq, dur, { type='triangle', gain=0.3, attack=0.02, decay=0.1, sustain=0.6, release=0.15, slideTo=null, detune=0 } = {}) {
    if (!ctx || muted) return;
    const t0 = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    osc.detune.value = detune;
    if (slideTo !== null) {
      osc.frequency.setValueAtTime(freq, t0);
      osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    }
    const peak = gain;
    const sustainLevel = gain * sustain;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + attack);
    g.gain.linearRampToValueAtTime(sustainLevel, t0 + attack + decay);
    g.gain.setValueAtTime(sustainLevel, t0 + dur - release);
    g.gain.linearRampToValueAtTime(0, t0 + dur);
    osc.connect(g);
    g.connect(sfxGain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  function playBell(freq, dur, { gain=0.25, detune=0 } = {}) {
    if (!ctx || muted) return;
    const t0 = ctx.currentTime;
    [1, 2, 3].forEach((mult, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      osc.detune.value = detune;
      const vol = gain / (i + 1);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(g);
      g.connect(sfxGain);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    });
  }

  const SFX = {
    drop() {
      playTone(880, 0.12, { type:'triangle', gain:0.3, slideTo:440, attack:0.005, decay:0.05, sustain:0.4, release:0.06 });
      playTone(660, 0.1, { type:'sine', gain:0.15, slideTo:330, attack:0.005, decay:0.04, sustain:0.3, release:0.05 });
    },
    remove() {
      playTone(440, 0.1, { type:'triangle', gain:0.2, slideTo:220, attack:0.005, decay:0.04, sustain:0.3, release:0.05 });
    },
    click() {
      playTone(1320, 0.05, { type:'sine', gain:0.15, attack:0.002, decay:0.02, sustain:0.2, release:0.03 });
    },
    bell() {
      playBell(N.C5, 0.4, { gain:0.2 });
      setTimeout(() => playBell(N.G5, 0.4, { gain:0.18 }), 80);
    },
    leave() {
      playTone(523, 0.06, { type:'triangle', gain:0.12, attack:0.005, decay:0.03, sustain:0.2, release:0.03 });
      setTimeout(() => playTone(392, 0.06, { type:'triangle', gain:0.12, attack:0.005, decay:0.03, sustain:0.2, release:0.03 }), 100);
    },
    success() {
      const notes = [N.C5, N.E5, N.G5, N.C6];
      notes.forEach((f, i) => setTimeout(() => playBell(f, 0.35, { gain:0.22 }), i * 80));
    },
    perfect() {
      const notes = [N.C5, N.E5, N.G5, N.C6, N.E6, N.G6];
      notes.forEach((f, i) => setTimeout(() => playBell(f, 0.4, { gain:0.2 }), i * 70));
    },
    bad() {
      playTone(330, 0.3, { type:'sawtooth', gain:0.18, slideTo:165, attack:0.01, decay:0.1, sustain:0.5, release:0.15 });
    },
    coin() {
      playTone(N.B5, 0.06, { type:'square', gain:0.15, attack:0.002, decay:0.02, sustain:0.3, release:0.04 });
      setTimeout(() => playTone(N.E6, 0.12, { type:'square', gain:0.15, attack:0.002, decay:0.03, sustain:0.4, release:0.08 }), 60);
    },
    conveyor() {
      if (!ctx || muted) return;
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(120, t0);
      osc.frequency.linearRampToValueAtTime(80, t0 + 0.3);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.06, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.4);
      osc.connect(g);
      g.connect(sfxGain);
      osc.start(t0);
      osc.stop(t0 + 0.5);
    },
    newDay() {
      const notes = [N.G4, N.C5, N.E5, N.G5];
      notes.forEach((f, i) => setTimeout(() => playTone(f, 0.3, { type:'triangle', gain:0.2, attack:0.02, decay:0.08, sustain:0.6, release:0.15 }), i * 100));
    },
    /**
     * GalGame 风格对话音效 —— 每个字一个短促"嘟"音
     * 顾客用较高音(C6),店长用较低音(G5)
     */
    talk(chara = 'customer') {
      if (!ctx || muted) return;
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'square';
      const baseFreq = chara === 'wangcai' ? 588 : 1046; // G5 vs C6
      // 轻微随机抖动,避免机械感
      osc.frequency.value = baseFreq + (Math.random() - 0.5) * 40;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.04, t0 + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.04);
      osc.connect(g);
      g.connect(sfxGain);
      osc.start(t0);
      osc.stop(t0 + 0.05);
    },
  };

  function setMuted(m) {
    muted = m;
    if (masterGain) masterGain.gain.value = m ? 0 : 1;
  }
  function toggleMute() {
    setMuted(!muted);
    return muted;
  }

  return {
    init, resume,
    startBGM, stopBGM, setBgmMode,
    SFX, setMuted, toggleMute,
    get isMuted() { return muted; },
    get bgmPlaying() { return bgmPlaying; },
    get bgmMode() { return bgmMode; },
  };
})();
