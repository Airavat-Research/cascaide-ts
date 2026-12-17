import { CascadePersistence } from "@cascaide-ts/core";
import { ClaimRequest, ClaimResponse, WorkflowContext } from '@cascaide-ts/core'

export class HttpPersistor implements CascadePersistence {
  constructor(private endpoint: string) {}

  private async call<T>(action: string, body: object): Promise<T> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...body }),
    });
    if (!res.ok) throw new Error(`Persistence '${action}' failed: ${res.status}`);
    return res.json();
  }

  claimNodeExecution = (p: ClaimRequest) => this.call<ClaimResponse>('claim', p);
  finalizeNodeExecution = (p: Parameters<CascadePersistence['finalizeNodeExecution']>[0]) =>
    this.call<{ status: string }>('finalize', p);
  markExecutionFailed = (nodeInstanceId: string, cascadeId: string, error: string) =>
    this.call<{ status: string }>('error', { nodeInstanceId, cascadeId, error });
  recordContextEvents = (p: Parameters<CascadePersistence['recordContextEvents']>[0]) =>
    this.call<{ status: string }>('context', p);
  hydrateCascadeContext = (cascadeId: string, upToFunctionId: number, ui?: boolean) =>
    this.call<WorkflowContext>('hydrate', { cascadeId, functionId: upToFunctionId, ui });
  forkCascadeWithContext = (p: Parameters<CascadePersistence['forkCascadeWithContext']>[0]) =>
    this.call<{ newCascadeId: string; status: string; context: WorkflowContext }>('forkAndHydrate', p);
}