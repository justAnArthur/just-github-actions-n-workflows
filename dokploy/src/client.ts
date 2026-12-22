import { setTimeout as sleep } from "node:timers/promises"

export interface DokployCompose {
  composeId: string
  name: string
  appName: string
  env?: string | null
  composeFile?: string | null
  // what a deploy runs, after `docker`
  command?: string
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

export interface DokployContainer {
  containerId: string
  name: string
  state: string
  // docker's status text, health included
  status: string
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
  // whether dokploy writes the env to a .env beside the compose file
  createEnvFile: boolean
  composeFile: string
  sourceType: "raw" | (string & {})
  autoDeploy: boolean
  description: string
  // replaces everything after `docker` when deploying, "" restores dokploy's own; dokploy refuses
  // shell control characters only once the deployment runs
  command: string
}>

export interface ReadLogsInput {
  composeId: string
  containerId: string
  // 1 to 10000 lines, dokploy's default is 100
  tail?: number
  // "all" or a number with s, m, h or d
  since?: string
}

export type DokployClient = ReturnType<typeof createDokployClient>

const BODY_LIMIT = 500

export function createDokployClient(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch) {
  const root = baseUrl.replace(/\/+$/, "")

  async function call<T>(method: "GET" | "POST", procedure: string, params: object = {}, signal?: AbortSignal): Promise<T> {
    const path = `/api/${procedure}`
    let url = root + path
    const init: RequestInit = { method, headers: { "x-api-key": apiKey, "content-type": "application/json" }, signal }

    if (method === "GET") {
      const given = Object.entries(params).filter(([, value]) => value !== undefined)
      if (given.length) url += `?${new URLSearchParams(given.map(([key, value]) => [key, String(value)]))}`
    } else {
      init.body = JSON.stringify(params)
    }

    const response = await fetchImpl(url, init)
    const text = await response.text()
    if (!response.ok) {
      const body = "env" in params ? "(answer withheld, the request carried the env)"
        : text.length > BODY_LIMIT ? `${text.slice(0, BODY_LIMIT)}…` : text
      throw new Error(`dokploy ${method} ${path} failed with HTTP ${response.status}: ${body}`)
    }
    if (!text) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      // a parse error quotes its input, and answers hold the env
      throw new Error(`dokploy ${method} ${path} answered HTTP ${response.status} with a body that is not JSON`)
    }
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
    listDeployments: (composeId: string, signal?: AbortSignal) =>
      call<DokployDeployment[]>("GET", "deployment.allByCompose", { composeId }, signal),
    // timestamped lines of one container of the compose; dokploy cuts a very large answer without saying so
    readLogs: (input: ReadLogsInput) =>
      call<string>("GET", "compose.readLogs", input),
    // dokploy answers "" for a log that is missing or unreadable, too
    readDeploymentLogs: (deploymentId: string, tail?: number) =>
      call<string>("GET", "deployment.readLogs", { deploymentId, tail }),
    removeDeployment: (deploymentId: string) =>
      call<unknown>("POST", "deployment.removeDeployment", { deploymentId }),
    // the containers of the compose project `appName`. dokploy answers [] when its own docker call
    // fails, so an empty list does not prove there are none: the caller decides what it means
    listContainers: (appName: string, serverId?: string) =>
      call<DokployContainer[]>("GET", "docker.getContainersByAppNameMatch", { appName, appType: "docker-compose", serverId }),
    version: () =>
      call<string>("GET", "settings.getDokployVersion")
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

export interface StartedDeployment {
  // the one given to deployCompose, unique to that deploy
  description: string
  // the ids listDeployments gave before that deploy
  idsBefore: string[]
}

export class DeploymentTimeoutError extends Error {}

// the failed or unfinished deployment rides along as `cause` so callers can still report its id and status
export async function waitForDeployment(
  client: Pick<DokployClient, "listDeployments">,
  composeId: string,
  { description, idsBefore }: StartedDeployment,
  { timeoutMs, intervalMs = 5_000 }: WaitOptions
): Promise<DokployDeployment> {
  const deadline = Date.now() + timeoutMs
  const before = new Set(idsBefore)
  let deploymentId: string | undefined
  let found: DokployDeployment | undefined
  let endedBefore = ""

  const timedOut = () => {
    const state = !deploymentId ? `no deployment described "${description}" started`
      : found ? `deployment ${deploymentId} still "${found.status}"`
      : `deployment ${deploymentId} is no longer listed`
    return new DeploymentTimeoutError(`timed out after ${Math.round(timeoutMs / 1000)}s waiting for compose ${composeId}: ${state}`, { cause: found })
  }

  while (true) {
    const signal = AbortSignal.timeout(Math.max(0, Math.ceil(deadline - Date.now())))
    const deployments = await client.listDeployments(composeId, signal).catch((error) => {
      throw signal.aborted ? timedOut() : error
    })
    // followed by id once seen, as dokploy may rewrite its description
    found = deployments.find((d) => deploymentId ? d.deploymentId === deploymentId : d.description === description)
    deploymentId ??= found?.deploymentId
    if (found?.status === "done") return found
    if (found?.status === "error" || found?.status === "cancelled") {
      throw new Error(`dokploy deployment ${found.deploymentId} of compose ${composeId} ended with status "${found.status}"`, { cause: found })
    }

    if (!deploymentId) {
      // dokploy writes "Commit: <hash>" over the description of a git-sourced deployment when it
      // finishes, so one of these may be ours; any other description shows it is not
      const rewritten = deployments.filter((d) => !before.has(d.deploymentId) && d.status !== "running" && d.description?.startsWith("Commit: "))
      const ended = rewritten.map((d) => `${d.deploymentId} (${d.status})`).join(", ")
      // one poll can fall between somebody else's deployment ending and ours being listed
      if (ended && ended === endedBefore) {
        throw new Error(`compose ${composeId} lists no deployment described "${description}", but new ones ended: ${ended}. ` +
          "dokploy replaces the description of git-sourced deployments, so ours can't be told from somebody else's")
      }
      endedBefore = ended
    }

    // until it is seen, poll often enough to catch it before that rewrite
    const pause = deploymentId ? intervalMs : Math.min(intervalMs, 1_000)
    if (Date.now() + pause > deadline) throw timedOut()
    await sleep(pause)
  }
}
