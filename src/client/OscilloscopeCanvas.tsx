import React, { useEffect, useRef } from 'react';
import type { NeutrinoThreadState, TelemetryFrame } from '../shared/microkernelEngine.js';

interface Props {
  history: TelemetryFrame[];
  latest: TelemetryFrame | null;
}

const STATE_COLORS: Record<NeutrinoThreadState, string> = {
  RUNNING: '#10b981',
  'REPLY-BLOCKED': '#ff2e54',
  'READY-PREEMPTED': '#f59e0b',
  'RECEIVE-BLOCKED': '#1e293b',
  'MUTEX-WAIT': '#8b5cf6',
};

function mapWcetToY(wcetUs: number, topY: number, height: number): number {
  // Log10 scale from 50 us to 25,000 us for crisp visibility of both 130us and 17,000us!
  const clamped = Math.max(50, Math.min(25_000, wcetUs));
  const minLog = Math.log10(50);
  const maxLog = Math.log10(25_000);
  const norm = (Math.log10(clamped) - minLog) / (maxLog - minLog);
  return topY + height - norm * height;
}

export const OscilloscopeCanvas: React.FC<Props> = ({ history, latest }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const historyRef = useRef<TelemetryFrame[]>(history);
  const latestRef = useRef<TelemetryFrame | null>(latest);

  historyRef.current = history;
  latestRef.current = latest;

  useEffect(() => {
    let rafId = 0;
    let phase = 0;

    const render = () => {
      phase += 0.08;
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const frames = historyRef.current;
        const cur = latestRef.current;
        if (ctx && cur) {
          const W = canvas.width;
          const H = canvas.height;
          ctx.fillStyle = '#050912';
          ctx.fillRect(0, 0, W, H);

          // Subtle oscilloscope grid
          ctx.strokeStyle = 'rgba(35, 51, 79, 0.42)';
          ctx.lineWidth = 1;
          for (let gx = 210; gx < W; gx += 75) {
            ctx.beginPath();
            ctx.moveTo(gx, 8);
            ctx.lineTo(gx, H - 8);
            ctx.stroke();
          }

          // ==============================================================
          // UPPER DECK: 5-Track SMP Microkernel Thread State Logic Analyzer
          // ==============================================================
          const labelColW = 215;
          const timelineW = W - labelColW - 16;
          const trackStartY = 24;
          const trackH = 22;
          const trackGap = 6;

          ctx.fillStyle = '#8b9bb4';
          ctx.font = 'bold 11px Consolas, monospace';
          ctx.fillText('NEUTRINO SMP THREADS (PID / PRIO)', 10, 16);
          ctx.fillText('LIVE KERNEL STATE TIMELINE (RUNNING / REPLY-BLOCKED / PREEMPTED)', labelColW, 16);

          const sliceCount = Math.min(frames.length, 72);
          const visibleFrames = frames.slice(-sliceCount);
          const sliceW = timelineW / 72;

          cur.threads.forEach((th, tIdx) => {
            const y = trackStartY + tIdx * (trackH + trackGap);

            // Track label box
            ctx.fillStyle = '#0d1526';
            ctx.fillRect(8, y, labelColW - 14, trackH);
            ctx.strokeStyle = th.priorityBoosted ? '#f59e0b' : '#1e2d47';
            ctx.strokeRect(8, y, labelColW - 14, trackH);

            ctx.fillStyle = '#e2e8f0';
            ctx.font = 'bold 11px Consolas, monospace';
            const shortName = th.name.length > 18 ? th.name.slice(0, 18) : th.name;
            ctx.fillText(shortName, 13, y + 14);

            const prioText = th.priorityBoosted
              ? `P${th.basePriority}→P${th.effectivePriority}⚡`
              : `P${th.effectivePriority}`;
            ctx.fillStyle = th.priorityBoosted ? '#fbbf24' : '#38bdf8';
            ctx.font = 'bold 10px Consolas, monospace';
            ctx.fillText(prioText, labelColW - 72, y + 14);

            // Historical state slices
            visibleFrames.forEach((f, sIdx) => {
              const fThread = f.threads[tIdx];
              if (!fThread) return;
              const sx = labelColW + (72 - visibleFrames.length + sIdx) * sliceW;
              let color = STATE_COLORS[fThread.state] || '#334155';
              if (fThread.priorityBoosted && fThread.state === 'RUNNING') {
                color = '#00e5ff';
              }
              ctx.fillStyle = color;
              ctx.fillRect(sx, y + 2, Math.max(2, sliceW - 1.2), trackH - 4);
            });

            // Current state badge overlay on right
            ctx.fillStyle = 'rgba(6, 10, 18, 0.84)';
            ctx.fillRect(W - 142, y + 2, 128, trackH - 4);
            ctx.fillStyle = STATE_COLORS[th.state];
            ctx.font = 'bold 10px Consolas, monospace';
            ctx.fillText(th.state, W - 136, y + 14);
          });

          // ==============================================================
          // LOWER DECK: Log-Scaled WCET Latency Oscilloscope (us)
          // ==============================================================
          const waveTop = 178;
          const waveH = H - waveTop - 18;

          ctx.strokeStyle = '#23334f';
          ctx.strokeRect(labelColW, waveTop, timelineW, waveH);

          // Reference Y lines: 10,000 us, 1,000 us (ASIL-D Deadline!), 200 us
          const refMarkers = [
            { us: 15000, label: '15,000 μs (Storm Spike)', color: 'rgba(255,46,84,0.35)' },
            { us: 1000, label: '1,000 μs ASIL-D DEADLINE', color: '#ff2e54' },
            { us: 180, label: '180 μs Deterministic Target', color: 'rgba(16,185,129,0.45)' },
          ];

          for (const mk of refMarkers) {
            const ry = mapWcetToY(mk.us, waveTop, waveH);
            ctx.save();
            ctx.strokeStyle = mk.color;
            ctx.lineWidth = mk.us === 1000 ? 1.8 : 1;
            if (mk.us === 1000) {
              ctx.setLineDash([6, 4]);
            }
            ctx.beginPath();
            ctx.moveTo(labelColW, ry);
            ctx.lineTo(labelColW + timelineW, ry);
            ctx.stroke();
            ctx.restore();

            ctx.fillStyle = mk.us === 1000 ? '#ff6b86' : '#94a3b8';
            ctx.font = mk.us === 1000 ? 'bold 10.5px Consolas, monospace' : '10px Consolas, monospace';
            ctx.fillText(mk.label, 12, ry + 4);
          }

          // Plot WCET waveform
          if (visibleFrames.length > 1) {
            ctx.save();
            ctx.lineWidth = 2.6;
            const isDanger = cur.deadlineMissed || cur.mode === 'storm_unprotected';
            ctx.strokeStyle = isDanger ? '#ff2e54' : '#10b981';
            ctx.shadowColor = isDanger ? 'rgba(255, 46, 84, 0.7)' : 'rgba(16, 185, 129, 0.7)';
            ctx.shadowBlur = 10;

            ctx.beginPath();
            visibleFrames.forEach((f, idx) => {
              const px = labelColW + (72 - visibleFrames.length + idx) * sliceW + sliceW * 0.5;
              const py = mapWcetToY(f.aebWcetUs, waveTop, waveH);
              if (idx === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            });
            ctx.stroke();
            ctx.restore();
          }

          // Prominent live callout banner inside waveform deck
          if (cur.mode === 'storm_unprotected') {
            const alpha = 0.78 + Math.sin(phase * 2.5) * 0.2;
            ctx.fillStyle = `rgba(255, 46, 84, ${alpha * 0.22})`;
            ctx.fillRect(labelColW + 14, waveTop + 8, 520, 28);
            ctx.strokeStyle = '#ff2e54';
            ctx.strokeRect(labelColW + 14, waveTop + 8, 520, 28);
            ctx.fillStyle = '#ffe4e6';
            ctx.font = 'bold 12px Consolas, monospace';
            ctx.fillText(
              `⚠ MARS-PATHFINDER INVERSION: P250 BLOCKED BY P15 | WCET = ${cur.aebWcetUs.toLocaleString()} μs!`,
              labelColW + 24,
              waveTop + 26
            );
          } else if (cur.mode === 'storm_hardened') {
            ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
            ctx.fillRect(labelColW + 14, waveTop + 8, 560, 28);
            ctx.strokeStyle = '#10b981';
            ctx.strokeRect(labelColW + 14, waveTop + 8, 560, 28);
            ctx.fillStyle = '#a7f3d0';
            ctx.font = 'bold 12px Consolas, monospace';
            ctx.fillText(
              `✓ QNX PRIO INHERIT (P15→P250) + APS 65% LOCKED: WCET = ${cur.aebWcetUs} μs (< 180 μs)`,
              labelColW + 24,
              waveTop + 26
            );
          }
        }
      }
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="scope-panel">
      <canvas
        ref={canvasRef}
        width={1220}
        height={305}
        style={{ width: '100%', height: '305px', display: 'block' }}
        data-testid="oscilloscope-canvas"
      />
    </div>
  );
};
