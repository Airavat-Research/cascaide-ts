import { createServerStore, setupServerWorkflowListener } from '@cascaide-ts/core';
import type { WorkflowHandlerConfig } from '@cascaide-ts/core';

type IncomingMessage =
  | { type: 'action'; nodeId: string; action: any }
  | { type: 'abort'; nodeId: string };

interface WorkerScope {
  postMessage(message: any): void;
  addEventListener(type: 'message', listener: (e: MessageEvent<any>) => void): void;
}


/**
 * Worker-side equivalent of createHonoWorkflowHandler: same config shape,
 * same engine, with postMessage as the transport instead of an HTTP stream.
 */
export function createWorkerWorkflowHandler(config: WorkflowHandlerConfig) {
  const ctx = self as unknown as WorkerScope;

  const isLite = !config.persistor;
  // No serverless ceiling inside a persistent worker, so the default is generous
  const maxExecutionTime = config.maxExecutionTime ?? Infinity
  const safeBuffer = config.safeBuffer ?? 2000;

  // One entry per in-flight relayed nodeId (not cascadeId: same-cascade
  // fan-out/fan-in must not collide)
  const containers = new Map<string, () => void>();

  function run(nodeId: string, relayedAction: any) {
    const startTime = Date.now();

    // Fresh store per relayed message, like one per HTTP request on the server
    const { store, serverListener } = createServerStore(
      config.persistor,
      config.extraMiddlewares ?? [],
      "worker"
    );

    let aborted = false;
    let resolveWorkflowDone!: () => void;
    const workflowDone = new Promise<void>((resolve) => {
      resolveWorkflowDone = resolve;
    });

    const streamControl = {
      send: async (data: any) => {
        if (aborted) return;
        ctx.postMessage({ type: 'chunk', nodeId, data: JSON.stringify(data) + '\n' });
      },
      writeRaw: async (data: string) => {
        if (aborted) return;
        ctx.postMessage({ type: 'chunk', nodeId, data });
      },
      close: async () => {
        resolveWorkflowDone();
      },
    };

    containers.set(nodeId, () => {
      aborted = true;
      resolveWorkflowDone();
    });

    try {
      setupServerWorkflowListener(
        serverListener,
        { workflowGraph: config.workflowGraph, maxExecutionTime, safeBuffer },
        streamControl,
        { chainDepth: { current: 0 } },
        startTime,
        isLite
      );

      store.dispatch(relayedAction);
    } catch (err: any) {
      ctx.postMessage({ type: 'error', nodeId, error: err?.message ?? String(err) });
      containers.delete(nodeId);
      return;
    }

    workflowDone
      .then(() => {
        ctx.postMessage(
          aborted
            ? { type: 'error', nodeId, error: 'Aborted' }
            : { type: 'done', nodeId }
        );
      })
      .finally(() => {
        containers.delete(nodeId);
      });
  }

  ctx.addEventListener('message', (event: MessageEvent<IncomingMessage>) => {
    const msg = event.data;

    if (msg.type === 'abort') {
      containers.get(msg.nodeId)?.();
      containers.delete(msg.nodeId);
      return;
    }

    if (msg.type === 'action') {
      run(msg.nodeId, msg.action);
    }
  });
}