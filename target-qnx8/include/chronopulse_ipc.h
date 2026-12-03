/*
 * ChronoPulse Target Microkernel IPC & Telemetry Definitions
 * Target OS: QNX SDP 8.0 (Neutrino RTOS Microkernel - x86_64 / aarch64le)
 * License: MIT
 */
#ifndef CHRONOPULSE_IPC_H
#define CHRONOPULSE_IPC_H

#include <stdint.h>
#include <stdbool.h>
#include <time.h>

#ifdef __QNXNTO__
#include <sys/neutrino.h>
#include <sys/iofunc.h>
#include <sys/dispatch.h>
#include <sys/procmgr.h>
#include <sys/syspage.h>
#include <sys/slog2.h>
#include <sys/trace.h>
#include <sys/mman.h>
#define PULSE_CODE_RADAR_OBSTACLE (_PULSE_CODE_MINAVAIL + 1)
#define PULSE_CODE_HEARTBEAT      (_PULSE_CODE_MINAVAIL + 2)
#else
/* Portable POSIX compile-check definitions for host CI verification */
#define PULSE_CODE_RADAR_OBSTACLE 0x21
#define PULSE_CODE_HEARTBEAT      0x22
#endif

#define AEB_ACTUATOR_DEV_PATH     "/dev/aeb_actuator"
#define RADAR_CHANNEL_STATE_FILE  "/tmp/chronopulse_radar.chid"
#define CHRONOPULSE_AGENT_PORT    9880
#define AEB_DEADLINE_BUDGET_US    1000ULL
#define CHRONOPULSE_TRACE_EVT_ID  420

typedef enum {
    AEB_MSG_ACTUATE_BRAKE = 0x4101,
    AEB_MSG_DIAG_FLUSH    = 0x4102,
    AEB_MSG_QUERY_STATUS  = 0x4103
} aeb_msg_type_t;

typedef struct {
    uint16_t msg_type;
    uint16_t reserved;
    uint32_t sequence_id;
    uint64_t send_cycles;
    uint32_t obstacle_distance_mm;
    uint32_t requested_decel_cms2;
    uint32_t simulated_hold_us;
} aeb_ipc_request_t;

typedef struct {
    uint32_t status_code;
    uint32_t sequence_id;
    uint32_t server_effective_prio;
    uint32_t priority_boosted;
    uint64_t reply_cycles;
    uint64_t service_duration_us;
} aeb_ipc_reply_t;

static inline uint64_t chronopulse_now_ns(void) {
#ifdef __QNXNTO__
    uint64_t cycles = ClockCycles();
    uint64_t cps = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    return (cycles * 1000000000ULL) / (cps > 0 ? cps : 1000000000ULL);
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ((uint64_t)ts.tv_sec * 1000000000ULL) + (uint64_t)ts.tv_nsec;
#endif
}

#endif /* CHRONOPULSE_IPC_H */
