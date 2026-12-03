#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { auditIfsBuildfile } from '../shared/ifsAuditor.js';
import {
  MicrokernelFaultLabEngine,
  parseTraceprinterCapture,
  type LabMode,
} from '../shared/microkernelEngine.js';

function printHelp(): void {
  console.log(`ChronoPulse CLI — Deterministic IPC Fault-Lab & IFS Safety Auditor for QNX® SDP 8.0

Usage:
  chronopulse audit-ifs <path/to/image.build> [--diff] [--json] [--strict]
  chronopulse check-rt [--mode nominal|storm_unprotected|storm_hardened] [--cycles 100] [--max-p99-us 250] [--json]
  chronopulse analyze-trace <path/to/traceprinter.log> [--json]
`);
}

function main(): number {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    return 0;
  }

  const cmd = args[0];
  const asJson = args.includes('--json');

  if (cmd === 'audit-ifs') {
    const fileArg = args.find((a, idx) => idx > 0 && !a.startsWith('--'));
    if (!fileArg) {
      console.error('Error: Missing .build path. Usage: chronopulse audit-ifs <file.build>');
      return 2;
    }
    const resolved = path.resolve(process.cwd(), fileArg);
    if (!fs.existsSync(resolved)) {
      console.error(`Error: File not found: ${fileArg}`);
      return 2;
    }
    const content = fs.readFileSync(resolved, 'utf8');
    const result = auditIfsBuildfile(path.basename(resolved), content);

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`=== ChronoPulse mkifs Static Safety & Security Audit ===`);
      console.log(`File: ${result.fileName} (${result.totalLines} lines)`);
      console.log(`Score: ${result.safetyScore}/100 [${result.asilGrade}] -> Auto-Hardened: ${result.hardenedScore}/100`);
      console.log(`Rules Passed: ${result.passedRules}/${result.totalRules}`);
      for (const f of result.findings) {
        console.log(`  [${f.severity}] ${f.ruleId} (Line ${f.line}): ${f.title}`);
        console.log(`      Fix: ${f.remediation}`);
      }
      if (args.includes('--diff')) {
        console.log('\n--- Auto-Synthesized Hardened Unified Diff ---');
        console.log(result.unifiedDiff);
      }
    }

    const strict = args.includes('--strict');
    if (strict && result.findings.some((f) => f.severity === 'CRITICAL')) {
      return 1;
    }
    return 0;
  }

  if (cmd === 'check-rt') {
    const modeIdx = args.indexOf('--mode');
    const mode = (modeIdx !== -1 && args[modeIdx + 1] ? args[modeIdx + 1] : 'storm_hardened') as LabMode;
    const cyclesIdx = args.indexOf('--cycles');
    const cycles = cyclesIdx !== -1 && args[cyclesIdx + 1] ? Number(args[cyclesIdx + 1]) : 120;
    const maxP99Idx = args.indexOf('--max-p99-us');
    const maxP99Us = maxP99Idx !== -1 && args[maxP99Idx + 1] ? Number(args[maxP99Idx + 1]) : 250;

    const engine = new MicrokernelFaultLabEngine(mode);
    let lastFrame = engine.stepFrame();
    for (let i = 1; i < cycles; i++) {
      lastFrame = engine.stepFrame();
    }

    const passed = lastFrame.stats.p99Us <= maxP99Us && lastFrame.stats.missedCount === 0;
    const summary = {
      verdict: passed ? 'PASS' : 'FAIL',
      mode,
      cycles,
      thresholdP99Us: maxP99Us,
      stats: lastFrame.stats,
    };

    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `[ChronoPulse RT Gate] Mode=${mode} | Verdict=${summary.verdict} | P50=${lastFrame.stats.p50Us}us | P99=${lastFrame.stats.p99Us}us (max allowed ${maxP99Us}us) | Missed=${lastFrame.stats.missedCount}`
      );
    }
    return passed ? 0 : 1;
  }

  if (cmd === 'analyze-trace') {
    const fileArg = args.find((a, idx) => idx > 0 && !a.startsWith('--'));
    if (!fileArg) {
      console.error('Error: Missing trace log path.');
      return 2;
    }
    const resolved = path.resolve(process.cwd(), fileArg);
    const rawLog = fs.readFileSync(resolved, 'utf8');
    const summary = parseTraceprinterCapture(rawLog);
    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`=== ChronoPulse QNX 8.0 traceprinter + slog2info Analysis ===`);
      console.log(`Events Parsed: ${summary.totalEvents} | Inversion Detected: ${summary.inversionDetected}`);
      console.log(
        `Peak Latency: ${summary.unprotectedPeakUs} us (Unprotected) -> ${summary.hardenedPeakUs} us (Hardened, -${summary.latencyReductionPct}%)`
      );
    }
    return 0;
  }

  printHelp();
  return 2;
}

process.exitCode = main();
