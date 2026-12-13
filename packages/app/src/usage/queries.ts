import { useTranslation } from "react-i18next";
import { supportsUsageReports } from "@getpaseo/client/internal/daemon-client";
import { useCallback, useEffect, useMemo } from "react";
import { UsageReportChangedStatusPayloadSchema } from "@getpaseo/protocol/messages";
import {
  skipToken,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useShallow } from "zustand/shallow";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeConnectionStatuses,
  useHostsOnFirstConnection,
  useHostRuntimeIsConnected,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useUsageSetting } from "./setting";
import { usageCopy } from "./copy";
import {
  acknowledgeDeferredRefresh,
  applyPushedReport,
  markUsageRefreshFailure,
  nextUsagePollDelayMs,
  replaceReport,
  resolveAgentUsageView,
  resolveUsageRefresh,
  resolveUsageView,
  settleReports,
  type UsageHost,
  type UsageQueryState,
  type AgentUsageView,
  type UsageRefresh,
  upsertReport,
} from "./model";
import type { UsageReportEntry, UsageView } from "./types";

// The daemon caches each report for five minutes, so re-reading it is cheap.
// An explicit refresh passes `forceRefresh` to bypass that cache.
const REPORTS_STALE_TIME_MS = 60_000;
const REPORTS_REFETCH_INTERVAL_MS = 5 * 60_000;
// A failed report is asked for again this often; the daemon backs its own retries off from 30s.
const FAILED_REPORTS_REFETCH_INTERVAL_MS = 60_000;

/** Every report list of a host: its own and each agent's. */
function hostUsageQueryKey(serverId: string) {
  return ["usage", serverId] as const;
}

/**
 * A host's own reports. The key differs only by host, so it is read with `dataShape: "value"`:
 * a list shape keeps the previous key's data while the next one loads, which would show one host's
 * reports as another's.
 */
function usageReportsQueryKey(serverId: string) {
  return [...hostUsageQueryKey(serverId), "reports"] as const;
}

function agentUsageQueryKey(serverId: string, agentId: string, usageScopeKey: string | undefined) {
  return [...hostUsageQueryKey(serverId), "agent", agentId, usageScopeKey ?? null] as const;
}

export function useConnectionName(serverId: string | null, id: string | undefined) {
  const { entries } = useProvidersSnapshot(id ? serverId : null, {
    includeManaged: true,
    enabled: !!id,
  });
  const entry = entries?.find((item) => item.provider === id && item.managedConnection);
  const label = entry?.label || id;
  const engine = entry?.managedConnection?.provider;
  const provider = engine === "codex" ? "Codex" : "Claude Code";
  return { label, title: engine ? label + " · " + provider : label };
}

export interface ConnectionUsage {
  agentId: string;
  connectionId: string;
  checking?: boolean;
}

/** Only a committed provider on the focused pane can replace the host overview. */
export function useFocusedConnectionUsage(serverId: string | null): ConnectionUsage | null {
  return useSessionStore(
    useShallow((state) => {
      const session = serverId ? state.sessions[serverId] : undefined;
      const agentId = session?.focusedAgentId;
      const agent = agentId ? session?.agents.get(agentId) : undefined;
      return agentId && agent?.usageConnectionId
        ? {
            agentId,
            connectionId: agent.usageConnectionId,
            checking: agent.provider !== agent.usageConnectionId,
          }
        : null;
    }),
  );
}

export function useAgentUsageScope(serverId: string, agentId: string | undefined) {
  return useSessionStore(
    useShallow((state) => {
      const agent =
        agentId === undefined ? undefined : state.sessions[serverId]?.agents.get(agentId);
      return {
        usageScopeKey: agent?.usageScopeKey,
        connectionId: agent?.usageConnectionId,
        checking: Boolean(agent?.usageConnectionId && agent.provider !== agent.usageConnectionId),
      };
    }),
  );
}

function connectionUsageQueryKey(serverId: string, { agentId, connectionId }: ConnectionUsage) {
  return [...hostUsageQueryKey(serverId), "connection", agentId, connectionId] as const;
}

function requireClient(serverId: string) {
  const client = getHostRuntimeStore().getClient(serverId);
  if (!client) throw new Error(usageCopy.clientUnavailable);
  return client;
}

/**
 * Lists a host's reports, or one agent's, writing each into `queryKey` as it streams in so a slow
 * source never holds back the others. The finished list then replaces the streamed one, dropping
 * any report the host no longer has, but never a report refreshed while the list streamed.
 */
async function streamReports(input: {
  queryClient: QueryClient;
  queryKey: QueryKey;
  serverId: string;
  agentId?: string;
  expectedConnectionId?: string;
  forceRefresh?: boolean;
  /** Once aborted, reports still on their way are dropped instead of written. */
  signal?: AbortSignal;
}): Promise<UsageReportEntry[]> {
  const { queryClient, queryKey, serverId, agentId, forceRefresh = false, signal } = input;
  const client = requireClient(serverId);
  const features = client.getLastServerInfoMessage()?.features;
  const native = !input.expectedConnectionId;
  const excludeManaged = native && features?.separateManagedUsage === true;
  // COMPAT(separateManagedUsage): added after v0.21.3, remove after 2027-06-13.
  // Old fork hosts ignore excludeManaged. Never force a mixed list on those hosts.
  const legacy =
    native &&
    !excludeManaged &&
    (features?.usageConnectionLinks !== undefined || features?.managedUsageSources !== undefined);
  const visible = (entry: UsageReportEntry) => !legacy || !entry.sourceId.startsWith("managed.");
  const reportIds =
    legacy && !agentId && forceRefresh
      ? (await client.listUsageReports()).reports.filter(visible).map((entry) => entry.id)
      : undefined;
  const { reports } = await client.listUsageReports(
    {
      agentId,
      forceRefresh,
      expectedConnectionId: input.expectedConnectionId,
      excludeManaged: excludeManaged || undefined,
      reportIds,
    },
    (report) => {
      // A managed connection has exactly one report. Replace it atomically on relink.
      if (input.expectedConnectionId || !visible(report)) return;
      if (signal?.aborted) return;
      const entry = forceRefresh ? acknowledgeDeferredRefresh(report) : report;
      // A streamed report is not a loaded list: `dataUpdatedAt` stays where the last finished list
      // set it, 0 before the first, so the sidebar knows the first list is still loading.
      const { dataUpdatedAt = 0 } = queryClient.getQueryState(queryKey) ?? {};
      queryClient.setQueryData<UsageReportEntry[]>(
        queryKey,
        (current) => upsertReport(current, entry),
        { updatedAt: dataUpdatedAt },
      );
    },
  );
  const filtered = legacy ? reports.filter(visible) : reports;
  const normalized = forceRefresh ? filtered.map(acknowledgeDeferredRefresh) : filtered;
  if (!native) return normalized;
  return settleReports(queryClient.getQueryData<UsageReportEntry[]>(queryKey), normalized);
}

async function listReports(
  queryClient: QueryClient,
  serverId: string,
  forceRefresh = false,
): Promise<UsageReportEntry[]> {
  const queryKey = usageReportsQueryKey(serverId);
  const attempted = queryClient.getQueryData<UsageReportEntry[]>(queryKey) ?? [];
  try {
    return await streamReports({ queryClient, queryKey, serverId, forceRefresh });
  } catch (error) {
    recordUsageRefreshFailure(queryClient, queryKey, attempted);
    throw error;
  }
}

function recordUsageRefreshFailure(
  queryClient: QueryClient,
  queryKey: QueryKey,
  attempted: readonly UsageReportEntry[],
): void {
  const { dataUpdatedAt } = queryClient.getQueryState(queryKey) ?? {};
  queryClient.setQueryData<UsageReportEntry[]>(
    queryKey,
    (current) => markUsageRefreshFailure(current, attempted),
    { updatedAt: dataUpdatedAt },
  );
}

async function getReport(
  serverId: string,
  reportId: string,
  forceRefresh = false,
  agentId?: string,
): Promise<UsageReportEntry | null> {
  return (
    (
      await requireClient(serverId).listUsageReports(
        agentId === undefined ? { reportIds: [reportId], forceRefresh } : { agentId, forceRefresh },
      )
    ).reports.find((report) => report.id === reportId) ?? null
  );
}

/**
 * Applies the reports a host updates on its own (from live Claude or Codex rate-limit telemetry)
 * to every usage list of that host showing the account, so they move without a poll.
 */
function useLiveUsageReports(serverId: string | null, enabled: boolean, managed = false): void {
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId ?? "");
  const connected = useHostRuntimeIsConnected(serverId ?? "");
  // COMPAT(usageReportUpdates): added in v0.18.2, remove gate after 2027-05-27.
  // Older hosts reject the event name, so subscribe only once the host advertises it.
  const supported = useHostFeature(serverId, "usageReportUpdates");
  const supportsLinks = useHostFeature(serverId, "usageConnectionLinks");
  useEffect(() => {
    if (!serverId || !client || !supported || !enabled) return;
    if (!connected) {
      if (managed)
        void queryClient.resetQueries({ queryKey: [...hostUsageQueryKey(serverId), "connection"] });
      return;
    }
    const feed = client.observeEvents(
      supportsLinks && managed
        ? ["status.usage_report_changed", "status.usage_links_changed"]
        : ["status.usage_report_changed"],
    );
    feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "status") return;
        if (message.payload.status === "usage_links_changed") {
          void queryClient.resetQueries({
            queryKey: [...hostUsageQueryKey(serverId), "connection"],
          });
          return;
        }
        const parsed = UsageReportChangedStatusPayloadSchema.safeParse(message.payload);
        if (!parsed.success || parsed.data.report.sourceId.startsWith("managed.")) return;
        for (const query of queryClient
          .getQueryCache()
          .findAll({ queryKey: hostUsageQueryKey(serverId) })) {
          const current = query.state.data as UsageReportEntry[] | undefined;
          const next = applyPushedReport(current, parsed.data.report);
          if (!next || next === current) continue;
          // Preserve `dataUpdatedAt` so pushing one source never postpones the poll schedule
          // (or failed-report retry) of other sources in the same list.
          queryClient.setQueryData<UsageReportEntry[]>(query.queryKey, next, {
            updatedAt: query.state.dataUpdatedAt,
          });
        }
      },
    });
    return () => {
      void feed
        .release()
        .catch((error) => console.warn("[Usage] Failed to release the usage report feed", error));
    };
  }, [client, connected, enabled, managed, queryClient, serverId, supported, supportsLinks]);
}

function pollDelay(query: {
  state: { data: UsageReportEntry[] | undefined; dataUpdatedAt: number; errorUpdatedAt: number };
}): number {
  return nextUsagePollDelayMs({
    reports: query.state.data,
    updatedAt: Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt),
    now: Date.now(),
    intervalMs: REPORTS_REFETCH_INTERVAL_MS,
    errorIntervalMs: FAILED_REPORTS_REFETCH_INTERVAL_MS,
  });
}

function supportsUsage(session: SessionState | undefined): boolean {
  return supportsUsageReports(session?.serverInfo?.features);
}

async function refreshReports(queryClient: QueryClient, serverId: string): Promise<void> {
  await queryClient.fetchQuery({
    queryKey: usageReportsQueryKey(serverId),
    queryFn: () => listReports(queryClient, serverId, true),
    staleTime: 0,
  });
}

function toQueryState(query: {
  data: UsageReportEntry[] | undefined;
  error: unknown;
  isFetching: boolean;
}): UsageQueryState {
  return { data: query.data, error: query.error, isFetching: query.isFetching };
}

/** Usage reports for one host, as shown on its settings page. */
export function useHostUsage(serverId: string): { view: UsageView; refresh: () => void } {
  const setting = useUsageSetting(serverId);
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useSessionStore((state) => supportsUsage(state.sessions[serverId]));
  const query = useFetchQuery({
    queryKey: usageReportsQueryKey(serverId),
    queryFn: () => listReports(queryClient, serverId),
    enabled: isConnected && isSupported && setting.enabled,
    dataShape: "value",
    staleTimeMs: REPORTS_STALE_TIME_MS,
  });
  useLiveUsageReports(serverId, isConnected && isSupported && setting.enabled);
  const mutation = useMutation({
    mutationKey: [...usageReportsQueryKey(serverId), "refresh"],
    mutationFn: (hostId: string) => refreshReports(queryClient, hostId),
  });
  const { mutate, variables } = mutation;
  const refresh = useCallback(() => mutate(serverId), [mutate, serverId]);
  const { t } = useTranslation();
  const hostLabel = useHosts().find((host) => host.serverId === serverId)?.label ?? serverId;
  const view = resolveUsageView(
    {
      hostLabel,
      enabled: setting.ready ? setting.enabled : undefined,
      isConnected,
      supportsUsage: isSupported,
      query: toQueryState(query),
      refreshState: variables === serverId ? resolveUsageRefresh(mutation) : "idle",
    },
    t,
  );
  return { view, refresh };
}

const NO_REPORTS: UsageReportEntry[] = [];

interface UsageHostReportsInput {
  serverId: string | null;
  connection?: ConnectionUsage | null;
  shouldPoll?: boolean;
}

/**
 * A host's reports, with periodic refresh enabled only by the visible sidebar summary. `settled`
 * turns true once a report list has finished loading or failed, or there is none to load.
 */
export function useUsageHostReports({
  serverId,
  connection,
  shouldPoll = false,
}: UsageHostReportsInput): {
  reports: UsageReportEntry[];
  settled: boolean;
} {
  const setting = useUsageSetting(serverId);
  const queryClient = useQueryClient();
  const hostId = serverId ?? "";
  const connected = useHostRuntimeIsConnected(hostId);
  const checking = connection && (!connected || connection.checking);
  const queryKey = connection
    ? connectionUsageQueryKey(hostId, connection)
    : usageReportsQueryKey(hostId);
  const query = useFetchQuery({
    enabled: setting.enabled && !checking,
    queryKey,
    queryFn: serverId
      ? ({ signal }) =>
          connection
            ? streamReports({
                queryClient,
                queryKey,
                serverId,
                agentId: connection.agentId,
                expectedConnectionId: connection.connectionId,
                signal,
              })
            : listReports(queryClient, serverId)
      : skipToken,
    gcTime: connection ? 0 : undefined,
    dataShape: "value",
    staleTimeMs: REPORTS_STALE_TIME_MS,
    // Respect `staleTimeMs` instead of `useFetchQuery`'s `"always"` default so hiding and
    // reopening the sidebar does not trigger an extra fetch or reset `dataUpdatedAt`.
    refetchOnMount: true,
    // Re-read after every update of the reports, so the next poll is due five minutes after the
    // last one landed, however often the summary was hidden in between.
    refetchInterval: shouldPoll ? pollDelay : false,
  });
  useLiveUsageReports(serverId, setting.enabled, !!connection);
  if (serverId === null || !setting.ready || checking || (connection && query.error)) {
    return { reports: NO_REPORTS, settled: serverId === null };
  }
  if (!setting.enabled) return { reports: NO_REPORTS, settled: true };
  return {
    reports: query.data ?? NO_REPORTS,
    settled: query.dataUpdatedAt > 0 || query.errorUpdatedAt > 0,
  };
}

/**
 * The reports of the account an agent runs under, as its meter's tooltip or sheet shows them.
 * Fetched while either is mounted, so only while it is open. Kept in the cache between opens, so
 * the first frame of a reopen shows them while its own request refreshes them.
 */
export function useAgentUsage(serverId: string, agentId: string): AgentUsageView {
  const queryClient = useQueryClient();
  const canReport = useHostReportsUsage(serverId);
  const { usageScopeKey, connectionId, checking } = useAgentUsageScope(serverId, agentId);
  const queryKey = connectionId
    ? connectionUsageQueryKey(serverId, { agentId, connectionId })
    : agentUsageQueryKey(serverId, agentId, usageScopeKey);
  const query = useFetchQuery({
    queryKey,
    // Consuming the signal cancels the request when the details close, so a report still on its
    // way cannot land under a scope the agent has since left.
    queryFn: ({ signal }) =>
      streamReports({
        queryClient,
        queryKey,
        serverId,
        agentId,
        expectedConnectionId: connectionId,
        signal,
      }),
    enabled: canReport && !checking,
    // Another agent's reports never stand in while this one's load.
    dataShape: "value",
    // COMPAT(agentUsageScopeKey): added in v0.15.4, remove after 2027-05-09. Without the key,
    // an agent resumed under another login keeps its query, so its reports die with the details.
    gcTime: connectionId || usageScopeKey === undefined ? 0 : Infinity,
    // The daemon's errors (an unknown agent) do not heal on retry, and reopening the details
    // fetches again; retrying would hold the loading sentence for seconds instead.
    retry: false,
    staleTimeMs: REPORTS_STALE_TIME_MS,
  });
  useLiveUsageReports(serverId, canReport, !!connectionId);
  const { t } = useTranslation();
  if (connectionId && (checking || query.error || !canReport)) {
    return { kind: "error", message: t("providerUsage.checkingConnection") };
  }
  return resolveAgentUsageView({ canReport, query: toQueryState(query), connectionId }, t);
}

/** Whether a host is connected and reports usage, read without fetching anything. */
export function useHostReportsUsage(serverId: string): boolean {
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useSessionStore((state) => supportsUsage(state.sessions[serverId]));
  const setting = useUsageSetting(serverId);
  return isConnected && isSupported && setting.enabled;
}

/** Every host with whether it is connected and reports usage, in host order. */
export function useUsageHosts(): UsageHost[] {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const connectionStatuses = useHostRuntimeConnectionStatuses(serverIds);
  const firstConnecting = useHostsOnFirstConnection(serverIds);
  const supportedServerIds = useSessionStore(
    useShallow((state) => serverIds.filter((serverId) => supportsUsage(state.sessions[serverId]))),
  );
  const informedServerIds = useSessionStore(
    useShallow((state) => serverIds.filter((serverId) => state.sessions[serverId]?.serverInfo)),
  );
  return useMemo(
    () =>
      hosts.map((host) => {
        const status = connectionStatuses.get(host.serverId);
        const isConnected = status === "online";
        return {
          serverId: host.serverId,
          label: host.label,
          isConnected,
          isConnecting:
            firstConnecting.has(host.serverId) ||
            (isConnected && !informedServerIds.includes(host.serverId)),
          supportsUsage: supportedServerIds.includes(host.serverId),
        };
      }),
    [connectionStatuses, firstConnecting, hosts, informedServerIds, supportedServerIds],
  );
}

/**
 * Refreshes a host report, or the agent's session reports. The result replaces the card
 * in the requesting view. Host and agent views can use different logins of the same account.
 */
export function useReportRefresh(
  serverId: string,
  entry: UsageReportEntry,
  agentId?: string,
): { refresh: () => void; refreshState: UsageRefresh } {
  const queryClient = useQueryClient();
  const { usageScopeKey, connectionId } = useAgentUsageScope(serverId, agentId);
  const connection = agentId && connectionId ? { agentId, connectionId } : null;
  let queryKey: QueryKey = usageReportsQueryKey(serverId);
  const account = !agentId && entry.sourceId.startsWith("managed.");
  if (account) queryKey = managedAccountKey(serverId, entry.id);
  if (connection) queryKey = connectionUsageQueryKey(serverId, connection);
  else if (agentId !== undefined) queryKey = agentUsageQueryKey(serverId, agentId, usageScopeKey);
  const mutation = useMutation({
    mutationKey: [...queryKey, "refresh", entry.id],
    mutationFn: async (attempted: UsageReportEntry) => {
      if (!connection) return getReport(serverId, attempted.id, true, agentId);
      const { reports } = await requireClient(serverId).listUsageReports({
        agentId: connection.agentId,
        expectedConnectionId: connection.connectionId,
        forceRefresh: true,
      });
      return reports;
    },
    onSuccess: (report, attempted) => {
      if (Array.isArray(report)) {
        // A remote relink resets this query while the old HTTP request can still finish.
        queryClient.setQueryData<UsageReportEntry[]>(queryKey, (current) =>
          current?.[0] === attempted ? report.map(acknowledgeDeferredRefresh) : current,
        );
        return;
      }
      const next = report ? acknowledgeDeferredRefresh(report) : null;
      queryClient.setQueryData<UsageReportEntry[]>(queryKey, (reports) =>
        reports ? replaceReport(reports, attempted.id, next) : reports,
      );
    },
    onError: (_error, attempted) => recordUsageRefreshFailure(queryClient, queryKey, [attempted]),
  });
  const { mutate } = mutation;
  const refresh = useCallback(() => mutate(entry), [mutate, entry]);
  return { refresh, refreshState: resolveUsageRefresh(mutation) };
}

function managedAccountKey(serverId: string, reportId: string) {
  return [...hostUsageQueryKey(serverId), "account", reportId] as const;
}

/** Account library reads are always by ID, including after daemon restart. */
export function useManagedAccountReport(serverId: string, sourceId: string) {
  const id = `managed.${sourceId}:account`;
  return useFetchQuery({
    queryKey: managedAccountKey(serverId, id),
    staleTimeMs: 0,
    queryFn: async () =>
      (await requireClient(serverId).listUsageReports({ reportIds: [id] })).reports,
    dataShape: "value",
    gcTime: 0,
    retry: false,
  });
}
