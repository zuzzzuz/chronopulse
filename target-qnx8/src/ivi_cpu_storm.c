/*
 * ivi_cpu_storm.c — Mars-Pathfinder Priority Inversion Fault Injector
 *
 * Spawns:
 *   1. Low-priority (P15) diag_logger thread issuing a 4.5 ms flush MsgSend()
 *      to /dev/aeb_actuator (acquiring the actuator channel/mutex).
 *   2. Medium-priority (P120 SCHED_FIFO) Infotainment shader/telemetry CPU-hog
 *      threads that preempt P15 on SMP cores whenever APS & Priority Inheritance
 *      are missing — starving P250 AEB_Brake_Controller for >16 ms!
 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <pthread.h>
#include "../include/chronopulse_ipc.h"

typedef struct {
    uint32_t hog_ms;
    volatile int running;
} storm_cfg_t;

static void *cpu_hog_worker(void *arg) {
    storm_cfg_t *cfg = (storm_cfg_t *)arg;
    while (cfg->running) {
        uint64_t start_ns = chronopulse_now_ns();
        uint64_t budget_ns = (uint64_t)cfg->hog_ms * 1000000ULL;
        volatile uint64_t acc = 0;
        while ((chronopulse_now_ns() - start_ns) < budget_ns) {
            acc += 0x9E3779B97F4A7C15ULL;
        }
        (void)acc;
        usleep(2000);
    }
    return NULL;
}

int main(int argc, char **argv) {
    uint32_t num_threads = 4U;
    uint32_t hog_ms = 16U;

    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) {
            num_threads = (uint32_t)strtoul(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "--hog-ms") == 0 && i + 1 < argc) {
            hog_ms = (uint32_t)strtoul(argv[++i], NULL, 10);
        }
    }

#ifdef __QNXNTO__
    storm_cfg_t cfg = { .hog_ms = hog_ms, .running = 1 };
    if (num_threads > 16U) num_threads = 16U;
    pthread_t tids[16];

    for (uint32_t i = 0; i < num_threads; ++i) {
        pthread_attr_t attr;
        struct sched_param sp = { .sched_priority = 120 };
        pthread_attr_init(&attr);
        pthread_attr_setinheritsched(&attr, PTHREAD_EXPLICIT_SCHED);
        pthread_attr_setschedpolicy(&attr, SCHED_FIFO);
        pthread_attr_setschedparam(&attr, &sp);
        pthread_create(&tids[i], &attr, cpu_hog_worker, &cfg);
        pthread_attr_destroy(&attr);
    }

    int fd = open(AEB_ACTUATOR_DEV_PATH, O_RDWR);
    uint32_t seq = 1;
    while (fd >= 0) {
        aeb_ipc_request_t req = {
            .msg_type = AEB_MSG_DIAG_FLUSH,
            .sequence_id = seq++,
            .send_cycles = ClockCycles(),
            .simulated_hold_us = 4500U
        };
        aeb_ipc_reply_t rep;
        MsgSend(fd, &req, sizeof(req), &rep, sizeof(rep));
        usleep(5000);
    }
#else
    (void)cpu_hog_worker;
    printf("[ivi_cpu_storm] Host dry-run OK (threads=%u, hog_ms=%u)\n", num_threads, hog_ms);
#endif
    return EXIT_SUCCESS;
}
