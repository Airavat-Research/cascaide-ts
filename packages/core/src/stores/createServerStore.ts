import { configureStore, createListenerMiddleware, Middleware } from '@reduxjs/toolkit';
import workflowReducer from '../workflowSlice';
import { createPersistenceMiddleware } from '../middlewares/serverPersistenceMiddleware';
import { createHydrationMiddleware } from '../middlewares/serverHydrationMiddleware';

import { CascadePersistence } from '../persistence';


export const createServerStore = (
  persistor?: CascadePersistence,
  extraMiddlewares: Middleware[] = [],
  env: 'server' | 'worker' = 'server'
) => {
  const serverListenerMiddleware = createListenerMiddleware();

  const middlewares: Middleware[] = [];

  // Persistence and Hydration run first
  if (persistor) {
    middlewares.push(
      createPersistenceMiddleware(persistor, env),
      createHydrationMiddleware(persistor, env)
    );
  }


  middlewares.push(...extraMiddlewares);

  middlewares.push(serverListenerMiddleware.middleware);

  const store = configureStore({
    reducer: {
      workflow: workflowReducer,
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false, // risky - future TODO for non serializables (maybe)
      }).concat(middlewares),
    devTools: process.env.NODE_ENV !== 'production',
  });

  return { store, serverListener: serverListenerMiddleware };
};