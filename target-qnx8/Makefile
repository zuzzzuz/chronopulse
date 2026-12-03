# ChronoPulse Native Microkernel Target Suite Makefile
# Supports QNX SDP 8.0 (qcc x86_64 / aarch64le) and POSIX Host CI Dry-Run

QCC          ?= qcc
QNX_ARCH     ?= gcc_ntox86_64
HOST_CC      ?= cc
CFLAGS_COMMON = -std=c17 -O2 -Wall -Wextra -Iinclude
QNX_LIBS      = -lslog2
POSIX_LIBS    = -lpthread

BIN_DIR       = bin
SRCS          = resmgr_brake_actuator aeb_brake_controller radar_isr_pulser ivi_cpu_storm chronopulse_agent

.PHONY: all qnx-x86_64 qnx-aarch64le host-posix clean

all: qnx-x86_64

qnx-x86_64:
	@mkdir -p $(BIN_DIR)/x86_64
	@for t in $(SRCS); do \
		echo "[qcc x86_64] Building $$t..."; \
		$(QCC) -Vgcc_ntox86_64 $(CFLAGS_COMMON) src/$$t.c -o $(BIN_DIR)/x86_64/$$t $(QNX_LIBS); \
	done

qnx-aarch64le:
	@mkdir -p $(BIN_DIR)/aarch64le
	@for t in $(SRCS); do \
		echo "[qcc aarch64le] Building $$t..."; \
		$(QCC) -Vgcc_ntoaarch64le $(CFLAGS_COMMON) src/$$t.c -o $(BIN_DIR)/aarch64le/$$t $(QNX_LIBS); \
	done

host-posix:
	@mkdir -p $(BIN_DIR)/posix
	@for t in $(SRCS); do \
		echo "[POSIX CI] Building $$t..."; \
		$(HOST_CC) $(CFLAGS_COMMON) src/$$t.c -o $(BIN_DIR)/posix/$$t $(POSIX_LIBS); \
	done

clean:
	rm -rf $(BIN_DIR) build
