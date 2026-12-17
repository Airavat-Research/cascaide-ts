# @cascaide-ts/worker

Cascaide is a fullstack agent runtime and AI orchestration framework in typescript.

`@cascaide-ts/worker` provides the Web Worker adapter for cascade executions, using `postMessage` as the transport instead of an HTTP stream, along with an `HttpPersistor` for persisting cascade state over HTTP.

## Installation

```bash
npm i @cascaide-ts/worker
```

## Example Use

```ts
import { createWorkerWorkflowHandler, HttpPersistor } from '@cascaide-ts/worker';
import { workflowGraph } from '@/graphs/workflow';

createWorkerWorkflowHandler({
  workflowGraph,
  persistor: new HttpPersistor('/api/persistence'),
});
```
