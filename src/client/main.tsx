import React, { useEffect, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { OscilloscopeCanvas } from './OscilloscopeCanvas.js';
import type { IfsAuditResult } from '../shared/ifsAuditor.js';
import type { LabMode, TelemetryFrame, TraceCaptureSummary } from '../shared/microkernelEngine.js';
import type { AiTriageReport } from '../shared/aiTriageSynthesizer.js';

type StudioTab = 'oscilloscope' | 'ifs-auditor' | 'ai-triage' | 'qnx-codelab';

interface BuildSampleItem {
  id: string;
  label: string;
  domain: string;
  content: string;
}

interface TargetSourceItem {
  path: string;
  title: string;
  content: string;
}

interface DemoSubtitleState {
  tag: string;
  main: string;
  sub?: string;
}

declare global {
  interface Window {
    __setDemoSubtitle?: (state: DemoSubtitleState | null) => void;
    __switchStudioTab?: (tab: StudioTab) => void;
  }
}

function playFeedbackChime(kind: 'storm' | 'cure'): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    if (kind === 'storm') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.linearRampToValueAtTime(135, now + 0.22);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.start(now);
      osc.stop(now + 0.25);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(783.99, now + 0.09);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.start(now);
      osc.stop(now + 0.27);
    }
  } catch {
    // Headless browsers without audio device silently ignore
  }
}

const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<StudioTab>('oscilloscope');
  const [history, setHistory] = useState<TelemetryFrame[]>([]);
  const [latest, setLatest] = useState<TelemetryFrame | null>(null);

  const [samples, setSamples] = useState<BuildSampleItem[]>([]);
  const [selectedSampleId, setSelectedSampleId] = useState<string>('adas_brake_unsafe.build');
  const [editorContent, setEditorContent] = useState<string>('');
  const [auditResult, setAuditResult] = useState<IfsAuditResult | null>(null);
  const [showDiffView, setShowDiffView] = useState<boolean>(false);

  const [triageReport, setTriageReport] = useState<AiTriageReport | null>(null);
  const [targetSources, setTargetSources] = useState<TargetSourceItem[]>([]);
  const [selectedSourceIdx, setSelectedSourceIdx] = useState<number>(0);
  const [traceSummary, setTraceSummary] = useState<TraceCaptureSummary | null>(null);
  const [codelabMd, setCodelabMd] = useState<string>('');
  const [subtitle, setSubtitle] = useState<DemoSubtitleState | null>(null);

  useEffect(() => {
    window.__setDemoSubtitle = (st) => setSubtitle(st);
    window.__switchStudioTab = (tb) => setActiveTab(tb);
    return () => {
      delete window.__setDemoSubtitle;
      delete window.__switchStudioTab;
    };
  }, []);

  const runIfsAudit = useCallback(async (fileName: string, content: string) => {
    const res = await fetch('/api/audit-ifs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, content }),
    });
    if (res.ok) {
      const data = (await res.json()) as IfsAuditResult;
      setAuditResult(data);
    }
  }, []);

  const refreshTriage = useCallback(async () => {
    const res = await fetch('/api/triage');
    if (res.ok) {
      const data = (await res.json()) as { report: AiTriageReport; audit: IfsAuditResult };
      setTriageReport(data.report);
    }
  }, []);

  useEffect(() => {
    fetch('/api/samples')
      .then((r) => r.json())
      .then((data: {
        buildSamples: BuildSampleItem[];
        traceSummary: TraceCaptureSummary;
        targetSources: TargetSourceItem[];
        codelabMarkdown: string;
      }) => {
        setSamples(data.buildSamples);
        setTraceSummary(data.traceSummary);
        setTargetSources(data.targetSources);
        setCodelabMd(data.codelabMarkdown);
        if (data.buildSamples.length > 0) {
          const first = data.buildSamples[0];
          setSelectedSampleId(first.id);
          setEditorContent(first.content);
          void runIfsAudit(first.id, first.content);
        }
      })
      .catch(console.error);
  }, [runIfsAudit]);

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type: string; frame: TelemetryFrame };
        if (msg.type === 'telemetry' && msg.frame) {
          setLatest(msg.frame);
          setHistory((prev) => [...prev.slice(-80), msg.frame]);
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, []);

  useEffect(() => {
    if (activeTab === 'ai-triage') {
      void refreshTriage();
    }
  }, [activeTab, latest?.mode, refreshTriage]);

  const switchLabMode = async (mode: LabMode) => {
    if (mode === 'storm_unprotected') playFeedbackChime('storm');
    if (mode === 'storm_hardened') playFeedbackChime('cure');
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, resetCounters: mode !== 'storm_unprotected' }),
    });
    void refreshTriage();
  };

  const handleSelectSample = (sample: BuildSampleItem) => {
    setSelectedSampleId(sample.id);
    setEditorContent(sample.content);
    setShowDiffView(false);
    void runIfsAudit(sample.id, sample.content);
  };

  const handleApplyHardening = () => {
    if (!auditResult) return;
    setShowDiffView(true);
  };

  const handleCommitHardenedToEditor = () => {
    if (!auditResult) return;
    const hardenedName = selectedSampleId.replace(/\.build$/, '.hardened.build');
    setEditorContent(auditResult.hardenedContent);
    setShowDiffView(false);
    void runIfsAudit(hardenedName, auditResult.hardenedContent);
  };

  const mode = latest?.mode ?? 'nominal';
  const statusClass =
    mode === 'storm_unprotected' ? 'danger' : mode === 'storm_hardened' ? 'locked' : 'nominal';
  const statusLabel =
    mode === 'storm_unprotected'
      ? `🚨 DEADLINE MISSED! WCET ${latest?.aebWcetUs.toLocaleString()} μs (> 1,000 μs ASIL-D)`
      : mode === 'storm_hardened'
        ? `🛡️ DETERMINISTIC LOCK: ${latest?.aebWcetUs ?? 136} μs (PRIO INHERIT + APS 65%)`
        : `● NOMINAL SMP 4-CORE: ${latest?.aebWcetUs ?? 128} μs`;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-logo">CP</div>
          <div>
            <div className="brand-title">ChronoPulse</div>
            <div className="brand-sub">
              Deterministic IPC Fault-Lab &amp; IFS Safety Auditor for QNX® SDP 8.0
            </div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button
            data-testid="tab-oscilloscope"
            className={`nav-tab ${activeTab === 'oscilloscope' ? 'active' : ''}`}
            onClick={() => setActiveTab('oscilloscope')}
          >
            ⚡ Live IPC Oscilloscope
          </button>
          <button
            data-testid="tab-ifs-auditor"
            className={`nav-tab ${activeTab === 'ifs-auditor' ? 'active' : ''}`}
            onClick={() => setActiveTab('ifs-auditor')}
          >
            🛡️ mkifs (.build) Auditor
          </button>
          <button
            data-testid="tab-ai-triage"
            className={`nav-tab ${activeTab === 'ai-triage' ? 'active' : ''}`}
            onClick={() => setActiveTab('ai-triage')}
          >
            🧠 AI Triage &amp; C17 Patches
          </button>
          <button
            data-testid="tab-qnx-codelab"
            className={`nav-tab ${activeTab === 'qnx-codelab' ? 'active' : ''}`}
            onClick={() => setActiveTab('qnx-codelab')}
          >
            📘 Target C17 &amp; Codelab
          </button>
        </nav>

        <div className={`status-pill ${statusClass}`} data-testid="live-status-pill">
          {statusLabel}
        </div>
      </header>

      <main className="workspace">
        {activeTab === 'oscilloscope' && (
          <>
            <div className="control-bar">
              <div className="btn-group">
                <button
                  data-testid="btn-nominal"
                  className={`action-btn nominal ${mode === 'nominal' ? 'active' : ''}`}
                  onClick={() => void switchLabMode('nominal')}
                >
                  ● Nominal Baseline (4-Core SMP)
                </button>
                <button
                  data-testid="btn-inject-storm"
                  className={`action-btn storm ${mode === 'storm_unprotected' ? 'active' : ''}`}
                  onClick={() => void switchLabMode('storm_unprotected')}
                >
                  💥 Inject Infotainment CPU Storm (No Priority Inheritance)
                </button>
                <button
                  data-testid="btn-enable-cure"
                  className={`action-btn cure ${mode === 'storm_hardened' ? 'active' : ''}`}
                  onClick={() => void switchLabMode('storm_hardened')}
                >
                  🛡️ Enable QNX Priority Inheritance + APS Partition
                </button>
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px', color: 'var(--text-2)' }}>
                Source: <strong style={{ color: '#fff' }}>{latest?.source ?? 'sim-neutrino-8.0'}</strong> | Agent Ingest:{' '}
                <span style={{ color: 'var(--cyan)' }}>tcp://0.0.0.0:9880</span>
              </div>
            </div>

            <div className="kpi-grid">
              <div
                className={`kpi-card ${
                  mode === 'storm_unprotected' ? 'alert-red' : mode === 'storm_hardened' ? 'lock-green' : ''
                }`}
              >
                <div className="kpi-label">P250 AEB Brake WCET</div>
                <div
                  className="kpi-val"
                  data-testid="kpi-wcet"
                  style={{
                    color:
                      mode === 'storm_unprotected'
                        ? 'var(--crimson)'
                        : mode === 'storm_hardened'
                          ? 'var(--emerald)'
                          : 'var(--cyan)',
                  }}
                >
                  {latest ? `${latest.aebWcetUs.toLocaleString()} μs` : '—'}
                </div>
                <div className="kpi-sub">ASIL-D Hard Deadline: 1,000 μs</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">P50 / P99 Latency</div>
                <div className="kpi-val">
                  {latest ? `${latest.stats.p50Us.toLocaleString()} / ${latest.stats.p99Us.toLocaleString()} μs` : '—'}
                </div>
                <div className="kpi-sub">Rolling 120-Cycle Window</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">Max Scheduling Jitter</div>
                <div className="kpi-val">{latest ? `${latest.stats.jitterUs.toLocaleString()} μs` : '—'}</div>
                <div className="kpi-sub">Peak: {latest?.stats.maxUs.toLocaleString() ?? 0} μs</div>
              </div>

              <div className={`kpi-card ${(latest?.stats.missedCount ?? 0) > 0 && mode === 'storm_unprotected' ? 'alert-red' : ''}`}>
                <div className="kpi-label">Missed Brake Deadlines</div>
                <div
                  className="kpi-val"
                  style={{ color: (latest?.stats.missedCount ?? 0) > 0 && mode === 'storm_unprotected' ? 'var(--crimson)' : '#e2e8f0' }}
                >
                  {latest?.stats.missedCount ?? 0}
                </div>
                <div className="kpi-sub">Priority Inversions: {latest?.stats.inversionEvents ?? 0}</div>
              </div>

              <div className={`kpi-card ${mode === 'storm_hardened' ? 'lock-green' : ''}`}>
                <div className="kpi-label">Adaptive Partitioning (APS)</div>
                <div className="kpi-val" style={{ fontSize: '15.5px', paddingTop: '4px' }}>
                  {latest?.apsEnabled ? 'Safety_RT 65% | IVI 10%' : 'DISABLED (Uncapped)'}
                </div>
                <div className="kpi-sub">
                  Channel: {latest?.priorityInheritanceActive ? 'PRIO_INHERIT ON' : '_NTO_CHF_FIXED_PRIORITY'}
                </div>
              </div>
            </div>

            <OscilloscopeCanvas history={history} latest={latest} />

            <div className="bottom-grid">
              <div className="panel-card">
                <div className="panel-title">
                  <span>Neutrino Microkernel IPC Channel Topology</span>
                  <span style={{ color: 'var(--text-2)', fontSize: '11px' }}>/dev/aeb_actuator</span>
                </div>
                {latest?.ipcEdges.map((edge, idx) => (
                  <div key={idx} className={`edge-row ${edge.congested ? 'congested' : ''}`}>
                    <div>
                      <strong>{edge.from}</strong> → <strong>{edge.to}</strong>{' '}
                      <span style={{ color: 'var(--cyan)' }}>[{edge.primitive}]</span>
                      <div style={{ fontSize: '10.5px', color: edge.congested ? '#fda4af' : 'var(--text-2)' }}>
                        Flags: {edge.channelFlags}
                      </div>
                    </div>
                    <div
                      style={{
                        fontWeight: 800,
                        color: edge.congested ? 'var(--crimson)' : 'var(--emerald)',
                      }}
                    >
                      {edge.activeLatencyUs.toLocaleString()} μs
                    </div>
                  </div>
                ))}
              </div>

              <div className="panel-card">
                <div className="panel-title">
                  <span>Synchronized slogger2 (/dev/slog2) Safety Ring Buffer</span>
                  <span style={{ color: 'var(--text-2)', fontSize: '11px' }}>Buffer: aeb_safety</span>
                </div>
                <div className="slog-list">
                  {latest?.slog2Tail
                    .slice()
                    .reverse()
                    .map((entry) => (
                      <div key={entry.id} className={`slog-item ${entry.severity}`}>
                        <span style={{ color: 'var(--text-2)' }}>[{entry.timestampUs} μs]</span>{' '}
                        <strong>{entry.severity}</strong> ({entry.code}): {entry.message}
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </>
        )}

        {activeTab === 'ifs-auditor' && (
          <>
            <div className="control-bar">
              <div className="btn-group">
                {samples.map((s) => (
                  <button
                    key={s.id}
                    data-testid={`sample-${s.id}`}
                    className={`action-btn nominal ${selectedSampleId === s.id ? 'active' : ''}`}
                    onClick={() => handleSelectSample(s)}
                  >
                    📄 {s.id}
                  </button>
                ))}
              </div>
              <div className="btn-group">
                <button
                  data-testid="btn-apply-hardening"
                  className="action-btn cure active"
                  onClick={handleApplyHardening}
                >
                  ⚡ Synthesize 1-Click Hardened Unified Diff
                </button>
                {showDiffView && (
                  <button
                    data-testid="btn-commit-hardened"
                    className="action-btn nominal active"
                    onClick={handleCommitHardenedToEditor}
                  >
                    ✓ Apply Patch &amp; Re-Verify ({auditResult?.hardenedScore}/100)
                  </button>
                )}
              </div>
            </div>

            <div className="split-2col">
              <div className="panel-card">
                <div className="panel-title">
                  <span>
                    {showDiffView
                      ? `Unified Hardening Patch — ${selectedSampleId}`
                      : `mkifs Buildfile Source — ${selectedSampleId}`}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--text-2)' }}>
                    {auditResult?.totalLines ?? 0} lines
                  </span>
                </div>

                {showDiffView && auditResult ? (
                  <div className="code-box" data-testid="unified-diff-box">
                    {auditResult.unifiedDiff.split('\n').map((ln, idx) => {
                      const cls =
                        ln.startsWith('+++') || ln.startsWith('---') || ln.startsWith('@@')
                          ? 'diff-line-hdr'
                          : ln.startsWith('+')
                            ? 'diff-line-add'
                            : ln.startsWith('-')
                              ? 'diff-line-del'
                              : '';
                      return (
                        <span key={idx} className={cls}>
                          {ln}
                          {'\n'}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <div className="code-box" data-testid="ifs-source-box">
                    {editorContent.split('\n').map((ln, idx) => (
                      <div key={idx}>
                        <span style={{ color: '#475569', userSelect: 'none' }}>
                          {String(idx + 1).padStart(2, '0')} │{' '}
                        </span>
                        {ln}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="panel-card">
                <div className="panel-title">
                  <span>ISO 26262 / IEC 62304 / QNX 8.0 Safety Verdict</span>
                  {auditResult && (
                    <span
                      data-testid="ifs-safety-score"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '14px',
                        color: auditResult.safetyScore >= 85 ? 'var(--emerald)' : 'var(--crimson)',
                      }}
                    >
                      Score: {auditResult.safetyScore}/100 → Hardened: {auditResult.hardenedScore}/100
                    </span>
                  )}
                </div>

                {auditResult && (
                  <div
                    style={{
                      padding: '8px 10px',
                      marginBottom: '10px',
                      borderRadius: '6px',
                      background:
                        auditResult.safetyScore >= 85 ? 'rgba(16,185,129,0.14)' : 'rgba(255,46,84,0.14)',
                      border: `1px solid ${auditResult.safetyScore >= 85 ? 'var(--emerald)' : 'var(--crimson)'}`,
                      fontFamily: 'var(--font-mono)',
                      fontSize: '12px',
                    }}
                  >
                    <strong>{auditResult.asilGrade}</strong> — Passed {auditResult.passedRules}/
                    {auditResult.totalRules} QNX SDP 8.0 Safety Gates
                  </div>
                )}

                <div style={{ maxHeight: '410px', overflowY: 'auto' }}>
                  {auditResult?.findings.length === 0 && (
                    <div style={{ color: 'var(--emerald)', padding: '14px', fontWeight: 700 }}>
                      ✓ Zero safety or privilege violations found. Ready for `mkifs` production build!
                    </div>
                  )}
                  {auditResult?.findings.map((f) => (
                    <div key={f.ruleId} className={`finding-card ${f.severity}`}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <span>
                          <span className={`badge ${f.severity}`}>{f.severity}</span>{' '}
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>{f.ruleId}</strong> — {f.title}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--cyan)' }}>
                          Line {f.line}
                        </span>
                      </div>
                      <div style={{ fontSize: '11.5px', color: 'var(--text-1)', marginBottom: '4px' }}>
                        {f.explanation}
                      </div>
                      <div style={{ fontSize: '11px', color: '#6ee7b7', fontFamily: 'var(--font-mono)' }}>
                        Fix: {f.remediation}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {activeTab === 'ai-triage' && (
          <div className="split-2col">
            <div className="panel-card">
              <div className="panel-title">
                <span>AI Microkernel Blocking-Chain Root Cause Analysis</span>
                <span className="badge MEDIUM">Deterministic RCA + C17 Synthesizer</span>
              </div>
              {triageReport && (
                <>
                  <div
                    style={{
                      padding: '10px',
                      borderRadius: '6px',
                      marginBottom: '10px',
                      border: `1px solid ${
                        triageReport.severityBadge.startsWith('EMERGENCY')
                          ? 'var(--crimson)'
                          : 'var(--emerald)'
                      }`,
                      background: triageReport.severityBadge.startsWith('EMERGENCY')
                        ? 'rgba(255,46,84,0.14)'
                        : 'rgba(16,185,129,0.14)',
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: '13px', marginBottom: '4px' }}>
                      {triageReport.severityBadge}
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-1)' }}>
                      {triageReport.headlineVerdict}
                    </div>
                  </div>

                  <div style={{ marginBottom: '12px' }}>
                    <div style={{ fontWeight: 700, marginBottom: '6px', color: 'var(--cyan)' }}>
                      Reconstructed Neutrino IPC Event Chain:
                    </div>
                    {triageReport.blockingChainSteps.map((step, i) => (
                      <div
                        key={i}
                        style={{
                          padding: '7px 9px',
                          background: 'var(--bg-2)',
                          borderRadius: '5px',
                          marginBottom: '6px',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '11.5px',
                        }}
                      >
                        {step}
                      </div>
                    ))}
                  </div>

                  <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                    <div className="kpi-card lock-green">
                      <div className="kpi-label">WCET Reduction</div>
                      <div className="kpi-val" style={{ color: 'var(--emerald)' }}>
                        -{triageReport.quantifiedUplift.latencyDropPct}%
                      </div>
                      <div className="kpi-sub">
                        {triageReport.quantifiedUplift.wcetBeforeUs.toLocaleString()} →{' '}
                        {triageReport.quantifiedUplift.wcetAfterUs} μs
                      </div>
                    </div>
                    <div className="kpi-card lock-green">
                      <div className="kpi-label">IFS Safety Uplift</div>
                      <div className="kpi-val" style={{ color: 'var(--cyan)' }}>
                        {triageReport.quantifiedUplift.ifsScoreBefore} →{' '}
                        {triageReport.quantifiedUplift.ifsScoreAfter}
                      </div>
                      <div className="kpi-sub">ASIL-D Gate Ready</div>
                    </div>
                    <div className="kpi-card">
                      <div className="kpi-label">traceprinter Capture</div>
                      <div className="kpi-val" style={{ fontSize: '16px' }}>
                        {traceSummary ? `-${traceSummary.latencyReductionPct}%` : '99.2%'}
                      </div>
                      <div className="kpi-sub">
                        {traceSummary
                          ? `${traceSummary.unprotectedPeakUs}→${traceSummary.hardenedPeakUs} μs`
                          : 'Verified'}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="panel-card">
              <div className="panel-title">
                <span>Synthesized QNX SDP 8.0 C17 Remediation Patches</span>
                <span style={{ fontSize: '11px', color: 'var(--text-2)' }}>qcc -Vgcc_ntox86_64</span>
              </div>
              <div style={{ maxHeight: '475px', overflowY: 'auto' }}>
                {triageReport?.patches.map((p) => (
                  <div key={p.id} style={{ marginBottom: '12px' }}>
                    <div style={{ fontWeight: 700, color: '#fff', marginBottom: '2px' }}>
                      {p.id}: {p.title}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-2)', marginBottom: '5px' }}>
                      Target: <code>{p.targetFile}</code> | Primitives: {p.qnxPrimitives.join(', ')}
                    </div>
                    <pre className="code-box" style={{ maxHeight: '155px' }}>
                      {p.codeSnippet}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'qnx-codelab' && (
          <div className="split-2col">
            <div className="panel-card">
              <div className="panel-title">
                <span>Authentic target-qnx8/ Native C17 Microkernel Suite</span>
                <span style={{ fontSize: '11px', color: 'var(--emerald)' }}>QNX SDP 8.0 + QEMU Ready</span>
              </div>
              <div className="btn-group" style={{ marginBottom: '8px' }}>
                {targetSources.map((src, idx) => (
                  <button
                    key={src.path}
                    className={`action-btn nominal ${selectedSourceIdx === idx ? 'active' : ''}`}
                    style={{ padding: '5px 9px', fontSize: '11px' }}
                    onClick={() => setSelectedSourceIdx(idx)}
                  >
                    {src.path.split('/').pop()}
                  </button>
                ))}
              </div>
              <div className="code-box" data-testid="target-c17-viewer">
                {targetSources[selectedSourceIdx]?.content || 'Loading C17 target source...'}
              </div>
            </div>

            <div className="panel-card">
              <div className="panel-title">
                <span>Hands-On QNX 8.0 Codelab &amp; QEMU Quickstart</span>
                <span className="badge MEDIUM">CODELAB.md</span>
              </div>
              <div className="code-box" style={{ whiteSpace: 'pre-wrap' }} data-testid="codelab-viewer">
                {codelabMd || 'Loading CODELAB.md...'}
              </div>
            </div>
          </div>
        )}
      </main>

      {subtitle && (
        <div className="demo-subtitle-overlay" data-testid="demo-subtitle">
          <div className="demo-subtitle-tag">{subtitle.tag}</div>
          <div className="demo-subtitle-main">{subtitle.main}</div>
          {subtitle.sub && <div className="demo-subtitle-sub">{subtitle.sub}</div>}
        </div>
      )}
    </div>
  );
};

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<App />);
}
