/*
 * aeb_brake_controller.c — P250 SCHED_FIFO Autonomous Emergency Braking Task
 *
 * Waits for deterministic 1kHz radar pulses via MsgReceivePulse(), executes
 * sensor-fusion brake law, and dispatches synchronous MsgSend() to
 * /dev/aeb_actuator while measuring cycle-accurate WCET via ClockCycles().
 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include "../include/chronopulse_ipc.h"

int main(int argc, char **argv) {
    uint64_t deadline_us = AEB_DEADLINE_BUDGET_US;
    uint32_t max_frames = 500;

    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--deadline-us") == 0 && i + 1 < argc) {
            deadline_us = (uint64_t)strtoull(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "--frames") == 0 && i + 1 < argc) {
            max_frames = (uint32_t)strtoul(argv[++i], NULL, 10);
        }
    }

#ifdef __QNXNTO__
    mlockall(MCL_CURRENT | MCL_FUTURE);

    int radar_chid = ChannelCreate(_NTO_CHF_FIXED_PRIORITY);
    FILE *fp = fopen(RADAR_CHANNEL_STATE_FILE, "w");
    if (fp) {
        fprintf(fp, "%d %d\n", (int)getpid(), radar_chid);
        fclose(fp);
    }

    int actuator_fd = open(AEB_ACTUATOR_DEV_PATH, O_RDWR);
    if (actuator_fd < 0) {
        perror("open /dev/aeb_actuator");
        return EXIT_FAILURE;
    }

    struct _pulse pulse;
    for (uint32_t seq = 1; seq <= max_frames; ++seq) {
        int rcvid = MsgReceivePulse(radar_chid, &pulse, sizeof(pulse), NULL);
        if (rcvid != 0 || pulse.code != PULSE_CODE_RADAR_OBSTACLE) {
            continue;
        }

        aeb_ipc_request_t req = {
            .msg_type = AEB_MSG_ACTUATE_BRAKE,
            .sequence_id = seq,
            .send_cycles = ClockCycles(),
            .obstacle_distance_mm = (uint32_t)pulse.value.sival_int,
            .requested_decel_cms2 = 980U,
            .simulated_hold_us = 95U
        };
        aeb_ipc_reply_t rep;
        uint64_t t0_ns = chronopulse_now_ns();

        if (MsgSend(actuator_fd, &req, sizeof(req), &rep, sizeof(rep)) == -1) {
            perror("MsgSend");
            break;
        }

        uint64_t wcet_us = (chronopulse_now_ns() - t0_ns) / 1000ULL;
        printf("{\"seq\":%u,\"task\":\"AEB_Brake_Controller\",\"prio\":250,"
               "\"wcet_us\":%llu,\"deadline_us\":%llu,\"boosted\":%u,\"missed\":%s}\n",
               seq,
               (unsigned long long)wcet_us,
               (unsigned long long)deadline_us,
               rep.priority_boosted,
               (wcet_us > deadline_us) ? "true" : "false");
        fflush(stdout);
    }
    close(actuator_fd);
#else
    printf("[aeb_brake_controller] Host dry-run OK (deadline=%llu us, frames=%u)\n",
           (unsigned long long)deadline_us, max_frames);
#endif
    return EXIT_SUCCESS;
}
