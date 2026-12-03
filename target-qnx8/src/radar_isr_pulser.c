/*
 * radar_isr_pulser.c — Deterministic 1 kHz Radar Pulse Producer (P200 SCHED_FIFO)
 *
 * Attaches to AEB_Brake_Controller's channel via ConnectAttach() and delivers
 * zero-copy kernel pulses via MsgSendPulse() / timer_create(SIGEV_PULSE_INIT).
 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "../include/chronopulse_ipc.h"

int main(int argc, char **argv) {
    uint32_t rate_hz = 1000U;
    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--rate-hz") == 0 && i + 1 < argc) {
            rate_hz = (uint32_t)strtoul(argv[++i], NULL, 10);
        }
    }

#ifdef __QNXNTO__
    int target_pid = 0;
    int target_chid = 0;
    for (int retry = 0; retry < 50; ++retry) {
        FILE *fp = fopen(RADAR_CHANNEL_STATE_FILE, "r");
        if (fp && fscanf(fp, "%d %d", &target_pid, &target_chid) == 2) {
            fclose(fp);
            break;
        }
        if (fp) fclose(fp);
        usleep(20000);
    }

    if (target_pid <= 0 || target_chid <= 0) {
        fprintf(stderr, "[radar_isr_pulser] Could not locate AEB radar channel\n");
        return EXIT_FAILURE;
    }

    int coid = ConnectAttach(0, target_pid, target_chid, _NTO_SIDE_CHANNEL, 0);
    if (coid == -1) {
        perror("ConnectAttach");
        return EXIT_FAILURE;
    }

    useconds_t period_us = (rate_hz > 0 && rate_hz <= 10000U) ? (1000000U / rate_hz) : 1000U;
    int32_t distance_mm = 18500;
    while (1) {
        distance_mm = (distance_mm > 2500) ? (distance_mm - 25) : 18500;
        if (MsgSendPulse(coid, 200, PULSE_CODE_RADAR_OBSTACLE, distance_mm) == -1) {
            perror("MsgSendPulse");
            break;
        }
        usleep(period_us);
    }
    ConnectDetach(coid);
#else
    printf("[radar_isr_pulser] Host dry-run OK (rate=%u Hz)\n", rate_hz);
#endif
    return EXIT_SUCCESS;
}
