import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ManagedUsageSource, ProviderConnection } from "@getpaseo/protocol/messages";
import {
  SettingsCard,
  SettingsDetailRow,
  SettingsRow,
  SettingsSwitch,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import {
  useActiveWorkspaceSelection,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { UsageCard } from "@/usage/card";
import { useUsageDisplay } from "@/usage/display";
import { useManagedAccountReport } from "@/usage/queries";
import { useUsageSetting } from "@/usage/setting";
import { openConnectionDraft } from "./connection-draft";
import { useProviderConfigActions } from "./provider-config";

export const PROVIDER_LABEL = { claude: "Claude Code", codex: "Codex" };

interface DetailProps {
  serverId: string;
  connection: ProviderConnection;
  account?: ManagedUsageSource;
  supportsAccounts: boolean;
  loading: boolean;
  failed: boolean;
  busy: boolean;
  onEdit: () => void;
  onChoose: () => void;
  onView: (source: ManagedUsageSource) => void;
  onTest: () => void;
  onRemove: () => void;
  onClose: () => void;
  onWorkspace: () => void;
}

export function ConnectionDetails(props: DetailProps) {
  const { serverId, connection, account, busy, onView, onClose, onWorkspace } = props;
  const { t } = useTranslation();
  const { config } = useDaemonConfig(serverId);
  const { setEnabled, togglingProviderId } = useProviderConfigActions(serverId);
  const enabled = config?.providers?.[connection.id]?.enabled ?? connection.enabled;
  const canLaunch = useSessionStore((state) =>
    state.sessions[serverId]?.serverInfo?.permissions?.includes("workspace.write"),
  );
  const active = useActiveWorkspaceSelection();
  const last = useLastWorkspaceSelection();
  const selection = active ?? last;
  const workspaceId = selection?.serverId === serverId ? selection.workspaceId : null;
  const cwd = useWorkspaceDirectory(serverId, workspaceId);
  const launch = useCallback(() => {
    if (!workspaceId || !cwd) {
      onWorkspace();
      return;
    }
    onClose();
    openConnectionDraft(serverId, workspaceId, cwd, connection.id, connection.models[0] ?? null);
  }, [serverId, workspaceId, cwd, connection, onClose, onWorkspace]);
  const toggle = useCallback(
    (next: boolean) => setEnabled(connection.id, next),
    [connection.id, setEnabled],
  );
  const view = useCallback(() => {
    if (account) onView(account);
  }, [account, onView]);
  let accountName = account?.label ?? t("providerUsage.accountsUnlinked");
  if (props.loading) accountName = t("common.loading");
  if (props.failed) accountName = t("common.actions.retry");
  const provider = PROVIDER_LABEL[connection.provider];
  return (
    <>
      <SettingsCard testID="provider-connection-details">
        <SettingsRow label={provider} hint={connection.baseUrl} />
        <SettingsRow label={t("settings.providerConnections.id")} hint={connection.id} />
        <SettingsRow
          label={t("settings.providerConnections.apiKey")}
          hint={t("settings.providerConnections.keySaved")}
        />
        <SettingsSwitch
          label={t("settings.providers.detail.enabled")}
          value={enabled}
          disabled={togglingProviderId !== null}
          onValueChange={toggle}
        />
        <SettingsDetailRow
          label={t("settings.providerConnections.edit")}
          onPress={props.onEdit}
          disabled={busy}
          testID="provider-connection-edit"
        />
      </SettingsCard>
      {props.supportsAccounts ? (
        <SettingsCard>
          <SettingsDetailRow
            label={t("providerUsage.accountTitle")}
            summary={accountName}
            hint={account?.endpoint}
            onPress={props.onChoose}
            disabled={props.loading || busy}
            testID="provider-connection-usage"
          />
          {account ? (
            <SettingsDetailRow
              label={t("providerUsage.accountsView")}
              onPress={view}
              testID="provider-connection-report"
            />
          ) : null}
        </SettingsCard>
      ) : (
        <Text style={styles.hint}>{t("providerUsage.updateHost")}</Text>
      )}
      {canLaunch ? (
        <Button disabled={!enabled || busy} onPress={launch} testID="provider-connection-launch">
          {t("shell.commandCenter.newAgent")}
        </Button>
      ) : null}
      <Button
        variant="outline"
        loading={busy}
        onPress={props.onTest}
        testID="provider-connection-test"
      >
        {t("settings.providerConnections.test")}
      </Button>
      <Button
        variant="ghost"
        disabled={busy}
        onPress={props.onRemove}
        testID="provider-connection-remove"
      >
        {t("settings.providerConnections.remove")}
      </Button>
    </>
  );
}

export function ConnectionWorkspaces({
  serverId,
  connection,
  onClose,
}: {
  serverId: string;
  connection: ProviderConnection;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const rows = Array.from(workspaces?.values() ?? []).filter(
    (w) => w.workspaceDirectory && !w.background,
  );
  const select = useCallback(
    (id: string, cwd: string) => {
      onClose();
      openConnectionDraft(serverId, id, cwd, connection.id, connection.models[0] ?? null);
    },
    [onClose, serverId, connection],
  );
  return (
    <SettingsCard>
      {rows.length === 0 ? (
        <SettingsRow label={t("settings.providerConnections.needWorkspace")} />
      ) : null}
      {rows.map((w) => (
        <WorkspaceChoice
          key={w.id}
          id={w.id}
          label={w.name || w.projectDisplayName}
          cwd={w.workspaceDirectory}
          onSelect={select}
        />
      ))}
    </SettingsCard>
  );
}

function WorkspaceChoice({
  id,
  label,
  cwd,
  onSelect,
}: {
  id: string;
  label: string;
  cwd: string;
  onSelect: (id: string, cwd: string) => void;
}) {
  const open = useCallback(() => onSelect(id, cwd), [onSelect, id, cwd]);
  return <SettingsDetailRow label={label} hint={cwd} onPress={open} />;
}

export function AccountReport({
  serverId,
  source,
}: {
  serverId: string;
  source: ManagedUsageSource;
}) {
  const { t } = useTranslation();
  const setting = useUsageSetting(serverId);
  if (!setting.ready) return <Text style={styles.hint}>{t("common.loading")}</Text>;
  if (!setting.enabled) return <Text style={styles.hint}>{t("providerUsage.accountsOff")}</Text>;
  return <SavedReport serverId={serverId} sourceId={source.id} />;
}

function SavedReport({ serverId, sourceId }: { serverId: string; sourceId: string }) {
  const { t } = useTranslation();
  const query = useManagedAccountReport(serverId, sourceId);
  const { display } = useUsageDisplay(query.data ?? []);
  const entry = query.data?.[0];
  if (!entry)
    return (
      <Text style={styles.hint}>
        {t(query.isPending ? "common.loading" : "providerUsage.apiSourcesError")}
      </Text>
    );
  return (
    <UsageCard serverId={serverId} entry={entry} display={display} refreshable pinnable={false} />
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
