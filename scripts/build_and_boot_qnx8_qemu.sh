#!/usr/bin/env bash
# ==============================================================================
# ChronoPulse — One-Command QNX SDP 8.0 Build, IFS Image Pack & QEMU Launcher
# Prerequisite: Free QNX Everywhere SDP 8.0 environment sourced (qnxsdp-env.sh)
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
TARGET_DIR="${REPO_ROOT}/target-qnx8"
BUILD_FILE="${1:-${REPO_ROOT}/samples/robotics_arm_clean.build}"
IFS_OUT="${TARGET_DIR}/bin/chronopulse_qnx8.ifs"

if ! command -v qcc >/dev/null 2>&1; then
  echo "[ChronoPulse] qcc not found in PATH."
  echo "  1. Source your QNX SDP 8.0 env: source ~/qnx800/qnxsdp-env.sh"
  echo "  2. Or run Host Fault-Lab Mode right now with zero setup: npm start"
  exit 1
fi

echo "[1/3] Cross-compiling C17 Neutrino microkernel targets (gcc_ntox86_64)..."
make -C "${TARGET_DIR}" qnx-x86_64

echo "[2/3] Auditing mkifs buildfile with ChronoPulse Static Auditor..."
npx tsx "${REPO_ROOT}/src/cli/chronopulse.ts" audit-ifs "${BUILD_FILE}"

echo "[3/3] Packing bootable QNX 8.0 IFS image via mkifs -> ${IFS_OUT}"
SEARCH_PATH="${TARGET_DIR}/bin/x86_64:${QNX_TARGET}/x86_64/sbin:${QNX_TARGET}/x86_64/bin:${QNX_TARGET}/x86_64/lib:${QNX_TARGET}/x86_64/lib/dll"
MKIFS_PATH="${SEARCH_PATH}" mkifs -v "${BUILD_FILE}" "${IFS_OUT}"

if command -v qemu-system-x86_64 >/dev/null 2>&1; then
  echo "[QEMU] Booting QNX 8.0 SMP 4-core VM (streaming telemetry -> host :9880)..."
  qemu-system-x86_64 \
    -smp 4 \
    -m 1024M \
    -kernel "${IFS_OUT}" \
    -nographic \
    -serial mon:stdio \
    -nic user,model=virtio-net-pci,hostfwd=tcp::8022-:22
else
  echo "[Done] Bootable IFS ready at ${IFS_OUT} (install qemu-system-x86_64 to launch VM)."
fi
