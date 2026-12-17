import { configureStore, combineReducers, Middleware } from '@reduxjs/toolkit';
import { workflowSlice } from '@cascaide-ts/core';
import { createClientHydrationMiddleware } from '../middlewares/clientHydrationMiddleware';
import { createClientPersistenceMiddleware } from '../middlewares/clientPersistenceMiddleware';
import { ClientWorkflowGraph } from '@cascaide-ts/core';
import { setupWorkflowListeners, workflowListenerMiddleware } from '../middlewares/clientWorkflowListenerMiddleware';

const rootReducer = combineReducers({ workflow: workflowSlice.reducer });

export type RootState = ReturnType<typeof rootReducer>;
export type AppDispatch = ReturnType<typeof configureStore>['dispatch'];

export const createClientStore = (
  workflowGraph: ClientWorkflowGraph,
  actionRelayEndpoint: string,
  persistenceEndpoint?: string,
  extraMiddlewares: Middleware[] = [],
  workerFactory?: () => Worker
) => {
  const isLite = !persistenceEndpoint;

  setupWorkflowListeners({
    workflowGraph,
    actionRelayEndpoint,
    isLite,
    workerFactory,
  });

  const additionalMiddleware: Middleware[] = [];

  // Persistence and Hydration first
  if (persistenceEndpoint) {
    additionalMiddleware.push(
      createClientPersistenceMiddleware({ persistenceEndpoint }),
      createClientHydrationMiddleware({ persistenceEndpoint })
    );
  }

  additionalMiddleware.push(...extraMiddlewares);
  additionalMiddleware.push(workflowListenerMiddleware.middleware);

  return configureStore({
    reducer: rootReducer,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
      }).concat(additionalMiddleware),
    devTools: process.env.NODE_ENV !== 'production',
  });
};