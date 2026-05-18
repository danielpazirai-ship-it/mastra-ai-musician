// Sample-accurate metronome via Web Audio scheduling. Each click is a short
// oscillator burst scheduled at an exact AudioContext time. Beats 1 of each bar
// are accented (higher pitch + louder).

export type ClickEvent = {
  beatIndex: number; // 0-based, counting from the first non-countin beat
  isCountIn: boolean;
  bar: number; // 1-based bar number for non-count-in beats; 0 for count-ins
  beatInBar: number; // 1-based beat within the bar
  audioTime: number; // AudioContext.currentTime when the click fires
};

export type MetronomeConfig = {
  bpm: number;
  beatsPerBar: number;
  bars: number;
  countInBeats: number;
  ctx: AudioContext;
  /** Called for each scheduled click (one event per beat, before it fires). */
  onClick?: (event: ClickEvent) => void;
  /** Called when the entire performance window (excluding count-in) ends. */
  onComplete?: () => void;
  /** Called when the recording window starts (just before the first real beat). */
  onRecordingStart?: (startAudioTime: number) => void;
};

export type MetronomeHandle = {
  start: () => Promise<void>;
  stop: () => void;
  /** AudioContext time when recording should begin (= first non-count-in beat). */
  recordingStartTime: number;
  /** Duration (seconds) of the recorded performance window. */
  performanceDuration: number;
};

const CLICK_DURATION = 0.04;
const ACCENT_FREQ = 1500;
const NORMAL_FREQ = 900;
const COUNT_IN_FREQ = 1100;

export function createMetronome(config: MetronomeConfig): MetronomeHandle {
  const { ctx, bpm, beatsPerBar, bars, countInBeats } = config;
  const beatDuration = 60 / bpm;
  const performanceBeats = bars * beatsPerBar;
  const performanceDuration = performanceBeats * beatDuration;

  // We'll set recordingStartTime in start() — placeholder for now.
  let recordingStartTime = 0;
  let stopped = false;
  const sourceNodes: (OscillatorNode | GainNode)[] = [];
  let completeTimer: number | null = null;

  function scheduleClick(audioTime: number, freq: number, gainPeak: number) {
    const osc = ctx.createOscillator();
    osc.type = "square";
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, audioTime);
    gain.gain.linearRampToValueAtTime(gainPeak, audioTime + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioTime + CLICK_DURATION);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(audioTime);
    osc.stop(audioTime + CLICK_DURATION + 0.02);
    sourceNodes.push(osc, gain);
  }

  async function start(): Promise<void> {
    if (ctx.state === "suspended") await ctx.resume();
    const startAt = ctx.currentTime + 0.15;
    recordingStartTime = startAt + countInBeats * beatDuration;

    // Count-in clicks
    for (let i = 0; i < countInBeats; i++) {
      const audioTime = startAt + i * beatDuration;
      scheduleClick(audioTime, COUNT_IN_FREQ, 0.5);
      config.onClick?.({
        beatIndex: -countInBeats + i,
        isCountIn: true,
        bar: 0,
        beatInBar: i + 1,
        audioTime,
      });
    }

    // Performance clicks
    for (let i = 0; i < performanceBeats; i++) {
      const audioTime = recordingStartTime + i * beatDuration;
      const beatInBar = (i % beatsPerBar) + 1;
      const bar = Math.floor(i / beatsPerBar) + 1;
      const isDownbeat = beatInBar === 1;
      scheduleClick(audioTime, isDownbeat ? ACCENT_FREQ : NORMAL_FREQ, isDownbeat ? 0.6 : 0.4);
      config.onClick?.({
        beatIndex: i,
        isCountIn: false,
        bar,
        beatInBar,
        audioTime,
      });
    }

    // Notify when recording window starts
    const msUntilRecording = (recordingStartTime - ctx.currentTime) * 1000;
    window.setTimeout(() => {
      if (!stopped) config.onRecordingStart?.(recordingStartTime);
    }, Math.max(0, msUntilRecording));

    // Schedule completion callback after the last beat decays
    const totalMs = (recordingStartTime + performanceDuration - ctx.currentTime) * 1000;
    completeTimer = window.setTimeout(() => {
      if (!stopped) config.onComplete?.();
    }, Math.max(0, totalMs));
  }

  function stop(): void {
    stopped = true;
    if (completeTimer !== null) window.clearTimeout(completeTimer);
    for (const node of sourceNodes) {
      try {
        if (node instanceof OscillatorNode) node.stop();
        node.disconnect();
      } catch {
        // Ignore — node may already be stopped.
      }
    }
    sourceNodes.length = 0;
  }

  return {
    start,
    stop,
    get recordingStartTime() {
      return recordingStartTime;
    },
    get performanceDuration() {
      return performanceDuration;
    },
  };
}
