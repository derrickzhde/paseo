import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useCallback, useMemo } from "react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
  type MenuPageDefinition,
} from "@/components/ui/dropdown-menu";
import { HostMenuItem } from "@/components/hosts/host-menu-item";
import { getHostPickerLabel } from "@/components/hosts/host-picker";
import { Icon } from "@/components/ui/icon";
import { useIconButtonChromeGlyphSize } from "@/components/ui/icon-button-chrome";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useIsCompactFormFactor } from "@/constants/layout";
import { MenuSettingsRows, SettingsRow, SettingsSwitch } from "@/components/settings";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { Alert } from "@/components/ui/alert";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { formatUsageSourceName } from "./format";
import { useUsageSetting } from "./setting";
import { useUsageSurface } from "./queries";
import { useUsageDisplay, type UsageDisplay } from "./display";
import { useUsageInSidebar } from "./in-sidebar";
import { hasHostChoice, type UsageHostSelection } from "./hosts";
import type { UsageDisplayAs } from "./preferences";
import { UsageSourceIcon } from "./source-icon";
import type { UsageReportEntry } from "./types";
import { useHostFeature } from "@/runtime/host-features";
import { ApiSourcesPage } from "./api-sources";
import { ConnectionLinksPage } from "./connection-links";

const addSourceIcon = <Icon name="plus" size="sm" tone="muted" />;

const HOST_PAGE = "host";
const SOURCES_PAGE = "sources";
const ADD_API_SOURCE_PAGE = "add-api-source";
const API_SOURCES_PAGE = "api-sources";
const CONNECTION_LINKS_PAGE = "connection-links";

/** Which host the API source and connection link pages manage, if any. */
function useUsageManagement(serverId: string | null, usageEnabled: boolean) {
  // Adding a source belongs to the host, even when a direct chat keeps its reports separate.
  const canAddApiSource = useHostFeature(serverId, "managedUsageSources") && usageEnabled;
  const managementHost = useUsageSurface(serverId) === "direct" ? null : serverId;
  const linksHost = useHostFeature(managementHost, "usageConnectionLinks") ? managementHost : null;
  return { canAddApiSource, managementHost, linksHost };
}

/**
 * The shared usage preferences, opened from a cog as a popover or compact sheet. Host and Sources
 * open as pages of the same surface, so a compact sheet never opens a second sheet over it.
 */
export function UsageOptions({
  serverId,
  hostSelection,
  reports = [],
  display: providedDisplay,
  open,
  onOpenChange,
}: {
  serverId: string | null;
  hostSelection?: UsageHostSelection;
  reports?: readonly UsageReportEntry[];
  display?: UsageDisplay;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const setting = useUsageSetting(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const hostLabel = useHosts().find((host) => host.serverId === serverId)?.label ?? serverId;
  const { t } = useTranslation();
  const displayAsOptions: SegmentedControlOption<UsageDisplayAs>[] = [
    { value: "used", label: t("providerUsage.displayUsed"), testID: "usage-display-used" },
    {
      value: "remaining",
      label: t("providerUsage.displayRemaining"),
      testID: "usage-display-remaining",
    },
  ];
  const compact = useIsCompactFormFactor();
  const glyphSize = useIconButtonChromeGlyphSize("small", compact);
  const fallbackDisplay = useUsageDisplay(providedDisplay ? [] : reports).display;
  const display = providedDisplay ?? fallbackDisplay;
  const { inSidebar, setInSidebar } = useUsageInSidebar();
  const hostChoice = hasHostChoice(hostSelection) ? hostSelection : null;
  const { canAddApiSource, managementHost, linksHost } = useUsageManagement(
    serverId,
    setting.enabled,
  );

  const arrangedReports = useMemo(() => display.arrange(reports), [display, reports]);
  const showSources = arrangedReports.length > 0 || canAddApiSource;
  const sourceCount = useMemo(() => {
    if (arrangedReports.length === 0) return undefined;
    const shown = arrangedReports.filter((entry) => display.isCardOn(entry)).length;
    return t("providerUsage.sourcesCount", { shown, total: arrangedReports.length });
  }, [arrangedReports, display, t]);
  const pages = useMemo<MenuPageDefinition[] | undefined>(() => {
    const definitions: MenuPageDefinition[] = [];
    if (hostChoice) {
      definitions.push({
        id: HOST_PAGE,
        title: t("providerUsage.host"),
        content: <UsageHostPage hostSelection={hostChoice} />,
      });
    }
    if (showSources) {
      definitions.push({
        id: SOURCES_PAGE,
        // With only the add action, hovering here must not replace an open API source draft.
        hoverIntent: arrangedReports.length > 0,
        title: t("providerUsage.sources"),
        content: (
          <UsageSourcesPage
            reports={arrangedReports}
            display={display}
            canAddApiSource={canAddApiSource}
          />
        ),
      });
    }
    if (serverId && canAddApiSource)
      definitions.push({
        id: ADD_API_SOURCE_PAGE,
        hoverIntent: false,
        scrollable: true,
        title: t("providerUsage.addApiSource"),
        content: <ApiSourcesPage key={serverId} serverId={serverId} addOnly />,
      });
    if (managementHost)
      definitions.push({
        id: API_SOURCES_PAGE,
        hoverIntent: false,
        scrollable: true,
        title: t("providerUsage.apiSources"),
        content: <ApiSourcesPage key={managementHost} serverId={managementHost} />,
      });
    if (linksHost)
      definitions.push({
        id: CONNECTION_LINKS_PAGE,
        hoverIntent: false,
        scrollable: true,
        title: t("providerUsage.connectionLinks"),
        content: <ConnectionLinksPage key={linksHost} serverId={linksHost} />,
      });
    return definitions.length > 0 ? definitions : undefined;
  }, [
    arrangedReports,
    canAddApiSource,
    display,
    hostChoice,
    linksHost,
    managementHost,
    serverId,
    showSources,
    t,
  ]);
  const hasSubTriggers = Boolean(pages?.length);
  return (
    <DropdownMenu compactMode="sheet" open={open} onOpenChange={onOpenChange}>
      <ToolbarButton
        kind="menu"
        label={t("providerUsage.options")}
        compact={compact}
        testID="usage-options-menu"
      >
        <Icon name="settings" bareSize={glyphSize} />
      </ToolbarButton>
      <DropdownMenuContent
        align="end"
        width={340}
        sheetTitle={t("providerUsage.options")}
        pages={pages}
        testID="usage-options-surface"
      >
        {hostChoice ? (
          <DropdownMenuSubTrigger
            id={HOST_PAGE}
            value={getHostPickerLabel(hostChoice.hosts, hostChoice.serverId)}
            testID="usage-options-host"
          >
            {t("providerUsage.host")}
          </DropdownMenuSubTrigger>
        ) : null}
        {showSources ? (
          <DropdownMenuSubTrigger
            id={SOURCES_PAGE}
            value={sourceCount}
            testID="usage-options-sources"
          >
            {t("providerUsage.sources")}
          </DropdownMenuSubTrigger>
        ) : null}
        {managementHost ? (
          <DropdownMenuSubTrigger id={API_SOURCES_PAGE} testID="usage-options-api-sources">
            {t("providerUsage.apiSources")}
          </DropdownMenuSubTrigger>
        ) : null}
        {linksHost ? (
          <DropdownMenuSubTrigger
            id={CONNECTION_LINKS_PAGE}
            testID="usage-options-connection-links"
          >
            {t("providerUsage.connectionLinks")}
          </DropdownMenuSubTrigger>
        ) : null}
        <View
          style={hasSubTriggers ? settingsStyles.rowBorder : undefined}
          testID="usage-options-fields"
        >
          <MenuSettingsRows>
            {setting.error ? <Alert variant="error" description={setting.error.message} /> : null}
            {setting.supported ? (
              <SettingsSwitch
                label={t("providerUsage.checkUsage")}
                hint={
                  isConnected
                    ? t("providerUsage.checkUsageHint", { host: hostLabel })
                    : t("workspace.terminal.hostDisconnected")
                }
                disabled={!setting.ready || !isConnected}
                value={setting.enabled}
                onValueChange={setting.setEnabled}
              />
            ) : null}
            <View style={setting.supported ? settingsStyles.rowBorder : undefined}>
              <SettingsSwitch
                label={t("providerUsage.showInSidebar")}
                hint={t("providerUsage.showInSidebarHint")}
                value={inSidebar}
                onValueChange={setInSidebar}
                testID="usage-show-in-sidebar"
              />
            </View>
            <View style={settingsStyles.rowBorder}>
              <SettingsRow label={t("providerUsage.displayAs")}>
                <SegmentedControl
                  options={displayAsOptions}
                  value={display.displayAs}
                  onValueChange={display.setDisplayAs}
                  testID="usage-display-as"
                />
              </SettingsRow>
            </View>
          </MenuSettingsRows>
        </View>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UsageHostPage({ hostSelection }: { hostSelection: UsageHostSelection }) {
  return (
    <>
      {hostSelection.hosts.map((host) => (
        <HostMenuItem
          key={host.serverId}
          serverId={host.serverId}
          label={host.label}
          selected={host.serverId === hostSelection.serverId}
          onSelect={hostSelection.onSelect}
          testID={`usage-options-host-${host.serverId}`}
        />
      ))}
    </>
  );
}

function UsageSourcesPage({
  reports,
  display,
  canAddApiSource,
}: {
  reports: readonly UsageReportEntry[];
  display: UsageDisplay;
  canAddApiSource: boolean;
}) {
  const { t } = useTranslation();
  const inactiveLabel = t("providerUsage.providerInactive");
  return (
    <>
      {canAddApiSource ? (
        <DropdownMenuSubTrigger
          id={ADD_API_SOURCE_PAGE}
          leading={addSourceIcon}
          testID="usage-add-api-source"
        >
          {t("providerUsage.addApiSource")}
        </DropdownMenuSubTrigger>
      ) : null}
      {canAddApiSource && reports.length > 0 ? <DropdownMenuSeparator /> : null}
      {reports.map((entry) => (
        <UsageSourceMenuItem
          key={entry.id}
          entry={entry}
          on={display.isCardOn(entry)}
          onToggle={display.setCardOn}
          inactiveLabel={inactiveLabel}
        />
      ))}
    </>
  );
}

function UsageSourceMenuItem({
  entry,
  on,
  onToggle,
  inactiveLabel,
}: {
  entry: UsageReportEntry;
  on: boolean;
  onToggle: (reportId: string, on: boolean) => void;
  inactiveLabel: string;
}) {
  const handleSelect = useCallback(() => onToggle(entry.id, !on), [entry.id, on, onToggle]);
  const leading = useMemo(
    () => <UsageSourceIcon svg={entry.icon ?? null} size={14} />,
    [entry.icon],
  );
  const description =
    [entry.account.label, !on && entry.defaultEnabled === false ? inactiveLabel : null]
      .filter(Boolean)
      .join(" · ") || undefined;
  return (
    <DropdownMenuCheckboxItem
      leading={leading}
      description={description}
      checked={on}
      onToggle={handleSelect}
      testID={`usage-source-toggle-${entry.id}`}
    >
      {formatUsageSourceName(entry)}
    </DropdownMenuCheckboxItem>
  );
}
