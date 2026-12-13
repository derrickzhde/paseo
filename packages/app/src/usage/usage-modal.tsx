import { useMemo, useState, useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { AdaptiveModalSheet, SheetHeaderSubtitle } from "@/components/adaptive-modal-sheet";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { ProviderConnectionsSheet } from "@/provider-settings/internal/provider-connections-sheet";
import { ManagedAgentUsage } from "./agent-usage";
import { UsageOptions } from "./options";
import { useFocusedConnectionUsage, useAgentUsage, type ConnectionUsage } from "./queries";
import { useHostUsageWithControls } from "./controls";
import { getHostPickerLabel } from "@/components/hosts/host-picker";
import {
  useActiveServerId,
  hasHostChoice,
  useUsageHostSelection,
  type UsageHostSelection,
} from "./hosts";
import { UsageBody, UsageMessage } from "./usage-section";

interface UsageModalProps {
  visible: boolean;
  onClose: () => void;
  onDismiss: () => void;
}

/**
 * Usage over the current screen: a dialog on wide layouts, a bottom sheet on compact ones. It
 * follows a focused managed agent on this host. The full host view keeps its own pins and refresh action.
 */
export function UsageModal(props: UsageModalProps) {
  const { t } = useTranslation();
  const { serverId, connectedHosts, select } = useUsageHostSelection();
  const activeServerId = useActiveServerId();
  const active = useFocusedConnectionUsage(activeServerId);
  const hostSelection = useMemo(
    () => (serverId ? { serverId, hosts: connectedHosts, onSelect: select } : undefined),
    [connectedHosts, serverId, select],
  );
  if (!hostSelection || !serverId) {
    return (
      <UsageModalFrame {...props}>
        <UsageMessage text={t("providerUsage.noHosts")} />
      </UsageModalFrame>
    );
  }
  if (active && activeServerId === serverId) {
    return (
      <ConnectionUsageModal
        key={serverId + ":" + active.agentId + ":" + active.connectionId}
        {...props}
        active={active}
        hostSelection={hostSelection}
      />
    );
  }
  return (
    <HostUsageModal
      {...props}
      hostSelection={hostSelection}
      returnHost={active ? activeServerId : null}
    />
  );
}

function ConnectionUsageModal({
  active,
  hostSelection,
  ...props
}: UsageModalProps & { active: ConnectionUsage; hostSelection: UsageHostSelection }) {
  const { t } = useTranslation();
  const { serverId } = hostSelection;
  const view = useAgentUsage(serverId, active.agentId);
  const canManage = useHostFeature(serverId, "providerConnections");
  const canLink = useHostFeature(serverId, "managedUsageSources");
  const [page, setPage] = useState<"accounts" | "details" | null>(null);
  const close = useCallback(() => setPage(null), []);
  const link = view.kind === "unlinked" && canLink;
  const manage = useCallback(() => setPage(link ? "accounts" : "details"), [link]);
  const reports = view.kind === "ready" ? view.reports : undefined;
  const options = useMemo(
    () => (
      <UsageOptions
        key={serverId}
        serverId={serverId}
        hostSelection={hostSelection}
        reports={reports}
      />
    ),
    [hostSelection, serverId, reports],
  );
  if (page && canManage && !active.checking && props.visible)
    return (
      <ProviderConnectionsSheet
        serverId={serverId}
        initialPage={page}
        initialConnectionId={active.connectionId}
        onLaunch={props.onClose}
        onClose={close}
        visible
      />
    );
  return (
    <UsageModalFrame
      {...props}
      actions={options}
      subtitle={getHostPickerLabel(hostSelection.hosts, serverId)}
    >
      <View testID={`usage-host-${serverId}`}>
        <ManagedAgentUsage
          serverId={serverId}
          agentId={active.agentId}
          connectionId={active.connectionId}
          view={view}
          standalone
          refreshable
        />
        {canManage && !active.checking ? (
          <Button
            variant={link ? "default" : "ghost"}
            onPress={manage}
            testID="usage-manage-connection"
          >
            {t(link ? "providerUsage.linkAccount" : "providerUsage.manageConnection")}
          </Button>
        ) : null}
      </View>
    </UsageModalFrame>
  );
}

function HostUsageModal({
  hostSelection,
  returnHost,
  ...props
}: UsageModalProps & { hostSelection: UsageHostSelection; returnHost: string | null }) {
  const { t } = useTranslation();
  const back = useCallback(() => {
    if (returnHost) hostSelection.onSelect(returnHost);
  }, [hostSelection, returnHost]);
  const { serverId } = hostSelection;
  const { view, display, refresh, controls, openOptions } = useHostUsageWithControls(hostSelection);
  const hostLabel = hasHostChoice(hostSelection)
    ? getHostPickerLabel(hostSelection.hosts, hostSelection.serverId)
    : undefined;
  return (
    <UsageModalFrame {...props} actions={controls} subtitle={hostLabel}>
      {/* Keyed by host so state the cards hold, such as a refresh in flight, never shows on another
        host's cards. The frame is not keyed: remounting it would dismiss a compact sheet, and Usage
        with it. */}
      <View key={serverId} testID={`usage-host-${serverId}`}>
        {returnHost && hostSelection.hosts.some((host) => host.serverId === returnHost) ? (
          <Button variant="ghost" onPress={back}>
            {t("providerUsage.returnHost", {
              name: getHostPickerLabel(hostSelection.hosts, returnHost),
            })}
          </Button>
        ) : null}
        <UsageBody
          serverId={serverId}
          view={view}
          display={display}
          onRefresh={refresh}
          onOpenSources={openOptions}
        />
      </View>
    </UsageModalFrame>
  );
}

function UsageModalFrame({
  visible,
  onClose,
  onDismiss,
  actions,
  subtitle,
  children,
}: UsageModalProps & { actions?: ReactNode; subtitle?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const title = t(builtinSidebarNavLabelKey("usage"));
  const header = useMemo(
    () => ({
      title,
      titleTestID: "usage-modal-title",
      subtitle: subtitle ? (
        <SheetHeaderSubtitle text={subtitle} testID="usage-modal-host" />
      ) : undefined,
      actions,
    }),
    [actions, subtitle, title],
  );
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      desktopMaxWidth={640}
      contextBridge={null}
      testID="usage-modal"
    >
      <View testID="usage-modal-body">{children}</View>
    </AdaptiveModalSheet>
  );
}
