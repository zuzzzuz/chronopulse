export type LabMode = 'nominal' | 'storm_unprotected' | 'storm_hardened';

export type NeutrinoThreadState =
  | 'RUNNING'
  | 'REPLY-BLOCKED'
  | 'RECEIVE-BLOCKED'
  | 'READY-PREEMPTED'
  | 'MUTEX-WAIT';

export interface ThreadTrackSlice {
  pid: number;
  name: string;
  role: string;
  apsPartition: string;
  basePriority: number;
  effectivePriority: number;
  priorityBoosted: boolean;
  cpuCore: number;
  state: NeutrinoThreadState;
  blockingTarget?: string;
}

export interface Slog2Entry {
  id: number;
  timestampUs: number;
  severity: 'INFO' | 'WARN' | 'CRITICAL' | 'EMERGENCY';
  buffer: string;
  code: number;
  message: string;
}

export interface IpcEdgeMetric {
  from: string;
  to: string;
  primitive: 'MsgSendPulse' | 'MsgSend/MsgReply';
  channelFlags: string;
  activeLatencyUs: number;
  congested: boolean;
}

export interface TelemetryFrame {
  seq: number;
  timestampUs: number;
  source: 'sim-neutrino-8.0' | 'live-qnx8-agent';
  mode: LabMode;
  deadlineUs: number;
  aebWcetUs: number;
  deadlineMissed: boolean;
  priorityInheritanceActive: boolean;
  apsEnabled: boolean;
  apsSafetyCpuPct: number;
  apsIviCpuPct: number;
  stats: {
    p50Us: number;
    p95Us: number;
    p99Us: number;
    maxUs: number;
    jitterUs: number;
    missedCount: number;
    totalCycles: number;
    inversionEvents: number;
  };
  threads: ThreadTrackSlice[];
  ipcEdges: IpcEdgeMetric[];
  slog2Tail: Slog2Entry[];
}

export interface TraceCaptureSummary {
  totalEvents: number;
  inversionDetected: boolean;
  unprotectedPeakUs: number;
  hardenedPeakUs: number;
  latencyReductionPct: number;
  slog2Alerts: string[];
}

function computePercentile(sorted: number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((pct / 100) * sorted.length)));
  return sorted[idx];
}

export class MicrokernelFaultLabEngine {
  private mode: LabMode = 'nominal';
  private seq = 0;
  private timestampUs = 100_000;
  private recentWcetWindow: number[] = [];
  private missedCount = 0;
  private inversionEvents = 0;
  private slogSeq = 1;
  private slogHistory: Slog2Entry[] = [];
  private rngState = 0x514e5838; // Deterministic reproducible PRNG seed

  constructor(initialMode: LabMode = 'nominal') {
    this.setMode(initialMode);
  }

  private nextRand(): number {
    // xorshift32 deterministic PRNG for reproducible tests & 60FPS visualization
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState % 10000) / 10000;
  }

  public getMode(): LabMode {
    return this.mode;
  }

  public setMode(newMode: LabMode): void {
    this.mode = newMode;
    this.recentWcetWindow = [];
    if (newMode === 'storm_unprotected') {
      this.pushSlog(
        'CRITICAL',
        'aeb_safety',
        9001,
        'FAULT INJECTED: 4x P120 IVI_CPU_Storm threads spawned while /dev/aeb_actuator has _NTO_CHF_FIXED_PRIORITY (No Priority Inheritance)!'
      );
    } else if (newMode === 'storm_hardened') {
      this.pushSlog(
        'INFO',
        'aeb_safety',
        1004,
        'QNX CURE LOCKED: Cleared _NTO_CHF_FIXED_PRIORITY + PTHREAD_PRIO_INHERIT + APS Partition (Safety_RT=65%, Telemetry_Untrusted=10%).'
      );
    } else {
      this.pushSlog(
        'INFO',
        'aeb_safety',
        1000,
        'Nominal QNX SDP 8.0 SMP 4-core baseline active (1 kHz Radar ISR -> P250 AEB_Brake_Controller).'
      );
    }
  }

  public resetCounters(): void {
    this.missedCount = 0;
    this.inversionEvents = 0;
    this.recentWcetWindow = [];
  }

  private pushSlog(severity: Slog2Entry['severity'], buffer: string, code: number, message: string): void {
    this.slogHistory.push({
      id: this.slogSeq++,
      timestampUs: this.timestampUs,
      severity,
      buffer,
      code,
      message,
    });
    if (this.slogHistory.length > 24) {
      this.slogHistory.shift();
    }
  }

  public ingestExternalAgentFrame(payload: {
    wcet_us: number;
    deadline_us?: number;
    boosted?: number;
    missed?: boolean;
  }): TelemetryFrame {
    this.seq += 1;
    this.timestampUs += 1000;
    const wcet = Math.max(40, Math.round(payload.wcet_us));
    const deadlineUs = payload.deadline_us ?? 1000;
    const missed = payload.missed ?? wcet > deadlineUs;
    const boosted = Boolean(payload.boosted);
    if (missed) {
      this.missedCount += 1;
      this.inversionEvents += 1;
      this.pushSlog(
        'EMERGENCY',
        'qnx8_live_agent',
        9099,
        `LIVE TARGET DEADLINE MISSED: AEB_Brake_Controller WCET=${wcet} us (limit=${deadlineUs} us)`
      );
    }
    return this.buildFrame(wcet, deadlineUs, boosted, 'live-qnx8-agent');
  }

  public stepFrame(): TelemetryFrame {
    this.seq += 1;
    this.timestampUs += 1000; // 1 kHz cycle (1,000 us period)
    const r1 = this.nextRand();
    const r2 = this.nextRand();
    const deadlineUs = 1000;

    let wcetUs = 128;
    let boosted = false;

    if (this.mode === 'nominal') {
      wcetUs = Math.round(114 + r1 * 34 + Math.sin(this.seq * 0.25) * 6);
      boosted = true;
    } else if (this.mode === 'storm_unprotected') {
      // Classic Mars-Pathfinder Priority Inversion:
      // 78% of cycles collide with P15 Diag_Logger holding /dev/aeb_actuator while P120 IVI_CPU_Storm preempts!
      const collision = r1 < 0.82 || this.seq % 3 !== 0;
      if (collision) {
        wcetUs = Math.round(14_850 + r2 * 3_650 + Math.sin(this.seq * 0.4) * 520);
        this.missedCount += 1;
        this.inversionEvents += 1;
        if (this.seq % 6 === 0) {
          this.pushSlog(
            'EMERGENCY',
            'aeb_safety',
            9002,
            `DEADLINE MISSED! AEB_Brake_Controller REPLY-BLOCKED ${wcetUs} us > 1000 us (holder ResMgr_Actuator trapped at P15, preempted by P120 IVI_CPU_Storm)`
          );
        }
      } else {
        wcetUs = Math.round(920 + r2 * 480);
        if (wcetUs > deadlineUs) {
          this.missedCount += 1;
        }
      }
      boosted = false;
    } else {
      // storm_hardened: IVI Storm is STILL active, but QNX Priority Inheritance boosts ResMgr_Actuator P15 -> P250
      // and APS guarantees 65% CPU to Safety_RT! Deterministic lock < 180 us!
      wcetUs = Math.round(122 + r1 * 42 + r2 * 10);
      boosted = true;
      if (this.seq % 14 === 0) {
        this.pushSlog(
          'INFO',
          'aeb_safety',
          1008,
          `PRIO_INHERIT_BOOST P15->P250 on /dev/aeb_actuator | IVI_CPU_Storm capped at 10% APS | AEB WCET=${wcetUs} us (<1000 us)`
        );
      }
    }

    return this.buildFrame(wcetUs, deadlineUs, boosted, 'sim-neutrino-8.0');
  }

  private buildFrame(
    wcetUs: number,
    deadlineUs: number,
    boosted: boolean,
    source: TelemetryFrame['source']
  ): TelemetryFrame {
    this.recentWcetWindow.push(wcetUs);
    if (this.recentWcetWindow.length > 120) {
      this.recentWcetWindow.shift();
    }

    const sorted = [...this.recentWcetWindow].sort((a, b) => a - b);
    const p50Us = computePercentile(sorted, 50);
    const p95Us = computePercentile(sorted, 95);
    const p99Us = computePercentile(sorted, 99);
    const maxUs = sorted[sorted.length - 1] ?? wcetUs;
    const minUs = sorted[0] ?? wcetUs;
    const jitterUs = Math.max(0, maxUs - minUs);
    const deadlineMissed = wcetUs > deadlineUs;

    const isUnprotectedStorm = this.mode === 'storm_unprotected';
    const isHardenedStorm = this.mode === 'storm_hardened';

    const threads: ThreadTrackSlice[] = [
      {
        pid: 4103,
        name: 'AEB_Brake_Controller',
        role: 'ASIL-D Emergency Brake Law (1 kHz)',
        apsPartition: isHardenedStorm ? 'Safety_RT (65%)' : 'System (Uncapped)',
        basePriority: 250,
        effectivePriority: 250,
        priorityBoosted: false,
        cpuCore: 0,
        state: isUnprotectedStorm && deadlineMissed ? 'REPLY-BLOCKED' : 'RUNNING',
        blockingTarget: isUnprotectedStorm && deadlineMissed ? '/dev/aeb_actuator (ResMgr_Actuator)' : undefined,
      },
      {
        pid: 4102,
        name: 'Radar_ISR_Pulser',
        role: '77GHz Radar 1kHz Pulse Emitter',
        apsPartition: isHardenedStorm ? 'Safety_RT (65%)' : 'System (Uncapped)',
        basePriority: 200,
        effectivePriority: 200,
        priorityBoosted: false,
        cpuCore: 1,
        state: this.seq % 2 === 0 ? 'RUNNING' : 'RECEIVE-BLOCKED',
      },
      {
        pid: 4101,
        name: 'ResMgr_Actuator',
        role: 'QNX Resource Manager (/dev/aeb_actuator)',
        apsPartition: isHardenedStorm ? 'Safety_RT (65%)' : 'System (Uncapped)',
        basePriority: 15,
        effectivePriority: boosted ? 250 : 15,
        priorityBoosted: boosted,
        cpuCore: 1,
        state: isUnprotectedStorm && deadlineMissed ? 'READY-PREEMPTED' : 'RUNNING',
        blockingTarget: isUnprotectedStorm && deadlineMissed ? 'Preempted by IVI_CPU_Storm (P120)' : undefined,
      },
      {
        pid: 4104,
        name: 'IVI_CPU_Storm',
        role: 'Infotainment 3D Shader / Telemetry Flood',
        apsPartition: isHardenedStorm ? 'Telemetry_Untrusted (10%)' : 'System (Uncapped)',
        basePriority: 120,
        effectivePriority: isHardenedStorm ? 40 : 120,
        priorityBoosted: false,
        cpuCore: 2,
        state:
          this.mode === 'nominal'
            ? 'RECEIVE-BLOCKED'
            : isHardenedStorm
              ? 'READY-PREEMPTED'
              : 'RUNNING',
      },
      {
        pid: 4105,
        name: 'Diag_Logger',
        role: 'Background Diagnostic Flush Client',
        apsPartition: isHardenedStorm ? 'Telemetry_Untrusted (10%)' : 'System (Uncapped)',
        basePriority: 15,
        effectivePriority: 15,
        priorityBoosted: false,
        cpuCore: 3,
        state: isUnprotectedStorm ? 'MUTEX-WAIT' : 'REPLY-BLOCKED',
      },
    ];

    const ipcEdges: IpcEdgeMetric[] = [
      {
        from: 'Radar_ISR_Pulser',
        to: 'AEB_Brake_Controller',
        primitive: 'MsgSendPulse',
        channelFlags: 'SIGEV_PULSE (Zero-Copy)',
        activeLatencyUs: 12,
        congested: false,
      },
      {
        from: 'AEB_Brake_Controller',
        to: 'ResMgr_Actuator',
        primitive: 'MsgSend/MsgReply',
        channelFlags: isUnprotectedStorm
          ? '_NTO_CHF_FIXED_PRIORITY (BROKEN: Inheritance OFF!)'
          : '_NTO_CHF_UNBLOCK | PRIO_INHERIT (P15->P250)',
        activeLatencyUs: wcetUs,
        congested: deadlineMissed,
      },
      {
        from: 'Diag_Logger',
        to: 'ResMgr_Actuator',
        primitive: 'MsgSend/MsgReply',
        channelFlags: isHardenedStorm ? 'APS Telemetry_Untrusted (10% Cap)' : 'Shared Uncapped Mutex',
        activeLatencyUs: isUnprotectedStorm ? 16_400 : 410,
        congested: isUnprotectedStorm,
      },
    ];

    return {
      seq: this.seq,
      timestampUs: this.timestampUs,
      source,
      mode: this.mode,
      deadlineUs,
      aebWcetUs: wcetUs,
      deadlineMissed,
      priorityInheritanceActive: !isUnprotectedStorm,
      apsEnabled: isHardenedStorm,
      apsSafetyCpuPct: isHardenedStorm ? 65 : isUnprotectedStorm ? 14 : 42,
      apsIviCpuPct: isHardenedStorm ? 10 : isUnprotectedStorm ? 84 : 12,
      stats: {
        p50Us,
        p95Us,
        p99Us,
        maxUs,
        jitterUs,
        missedCount: this.missedCount,
        totalCycles: this.seq,
        inversionEvents: this.inversionEvents,
      },
      threads,
      ipcEdges,
      slog2Tail: [...this.slogHistory].slice(-8),
    };
  }
}

export function parseTraceprinterCapture(rawLog: string): TraceCaptureSummary {
  const lines = rawLog.replace(/\r\n/g, '\n').split('\n');
  let totalEvents = 0;
  let inversionDetected = false;
  let unprotectedPeakUs = 0;
  let hardenedPeakUs = 0;
  let afterCureMarker = false;
  const slog2Alerts: string[] = [];

  for (const ln of lines) {
    const trimmed = ln.trim();
    if (!trimmed) continue;
    if (trimmed.includes('AFTER CLEARING _NTO_CHF_FIXED_PRIORITY') || trimmed.includes('AFTER ENABLING')) {
      afterCureMarker = true;
      continue;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith('TRACE_HEADER')) continue;

    totalEvents += 1;
    if (trimmed.startsWith('SLOG2')) {
      const msgMatch = trimmed.match(/msg="([^"]+)"/);
      if (msgMatch) {
        slog2Alerts.push(msgMatch[1]);
      }
      if (/Priority Inversion|DEADLINE MISSED/i.test(trimmed)) {
        inversionDetected = true;
      }
    }

    const latMatch = trimmed.match(/latency_us=(\d+)/);
    if (latMatch) {
      const val = Number(latMatch[1]);
      if (!afterCureMarker) {
        unprotectedPeakUs = Math.max(unprotectedPeakUs, val);
        if (val > 1000) inversionDetected = true;
      } else {
        hardenedPeakUs = Math.max(hardenedPeakUs, val);
      }
    }
  }

  const latencyReductionPct =
    unprotectedPeakUs > 0 && hardenedPeakUs > 0
      ? Number((((unprotectedPeakUs - hardenedPeakUs) / unprotectedPeakUs) * 100).toFixed(2))
      : 0;

  return {
    totalEvents,
    inversionDetected,
    unprotectedPeakUs,
    hardenedPeakUs,
    latencyReductionPct,
    slog2Alerts,
  };
}
