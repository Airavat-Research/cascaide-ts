import { createListenerMiddleware } from '@reduxjs/toolkit';
import {
  addActiveNode,
  removeActiveNode,
  setError,
  updateContext,
  streamChunkReceived
} from '../workflowSlice';
import { v7 as uuidv7 } from 'uuid';
import { ClientWorkflowGraph } from '../types';

export const workflowListenerMiddleware = createListenerMiddleware();
const addWorkflowListener = workflowListenerMiddleware.startListening;

const METADATA_DELIMITER = '\n__END_STREAM_METADATA__\n';

export interface ClientWorkflowListenerConfig {
  workflowGraph: ClientWorkflowGraph;
  actionRelayEndpoint: string;
  isLite: boolean;
  /**
   * Dev-supplied factory that creates the worker. The `new URL(...)` must be a
   * literal inside the `new Worker(...)` call in the dev's own file so the
   * bundler can resolve it. Only needed if the graph has env: 'worker' nodes.
   */
  workerFactory?: () => Worker;
}

// ---------------------------------------------------------------------------
// Transport: server (fetch)
// ---------------------------------------------------------------------------

async function relayActionToServer(
  action: any,
  endpoint: string,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(action),
  });

  if (!response.ok || !response.body) {
    throw new Error((await response.text()) || 'Action relay failed');
  }

  return response.body;
}

// ---------------------------------------------------------------------------
// Transport: worker
// Correlated by nodeId ("new state machine per relayed message", same as
// "new state machine per fetch" on the server). cascadeId travels as payload
// only, since same-cascade parallelism (fan-out/fan-in) is supported.
// ---------------------------------------------------------------------------

function relayActionToWorker(
  worker: Worker,
  action: any,
  signal: AbortSignal,
  nodeId: string
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const onMessage = (event: MessageEvent) => {
        const msg = event.data;
        if (msg.nodeId !== nodeId) return; // worker is shared; filter to this call

        switch (msg.type) {
          case 'chunk':
            controller.enqueue(encoder.encode(msg.data));
            break;
          case 'done':
            controller.close();
            cleanup();
            break;
          case 'error':
            controller.error(new Error(msg.error));
            cleanup();
            break;
        }
      };

      const onAbort = () => {
        worker.postMessage({ type: 'abort', nodeId });
        controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        cleanup();
      };

      function cleanup() {
        worker.removeEventListener('message', onMessage);
        signal.removeEventListener('abort', onAbort);
      }

      worker.addEventListener('message', onMessage);
      signal.addEventListener('abort', onAbort);

      worker.postMessage({ type: 'action', nodeId, action });
    },

    cancel() {
      // consumer cancelled without an abort signal firing
      worker.postMessage({ type: 'abort', nodeId });
    },
  });
}

// ---------------------------------------------------------------------------
// Listener setup
// ---------------------------------------------------------------------------

export const setupWorkflowListeners = (config: ClientWorkflowListenerConfig) => {
  // Lazy worker singleton, scoped to this listener setup
  let worker: Worker | null = null;
  const getWorker = (): Worker => {
    if (!config.workerFactory) {
      throw new Error(
        "Node has env 'worker' but no workerFactory was provided to WorkflowProvider"
      );
    }
    if (!worker) {
      worker = config.workerFactory();
    }
    return worker;
  };

  addWorkflowListener({
    actionCreator: addActiveNode,
    effect: async (action, listenerApi) => {
      const { nodeId, nodeName, contextData } = action.payload;
      const { functionId } = action.meta;
      const nodeDefinition = config.workflowGraph[nodeName];
      const isLite = config.isLite;

      if (!nodeDefinition || nodeDefinition.isUINode) {
        return;
      }
      console.log(JSON.stringify(nodeName));
      console.log(JSON.stringify(nodeDefinition));

      if (contextData?.sentFromClient && !contextData?.handledTimeout) {
        const { cascadeId, userId, history, sentFromClient, ...remainingData } = contextData;

        const historyPayload = isLite
          ? (history?.slice(-1) ?? [])
          : [...(history ?? [])];

        await listenerApi.dispatch(
          updateContext(
            {
              [cascadeId]: {
                ...remainingData,
                history: historyPayload,
                status: 'completed',
              },
            },
            {
              functionId: functionId,
              cascadeId: cascadeId,
            }
          )
        );
      }

      try {
        const cascadeId = contextData?.cascadeId;

        const body: ReadableStream<Uint8Array> =
          nodeDefinition.env === 'worker'
            ? relayActionToWorker(getWorker(), action, listenerApi.signal, nodeId)
            : await relayActionToServer(action, config.actionRelayEndpoint, listenerApi.signal);

        await handleStreamingResponse(
          body,
          cascadeId,
          nodeId,
          listenerApi,
          action,
          isLite,
          config.workflowGraph
        );
      } catch (err: any) {
        if (err.name === 'AbortError') return;
        await listenerApi.dispatch(setError({ nodeId, error: err.message }));
        await listenerApi.dispatch(removeActiveNode({ nodeId, hasSpawns: false }));
      }
    },
  });
};

async function handleStreamingResponse(
  body: ReadableStream,
  cascadeId: string,
  nodeId: string,
  listenerApi: any,
  originalAction: any,
  isLite: boolean,
  workflowgraph: ClientWorkflowGraph
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let inMetadataMode = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      if (!inMetadataMode) {
        const delimiterIndex = buffer.indexOf(METADATA_DELIMITER);
        if (delimiterIndex !== -1) {
          const streamPart = buffer.substring(0, delimiterIndex);
          const metadataPart = buffer.substring(delimiterIndex + METADATA_DELIMITER.length);
          await processStreamChunks(streamPart, cascadeId, listenerApi);

          if (metadataPart.trim()) {
            try {
              const metadata = JSON.parse(metadataPart.trim());
              await handleFinalMetadata(metadata, nodeId, listenerApi, originalAction, isLite, workflowgraph);
            } catch (e) {
              console.error('Metadata parse error', e);
            }
          }
          inMetadataMode = true;
          break;
        }
        buffer = await processStreamChunks(buffer, cascadeId, listenerApi);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function processStreamChunks(text: string, cascadeId: string, listenerApi: any): Promise<string> {
  const lines = text.split('\n');
  const remaining = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim() || line.startsWith(':')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed.type === 'init') {
        await listenerApi.dispatch(
          updateContext({
            [parsed.cascadeId]: {
              history: [{ role: 'assistant' }],
              status: 'streaming',
            },
          })
        );
      } else if (parsed.type === 'sync') {
        await listenerApi.dispatch(
          updateContext({
            [parsed.cascadeId]: {
              history: parsed.history,
              status: 'completed',
            },
          })
        );
      } else if (parsed.type === 'ui_spawn') {
        await listenerApi.dispatch(
          addActiveNode({
            nodeId: `${parsed.nodeName}_${uuidv7()}`,
            nodeName: parsed.nodeName,
            contextData: parsed.contextData,
          })
        );
      } else {
        await listenerApi.dispatch(
          streamChunkReceived({
            cascadeId: parsed.cascadeId,
            identity: parsed.identity,
            value: parsed.value,
          })
        );
      }
    } catch (e) {
      console.error('Chunk parse error', e);
    }
  }
  return remaining;
}

async function handleFinalMetadata(
  metadata: any,
  nodeId: string,
  listenerApi: any,
  originalAction: any,
  isLite: boolean,
  workflowGraph: ClientWorkflowGraph
) {
  const currentFnId = originalAction.meta?.functionId ?? 0;
  const origin = originalAction.meta?.origin ?? 'server';
  const cascadeId = originalAction.payload.contextData?.cascadeId;

  const getSelectedContext = (context: any) => {
    if (!isLite) return context;
    const listenerState = listenerApi.getState().workflow.context[cascadeId];
    const listenerStateKeys = Object.keys(listenerState || {});
    const filteredContext = Object.fromEntries(
      Object.entries(context || {}).filter(([key]) => !listenerStateKeys.includes(key))
    );
    const history = listenerState.flatMap((item: any) => item.history || []);
    return { ...filteredContext, history, sentFromClient: true, handledTimeout: true };
  };

  const spawnEntries = metadata.spawns ? Object.entries(metadata.spawns) : [];
  const hasSpawns = spawnEntries.length > 0;

  if (hasSpawns) {
    spawnEntries.forEach(async ([name, context]: [string, any], idx: number) => {
      const selectedContext = getSelectedContext(context);

      await listenerApi.dispatch(
        addActiveNode(
          {
            nodeId: `${name}_${uuidv7()}_${idx}`,
            nodeName: name,
            parentTriggerId: nodeId,
            contextData: {
              ...selectedContext,
              cascadeId,
              userId:
                selectedContext?.userId ||
                originalAction.payload.contextData?.userId,
            },
          },
          {
            functionId: isLite ? 0 : currentFnId + 1 + idx,
            cascadeId,
            origin: undefined,
          }
        )
      );
    });
  }

  await listenerApi.dispatch(
    removeActiveNode(
      {
        nodeId,
        hasSpawns,
        fullOutput: metadata.updates,
      },
      {
        functionId: undefined,
        cascadeId,
        origin,
      }
    )
  );
}