# ChronoPulse — Deterministic IPC Fault-Lab & IFS Safety Auditor for QNX® SDP 8.0

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Target: QNX SDP 8.0](https://img.shields.io/badge/Target-QNX%C2%AE%20SDP%208.0-00e5ff.svg)](target-qnx8/)
[![Safety: ISO 26262 / IEC 62304](https://img.shields.io/badge/Safety-ISO%2026262%20%7C%20IEC%2062304-f59e0b.svg)](CODELAB.md)

**ChronoPulse** is an open-source, cross-platform host developer studio, CLI CI gatekeeper, and native C17 microkernel fault-injection suite built for **QNX® Software Development Platform (SDP) 8.0**. It empowers embedded engineers to reproduce, visualize at 60 FPS, diagnose, and cure **unbounded IPC priority inversion** and **`mkifs (.build)` boot-image security/safety hazards** before deploying to automotive ADAS, medical, or robotics hardware.

---

## Why ChronoPulse? (Solving 3 Real-World QNX 8.0 Developer Pain Points)

1. **Opaque Priority-Inversion Debugging (`traceprinter` Hex Streams vs. 60 FPS Visual Fault-Lab):** Misusing `_NTO_CHF_FIXED_PRIORITY` on `ChannelCreate()` or omitting `PTHREAD_PRIO_INHERIT` silently disables Neutrino's message-driven priority inheritance—causing `P250` hard real-time tasks to stall for `> 16 ms` behind `P120` infotainment storms. ChronoPulse makes this microsecond blocking chain visually unmistakable and proves the `< 180 μs` cure (`Priority Inheritance + Adaptive Partitioning`) in one click.
2. **Unhardened `mkifs (.build)` Boot Images Reaching Production:** Shipping an IFS image with `qconn` active, writable `/tmp` in `LD_LIBRARY_PATH`, `uid=0` daemons lacking `procmgr_ability()` drops, or missing `[module=aps]` budgets violates ISO 26262 / ISO 21434 / IEC 62304. ChronoPulse audits `.build` files across **10 QNX 8.0 rules** and synthesizes a **1-click Unified Diff hardening patch**.
3. **Zero-Friction Dual-Mode Workflow (3-Second Host Sandbox + Live TCP `:9880` QNX 8.0 QEMU Bridge):** Runs standalone on Windows, macOS, and Linux in 3 seconds with built-in SMP telemetry and `traceprinter`/`slog2info` captures—and seamlessly ingests live `ClockCycles()` JSONL streams from our native C17 `target-qnx8/` binaries running on QNX SDP 8.0 QEMU or hardware.

---

## System Architecture

```mermaid
flowchart TB
  subgraph Target["target-qnx8/ — Native C17 QNX SDP 8.0 Microkernel Suite"]
    Pulser["radar_isr_pulser.c\n1kHz MsgSendPulse (P200)"]
    AEB["aeb_brake_controller.c\nMsgSend + ClockCycles() (P250)"]
    ResMgr["resmgr_brake_actuator.c\nresmgr_attach + procmgr_ability + slog2"]
    Storm["ivi_cpu_storm.c\n4x P120 FIFO Hog + P15 Flush"]
    Agent["chronopulse_agent.c\nTCP :9880 JSONL Streamer"]
    Pulser --> AEB --> ResMgr
    Storm --> ResMgr
    AEB --> Agent
  end

  subgraph Host["ChronoPulse Host Studio & CI CLI (Windows / macOS / Linux)"]
    Server["HTTP + WebSocket Studio (:4380)\n& Live Agent Receiver (:9880)"]
    Scope["Module B: 60FPS 5-Track SMP Logic Analyzer\n& Log-Scaled WCET Oscilloscope"]
    Auditor["Module A: 10-Rule mkifs (.build) Static Auditor\n& 1-Click Unified Diff Hardener"]
    Triage["Module C: AI Blocking-Chain RCA\n& QNX 8.0 C17 Patch Synthesizer"]
    Agent -.->|Live QEMU / Hardware Stream| Server
    Server --> Scope & Auditor & Triage
  end
```

---

## 30-Second Quickstart (Host Studio + CLI)

**Prerequisites:** Node.js `>= 20` (works on Windows, macOS, and Linux with zero external hardware).

```bash
# 1. Install lightweight dependencies
npm install

# 2. Build client bundle & launch ChronoPulse Studio on http://127.0.0.1:4380
npm start
```

### Run CLI & CI Regression Gates

```bash
# Audit an unsafe ADAS QNX 8.0 mkifs buildfile and print auto-hardened Unified Diff
npx tsx src/cli/chronopulse.ts audit-ifs samples/adas_brake_unsafe.build --diff

# Verify hardened Surgical Robotics buildfile passes strict CI gate (Exit Code 0)
npx tsx src/cli/chronopulse.ts audit-ifs samples/robotics_arm_clean.build --strict

# Run deterministic Real-Time WCET gate (assert P99 <= 250 us & 0 missed deadlines)
npm run check:rt

# Parse authentic QNX 8.0 traceprinter + slog2info capture log
npx tsx src/cli/chronopulse.ts analyze-trace samples/traceprinter_aeb_capture.log

# Execute full automated test suite
npm test
```

---

## Native QNX® SDP 8.0 Cross-Compilation & QEMU Boot (`target-qnx8/`)

All five native C17 target programs under [`target-qnx8/`](target-qnx8/) use authentic QNX SDP 8.0 Neutrino headers (`<sys/neutrino.h>`, `<sys/dispatch.h>`, `<sys/iofunc.h>`, `<sys/procmgr.h>`, `<sys/syspage.h>`, `<sys/slog2.h>`, `<sys/trace.h>`):

| Target Binary | QNX 8.0 Microkernel Primitives Demonstrated |
| :--- | :--- |
| `resmgr_brake_actuator.c` | `ChannelCreate` (`_NTO_CHF_UNBLOCK` vs `_NTO_CHF_FIXED_PRIORITY`), `resmgr_attach`, `MsgReply`, `PTHREAD_PRIO_INHERIT`, `procmgr_ability()`, `slog2_register`/`slog2f`, `TraceEvent`, `mlockall` |
| `aeb_brake_controller.c` | `MsgReceivePulse`, synchronous `MsgSend`, `ClockCycles()` + `SYSPAGE_ENTRY(qtime)->cycles_per_sec` cycle-accurate WCET telemetry |
| `radar_isr_pulser.c` | `ConnectAttach(..., _NTO_SIDE_CHANNEL, 0)` + `1 kHz` zero-copy `MsgSendPulse` |
| `ivi_cpu_storm.c` | `pthread_attr_setschedpolicy(SCHED_FIFO)` `P120` SMP CPU storm + `P15` diagnostic contention injector |
| `chronopulse_agent.c` | Real-time JSONL socket streamer from QNX 8.0 QEMU guest (`10.0.2.2:9880`) to Host Studio |

```bash
# With free QNX Everywhere SDP 8.0 sourced:
source ~/qnx800/qnxsdp-env.sh
bash scripts/build_and_boot_qnx8_qemu.sh samples/robotics_arm_clean.build
```

---

## Hands-On Tutorial (`CODELAB.md`)

Follow our complete 20-minute step-by-step Codelab in **[`CODELAB.md`](CODELAB.md)** to reproduce Mars-Pathfinder priority inversion, apply Neutrino Priority Inheritance + Adaptive Partitioning, and harden `.build` boot images from `5/100` to `98/100`.

---

## Repository Structure

```text
.
├── CODELAB.md                        # 20-min step-by-step QNX 8.0 real-time Codelab
├── LICENSE                           # Standard MIT Open-Source License
├── README.md                         # Architecture, quickstart, and legal notices
├── samples/
│   ├── adas_brake_unsafe.build       # Unsafe ADAS ECU IFS sample (5/100 -> 98/100)
│   ├── medical_ventilator.build      # Partial IEC 62304 ventilator IFS sample
│   ├── robotics_arm_clean.build      # Production-hardened ASIL-D reference IFS (98/100)
│   └── traceprinter_aeb_capture.log  # QNX 8.0 traceprinter + slog2info sample capture
├── scripts/
│   ├── build_and_boot_qnx8_qemu.sh   # One-command qcc + mkifs + QEMU 4-core launcher
│   └── build_client.mjs              # Fast esbuild frontend bundler
├── src/
│   ├── shared/                       # ifsAuditor, microkernelEngine, aiTriageSynthesizer
│   ├── cli/                          # chronopulse CI & developer CLI
│   ├── server/                       # HTTP + WebSocket Studio & :9880 QNX agent server
│   └── client/                       # 60FPS HTML5 Canvas Oscilloscope & 4-tab Studio UI
├── target-qnx8/                      # Authentic C17 QNX SDP 8.0 microkernel target suite
│   ├── include/chronopulse_ipc.h
│   ├── src/*.c
│   ├── CMakeLists.txt
│   └── Makefile
├── tests/                            # Automated unit + live E2E server/WebSocket tests
├── screenshots/                      # High-resolution Studio captures
└── submission/                       # Demo video, 1280x800 cover, & Devpost writeup
```

---

## License & Legal Notices

Released under the [MIT License](LICENSE).

QNX® and BlackBerry® are trademarks or registered trademarks of BlackBerry Limited. ChronoPulse is an independent open-source developer tool and is not affiliated with, endorsed by, or sponsored by BlackBerry Limited.
