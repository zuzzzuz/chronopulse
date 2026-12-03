export type AuditSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';

export interface IfsFinding {
  ruleId: string;
  severity: AuditSeverity;
  title: string;
  isoStandard: string;
  line: number;
  snippet: string;
  explanation: string;
  remediation: string;
  scorePenalty: number;
}

export interface IfsAuditResult {
  fileName: string;
  totalLines: number;
  safetyScore: number;
  asilGrade: 'ASIL-D / CLASS-C READY' | 'QM / PARTIAL' | 'UNSAFE — BLOCKING HAZARDS';
  passedRules: number;
  totalRules: number;
  findings: IfsFinding[];
  hardenedContent: string;
  unifiedDiff: string;
  hardenedScore: number;
}

const TOTAL_RULES = 10;

function findLineNumber(lines: string[], predicate: (ln: string) => boolean, fallback = 1): { line: number; snippet: string } {
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (predicate(trimmed)) {
      return { line: i + 1, snippet: trimmed };
    }
  }
  return { line: fallback, snippet: (lines[fallback - 1] || '').trim() };
}

export function generateUnifiedDiff(fileName: string, original: string, hardened: string): string {
  const origLines = original.replace(/\r\n/g, '\n').split('\n');
  const newLines = hardened.replace(/\r\n/g, '\n').split('\n');
  if (origLines.join('\n') === newLines.join('\n')) {
    return `# No changes required — ${fileName} already meets QNX 8.0 ASIL-D hardening baseline.\n`;
  }

  const out: string[] = [
    `--- a/${fileName}`,
    `+++ b/${fileName.replace(/\.build$/, '')}.hardened.build`,
    `@@ -1,${origLines.length} +1,${newLines.length} @@`,
  ];

  // LCS matrix for clean, authentic unified diff output
  const m = origLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (origLines[i] === newLines[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (origLines[i] === newLines[j]) {
      out.push(` ${origLines[i]}`);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push(`-${origLines[i]}`);
      i++;
    } else {
      out.push(`+${newLines[j]}`);
      j++;
    }
  }
  while (i < m) {
    out.push(`-${origLines[i++]}`);
  }
  while (j < n) {
    out.push(`+${newLines[j++]}`);
  }

  return out.join('\n');
}

export function hardenIfsBuildfile(rawContent: string): string {
  const lines = rawContent.replace(/\r\n/g, '\n').split('\n');
  const hasApsCreate = lines.some((l) => !l.trim().startsWith('#') && /\baps\s+create\b/.test(l));
  const hasSlogger2 = lines.some((l) => !l.trim().startsWith('#') && /\bslogger2\b/.test(l));
  const hasHam = lines.some((l) => !l.trim().startsWith('#') && /^\s*ham\b/.test(l));
  const hasSecpol = lines.some((l) => !l.trim().startsWith('#') && /\bsecpolpush\b/.test(l));

  const out: string[] = [];
  let injectedBootServices = false;
  let inDataSection = false;
  const existingBinaries = new Set<string>();

  for (const ln of lines) {
    const trimmed = ln.trim();
    if (!trimmed.startsWith('#') && /^[a-zA-Z0-9_.-]+$/.test(trimmed)) {
      existingBinaries.add(trimmed);
    }
  }

  let braceDepth = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    let line = lines[idx];
    const trimmed = line.trim();

    if (trimmed.startsWith('#')) {
      out.push(line);
      continue;
    }

    const inScriptBlock = braceDepth > 0;
    const opens = (trimmed.match(/\{/g) || []).length;
    const closes = (trimmed.match(/\}/g) || []).length;
    braceDepth = Math.max(0, braceDepth + opens - closes);

    // 1. Harden procnto line: enforce [module=aps], immutable PATH=/proc/boot, and -mr -P
    if (inScriptBlock && /\bprocnto[-\w]*\b/.test(trimmed)) {
      const indent = line.match(/^\s*/)?.[0] ?? '    ';
      const procBin = trimmed.match(/\b(procnto[-\w]*)\b/)?.[1] ?? 'procnto-smp-instr';
      line = `${indent}[module=aps] PATH=/proc/boot LD_LIBRARY_PATH=/proc/boot:/lib ${procBin} -mr -P`;
      out.push(line);
      continue;
    }

    // 2. Strip unauthenticated qconn debug agent from startup script & manifest
    if (/^\s*qconn(\s|$)/.test(line)) {
      continue;
    }

    // 3. Inject slogger2, secpolpush, APS partitions, and ham right after display_msg in startup-script
    if (inScriptBlock && !injectedBootServices && /\bdisplay_msg\b/.test(trimmed)) {
      out.push(line);
      const indent = line.match(/^\s*/)?.[0] ?? '    ';
      if (!hasSlogger2) {
        out.push(`${indent}slogger2 -U 128k &`);
        out.push(`${indent}waitfor /dev/slog2 2`);
      }
      if (!hasSecpol) {
        out.push(`${indent}secpolpush /proc/boot/chronopulse_secpol.bin`);
      }
      if (!hasApsCreate) {
        out.push(`${indent}aps create -b 65 Safety_RT`);
        out.push(`${indent}aps create -b 25 Control_IO`);
        out.push(`${indent}aps create -b 10 Telemetry_Untrusted`);
      }
      if (!hasHam) {
        out.push(`${indent}ham &`);
        out.push(`${indent}waitfor /dev/ham 2`);
      }
      injectedBootServices = true;
      continue;
    }

    // 4. Harden resource manager launch inside script block: strip --no-prio-inherit -> --prio-inherit, add APS & non-root UID
    if (inScriptBlock && /\bresmgr_[a-zA-Z0-9_]+\b/.test(trimmed)) {
      const indent = line.match(/^\s*/)?.[0] ?? '    ';
      let cleaned = trimmed.replace(/--no-prio-inherit/g, '--prio-inherit');
      if (!/--prio-inherit/.test(cleaned)) {
        cleaned = cleaned.replace(/\s*&\s*$/, ' --prio-inherit &');
      }
      if (!/\bon\b/.test(cleaned)) {
        cleaned = `on -Xaps=Safety_RT -u 210:210 -p 240f ${cleaned}`;
      } else {
        if (!/-Xaps=/.test(cleaned)) cleaned = cleaned.replace(/\bon\b/, 'on -Xaps=Safety_RT');
        if (!/-u\s+\d+/.test(cleaned)) cleaned = cleaned.replace(/\bon\b/, 'on -u 210:210');
      }
      out.push(`${indent}${cleaned}`);
      continue;
    }

    // 5. Harden `on ...` process launches (SCHED_RR -> SCHED_FIFO for RT tasks, APS + non-root UID confinement)
    if (/^\s*on\s+/.test(line)) {
      const indent = line.match(/^\s*/)?.[0] ?? '    ';
      let updated = trimmed;

      // Convert SCHED_RR (<N>r) on high-priority control loops (>=150) to deterministic SCHED_FIFO (<N>f)
      updated = updated.replace(/(-p\s+)(\d+)r\b/, (_m, flag, prioStr) => {
        const p = Number(prioStr);
        return p >= 150 ? `${flag}${prioStr}f` : `${flag}${prioStr}r`;
      });

      const isUntrustedBg = /\b(ivi_|diag_|cloud_|telemetry)/i.test(updated);
      const targetAps = isUntrustedBg ? 'Telemetry_Untrusted' : 'Safety_RT';
      const targetUid = isUntrustedBg ? '501:501' : '212:212';

      if (isUntrustedBg) {
        // Demote untrusted high-priority FIFO hogs to bounded background priority
        updated = updated.replace(/-p\s+\d+[frob]?/, '-p 40o');
      }
      if (!/-Xaps=/.test(updated)) {
        updated = updated.replace(/^on\s+/, `on -Xaps=${targetAps} `);
      }
      if (!/-u\s+\d+/.test(updated)) {
        updated = updated.replace(/^on\s+/, `on -u ${targetUid} `);
      }
      out.push(`${indent}${updated}`);
      continue;
    }

    if (/^\[data=c\]/.test(trimmed)) {
      inDataSection = true;
      if (!lines.some((l) => !l.trim().startsWith('#') && /\blibsecpol\.so\b/.test(l))) {
        out.push('libsecpol.so');
        out.push('');
      }
      out.push(line);
      for (const reqBin of ['slogger2', 'secpolpush', 'aps', 'ham']) {
        if (!existingBinaries.has(reqBin)) {
          out.push(reqBin);
        }
      }
      continue;
    }

    void inDataSection;
    out.push(line);
  }

  return out.join('\n');
}

function evaluateRulesOnly(rawContent: string): { findings: IfsFinding[]; safetyScore: number; asilGrade: IfsAuditResult['asilGrade'] } {
  const lines = rawContent.replace(/\r\n/g, '\n').split('\n');
  let depth = 0;
  const activeLines = lines
    .map((raw, idx) => {
      const text = raw.trim();
      const inBlock = depth > 0;
      if (text && !text.startsWith('#')) {
        const opens = (text.match(/\{/g) || []).length;
        const closes = (text.match(/\}/g) || []).length;
        depth = Math.max(0, depth + opens - closes);
      }
      return { text, line: idx + 1, inBlock };
    })
    .filter((item) => item.text.length > 0 && !item.text.startsWith('#'));

  const findings: IfsFinding[] = [];

  // Rule 1: QNX-IFS-001 — Writable PATH / LD_LIBRARY_PATH in boot block
  const procLine = activeLines.find((l) => /\bprocnto[-\w]*\b/.test(l.text));
  if (procLine && /(?:PATH|LD_LIBRARY_PATH)=[^\s]*(?:\/tmp|\/data|\/var|\/dev\/shmem)/.test(procLine.text)) {
    findings.push({
      ruleId: 'QNX-IFS-001',
      severity: 'CRITICAL',
      title: 'Writable Directory in Kernel Boot PATH / LD_LIBRARY_PATH',
      isoStandard: 'ISO 21434 §9.4 / QNX SDP 8.0 System Hardening',
      line: procLine.line,
      snippet: procLine.text,
      explanation:
        'Exposing writable paths (/tmp, /data, /dev/shmem) ahead of /proc/boot allows a compromised low-privilege process to plant malicious shared objects (.so) or shadow system binaries.',
      remediation: 'Restrict boot environment strictly to immutable IFS paths: PATH=/proc/boot LD_LIBRARY_PATH=/proc/boot:/lib.',
      scorePenalty: 18,
    });
  }

  // Rule 2: QNX-IFS-002 — Unauthenticated qconn debug daemon in IFS
  const qconnLine = activeLines.find((l) => /^qconn(\s|$)/.test(l.text));
  if (qconnLine) {
    findings.push({
      ruleId: 'QNX-IFS-002',
      severity: 'CRITICAL',
      title: 'Unauthenticated qconn Debug Agent Active in IFS Image',
      isoStandard: 'ISO 21434 §15 / IEC 62443-4-2',
      line: qconnLine.line,
      snippet: qconnLine.text,
      explanation:
        'qconn exposes full root process-control, memory read/write, and arbitrary command execution over TCP port 8000 without authentication.',
      remediation: 'Remove qconn completely from production .build manifests and startup-script.',
      scorePenalty: 18,
    });
  }

  // Rule 3: QNX-IFS-003 — Priority inheritance disabled on shared Resource Manager
  const noPrioLine = activeLines.find((l) => /--no-prio-inherit|_NTO_CHF_FIXED_PRIORITY/.test(l.text));
  if (noPrioLine) {
    findings.push({
      ruleId: 'QNX-IFS-003',
      severity: 'CRITICAL',
      title: 'Neutrino Priority Inheritance Disabled on Safety Resource Manager',
      isoStandard: 'ISO 26262-6 §7.4.5 (Bounded WCET)',
      line: noPrioLine.line,
      snippet: noPrioLine.text,
      explanation:
        'Disabling message-driven priority inheritance (--no-prio-inherit / _NTO_CHF_FIXED_PRIORITY on shared channels) traps the server at low client priority (P15), allowing medium-priority P120 tasks to trigger unbounded Mars-Pathfinder priority inversion.',
      remediation: 'Enable native Neutrino priority inheritance (--prio-inherit, omitting _NTO_CHF_FIXED_PRIORITY) and PTHREAD_PRIO_INHERIT.',
      scorePenalty: 20,
    });
  }

  // Rule 4: QNX-IFS-004 — Missing Adaptive Partitioning (APS) CPU budget isolation
  const hasApsMod = Boolean(procLine && /\[module=aps\]/.test(procLine.text));
  const hasApsPartitions = activeLines.some((l) => /\baps\s+create\s+-b\s+\d+/.test(l.text));
  if (!hasApsMod || !hasApsPartitions) {
    const loc = procLine
      ? { line: procLine.line, snippet: procLine.text }
      : findLineNumber(lines, () => true, 1);
    findings.push({
      ruleId: 'QNX-IFS-004',
      severity: 'CRITICAL',
      title: 'Missing QNX Adaptive Partitioning (APS) CPU Budget Guarantee',
      isoStandard: 'ISO 26262-6 Annex D (Freedom from Interference)',
      line: loc.line,
      snippet: loc.snippet,
      explanation:
        'Without [module=aps] on procnto and explicit `aps create -b` partitions, runaway infotainment or cloud telemetry threads can starve safety-critical tasks during CPU storms.',
      remediation: 'Load [module=aps] on procnto-smp-instr and allocate deterministic budgets (e.g., `aps create -b 65 Safety_RT`).',
      scorePenalty: 16,
    });
  }

  // Rule 5: QNX-IFS-005 — procnto missing -mr (memory lock) or -P (priority guard)
  if (procLine && (!/\s-mr\b/.test(procLine.text) || !/\s-P\b/.test(procLine.text))) {
    findings.push({
      ruleId: 'QNX-IFS-005',
      severity: 'HIGH',
      title: 'Microkernel Boot Missing -mr Memory Page Lock / -P Priority Guard',
      isoStandard: 'ISO 26262-6 §9.4 / IEC 62304 §5.5',
      line: procLine.line,
      snippet: procLine.text,
      explanation:
        'Running procnto-smp-instr without `-mr` and `-P` risks page-fault latency spikes and unrestricted user-space priority elevation.',
      remediation: 'Pass `-mr -P` flags to `procnto-smp-instr` inside the boot block.',
      scorePenalty: 8,
    });
  }

  // Rule 6: QNX-IFS-006 — Daemons running as uid=0 (root) without -u privilege confinement
  const rootDaemon = activeLines.find(
    (l) =>
      l.inBlock &&
      (/\bresmgr_[a-zA-Z0-9_]+\b/.test(l.text) || /^on\s+.*\b(ivi_|cloud_|diag_)/.test(l.text)) &&
      !/-u\s+\d+/.test(l.text)
  );
  if (rootDaemon) {
    findings.push({
      ruleId: 'QNX-IFS-006',
      severity: 'HIGH',
      title: 'Service Spawned as Unrestricted uid=0 (root) Without Privilege Drop',
      isoStandard: 'QNX SDP 8.0 Least-Privilege Architecture (procmgr_ability)',
      line: rootDaemon.line,
      snippet: rootDaemon.text,
      explanation:
        'Spawning resource managers or untrusted telemetry daemons without `-u <uid>:<gid>` grants full root capabilities across `/proc` and hardware I/O ports.',
      remediation: 'Launch with `on -u <uid>:<gid>` and drop residual root capabilities via `procmgr_ability()` after initialization.',
      scorePenalty: 9,
    });
  }

  // Rule 7: QNX-IFS-007 — Missing High-Availability Manager (ham) guardian
  const hasHam = activeLines.some((l) => /^ham(\s|&|$)/.test(l.text));
  if (!hasHam) {
    const scriptStart = findLineNumber(lines, (l) => l.includes('startup-script'), 1);
    findings.push({
      ruleId: 'QNX-IFS-007',
      severity: 'HIGH',
      title: 'Missing QNX High-Availability Manager (ham) Self-Healing Watchdog',
      isoStandard: 'ISO 26262-6 §7.4.13 (Fault Detection & Recovery)',
      line: scriptStart.line,
      snippet: scriptStart.snippet,
      explanation:
        'No `ham` guardian daemon is started to monitor heartbeats and deterministically restart faulted resource managers.',
      remediation: 'Start `ham &` and `waitfor /dev/ham 2` before launching safety-critical drivers.',
      scorePenalty: 7,
    });
  }

  // Rule 8: QNX-IFS-008 — Hard Real-Time loop using SCHED_RR instead of SCHED_FIFO
  const rrLine = activeLines.find((l) => /^on\s+.*-p\s+(?:1[5-9]\d|2\d\d)r\b/.test(l.text));
  if (rrLine) {
    findings.push({
      ruleId: 'QNX-IFS-008',
      severity: 'MEDIUM',
      title: 'High-Priority Control Loop Uses Time-Sliced SCHED_RR Instead of SCHED_FIFO',
      isoStandard: 'IEC 62304 Class C / POSIX.1b Real-Time Scheduling',
      line: rrLine.line,
      snippet: rrLine.text,
      explanation:
        'Launching a >=P150 control loop with `r` (Round-Robin) introduces timeslice preemption jitter mid-cycle compared to deterministic `f` (SCHED_FIFO).',
      remediation: 'Switch priority suffix from `r` to `f` (e.g. `on -p 220f ...`) for deterministic run-to-block execution.',
      scorePenalty: 6,
    });
  }

  // Rule 9: QNX-IFS-009 — Missing QNX Security Policy (secpolpush)
  const hasSecpol = activeLines.some((l) => /\bsecpolpush\b/.test(l.text));
  if (!hasSecpol) {
    const scriptStart = findLineNumber(lines, (l) => l.includes('startup-script'), 1);
    findings.push({
      ruleId: 'QNX-IFS-009',
      severity: 'MEDIUM',
      title: 'Missing Mandatory QNX Security Policy Enforcement (secpolpush)',
      isoStandard: 'ISO 21434 / QNX Security Policy Framework',
      line: scriptStart.line,
      snippet: scriptStart.snippet,
      explanation:
        'IFS image does not load a compiled mandatory access control policy (`secpolpush`), leaving custom channel/path attach permissions unconstrained.',
      remediation: 'Compile and load a mandatory security policy binary during boot via `secpolpush /proc/boot/<policy>.bin`.',
      scorePenalty: 5,
    });
  }

  // Rule 10: QNX-IFS-010 — Missing slogger2 structured RAM ring-buffer daemon
  const hasSlog2 = activeLines.some((l) => /^slogger2\b/.test(l.text));
  if (!hasSlog2) {
    const scriptStart = findLineNumber(lines, (l) => l.includes('startup-script'), 1);
    findings.push({
      ruleId: 'QNX-IFS-010',
      severity: 'MEDIUM',
      title: 'Missing slogger2 Dedicated Safety Ring-Buffer Daemon',
      isoStandard: 'ISO 26262-6 Post-Incident Forensics',
      line: scriptStart.line,
      snippet: scriptStart.snippet,
      explanation:
        'Without `slogger2` initialized early in startup-script, microsecond safety diagnostics (`slog2f`) cannot be correlated with kernel trace events.',
      remediation: 'Launch `slogger2 -U 128k &` and `waitfor /dev/slog2 2` at the start of `startup-script`.',
      scorePenalty: 5,
    });
  }

  const totalPenalty = findings.reduce((acc, f) => acc + f.scorePenalty, 0);
  const hasCritical = findings.some((f) => f.severity === 'CRITICAL');
  const rawScore = Math.max(5, 100 - totalPenalty);
  const safetyScore = findings.length === 0 ? 98 : rawScore;

  const asilGrade: IfsAuditResult['asilGrade'] =
    !hasCritical && safetyScore >= 85
      ? 'ASIL-D / CLASS-C READY'
      : !hasCritical && safetyScore >= 60
        ? 'QM / PARTIAL'
        : 'UNSAFE — BLOCKING HAZARDS';

  return { findings, safetyScore, asilGrade };
}

export function auditIfsBuildfile(fileName: string, rawContent: string): IfsAuditResult {
  const lines = rawContent.replace(/\r\n/g, '\n').split('\n');
  const initial = evaluateRulesOnly(rawContent);
  const hardenedContent = hardenIfsBuildfile(rawContent);
  const unifiedDiff = generateUnifiedDiff(fileName, rawContent, hardenedContent);
  const afterHarden = evaluateRulesOnly(hardenedContent);

  return {
    fileName,
    totalLines: lines.length,
    safetyScore: initial.safetyScore,
    asilGrade: initial.asilGrade,
    passedRules: TOTAL_RULES - initial.findings.length,
    totalRules: TOTAL_RULES,
    findings: initial.findings,
    hardenedContent,
    unifiedDiff,
    hardenedScore: afterHarden.safetyScore,
  };
}
