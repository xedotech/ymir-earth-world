import * as THREE from "three";

export interface SpatialAudioUpdate {
  cameraPos: THREE.Vector3;
  cameraForward: THREE.Vector3;
  cameraUp: THREE.Vector3;
  tramPos: THREE.Vector3;
  bessPos: THREE.Vector3;
  bayPos: THREE.Vector3;
  trafficPos: THREE.Vector3;
  clockTowerPos: THREE.Vector3;
  daylight: number; // 0 = night, 1 = noon
  weather: "clear" | "rain" | "fog" | "dust" | "snow";
  windSpeedMs: number;
  bessLoadNorm: number; // 0..1 modulated by solver thermal/load state
  timeSec: number;
  driveActive?: boolean;
  evSpeedMs?: number;
  evPowerKw?: number;
  evRegen?: boolean;
}

/**
 * 100% original procedural WebAudio HRTF 3D spatial soundscape for Ymir World districts.
 * Zero copyrighted audio files — every environmental layer is synthesized in real time.
 */
export class DistrictSoundscape {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private enabled = false;
  private volume = 0.65;

  // Spatialized nodes
  private bayPanner: PannerNode | null = null;
  private bayGain: GainNode | null = null;
  private bayFilter: BiquadFilterNode | null = null;

  private bessPanner: PannerNode | null = null;
  private bessGain: GainNode | null = null;
  private bessOsc1: OscillatorNode | null = null;
  private bessOsc2: OscillatorNode | null = null;

  private tramPanner: PannerNode | null = null;
  private tramGain: GainNode | null = null;
  private tramOsc: OscillatorNode | null = null;

  private trafficPanner: PannerNode | null = null;
  private trafficGain: GainNode | null = null;
  private trafficFilter: BiquadFilterNode | null = null;

  private clockPanner: PannerNode | null = null;

  // Global weather buses
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;

  // Physics-coupled EV drivetrain inverter + tire-roll buses
  private evMotorOsc1: OscillatorNode | null = null;
  private evMotorOsc2: OscillatorNode | null = null;
  private evMotorGain: GainNode | null = null;
  private evTireFilter: BiquadFilterNode | null = null;
  private evTireGain: GainNode | null = null;

  // Periodic spatial event timers
  private lastBellTime = -10;
  private lastFoghornTime = -15;
  private lastGullTime = -8;
  private lastChimeTime = -40;
  private noiseBuffer: AudioBuffer | null = null;
  private activeSummary = "Audio muted (click Sound to enable 3D HRTF)";

  private createPinkNoiseBuffer(ctx: AudioContext, seconds = 3.0): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const out = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.065;
      b6 = white * 0.115926;
    }
    return buf;
  }

  private makeLoopingNoise(ctx: AudioContext): AudioBufferSourceNode {
    if (!this.noiseBuffer) {
      this.noiseBuffer = this.createPinkNoiseBuffer(ctx, 3.0);
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.start();
    return src;
  }

  private makePanner(ctx: AudioContext, refDistance: number, maxDistance: number, rolloff = 1.2): PannerNode {
    const p = ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = refDistance;
    p.maxDistance = maxDistance;
    p.rolloffFactor = rolloff;
    return p;
  }

  private initGraph(): void {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.0001;
    master.connect(ctx.destination);
    this.masterGain = master;

    // 1. Spatialized San Francisco Bay surf/water lap
    const baySrc = this.makeLoopingNoise(ctx);
    const bayFilter = ctx.createBiquadFilter();
    bayFilter.type = "lowpass";
    bayFilter.frequency.value = 340;
    const bayGain = ctx.createGain();
    bayGain.gain.value = 0.28;
    const bayPanner = this.makePanner(ctx, 22, 260, 0.9);
    baySrc.connect(bayFilter).connect(bayGain).connect(bayPanner).connect(master);
    this.bayFilter = bayFilter;
    this.bayGain = bayGain;
    this.bayPanner = bayPanner;

    // 2. Spatialized Microgrid BESS 120Hz + 240Hz Inverter/Transformer Hum + Cooling Fan
    const bessPanner = this.makePanner(ctx, 3.5, 48, 1.8);
    const bessGain = ctx.createGain();
    bessGain.gain.value = 0.16;
    const bessOsc1 = ctx.createOscillator();
    bessOsc1.type = "sine";
    bessOsc1.frequency.value = 120;
    const bessOsc2 = ctx.createOscillator();
    bessOsc2.type = "triangle";
    bessOsc2.frequency.value = 240;
    const osc2Sub = ctx.createGain();
    osc2Sub.gain.value = 0.25;
    const fanSrc = this.makeLoopingNoise(ctx);
    const fanFilter = ctx.createBiquadFilter();
    fanFilter.type = "bandpass";
    fanFilter.frequency.value = 520;
    fanFilter.Q.value = 1.4;
    const fanSub = ctx.createGain();
    fanSub.gain.value = 0.35;
    bessOsc1.connect(bessGain);
    bessOsc2.connect(osc2Sub).connect(bessGain);
    fanSrc.connect(fanFilter).connect(fanSub).connect(bessGain);
    bessGain.connect(bessPanner).connect(master);
    bessOsc1.start();
    bessOsc2.start();
    this.bessPanner = bessPanner;
    this.bessGain = bessGain;
    this.bessOsc1 = bessOsc1;
    this.bessOsc2 = bessOsc2;

    // 3. Spatialized Moving F-Market Historic Streetcar traction hum
    const tramPanner = this.makePanner(ctx, 7, 95, 1.4);
    const tramGain = ctx.createGain();
    tramGain.gain.value = 0.08;
    const tramOsc = ctx.createOscillator();
    tramOsc.type = "sawtooth";
    tramOsc.frequency.value = 88;
    const tramFilter = ctx.createBiquadFilter();
    tramFilter.type = "lowpass";
    tramFilter.frequency.value = 220;
    tramOsc.connect(tramFilter).connect(tramGain).connect(tramPanner).connect(master);
    tramOsc.start();
    this.tramPanner = tramPanner;
    this.tramGain = tramGain;
    this.tramOsc = tramOsc;

    // 4. Spatialized Embarcadero Traffic Rolling Rumble / Wet Tire Hiss
    const trafficSrc = this.makeLoopingNoise(ctx);
    const trafficFilter = ctx.createBiquadFilter();
    trafficFilter.type = "bandpass";
    trafficFilter.frequency.value = 180;
    trafficFilter.Q.value = 0.6;
    const trafficGain = ctx.createGain();
    trafficGain.gain.value = 0.14;
    const trafficPanner = this.makePanner(ctx, 14, 150, 1.1);
    trafficSrc.connect(trafficFilter).connect(trafficGain).connect(trafficPanner).connect(master);
    this.trafficFilter = trafficFilter;
    this.trafficGain = trafficGain;
    this.trafficPanner = trafficPanner;

    // 5. Clock Tower Bell Panner (one-shot harmonic chimes)
    const clockPanner = this.makePanner(ctx, 28, 280, 0.85);
    clockPanner.connect(master);
    this.clockPanner = clockPanner;

    // 6. Global Weather Bus: Coastal Wind + Rain Patter
    const windSrc = this.makeLoopingNoise(ctx);
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 380;
    windFilter.Q.value = 1.6;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.08;
    windSrc.connect(windFilter).connect(windGain).connect(master);
    this.windFilter = windFilter;
    this.windGain = windGain;

    const rainSrc = this.makeLoopingNoise(ctx);
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = "highpass";
    rainFilter.frequency.value = 1150;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0.0001;
    rainSrc.connect(rainFilter).connect(rainGain).connect(master);
    this.rainFilter = rainFilter;
    this.rainGain = rainGain;

    // 7. Drivable Fastback EV Traction Inverter & Tire-Roll Synthesis
    const evMotorGain = ctx.createGain();
    evMotorGain.gain.value = 0.0001;
    const evMotorLp = ctx.createBiquadFilter();
    evMotorLp.type = "lowpass";
    evMotorLp.frequency.value = 1100;
    const evOsc1 = ctx.createOscillator();
    evOsc1.type = "sine";
    evOsc1.frequency.value = 145;
    const evOsc2 = ctx.createOscillator();
    evOsc2.type = "triangle";
    evOsc2.frequency.value = 290;
    const evHarmGain = ctx.createGain();
    evHarmGain.gain.value = 0.35;
    evOsc1.connect(evMotorLp);
    evOsc2.connect(evHarmGain).connect(evMotorLp);
    evMotorLp.connect(evMotorGain).connect(master);
    evOsc1.start();
    evOsc2.start();
    this.evMotorOsc1 = evOsc1;
    this.evMotorOsc2 = evOsc2;
    this.evMotorGain = evMotorGain;

    const evTireSrc = this.makeLoopingNoise(ctx);
    const evTireFilter = ctx.createBiquadFilter();
    evTireFilter.type = "bandpass";
    evTireFilter.frequency.value = 280;
    evTireFilter.Q.value = 0.9;
    const evTireGain = ctx.createGain();
    evTireGain.gain.value = 0.0001;
    evTireSrc.connect(evTireFilter).connect(evTireGain).connect(master);
    this.evTireFilter = evTireFilter;
    this.evTireGain = evTireGain;
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    if (on) {
      this.initGraph();
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.15);
      }
      this.activeSummary = "Spatial 3D HRTF Active";
    } else {
      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.12);
      }
      this.activeSummary = "Audio muted";
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getActiveSummary(): string {
    return this.activeSummary;
  }

  /** Synthesize a single crisp footstep tap (paver/asphalt, dry or wet splash). */
  public triggerFootstep(wet: boolean): void {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    if (!this.noiseBuffer) this.noiseBuffer = this.createPinkNoiseBuffer(this.ctx, 2.0);
    src.buffer = this.noiseBuffer;

    const filt = this.ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.frequency.value = wet ? 1450 : 620 + Math.random() * 140;
    filt.Q.value = wet ? 1.1 : 2.0;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(wet ? 0.14 : 0.10, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + (wet ? 0.12 : 0.075));

    src.connect(filt).connect(env).connect(this.masterGain);
    src.start(now, Math.random() * 1.5, wet ? 0.14 : 0.09);
  }

  /** Synthesize a realistic dual-tone automotive horn [H]. */
  public triggerHorn(): void {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 1450;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.14, now + 0.018);
    env.gain.setValueAtTime(0.13, now + 0.2);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    [415.0, 523.25].forEach((freq) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = freq;
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 0.32);
    });
    lp.connect(env).connect(this.masterGain);
  }

  private playStreetcarBell(now: number): void {
    if (!this.ctx || !this.tramPanner) return;
    // Iconic San Francisco historic PCC streetcar double bronze clang
    [0, 0.24].forEach((offset) => {
      if (!this.ctx || !this.tramPanner) return;
      const osc = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc.type = "sine";
      osc2.type = "triangle";
      osc.frequency.value = 885;
      osc2.frequency.value = 1775;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, now + offset);
      env.gain.linearRampToValueAtTime(0.11, now + offset + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.42);
      osc.connect(env);
      osc2.connect(env);
      env.connect(this.tramPanner);
      osc.start(now + offset);
      osc2.start(now + offset);
      osc.stop(now + offset + 0.45);
      osc2.stop(now + offset + 0.45);
    });
  }

  private playFoghorn(now: number): void {
    if (!this.ctx || !this.bayPanner) return;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    osc.type = "sawtooth";
    osc2.type = "sine";
    osc.frequency.value = 92;
    osc2.frequency.value = 138;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 260;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.12, now + 0.35);
    env.gain.setValueAtTime(0.11, now + 1.45);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 2.35);
    osc.connect(lp);
    osc2.connect(lp);
    lp.connect(env).connect(this.bayPanner);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 2.4);
    osc2.stop(now + 2.4);
  }

  private playSeabirdCall(now: number): void {
    if (!this.ctx || !this.bayPanner) return;
    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1650 + Math.random() * 250, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.28);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.032, now + 0.04);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
    osc.connect(env).connect(this.bayPanner);
    osc.start(now);
    osc.stop(now + 0.35);
  }

  private playClockChime(now: number): void {
    if (!this.ctx || !this.clockPanner) return;
    // Soft distant Ferry Building clock tower resonant bell
    const notes = [523.25, 440.0, 392.0];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.clockPanner) return;
      const t0 = now + i * 0.62;
      const osc = this.ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.075, t0 + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.5);
      osc.connect(env).connect(this.clockPanner);
      osc.start(t0);
      osc.stop(t0 + 1.55);
    });
  }

  private setPannerPos(panner: PannerNode | null, pos: THREE.Vector3, now: number): void {
    if (!panner) return;
    if (panner.positionX) {
      panner.positionX.setValueAtTime(pos.x, now);
      panner.positionY.setValueAtTime(pos.y, now);
      panner.positionZ.setValueAtTime(pos.z, now);
    } else {
      panner.setPosition(pos.x, pos.y, pos.z);
    }
  }

  public update(u: SpatialAudioUpdate): void {
    const cues: string[] = [];
    if (u.weather === "rain") cues.push("Rain+WetTires");
    else if (u.weather === "fog") cues.push("BayFoghorn");
    else if (u.weather === "dust") cues.push("WindGust");
    else if (u.weather === "snow") cues.push("SnowHush");
    else cues.push(u.daylight > 0.35 ? "BayBreeze+Gulls" : "NightBaySurf");

    const distBess = u.cameraPos.distanceTo(u.bessPos);
    const distTram = u.cameraPos.distanceTo(u.tramPos);
    if (u.driveActive) {
      cues.push(`EV Drive (${Math.round(Math.abs(u.evSpeedMs || 0) * 3.6)} km/h)`);
    } else {
      if (distBess < 38) cues.push(`BESS 120Hz (${Math.round(distBess)}m)`);
      if (distTram < 55) cues.push(`F-Tram (${Math.round(distTram)}m)`);
      cues.push(u.daylight > 0.35 ? "DayTraffic" : "QuietNight");
    }

    if (!this.enabled) {
      this.activeSummary = `Muted · Ready: ${cues.join(" · ")}`;
      return;
    }

    this.activeSummary = `3D HRTF: ${cues.join(" · ")}`;
    if (!this.ctx || this.ctx.state !== "running") return;

    const now = this.ctx.currentTime;
    const listener = this.ctx.listener;
    if (listener.positionX) {
      listener.positionX.setValueAtTime(u.cameraPos.x, now);
      listener.positionY.setValueAtTime(u.cameraPos.y, now);
      listener.positionZ.setValueAtTime(u.cameraPos.z, now);
      listener.forwardX.setValueAtTime(u.cameraForward.x, now);
      listener.forwardY.setValueAtTime(u.cameraForward.y, now);
      listener.forwardZ.setValueAtTime(u.cameraForward.z, now);
      listener.upX.setValueAtTime(u.cameraUp.x, now);
      listener.upY.setValueAtTime(u.cameraUp.y, now);
      listener.upZ.setValueAtTime(u.cameraUp.z, now);
    } else {
      listener.setPosition(u.cameraPos.x, u.cameraPos.y, u.cameraPos.z);
      listener.setOrientation(
        u.cameraForward.x, u.cameraForward.y, u.cameraForward.z,
        u.cameraUp.x, u.cameraUp.y, u.cameraUp.z
      );
    }

    this.setPannerPos(this.bayPanner, u.bayPos, now);
    this.setPannerPos(this.bessPanner, u.bessPos, now);
    this.setPannerPos(this.tramPanner, u.tramPos, now);
    this.setPannerPos(this.trafficPanner, u.trafficPos, now);
    this.setPannerPos(this.clockPanner, u.clockTowerPos, now);

    // Modulate bay surf breathing wave
    if (this.bayFilter && this.bayGain) {
      const wave = 0.5 + 0.5 * Math.sin(u.timeSec * 0.65);
      this.bayFilter.frequency.setTargetAtTime(240 + wave * 260, now, 0.2);
      this.bayGain.gain.setTargetAtTime(0.24 + wave * 0.14, now, 0.2);
    }

    // Modulate BESS transformer hum by solver load
    if (this.bessGain && this.bessOsc1 && this.bessOsc2) {
      this.bessGain.gain.setTargetAtTime(0.12 + u.bessLoadNorm * 0.14, now, 0.15);
      this.bessOsc1.frequency.setTargetAtTime(118 + u.bessLoadNorm * 6, now, 0.2);
      this.bessOsc2.frequency.setTargetAtTime(236 + u.bessLoadNorm * 12, now, 0.2);
    }

    // Modulate traffic by time of day & wet pavement hiss
    if (this.trafficGain && this.trafficFilter) {
      const busyFactor = 0.35 + 0.65 * u.daylight;
      const wetBoost = u.weather === "rain" ? 1.55 : 1.0;
      this.trafficGain.gain.setTargetAtTime(0.11 * busyFactor * wetBoost, now, 0.25);
      this.trafficFilter.frequency.setTargetAtTime(u.weather === "rain" ? 950 : 210, now, 0.3);
    }

    // Modulate tram traction pitch subtly
    if (this.tramGain && this.tramOsc) {
      this.tramGain.gain.setTargetAtTime(0.05 + 0.05 * u.daylight, now, 0.2);
      this.tramOsc.frequency.setTargetAtTime(84 + 12 * Math.sin(u.timeSec * 0.8), now, 0.2);
    }

    // Modulate wind & rain weather buses
    if (this.windGain && this.windFilter) {
      const windNorm = THREE.MathUtils.clamp(u.windSpeedMs / 12.0, 0.15, 1.0);
      const gust = 0.75 + 0.25 * Math.sin(u.timeSec * 0.43);
      const wGain = (u.weather === "dust" ? 0.22 : u.weather === "rain" ? 0.14 : 0.085) * windNorm * gust;
      this.windGain.gain.setTargetAtTime(wGain, now, 0.25);
      this.windFilter.frequency.setTargetAtTime(290 + windNorm * 340 + 90 * Math.sin(u.timeSec * 0.31), now, 0.25);
    }
    if (this.rainGain && this.rainFilter) {
      const targetRain = u.weather === "rain" ? 0.26 : 0.0001;
      this.rainGain.gain.setTargetAtTime(targetRain, now, 0.35);
      this.rainFilter.frequency.setTargetAtTime(1050 + 250 * Math.sin(u.timeSec * 0.5), now, 0.3);
    }

    // Physics-coupled EV inverter pitch + tire roll noise
    if (this.evMotorGain && this.evMotorOsc1 && this.evMotorOsc2 && this.evTireGain && this.evTireFilter) {
      if (u.driveActive) {
        const absSpd = Math.abs(u.evSpeedMs || 0);
        const absPow = Math.abs(u.evPowerKw || 0);
        const fBase = 145 + absSpd * 22;
        const fHarm = 290 + absSpd * 44 + (u.evRegen ? 38 : 0);
        const motorTarget = 0.012 + Math.min(1, absSpd / 25) * 0.075 + Math.min(1, absPow / 180) * 0.04;
        this.evMotorOsc1.frequency.setTargetAtTime(fBase, now, 0.08);
        this.evMotorOsc2.frequency.setTargetAtTime(fHarm, now, 0.08);
        this.evMotorGain.gain.setTargetAtTime(motorTarget, now, 0.08);

        const tireFreq = u.weather === "rain" ? 900 + absSpd * 28 : 260 + absSpd * 16;
        const tireGain = Math.min(1, absSpd / 28) * (u.weather === "rain" ? 0.14 : 0.08);
        this.evTireFilter.frequency.setTargetAtTime(tireFreq, now, 0.1);
        this.evTireGain.gain.setTargetAtTime(Math.max(0.0001, tireGain), now, 0.1);
      } else {
        this.evMotorGain.gain.setTargetAtTime(0.0001, now, 0.12);
        this.evTireGain.gain.setTargetAtTime(0.0001, now, 0.12);
      }
    }

    // Spatialized timed events (streetcar bell, foghorn, seabirds, clock chime)
    if (distTram < 58 && u.timeSec - this.lastBellTime > 9.5) {
      this.lastBellTime = u.timeSec;
      this.playStreetcarBell(now);
    }
    if (u.weather === "fog" && u.timeSec - this.lastFoghornTime > 11.0) {
      this.lastFoghornTime = u.timeSec;
      this.playFoghorn(now);
    }
    if (u.weather === "clear" && u.daylight > 0.45 && u.timeSec - this.lastGullTime > 8.5) {
      this.lastGullTime = u.timeSec;
      this.playSeabirdCall(now);
    }
    if (u.timeSec - this.lastChimeTime > 26.0) {
      this.lastChimeTime = u.timeSec;
      this.playClockChime(now);
    }
  }

  public dispose(): void {
    this.enabled = false;
    try {
      this.bessOsc1?.stop();
      this.bessOsc2?.stop();
      this.tramOsc?.stop();
      this.evMotorOsc1?.stop();
      this.evMotorOsc2?.stop();
      if (this.ctx && this.ctx.state !== "closed") {
        void this.ctx.close();
      }
    } catch {
      /* ignore teardown errors */
    }
    this.ctx = null;
    this.masterGain = null;
  }
}
