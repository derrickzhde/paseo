import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { UsageCard } from "./card";
import { useUsageDisplay } from "./display";
import { useAgentUsage, useAgentUsageScope, useConnectionName } from "./queries";
import { useUsageSetting } from "./setting";
import type { AgentUsageView } from "./model";
import type { UsageReportEntry } from "./types";

/**
 * The usage of the account an agent runs under, for its context window details: one card per
 * report in the user's card order, without pins. Nothing on hosts that cannot report usage, or for an
 * agent with no account to report.
 */
export function AgentUsage({
  serverId,
  agentId,
  refreshable,
  standalone = false,
}: {
  serverId: string;
  agentId: string;
  standalone?: boolean;
  /** Whether each card has a Refresh button; a surface that cannot be pressed hides it. */
  refreshable: boolean;
}) {
  const view = useAgentUsage(serverId, agentId);
  const { connectionId } = useAgentUsageScope(serverId, agentId);
  if (connectionId)
    return (
      <ManagedAgentUsage
        serverId={serverId}
        agentId={agentId}
        connectionId={connectionId}
        view={view}
        standalone={standalone}
        refreshable={refreshable}
      />
    );
  return (
    <AgentUsageContent
      serverId={serverId}
      agentId={agentId}
      view={view}
      standalone={standalone}
      refreshable={refreshable}
    />
  );
}

interface ContentProps {
  serverId: string;
  agentId: string;
  view: AgentUsageView;
  standalone: boolean;
  refreshable: boolean;
}

export function ManagedAgentUsage({
  connectionId,
  ...props
}: ContentProps & { connectionId: string }) {
  const { t } = useTranslation();
  const { label, title } = useConnectionName(props.serverId, connectionId);
  const usage = useUsageSetting(props.serverId);
  const { view } = props;
  const reports = view.kind === "ready" ? view.reports : [];
  const { display } = useUsageDisplay(reports);
  let body = <AgentUsageContent {...props} standalone />;
  if (usage.ready && !usage.enabled)
    body = <Text style={styles.message}>{t("providerUsage.accountsOff")}</Text>;
  else if (reports[0] && !display.isCardOn(reports[0]))
    body = <Text style={styles.message}>{t("providerUsage.allSourcesHidden")}</Text>;
  else if (view.kind === "unlinked")
    body = (
      <Text style={styles.message}>{t("providerUsage.linkMissing", { connection: label })}</Text>
    );
  return (
    <>
      {props.standalone ? null : <View style={styles.divider} />}
      <Text style={styles.title} testID="usage-connection-title">
        {title}
      </Text>
      {body}
    </>
  );
}

function AgentUsageContent({ view, serverId, agentId, standalone, refreshable }: ContentProps) {
  const { t } = useTranslation();
  if (view.kind === "none") return null;
  return (
    <>
      {standalone ? null : <View style={styles.divider} />}
      {view.kind === "ready" ? (
        <AgentUsageCards
          serverId={serverId}
          agentId={agentId}
          compact={!standalone}
          reports={view.reports}
          refreshable={refreshable}
        />
      ) : (
        <Text style={styles.message}>
          {view.kind === "loading" ? t("providerUsage.loading") : view.message}
        </Text>
      )}
    </>
  );
}

function AgentUsageCards({
  serverId,
  agentId,
  reports,
  compact,
  refreshable,
}: {
  serverId: string;
  agentId: string;
  reports: readonly UsageReportEntry[];
  compact: boolean;
  refreshable: boolean;
}) {
  const { display } = useUsageDisplay(reports);
  const arranged = useMemo(() => display.arrange(reports), [display, reports]);
  return arranged.map((entry) => (
    <UsageCard
      key={entry.id}
      serverId={serverId}
      agentId={agentId}
      entry={entry}
      display={display}
      compact={compact}
      pinnable={false}
      refreshable={refreshable}
    />
  ));
}

const styles = StyleSheet.create((theme) => ({
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: "600",
    marginBottom: theme.spacing[2],
  },
  divider: { height: 1, backgroundColor: theme.colors.border },
  message: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
