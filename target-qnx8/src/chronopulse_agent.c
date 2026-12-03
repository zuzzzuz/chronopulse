/*
 * chronopulse_agent.c — Target-to-Host Real-Time Telemetry Bridge (:9880)
 *
 * Reads JSONL IPC/WCET events from stdin (piped from aeb_brake_controller or
 * traceprinter) and streams newline-delimited JSON frames over TCP to the
 * ChronoPulse Host Studio (default port 9880).
 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/types.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include "../include/chronopulse_ipc.h"

int main(int argc, char **argv) {
    const char *host_ip = "10.0.2.2"; /* Default QEMU SLIRP host gateway */
    int port = CHRONOPULSE_AGENT_PORT;
    bool dry_run = false;

    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--host") == 0 && i + 1 < argc) {
            host_ip = argv[++i];
        } else if (strcmp(argv[i], "--port") == 0 && i + 1 < argc) {
            port = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--dry-run") == 0) {
            dry_run = true;
        }
    }

    if (dry_run) {
        printf("[chronopulse_agent] Ready -> target=%s:%d\n", host_ip, port);
        return EXIT_SUCCESS;
    }

    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) {
        perror("socket");
        return EXIT_FAILURE;
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    inet_pton(AF_INET, host_ip, &addr.sin_addr);

    if (connect(sock, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        perror("connect host studio");
        close(sock);
        return EXIT_FAILURE;
    }

    char line[1024];
    while (fgets(line, sizeof(line), stdin) != NULL) {
        size_t len = strlen(line);
        if (len > 0 && send(sock, line, len, 0) < 0) {
            break;
        }
    }

    close(sock);
    return EXIT_SUCCESS;
}
