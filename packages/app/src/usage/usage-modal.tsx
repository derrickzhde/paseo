import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { AdaptiveModalSheet, SheetHeaderSubtitle } from "@/components/adaptive-modal-sheet";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { AgentUsage } from "./agent-usage";
import { UsageOptions } from "./options";
import { useFocusedConnectionUsage, useHostReportsUsage } from "./queries";
import { useHostUsageWithControls } from "./controls";
import { getHostPickerLabel } from "@/components/hosts/host-picker";
import {
  hasHostChoice,
  useActiveServerId,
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
  const active = useFocusedConnectionUsage(activeServerId === serverId ? serverId : null);
  const canReport = useHostReportsUsage(serverId ?? "");
  const hostSelection = useMemo(
    () => (serverId ? { serverId, hosts: connectedHosts, onSelect: select } : undefined),
    [connectedHosts, serverId, select],
  );
  const options = useMemo(
    () =>
      serverId && active ? (
        <UsageOptions key={serverId} serverId={serverId} hostSelection={hostSelection} />
      ) : null,
    [active, hostSelection, serverId],
  );
  if (!hostSelection || !serverId) {
    return (
      <UsageModalFrame {...props}>
        <UsageMessage text={t("providerUsage.noHosts")} />
      </UsageModalFrame>
    );
  }
  if (active && canReport) {
    const connection = t("providerUsage.currentConnection", { connection: active.connectionId });
    const subtitle = hasHostChoice(hostSelection)
      ? `${getHostPickerLabel(connectedHosts, serverId)} · ${connection}`
      : connection;
    return (
      <UsageModalFrame {...props} actions={options} subtitle={subtitle}>
        <View
          key={`${serverId}:${active.agentId}:${active.connectionId}`}
          testID={`usage-host-${serverId}`}
        >
          <AgentUsage serverId={serverId} agentId={active.agentId} refreshable standalone />
        </View>
      </UsageModalFrame>
    );
  }
  return <HostUsageModal {...props} hostSelection={hostSelection} />;
}

function HostUsageModal({
  hostSelection,
  ...props
}: UsageModalProps & { hostSelection: UsageHostSelection }) {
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
