(function (global) {
  'use strict';

  let ctx = null;
  let enabled = true;

  function ensureContext() {
    if (!enabled) return null;
    if (!ctx && (window.AudioContext || window.webkitAudioContext)) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      ctx = new AudioCtx();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function tone(freq, duration, type, gainVal, delay) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime + (delay || 0);
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(gainVal || 0.08, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  const Sound = {
    setEnabled(val) { enabled = !!val; },
    isEnabled() { return enabled; },
    deal() {
      tone(320, 0.06, 'triangle', 0.06, 0);
      tone(420, 0.05, 'triangle', 0.05, 0.06);
    },
    chip() {
      tone(1400, 0.045, 'sine', 0.05, 0);
      tone(1950, 0.05, 'sine', 0.04, 0.03);
    },
    flip() {
      tone(520, 0.06, 'triangle', 0.06, 0);
    },
    fold() {
      tone(220, 0.12, 'sine', 0.05, 0);
    },
    compare() {
      tone(440, 0.08, 'sawtooth', 0.04, 0);
      tone(587, 0.10, 'sawtooth', 0.04, 0.08);
    },
    win() {
      tone(523.25, 0.12, 'triangle', 0.07, 0);
      tone(659.25, 0.12, 'triangle', 0.07, 0.10);
      tone(783.99, 0.22, 'triangle', 0.08, 0.20);
    },
    lose() {
      tone(330, 0.14, 'triangle', 0.06, 0);
      tone(262, 0.22, 'triangle', 0.06, 0.13);
    }
  };

  global.ZhajinhuaSound = Sound;
})(window);
