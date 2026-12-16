import type { DaemonInvokeFn } from '../../core/daemon-request.ts';
import { withDaemonDiagnosticsScope } from '@agent-device/daemon-contracts/daemon-diagnostics-scope';
import {
  reconcileOrphanedDeviceClaims,
  type DeviceClaimReconciler,
} from '@agent-device/daemon-contracts/device-claims';
import { emitDiagnostic } from '@agent-device/host-kit/diagnostics';
import type { DaemonServerMode } from '@agent-device/kernel/contracts';
import type { EnvMap } from '@agent-device/kernel/source-value';
import { createDaemonHttpServer } from './http-server.ts';
import { closeDaemonServers, type StartupRollback } from './server-shutdown.ts';
import {
  createSocketServer,
  listenHttpServer,
  listenNetServer,
  type DaemonServer,
} from './transport.ts';

/** Registers each listener for rollback before the next startup operation can fail. */
export async function openDaemonServers(
  mode: DaemonServerMode,
  httpOptions: Parameters<typeof createDaemonHttpServer>[0],
  rollback: StartupRollback,
  handleSocketRequest: typeof httpOptions.handleRequest = httpOptions.handleRequest,
): Promise<{ servers: DaemonServer[]; socketPort?: number; httpPort?: number }> {
  const servers: DaemonServer[] = [];
  rollback.onRollback(() => closeDaemonServers(servers));
  let socketPort: number | undefined;
  let httpPort: number | undefined;
  if (mode !== 'http') {
    const server = createSocketServer(handleSocketRequest);
    servers.push(server);
    socketPort = await listenNetServer(server);
  }
  if (mode !== 'socket') {
    const server = await createDaemonHttpServer(httpOptions);
    servers.push(server);
    httpPort = await listenHttpServer(server);
  }
  return { servers, socketPort, httpPort };
}

export async function reconcileDeviceClaimsForDaemonStartup(
  logPath: string,
  reconcile: DeviceClaimReconciler,
  stateDir: string,
  env: EnvMap,
): Promise<void> {
  await withDaemonDiagnosticsScope({ logPath }, async () => {
    try {
      const summary = await reconcileOrphanedDeviceClaims(reconcile, stateDir, env);
      if (summary.examined > 0) {
        emitDiagnostic({ phase: 'device_claim_reconcile', data: summary });
      }
    } catch (error) {
      emitDiagnostic({
        level: 'warn',
        phase: 'device_claim_reconcile_failed',
        data: { error: error instanceof Error ? error.message : String(error) },
      });
    }
  });
}

/**
 * Fork-only (Nidus Labs): the raw-argv route when the root composed a runner for it, loaded only
 * then; otherwise the dispatch as it is.
 */
export async function mountNidusRoute(
  dispatch: DaemonInvokeFn,
  deps: Pick<import('./daemon-runtime-deps.ts').DaemonRuntimeDeps, 'nidusCliArgv'>,
  token: string,
  baseDir: string,
): Promise<{ route: DaemonInvokeFn; fromSocket: (handle: DaemonInvokeFn) => DaemonInvokeFn }> {
  const runner = deps.nidusCliArgv;
  if (!runner) return { route: dispatch, fromSocket: (handle) => handle };
  const { mountNidusCliArgv } = await import('../nidus-cli-argv-route.ts');
  return mountNidusCliArgv(dispatch, { token, baseDir, runner });
}
