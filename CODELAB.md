# Hands-On Codelab: Diagnosing & Curing Mars-Pathfinder Priority Inversion & IFS Privilege Escalation on QNX® SDP 8.0

**Estimated Time:** 20 Minutes  
**Difficulty:** Intermediate (Embedded Systems / Safety-Critical RTOS)  
**Target Platform:** QNX® Software Development Platform (SDP) 8.0 (`x86_64` / `aarch64le` QEMU or Hardware) + Cross-Platform Host Studio (Windows / macOS / Linux)

---

## 1. What You Will Build & Learn

In 1997, NASA's *Mars Pathfinder* spacecraft suffered repeated watchdog resets on Mars because a low-priority meteorological task held a shared IPC bus mutex while medium-priority communications tasks preempted it—starving the highest-priority bus-management task. Today, the exact same **unbounded priority inversion** and **IFS boot-image misconfigurations** plague modern **ADAS Autonomous Emergency Braking (AEB)** zone controllers and **IEC 62304 Class C medical devices**.

In this hands-on Codelab, you will use **ChronoPulse** alongside native **QNX® SDP 8.0 C17 microkernel primitives** to:

1. **Reproduce & Visualize Unbounded Priority Inversion at 60 FPS:** Watch a `P250 SCHED_FIFO` brake controller stall in `REPLY-BLOCKED` for **> 16,000 μs** (violating its `1,000 μs` ISO 26262 ASIL-D deadline) when `_NTO_CHF_FIXED_PRIORITY` suppresses Neutrino's message-driven priority inheritance during a `P120` Infotainment CPU storm.
2. **Cure the Fault Using Authentic QNX Neutrino Mechanisms:** Restore dynamic IPC priority inheritance (`P15 → P250` boost), enable `PTHREAD_PRIO_INHERIT`, and enforce **Adaptive Partitioning (`[module=aps]`)** CPU budgets—locking worst-case execution time (WCET) below **`180 μs`** (`-99.1%` latency reduction).
3. **Harden a Production `mkifs (.build)` Image:** Audit an unhardened ADAS `.build` script against 10 ISO 26262 / ISO 21434 / QNX 8.0 security rules (`qconn` exposure, writable `LD_LIBRARY_PATH`, missing `procmgr_ability` root drop, missing `ham` watchdog) and generate a 1-click Unified Diff patch (`5/100 → 98/100`).
4. **Enforce Deterministic Real-Time Gates in CI/CD:** Block regressions automatically in GitHub Actions or GitLab CI using `chronopulse check-rt` and `chronopulse audit-ifs --strict`.

```mermaid
flowchart LR
  Radar["Radar_ISR_Pulser (P200)\nMsgSendPulse @ 1kHz"] -->|SIGEV_PULSE| AEB["AEB_Brake_Controller (P250)\nHard Deadline <= 1,000 us"]
  AEB -->|MsgSend / MsgReply| ResMgr["ResMgr_Actuator (/dev/aeb_actuator)\nBase P15 -> Boosted P250"]
  Diag["Diag_Logger (P15)\nBackground Flush"] -->|MsgSend| ResMgr
  IVI["IVI_CPU_Storm (4x P120)\nInfotainment Load"] -.->|"Preempts P15 if Inheritance OFF!\nCapped to 10% by APS"| ResMgr
  ResMgr -->|TCP :9880 JSONL / slog2| Studio["ChronoPulse Host Studio\n60FPS Oscilloscope & IFS Auditor"]
```

---

## 2. Prerequisites

You can complete Steps 1–4 & Step 6 immediately on **any Windows, macOS, or Linux laptop** with only **Node.js >= 20** (`$0`, zero hardware required). To also cross-compile and boot the native C17 target binaries inside a 4-core QNX 8.0 virtual machine in Step 5, grab a free non-commercial **QNX Everywhere** SDP 8.0 license plus `qemu-system-x86_64`.

```bash
git clone <your-repo-url> chronopulse
cd chronopulse
npm install
```

---

## 3. Step-by-Step Walkthrough

### Step 1 — Launch ChronoPulse Host Studio (Zero-Config Baseline)

Start the Host Studio server and open `http://127.0.0.1:4380` in your browser:

```bash
npm start
```

- Observe the **Upper Deck (5-Track SMP Thread Logic Analyzer)** and **Lower Deck (Log-Scaled WCET Waveform)**.
- Under **Nominal Baseline**, `Radar_ISR_Pulser (P200)` wakes `AEB_Brake_Controller (P250)` every `1,000 μs` via a zero-copy kernel pulse (`MsgSendPulse`).
- `AEB_Brake_Controller` dispatches a synchronous `MsgSend()` to `/dev/aeb_actuator` (`ResMgr_Actuator`) and receives `MsgReply()` in **`~128 μs`**—comfortably below the dashed red **`1,000 μs ASIL-D DEADLINE`** line.

---

### Step 2 — Trigger the QNX `_NTO_CHF_FIXED_PRIORITY` Footgun & CPU Storm

A subtle, real-world mistake among developers new to QNX Neutrino is misunderstanding `ChannelCreate()` flags in `<sys/neutrino.h>`:

- **By default (`flags = 0`)**, QNX Neutrino channels **enable** message-driven priority inheritance: when a `P250` thread calls `MsgSend()`, the receiving resource manager thread automatically floats up to `P250`.
- **When `_NTO_CHF_FIXED_PRIORITY` is set**, Neutrino **disables** priority inheritance on that channel!

Click **`💥 Inject Infotainment CPU Storm (No Priority Inheritance)`** in the top bar:

1. `Diag_Logger (P15)` sends a `4.5 ms` flush message to `/dev/aeb_actuator`. Because `_NTO_CHF_FIXED_PRIORITY` is set, `ResMgr_Actuator` remains stuck at `P15`.
2. `AEB_Brake_Controller (P250)` fires `MsgSend()` and enters **`REPLY-BLOCKED`** waiting for `ResMgr_Actuator`.
3. Four `P120 SCHED_FIFO` threads in `IVI_CPU_Storm` flood the SMP cores and preempt `ResMgr_Actuator (P15 → READY-PREEMPTED)`.
4. Watch the oscilloscope spike past **`16,400 μs`** (`> 16x` over budget!) while `slogger2` emits `EMERGENCY (9002): DEADLINE MISSED!`.

---

### Step 3 — Cure Priority Inversion with Native Inheritance + Adaptive Partitioning (APS)

Now click **`🛡️ Enable QNX Priority Inheritance + APS Partition`** while the Infotainment CPU Storm is still running at full intensity:

1. **Channel & Mutex Priority Inheritance:** `_NTO_CHF_FIXED_PRIORITY` is cleared on `ChannelCreate(_NTO_CHF_UNBLOCK | _NTO_CHF_DISCONNECT)` and paired with `PTHREAD_PRIO_INHERIT` on `g_actuator_hw_mutex` (see `target-qnx8/src/resmgr_brake_actuator.c`).
2. **Instant Kernel Boost:** The microsecond `AEB_Brake_Controller (P250)` calls `MsgSend()`, the QNX microkernel boosts `ResMgr_Actuator` from **`P15 → P250⚡`**, immediately preempting `IVI_CPU_Storm (P120)`.
3. **Freedom From Interference (`[module=aps]`):** QNX Adaptive Partitioning guarantees `65%` deterministic CPU budget to `Safety_RT` and jails `IVI_CPU_Storm` inside `Telemetry_Untrusted (10%)`.
4. Observe the WCET waveform cliff-drop from `> 16,000 μs` straight down to **`~138 μs` (`P99 < 175 μs`)** with zero missed deadlines!

---

### Step 4 — Audit & Auto-Harden `mkifs (.build)` System Images

Switch to the **`🛡️ mkifs (.build) Auditor`** tab (or run from your terminal):

```bash
npx tsx src/cli/chronopulse.ts audit-ifs samples/adas_brake_unsafe.build --diff
```

ChronoPulse inspects `samples/adas_brake_unsafe.build` (`Score: 16/100 — UNSAFE`) and flags critical production hazards:
- **`QNX-IFS-001` (Line 10):** Writable `/tmp:/data/plugins` in `PATH` / `LD_LIBRARY_PATH` enabling shared-library hijacking.
- **`QNX-IFS-002` (Line 25):** Unauthenticated `qconn port=8000` root debug daemon left in production IFS.
- **`QNX-IFS-003` (Line 28):** `resmgr_brake_actuator` launched with `--no-prio-inherit`.
- **`QNX-IFS-004` / `006` / `007`:** Missing `[module=aps]` partitions, unrestricted `uid=0` daemons, and missing `ham` High-Availability Manager watchdog.

Click **`⚡ Synthesize 1-Click Hardened Unified Diff`** → **`✓ Apply Patch & Re-Verify`** to watch the hardened buildfile jump to **`98/100 (ASIL-D / CLASS-C READY)`**. Switch to **`🧠 AI Triage & C17 Patches`** to copy the exact `procmgr_ability()` and `SchedCtl(SCHED_APS_CREATE_PARTITION)` C17 patches.

---

### Step 5 — Cross-Compile `target-qnx8/` & Boot Live QNX 8.0 QEMU VM

If you have QNX SDP 8.0 (*QNX Everywhere*) installed, cross-compile all five native C17 microkernel binaries (`resmgr_brake_actuator`, `aeb_brake_controller`, `radar_isr_pulser`, `ivi_cpu_storm`, `chronopulse_agent`), pack a bootable IFS image with `mkifs`, and boot a 4-core QEMU target that streams real `ClockCycles()` telemetry straight into ChronoPulse Studio on TCP port `9880`:

```bash
source ~/qnx800/qnxsdp-env.sh
bash scripts/build_and_boot_qnx8_qemu.sh samples/robotics_arm_clean.build
```

Inside the QNX 8.0 QEMU serial console, stream live hardware cycle measurements directly to your Host Studio:

```bash
aeb_brake_controller --deadline-us 1000 --frames 500 | chronopulse_agent --host 10.0.2.2 --port 9880
```

Don't have `qcc` on your CI runner yet? Verify portable POSIX C17 compilation cleanly with `make -C target-qnx8 host-posix`.

---

### Step 6 — Add Deterministic Real-Time & IFS Gates to CI/CD

Prevent priority-inversion regressions or `qconn` backdoors from ever merging into `main`:

```bash
# 1. Fail CI (exit code 1) if any CRITICAL ISO 26262 / security hazard exists in .build
npx tsx src/cli/chronopulse.ts audit-ifs samples/robotics_arm_clean.build --strict

# 2. Fail CI (exit code 1) if P99 brake actuation WCET exceeds 250 us
npx tsx src/cli/chronopulse.ts check-rt --mode storm_hardened --cycles 200 --max-p99-us 250

# 3. Parse offline QNX 8.0 traceprinter + slog2info captures
npx tsx src/cli/chronopulse.ts analyze-trace samples/traceprinter_aeb_capture.log
```

---

## 4. Verification Quiz & Key Takeaways

- **Why did `_NTO_CHF_FIXED_PRIORITY` cause a deadline miss?** Because in QNX Neutrino, IPC channels inherit client priority *by default*; setting `_NTO_CHF_FIXED_PRIORITY` locks the server thread's priority and disables message-driven priority floating.
- **Why combine Priority Inheritance with Adaptive Partitioning (`APS`)?** Priority inheritance eliminates blocking chains on shared channels/mutexes, while `[module=aps]` guarantees minimum CPU bandwidth (`Freedom from Interference`, ISO 26262-6 Annex D) across independent process groups.
- **How should QNX 8.0 resource managers drop `root` safely?** Lock memory (`mlockall`), retain only narrow non-root abilities via `procmgr_ability()`, lock out `PROCMGR_AID_SPAWN_SETUID`, and drop UID/GID via `setregid()` / `setreuid()`.
