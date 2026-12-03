# Devpost Submission Package — ChronoPulse

## Project Name
**ChronoPulse**

## Elevator Pitch / Tagline
Deterministic IPC Fault-Lab, 60FPS Microkernel Oscilloscope & `mkifs` ISO 26262 Safety Auditor for QNX® SDP 8.0.

## Live Demo Video URL (YouTube Unlisted)
`https://youtu.be/82AlvdxFqdM`

## Prize Categories Targeted
- **Primary Track:** Developer Tooling and Host Tools
- **Bonus Prize 1:** Best Use of QNX-specific Technologies
- **Bonus Prize 2:** Best Codelab or Tutorial (`CODELAB.md`)
- **Overall:** Grand Prize Eligible

---

## Inspiration
In 1997, NASA's *Mars Pathfinder* suffered recurring resets on Mars due to classic **unbounded priority inversion**—a high-priority task starved by a medium-priority task while waiting on a low-priority mutex holder. On modern **QNX® SDP 8.0** automotive ADAS zone controllers and IEC 62304 Class C medical systems, two subtle pitfalls trigger the exact same catastrophe:
1. Passing `_NTO_CHF_FIXED_PRIORITY` to `ChannelCreate()` on a shared Resource Manager—which *suppresses* QNX Neutrino's native message-driven priority inheritance—or running mixed-criticality workloads without **Adaptive Partitioning (`[module=aps]`)**.
2. Shipping `mkifs (.build)` boot images with `qconn` left open, writable paths ahead of `/proc/boot`, or `uid=0` daemons missing `procmgr_ability()` privilege drops.

Existing workflows force developers to eyeball thousands of hexadecimal `traceprinter` lines disconnected from `slogger2` buffers and `.build` scripts. We built **ChronoPulse** to turn microkernel determinism and IFS hardening into an instant, visual, CI-enforceable discipline.

---

## What It Does
1. **60 FPS Microkernel IPC Fault-Lab & Dual-Deck Oscilloscope (Module B):**
   - Renders a 5-track SMP Neutrino thread state timeline (`RUNNING`, `REPLY-BLOCKED`, `READY-PREEMPTED`, `RECEIVE-BLOCKED`, `MUTEX-WAIT`) synchronized with a log-scaled microsecond WCET waveform and `/dev/slog2` safety ring buffer.
   - **1-Click Fault Injection:** Triggering an Infotainment CPU Storm (`4x P120 SCHED_FIFO` threads) against an unprotected `/dev/aeb_actuator` channel causes `P250 AEB_Brake_Controller` to miss its `1,000 μs` ASIL-D brake deadline (`WCET > 16,400 μs`).
   - **1-Click QNX Cure:** Enabling Neutrino dynamic channel priority inheritance (`P15 → P250` kernel boost) + `PTHREAD_PRIO_INHERIT` + **Adaptive Partitioning (`Safety_RT = 65%`, `Telemetry_Untrusted = 10%`)** immediately locks brake WCET below **`180 μs`** (`-99.1%` latency drop) under full CPU load.
2. **`mkifs (.build)` Static Safety & Security Auditor + Unified Diff Patcher (Module A):**
   - Audits `.build` files across **10 ISO 26262 / ISO 21434 / IEC 62304 / QNX 8.0 rules** (`PATH=/proc/boot` confinement, `qconn` removal, priority-inheritance flags, `[module=aps]` budgets, `-mr -P` kernel flags, `procmgr_ability` non-root UID drops, `ham` watchdog, `SCHED_FIFO` vs `SCHED_RR`, `secpolpush`, and `slogger2`).
   - Synthesizes a **1-click Unified Diff patch** lifting `adas_brake_unsafe.build` from **`5/100 (UNSAFE)` to `98/100 (ASIL-D READY)`**.
3. **AI Blocking-Chain Triage & QNX 8.0 C17 Patch Synthesizer (Module C):**
   - Reconstructs exact microsecond blocking chains across `MsgSend` / `MsgReply` and generates copy-ready QNX SDP 8.0 C17 remediation patches (`ChannelCreate`, `SchedCtl(SCHED_APS_CREATE_PARTITION)`, `procmgr_ability()`).
4. **Authentic `target-qnx8/` Native C17 Suite & 20-Minute `CODELAB.md`:**
   - Five cross-compilable C17 binaries (`qcc -Vgcc_ntox86_64` / `gcc_ntoaarch64le`) plus `scripts/build_and_boot_qnx8_qemu.sh` streaming live `ClockCycles()` telemetry over TCP `:9880` into the Host Studio, paired with a step-by-step Codelab tutorial.

---

## How We Built It & QNX-Specific Technologies Used
- **QNX® SDP 8.0 Microkernel Primitives (`target-qnx8/`):**
  - Synchronous IPC & Pulses: `ChannelCreate()`, `ConnectAttach()`, `MsgSend()`, `MsgReceivePulse()`, `MsgSendPulse()`, `MsgReply()`
  - POSIX Resource Manager Framework: `dispatch_create_channel()`, `iofunc_func_init()`, `resmgr_attach()` (`/dev/aeb_actuator`)
  - Least-Privilege Sandboxing: `procmgr_ability(0, PROCMGR_ADN_NONROOT | PROCMGR_AOP_ALLOW | PROCMGR_AID_PRIORITY, ...)` + `mlockall()`
  - Cycle-Accurate Timing & Tracing: `ClockCycles()`, `SYSPAGE_ENTRY(qtime)->cycles_per_sec`, `TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...)`, `slog2_register()`, `slog2f()`
  - System Image & Partitioning: `mkifs`, `[module=aps]` Adaptive Partitioning (`SchedCtl`), `ham` High-Availability Manager, `secpolpush`
- **Host Studio & CI CLI:** TypeScript, Node.js HTTP/WebSocket + TCP `:9880` telemetry ingest, React 18, and a zero-dependency 60 FPS HTML5 `<canvas>` oscilloscope.

---

## Optional 5-Minute Live QNX Everywhere Verification Guide
Judges can evaluate ChronoPulse immediately in **3 seconds** via `npm install && npm start` (zero hardware required), OR connect a live **QNX Everywhere SDP 8.0 QEMU** target in 5 minutes:
1. Source your free QNX SDP 8.0 environment: `source ~/qnx800/qnxsdp-env.sh`
2. Build all C17 binaries, audit the `.build` file, pack `chronopulse_qnx8.ifs` via `mkifs`, and boot 4-core QEMU:
   `bash scripts/build_and_boot_qnx8_qemu.sh samples/robotics_arm_clean.build`
3. Inside QEMU, pipe `aeb_brake_controller | chronopulse_agent --host 10.0.2.2 --port 9880` to watch real QNX 8.0 `ClockCycles()` frames animate the Host Studio live!

---

## AI Tooling Transparency Disclosure
AI-assisted development tools were used during prototyping for boilerplate UI styling, documentation copy-editing, and structuring deterministic rule templates in `aiTriageSynthesizer.ts`. All QNX Neutrino IPC semantics, `ChannelCreate` priority-inheritance mechanics, `mkifs` security rules, C17 target implementations, and automated verification tests were engineered and verified deterministically.

---

## Trademark & Non-Affiliation Disclaimer
QNX® and BlackBerry® are trademarks or registered trademarks of BlackBerry Limited. ChronoPulse is an independent open-source developer tool and is not affiliated with, endorsed by, or sponsored by BlackBerry Limited.
