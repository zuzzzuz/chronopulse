import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { auditIfsBuildfile } from '../shared/ifsAuditor.js';
import {
  MicrokernelFaultLabEngine,
  parseTraceprinterCapture,
  type LabMode,
  type TelemetryFrame,
} from '../shared/microkernelEngine.js';
import { synthesizeAiTriageReport } from '../shared/aiTriageSynthesizer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export interface ChronoPulseServerHandle {
  httpServer: http.Server;
  port: number;
  close: () => Promise<void>;
}

function readRepoText(relPath: string): string {
  const full = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(full)) return '';
  return fs.readFileSync(full, 'utf8');
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

export async function startChronoPulseServer(options?: {
  port?: number;
  agentTcpPort?: number;
  initialMode?: LabMode;
}): Promise<ChronoPulseServerHandle> {
  const port = options?.port ?? Number(process.env.PORT || 4380);
  const agentTcpPort = options?.agentTcpPort ?? Number(process.env.CHRONOPULSE_AGENT_PORT || 9880);
  const engine = new MicrokernelFaultLabEngine(options?.initialMode ?? 'nominal');

  const sampleBuildFiles = [
    {
      id: 'adas_brake_unsafe.build',
      label: 'ADAS AEB Brake Zone ECU (Unsafe — 8 Hazards)',
      domain: 'ISO 26262 ASIL-D Automotive',
      content: readRepoText('samples/adas_brake_unsafe.build'),
    },
    {
      id: 'medical_ventilator.build',
      label: 'ICU Pneumatic Ventilator (Partial — 5 Hazards)',
      domain: 'IEC 62304 Class C Medical',
      content: readRepoText('samples/medical_ventilator.build'),
    },
    {
      id: 'robotics_arm_clean.build',
      label: '6-DOF Surgical Robotics Arm (Hardened Reference)',
      domain: 'ASIL-D / IEC 62304 Clean Baseline',
      content: readRepoText('samples/robotics_arm_clean.build'),
    },
  ];

  const targetSources = [
    {
      path: 'target-qnx8/src/resmgr_brake_actuator.c',
      title: 'resmgr_brake_actuator.c — Resource Manager & procmgr_ability()',
      content: readRepoText('target-qnx8/src/resmgr_brake_actuator.c'),
    },
    {
      path: 'target-qnx8/src/aeb_brake_controller.c',
      title: 'aeb_brake_controller.c — P250 Hard-RT MsgSend & ClockCycles()',
      content: readRepoText('target-qnx8/src/aeb_brake_controller.c'),
    },
    {
      path: 'target-qnx8/src/ivi_cpu_storm.c',
      title: 'ivi_cpu_storm.c — Mars-Pathfinder Priority Inversion Injector',
      content: readRepoText('target-qnx8/src/ivi_cpu_storm.c'),
    },
    {
      path: 'target-qnx8/include/chronopulse_ipc.h',
      title: 'chronopulse_ipc.h — Neutrino Pulse & Telemetry Protocol',
      content: readRepoText('target-qnx8/include/chronopulse_ipc.h'),
    },
    {
      path: 'scripts/build_and_boot_qnx8_qemu.sh',
      title: 'build_and_boot_qnx8_qemu.sh — qcc + mkifs + QEMU 4-Core Boot',
      content: readRepoText('scripts/build_and_boot_qnx8_qemu.sh'),
    },
  ];

  let activeBuildFileName = sampleBuildFiles[0].id;
  let activeBuildContent = sampleBuildFiles[0].content;
  let latestFrame: TelemetryFrame = engine.stepFrame();

  const httpServer = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = urlObj.pathname;

      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          app: 'ChronoPulse',
          subtitle: 'Deterministic IPC Fault-Lab & IFS Safety Auditor for QNX® SDP 8.0',
          mode: engine.getMode(),
          seq: latestFrame.seq,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/samples') {
        const traceRaw = readRepoText('samples/traceprinter_aeb_capture.log');
        sendJson(res, 200, {
          buildSamples: sampleBuildFiles,
          traceCaptureRaw: traceRaw,
          traceSummary: parseTraceprinterCapture(traceRaw),
          targetSources,
          codelabMarkdown: readRepoText('CODELAB.md'),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/telemetry/latest') {
        sendJson(res, 200, latestFrame);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mode') {
        const body = await readJsonBody(req);
        const requested = String(body.mode || 'nominal') as LabMode;
        if (!['nominal', 'storm_unprotected', 'storm_hardened'].includes(requested)) {
          sendJson(res, 400, { error: 'Invalid mode' });
          return;
        }
        if (body.resetCounters) {
          engine.resetCounters();
        }
        engine.setMode(requested);
        latestFrame = engine.stepFrame();
        broadcastFrame(latestFrame);
        sendJson(res, 200, { ok: true, mode: requested, frame: latestFrame });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/audit-ifs') {
        const body = await readJsonBody(req);
        const fileName = String(body.fileName || 'custom_image.build');
        const content = String(body.content ?? activeBuildContent);
        activeBuildFileName = fileName;
        activeBuildContent = content;
        const result = auditIfsBuildfile(fileName, content);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/triage') {
        const audit = auditIfsBuildfile(activeBuildFileName, activeBuildContent);
        const report = synthesizeAiTriageReport(latestFrame, audit);
        sendJson(res, 200, { report, audit });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/analyze-trace') {
        const body = await readJsonBody(req);
        const rawLog = String(body.rawLog || readRepoText('samples/traceprinter_aeb_capture.log'));
        sendJson(res, 200, parseTraceprinterCapture(rawLog));
        return;
      }

      if (req.method === 'GET' && pathname === '/assets/app.js') {
        const bundlePath = path.join(REPO_ROOT, 'dist', 'client', 'app.js');
        if (!fs.existsSync(bundlePath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Client bundle not built yet. Run npm run build:client');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(fs.readFileSync(bundlePath));
        return;
      }

      if (req.method === 'GET' && pathname === '/assets/styles.css') {
        const cssPath = path.join(REPO_ROOT, 'public', 'styles.css');
        res.writeHead(200, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(fs.existsSync(cssPath) ? fs.readFileSync(cssPath) : '');
        return;
      }

      // Default SPA shell
      const htmlPath = path.join(REPO_ROOT, 'public', 'index.html');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath) : '<h1>ChronoPulse booting...</h1>');
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  function broadcastFrame(frame: TelemetryFrame): void {
    const msg = JSON.stringify({ type: 'telemetry', frame });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    }
  }

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'telemetry', frame: latestFrame }));
  });

  const simTimer = setInterval(() => {
    latestFrame = engine.stepFrame();
    broadcastFrame(latestFrame);
  }, 65);
  simTimer.unref();

  // Optional TCP JSONL listener for live QNX SDP 8.0 chronopulse_agent (:9880)
  let tcpAgentServer: net.Server | null = null;
  if (agentTcpPort > 0) {
    tcpAgentServer = net.createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (line.startsWith('{')) {
            try {
              const parsed = JSON.parse(line) as {
                wcet_us?: number;
                deadline_us?: number;
                boosted?: number;
                missed?: boolean;
              };
              if (typeof parsed.wcet_us === 'number') {
                latestFrame = engine.ingestExternalAgentFrame({
                  wcet_us: parsed.wcet_us,
                  deadline_us: parsed.deadline_us,
                  boosted: parsed.boosted,
                  missed: parsed.missed,
                });
                broadcastFrame(latestFrame);
              }
            } catch {
              // ignore malformed partial frame
            }
          }
          nlIdx = buffer.indexOf('\n');
        }
      });
    });
    tcpAgentServer.on('error', () => {
      // Non-fatal if port 9880 is already bound by another test instance
    });
    tcpAgentServer.listen(agentTcpPort, '127.0.0.1');
    tcpAgentServer.unref();
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    httpServer,
    port: actualPort,
    close: async () => {
      clearInterval(simTimer);
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      if (tcpAgentServer) {
        await new Promise<void>((resolve) => tcpAgentServer!.close(() => resolve()));
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

// Run standalone if invoked directly
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  startChronoPulseServer().then((srv) => {
    console.log(
      `[ChronoPulse] Studio live at http://127.0.0.1:${srv.port} (QNX Agent TCP ingest :9880 ready)`
    );
  });
}
