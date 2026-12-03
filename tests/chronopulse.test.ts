import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { auditIfsBuildfile } from '../src/shared/ifsAuditor.js';
import {
  MicrokernelFaultLabEngine,
  parseTraceprinterCapture,
} from '../src/shared/microkernelEngine.js';
import { synthesizeAiTriageReport } from '../src/shared/aiTriageSynthesizer.js';
import { startChronoPulseServer } from '../src/server/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('Module A: mkifs (.build) auditor catches unsafe ADAS hazards and auto-hardens to ASIL-D ready', () => {
  const unsafeRaw = fs.readFileSync(path.join(ROOT, 'samples', 'adas_brake_unsafe.build'), 'utf8');
  const res = auditIfsBuildfile('adas_brake_unsafe.build', unsafeRaw);

  assert.ok(res.safetyScore < 35, `Expected low unsafe score, got ${res.safetyScore}`);
  assert.equal(res.asilGrade, 'UNSAFE — BLOCKING HAZARDS');
  assert.ok(res.findings.length >= 7, `Expected >=7 findings, got ${res.findings.length}`);
  assert.ok(res.findings.some((f) => f.ruleId === 'QNX-IFS-001'));
  assert.ok(res.findings.some((f) => f.ruleId === 'QNX-IFS-002'));
  assert.ok(res.findings.some((f) => f.ruleId === 'QNX-IFS-003'));
  assert.ok(res.findings.some((f) => f.ruleId === 'QNX-IFS-004'));

  assert.ok(res.unifiedDiff.includes('--- a/adas_brake_unsafe.build'));
  assert.ok(/\+\s*\[module=aps\]/.test(res.unifiedDiff));
  assert.ok(res.hardenedScore >= 95, `Expected hardened score >=95, got ${res.hardenedScore}`);
});

test('Module A: clean surgical robotics reference buildfile passes 10/10 QNX 8.0 safety gates', () => {
  const cleanRaw = fs.readFileSync(path.join(ROOT, 'samples', 'robotics_arm_clean.build'), 'utf8');
  const res = auditIfsBuildfile('robotics_arm_clean.build', cleanRaw);

  assert.equal(res.findings.length, 0);
  assert.equal(res.passedRules, 10);
  assert.equal(res.safetyScore, 98);
  assert.equal(res.asilGrade, 'ASIL-D / CLASS-C READY');
});

test('Module B: MicrokernelFaultLabEngine reproduces >15,000us priority inversion and <180us QNX cure', () => {
  const engine = new MicrokernelFaultLabEngine('storm_unprotected');
  let stormFrame = engine.stepFrame();
  for (let i = 0; i < 40; i++) {
    stormFrame = engine.stepFrame();
  }
  assert.ok(stormFrame.stats.p99Us > 15_000, `Expected P99 > 15,000us, got ${stormFrame.stats.p99Us}`);
  assert.ok(stormFrame.stats.missedCount > 10, 'Expected missed brake deadlines under unprotected storm');
  assert.equal(stormFrame.priorityInheritanceActive, false);

  engine.resetCounters();
  engine.setMode('storm_hardened');
  let curedFrame = engine.stepFrame();
  for (let i = 0; i < 40; i++) {
    curedFrame = engine.stepFrame();
  }
  assert.ok(curedFrame.stats.p99Us < 180, `Expected cured P99 < 180us, got ${curedFrame.stats.p99Us}`);
  assert.equal(curedFrame.stats.missedCount, 0);
  assert.equal(curedFrame.priorityInheritanceActive, true);
  assert.equal(curedFrame.apsEnabled, true);
});

test('Module B & C: traceprinter log parser and AI C17 patch synthesizer produce accurate diagnostics', () => {
  const rawTrace = fs.readFileSync(path.join(ROOT, 'samples', 'traceprinter_aeb_capture.log'), 'utf8');
  const summary = parseTraceprinterCapture(rawTrace);
  assert.equal(summary.inversionDetected, true);
  assert.equal(summary.unprotectedPeakUs, 16406);
  assert.equal(summary.hardenedPeakUs, 126);
  assert.ok(summary.latencyReductionPct > 99);

  const engine = new MicrokernelFaultLabEngine('storm_unprotected');
  const frame = engine.stepFrame();
  const unsafeAudit = auditIfsBuildfile(
    'adas_brake_unsafe.build',
    fs.readFileSync(path.join(ROOT, 'samples', 'adas_brake_unsafe.build'), 'utf8')
  );
  const triage = synthesizeAiTriageReport(frame, unsafeAudit);
  assert.equal(triage.patches.length, 3);
  assert.ok(triage.patches[0].codeSnippet.includes('PTHREAD_PRIO_INHERIT'));
  assert.ok(triage.patches[1].codeSnippet.includes('SCHED_APS_CREATE_PARTITION'));
  assert.ok(triage.patches[2].codeSnippet.includes('procmgr_ability'));
});

test('E2E Studio Server: REST endpoints, WebSocket telemetry stream, and clean shutdown', async () => {
  const tcpProbe = net.createServer();
  await new Promise<void>((resolve) => tcpProbe.listen(0, '127.0.0.1', () => resolve()));
  const freeAgentPort = (tcpProbe.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => tcpProbe.close(() => resolve()));

  const srv = await startChronoPulseServer({ port: 0, agentTcpPort: freeAgentPort });
  try {
    const baseUrl = `http://127.0.0.1:${srv.port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; app: string };
    assert.equal(health.ok, true);
    assert.equal(health.app, 'ChronoPulse');

    // Verify WebSocket pushes telemetry frames
    const wsFrame = await new Promise<{ type: string; frame: { seq: number } }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
      ws.once('message', (data) => {
        ws.close();
        resolve(JSON.parse(String(data)));
      });
      ws.once('error', reject);
    });
    assert.equal(wsFrame.type, 'telemetry');
    assert.ok(wsFrame.frame.seq >= 1);

    // Switch mode via REST API
    const modeRes = await fetch(`${baseUrl}/api/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'storm_hardened', resetCounters: true }),
    });
    assert.equal(modeRes.status, 200);
    const modeData = (await modeRes.json()) as { mode: string; frame: { aebWcetUs: number } };
    assert.equal(modeData.mode, 'storm_hardened');
    assert.ok(modeData.frame.aebWcetUs < 180);
  } finally {
    await srv.close();
  }
});
