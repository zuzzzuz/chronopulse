/*
 * resmgr_brake_actuator.c — QNX SDP 8.0 Resource Manager (/dev/aeb_actuator)
 *
 * Demonstrates real-world Mars-Pathfinder Priority Inversion on QNX Neutrino:
 *   - UNSAFE (--no-prio-inherit): Passes _NTO_CHF_FIXED_PRIORITY to ChannelCreate()
 *     and PTHREAD_PRIO_NONE on the hardware register mutex, suppressing Neutrino's
 *     message-driven priority inheritance. When P15 diag_logger holds the actuator
 *     and P120 ivi_cpu_storm preempts the CPU, P250 aeb_brake_controller blocks in
 *     STATE_REPLY for >16,000 us (missing its 1,000 us ASIL-D brake deadline!).
 *   - HARDENED (--prio-inherit): Clears _NTO_CHF_FIXED_PRIORITY on ChannelCreate(),
 *     enables PTHREAD_PRIO_INHERIT on the actuator mutex, locks pages via mlockall(),
 *     and drops root privileges via procmgr_ability() + setreuid().
 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <pthread.h>
#include "../include/chronopulse_ipc.h"

static pthread_mutex_t g_actuator_hw_mutex;
static bool g_prio_inherit_enabled = true;

static int init_actuator_mutex(bool enable_prio_inherit) {
    pthread_mutexattr_t attr;
    if (pthread_mutexattr_init(&attr) != 0) {
        return -1;
    }
#ifdef __QNXNTO__
    int protocol = enable_prio_inherit ? PTHREAD_PRIO_INHERIT : PTHREAD_PRIO_NONE;
    if (pthread_mutexattr_setprotocol(&attr, protocol) != 0) {
        pthread_mutexattr_destroy(&attr);
        return -1;
    }
#else
    (void)enable_prio_inherit;
#endif
    int rc = pthread_mutex_init(&g_actuator_hw_mutex, &attr);
    pthread_mutexattr_destroy(&attr);
    return rc;
}

#ifdef __QNXNTO__
static slog2_buffer_t g_slog_buf = NULL;

static void init_slogger2(void) {
    slog2_buffer_set_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.buffer_set_name = "aeb_safety";
    cfg.num_buffers = 1;
    cfg.verbosity_level = SLOG2_INFO;
    cfg.buffer_config[0].buffer_name = "resmgr_actuator";
    cfg.buffer_config[0].num_pages = 8;
    slog2_register(&cfg, &g_slog_buf, 0);
}

static int drop_root_privileges_qnx8(uid_t target_uid, gid_t target_gid) {
    /* Retain only priority adjustment ability for non-root; lock out setuid spawn */
    int rc = procmgr_ability(
        0,
        PROCMGR_ADN_NONROOT | PROCMGR_AOP_ALLOW | PROCMGR_AID_PRIORITY,
        PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY | PROCMGR_AOP_LOCK | PROCMGR_AID_SPAWN_SETUID,
        PROCMGR_AID_EOL
    );
    if (rc != EOK) {
        return rc;
    }
    if (setregid(target_gid, target_gid) != 0 || setreuid(target_uid, target_uid) != 0) {
        return errno;
    }
    return EOK;
}

static int io_msg_handler(resmgr_context_t *ctp, io_msg_t *msg, RESMGR_OCB_T *ocb) {
    (void)ocb;
    aeb_ipc_request_t req;
    aeb_ipc_reply_t rep;
    memset(&rep, 0, sizeof(rep));

    if (resmgr_msgread(ctp, &req, sizeof(req), 0) < (ssize_t)sizeof(req)) {
        return ENOSYS;
    }

    uint64_t t0_ns = chronopulse_now_ns();
    pthread_mutex_lock(&g_actuator_hw_mutex);

    struct sched_param sp;
    int policy = 0;
    pthread_getschedparam(pthread_self(), &policy, &sp);

    uint32_t work_us = (req.msg_type == AEB_MSG_DIAG_FLUSH)
        ? (req.simulated_hold_us > 0 ? req.simulated_hold_us : 4500U)
        : 95U;
    usleep(work_us);

    uint64_t dt_us = (chronopulse_now_ns() - t0_ns) / 1000ULL;
    rep.status_code = 0;
    rep.sequence_id = req.sequence_id;
    rep.server_effective_prio = (uint32_t)sp.sched_priority;
    rep.priority_boosted = (g_prio_inherit_enabled && sp.sched_priority >= 200) ? 1U : 0U;
    rep.reply_cycles = ClockCycles();
    rep.service_duration_us = dt_us;

    pthread_mutex_unlock(&g_actuator_hw_mutex);

    TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, CHRONOPULSE_TRACE_EVT_ID, "AEB_RESMGR_REPLY");
    if (g_slog_buf && req.msg_type == AEB_MSG_ACTUATE_BRAKE && dt_us > AEB_DEADLINE_BUDGET_US) {
        slog2f(g_slog_buf, 9002, SLOG2_CRITICAL,
               "DEADLINE MISSED on /dev/aeb_actuator: seq=%u dt=%llu us prio=%d",
               req.sequence_id, (unsigned long long)dt_us, sp.sched_priority);
    }

    MsgReply(ctp->rcvid, EOK, &rep, sizeof(rep));
    return _RESMGR_NOREPLY;
}
#endif

int main(int argc, char **argv) {
    const char *dev_path = AEB_ACTUATOR_DEV_PATH;
    uid_t drop_uid = 0;

    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--no-prio-inherit") == 0) {
            g_prio_inherit_enabled = false;
        } else if (strcmp(argv[i], "--prio-inherit") == 0) {
            g_prio_inherit_enabled = true;
        } else if (strcmp(argv[i], "--dev") == 0 && i + 1 < argc) {
            dev_path = argv[++i];
        } else if (strcmp(argv[i], "--uid") == 0 && i + 1 < argc) {
            drop_uid = (uid_t)atoi(argv[++i]);
        }
    }

    if (init_actuator_mutex(g_prio_inherit_enabled) != 0) {
        fprintf(stderr, "[resmgr_brake_actuator] mutex init failed\n");
        return EXIT_FAILURE;
    }

#ifdef __QNXNTO__
    mlockall(MCL_CURRENT | MCL_FUTURE);
    init_slogger2();

    /*
     * CRITICAL QNX NEUTRINO LESSON:
     * Passing _NTO_CHF_FIXED_PRIORITY disables dynamic priority inheritance on the
     * IPC channel! Only omit _NTO_CHF_FIXED_PRIORITY when hard real-time clients
     * share a resource manager with low-priority background tasks.
     */
    unsigned ch_flags = _NTO_CHF_UNBLOCK | _NTO_CHF_DISCONNECT;
    if (!g_prio_inherit_enabled) {
        ch_flags |= _NTO_CHF_FIXED_PRIORITY;
    }

    int chid = ChannelCreate(ch_flags);
    if (chid == -1) {
        perror("ChannelCreate");
        return EXIT_FAILURE;
    }

    dispatch_t *dpp = dispatch_create_channel(chid, 0);
    resmgr_attr_t rattr;
    iofunc_attr_t ioattr;
    resmgr_connect_funcs_t cfuncs;
    resmgr_io_funcs_t iofuncs;

    memset(&rattr, 0, sizeof(rattr));
    rattr.nparts_max = 1;
    rattr.msg_max_size = 2048;

    iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &cfuncs, _RESMGR_IO_NFUNCS, &iofuncs);
    iofuncs.msg = io_msg_handler;
    iofunc_attr_init(&ioattr, S_IFNAM | 0660, 0, 0);

    int id = resmgr_attach(dpp, &rattr, dev_path, _FTYPE_ANY, 0, &cfuncs, &iofuncs, &ioattr);
    if (id == -1) {
        perror("resmgr_attach");
        return EXIT_FAILURE;
    }

    if (drop_uid > 0) {
        drop_root_privileges_qnx8(drop_uid, drop_uid);
    }

    dispatch_context_t *ctp = dispatch_context_alloc(dpp);
    while (1) {
        if ((ctp = dispatch_block(ctp)) == NULL) {
            break;
        }
        dispatch_handler(ctp);
    }
#else
    printf("[resmgr_brake_actuator] Host syntax/POSIX dry-run OK (dev=%s, prio_inherit=%s)\n",
           dev_path, g_prio_inherit_enabled ? "ON" : "OFF (_NTO_CHF_FIXED_PRIORITY)");
#endif
    return EXIT_SUCCESS;
}
