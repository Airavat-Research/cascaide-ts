"use client"

import { ClientWorkflowGraph, addActiveNode, updateContext, createClientStore } from '@cascaide-ts/core'
import React, { useRef } from 'react';
import { Provider} from 'react-redux';
import { Middleware } from '@reduxjs/toolkit';


export type ClientWorkflowConfig = {
  clientWorkflowGraph: ClientWorkflowGraph;
  uiComponentRegistry: { [key: string]: React.ComponentType<any> };
};

export const ReactWorkflowContext = React.createContext<ClientWorkflowConfig | null>(null);

export function WorkflowProvider({
  children,
  initialNodeId,
  initialNodeName,
  initialContext = {},
  config,
  actionRelayEndpoint,
  persistenceEndpoint,
  extraMiddlewares = [],
  workerFactory,
}: {
  children: React.ReactNode;
  initialNodeId: string;
  initialNodeName: string;
  initialContext?: any;
  config: ClientWorkflowConfig;
  actionRelayEndpoint: string;
  persistenceEndpoint?: string;
  extraMiddlewares?: Middleware[];
  /** Creates the worker for env: 'worker' nodes. Omit if you have none. */
  workerFactory?: () => Worker;
}) {
  const storeRef = useRef<ReturnType<typeof createClientStore> | null>(null);

  if (!storeRef.current) {
    storeRef.current = createClientStore(
      config.clientWorkflowGraph,
      actionRelayEndpoint,
      persistenceEndpoint,
      extraMiddlewares,
      workerFactory
    );

    storeRef.current.dispatch(updateContext(initialContext));
    storeRef.current.dispatch(addActiveNode({ nodeId: initialNodeId, nodeName: initialNodeName }));
  }

  return (
    <Provider store={storeRef.current}>
      <ReactWorkflowContext.Provider value={config}>
        {children}
      </ReactWorkflowContext.Provider>
    </Provider>
  );
}