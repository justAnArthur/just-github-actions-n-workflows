import { setTimeout as sleep } from "node:timers/promises"

export interface DokployCompose {
  composeId: string
  name: string
  appName: string
  env?: string | null
  composeFile?: string | null
  sourceType?: string
  serverId?: string | null
}

// environment.one lists composes without appName/env; read compose.one for those
export type DokployComposeSummary = Pick<DokployCompose, "composeId" | "name">

export interface DokployEnvironment {
  environmentId: string
  name: string
  compose: DokployComposeSummary[]
}

export type DeploymentStatus = "running" | "done" | "error" | (string & {})

export interface DokployDeployment {
  deploymentId: string
  status: DeploymentStatus
  createdAt: string
  title?: string | null
  description?: string | null
}

export interface CreateComposeInput {
  name: string
  appName: string
  environmentId: string
  description?: string
  serverId?: string
}

export type UpdateComposeInput = { composeId: string } & Partial<{
  env: string
  composeFile: string
  sourceType: "raw" | (string & {})
  autoDeploy: boolean
  description: string
}>

export type DokployClient = ReturnType<typeof createDokployClient>

const BODY_LIMIT = 500

export function createDokployClient(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch) {
  const root = baseUrl.replace(/\/+$/, "")

  async function call<T>(method: "GET" | "POST", procedure: string, params: Record<string, unknown>): Promise<T> {
    const path = `/api/${procedure}`
    let url = root + path
    const init: RequestInit = { method, headers: { "x-api-key": apiKey, "content-type": "application/json" } }

    if (method === "GET") {
      url += `?${new URLSearchParams(params as Record<string, string>)}`
    } else {
      init.body = JSON.stringify(params)
    }

    const response = await fetchImpl(url, init)
    const text = await response.text()
    if (!response.ok) {
      const body = text.length > BODY_LIMIT ? `${text.slice(0, BODY_LIMIT)}…` : text
      throw new Error(`dokploy ${method} ${path} failed with HTTP ${response.status}: ${body}`)
    }
    return (text ? JSON.parse(text) : undefined) as T
  }

  return {
    getEnvironment: (environmentId: string) =>
      call<DokployEnvironment>("GET", "environment.one", { environmentId }),
    getCompose: (composeId: string) =>
      call<DokployCompose>("GET", "compose.one", { composeId }),
    createCompose: (input: CreateComposeInput) =>
      call<DokployCompose>("POST", "compose.create", { ...input, composeType: "docker-compose" }),
    updateCompose: (input: UpdateComposeInput) =>
      call<unknown>("POST", "compose.update", input),
    deployCompose: (composeId: string, title?: string, description?: string) =>
      call<unknown>("POST", "compose.deploy", { composeId, title, description }),
    deleteCompose: (composeId: string, deleteVolumes: boolean) =>
      call<unknown>("POST", "compose.delete", { composeId, deleteVolumes }),
    listDeployments: (composeId: string) =>
      call<DokployDeployment[]>("GET", "deployment.allByCompose", { composeId })
  }
}

export async function findComposeByName(
  client: Pick<DokployClient, "getEnvironment">,
  environmentId: string,
  name: string
): Promise<DokployComposeSummary | undefined> {
  const environment = await client.getEnvironment(environmentId)
  return environment.compose.find((compose) => compose.name === name)
}

export interface WaitOptions {
  timeoutMs: number
  intervalMs?: number
}

// `description` is the one given to deployCompose, unique to that deploy.
// the failed deployment rides along as `cause` so callers can still report its id and status
export async function waitForDeployment(
  client: Pick<DokployClient, "listDeployments">,
  composeId: string,
  description: string,
  { timeoutMs, intervalMs = 5_000 }: WaitOptions
): Promise<DokployDeployment> {
  const deadline = Date.now() + timeoutMs
  let deploymentId: string | undefined

  while (true) {
    const deployments = await client.listDeployments(composeId)
    // dokploy rewrites the description of a git-sourced compose's deployment when it finishes,
    // so it is followed by id once seen
    const found = deployments.find((d) => deploymentId ? d.deploymentId === deploymentId : d.description === description)
    deploymentId ??= found?.deploymentId
    if (found?.status === "done") return found
    if (found?.status === "error" || found?.status === "cancelled") {
      throw new Error(`dokploy deployment ${found.deploymentId} of compose ${composeId} ended with status "${found.status}"`, { cause: found })
    }

    // until it is seen, poll often enough to catch it before that rewrite
    const pause = deploymentId ? intervalMs : Math.min(intervalMs, 1_000)
    if (Date.now() + pause > deadline) {
      const state = found ? `deployment ${found.deploymentId} still "${found.status}"` : `no deployment described "${description}" listed`
      throw new Error(`timed out after ${Math.round(timeoutMs / 1000)}s waiting for compose ${composeId}: ${state}`, { cause: found })
    }
    await sleep(pause)
  }
}
