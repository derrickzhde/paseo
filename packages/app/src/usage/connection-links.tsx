import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MenuSettingsRows, SettingsDetailRow, SettingsRow } from "@/components/settings";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { ManagedUsageSource, ProviderConnection } from "@getpaseo/protocol/messages";

export function ConnectionLinksPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [connections, setConnections] = useState<ProviderConnection[] | null>(null);
  const [sources, setSources] = useState<ManagedUsageSource[]>([]);
  const [selected, select] = useState<ProviderConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    if (!client) return;
    const load = async () => {
      try {
        const [providers, usage] = await Promise.all([
          client.manageProviderConnections({ kind: "list" }),
          client.manageUsageSources({ kind: "list" }),
        ]);
        if (request !== requestRef.current) return;
        setConnections(providers.connections);
        setSources(usage.sources);
      } catch {
        if (request === requestRef.current) setError(true);
      }
    };
    void load();
    return () => {
      requestRef.current += 1;
    };
  }, [client]);

  const update = useCallback(
    async (sourceId: string | null) => {
      if (!client || !selected || busy) return;
      const request = ++requestRef.current;
      setBusy(true);
      setError(false);
      try {
        const result = await client.manageUsageSources({
          kind: "link",
          connectionId: selected.id,
          sourceId,
        });
        if (request !== requestRef.current) return;
        setSources(result.sources);
        select(null);
      } catch {
        if (request === requestRef.current) setError(true);
      } finally {
        if (request === requestRef.current) setBusy(false);
      }
    },
    [busy, client, selected],
  );

  const unlink = useCallback(() => void update(null), [update]);
  const cancel = useCallback(() => {
    select(null);
    setError(false);
  }, []);
  const linked = (connection: ProviderConnection) =>
    sources.find((source) => source.connectionIds?.includes(connection.id));
  if (!connections && !error) return <SettingsRow label={t("providerUsage.apiSourcesLoading")} />;
  return (
    <MenuSettingsRows>
      {error ? <Alert variant="error" description={t("providerUsage.linkError")} /> : null}
      {selected ? (
        <>
          <SettingsRow label={t("providerUsage.linkChoose", { connection: selected.label })} />
          {!sources.length ? <SettingsRow label={t("providerUsage.linkNoSources")} /> : null}
          {sources.map((source) => (
            <SourceChoice
              key={source.id}
              source={source}
              selected={source.id === linked(selected)?.id}
              busy={busy}
              onSelect={update}
            />
          ))}
          {linked(selected) ? (
            <Button variant="outline" disabled={busy} onPress={unlink} testID="usage-link-unlink">
              {t("providerUsage.linkRemove")}
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy} onPress={cancel}>
            {t("common.actions.cancel")}
          </Button>
        </>
      ) : (
        <>
          {connections?.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              source={linked(connection)}
              onSelect={select}
            />
          ))}
          {connections?.length === 0 ? <SettingsRow label={t("providerUsage.linkEmpty")} /> : null}
        </>
      )}
    </MenuSettingsRows>
  );
}

function ConnectionRow({
  connection,
  source,
  onSelect,
}: {
  connection: ProviderConnection;
  source?: ManagedUsageSource;
  onSelect: (connection: ProviderConnection) => void;
}) {
  const { t } = useTranslation();
  const choose = useCallback(() => onSelect(connection), [connection, onSelect]);
  return (
    <SettingsDetailRow
      label={connection.label}
      hint={connection.id}
      summary={source?.label ?? t("providerUsage.linkNone")}
      onPress={choose}
      testID={`usage-link-connection-${connection.id}`}
    />
  );
}

function SourceChoice({
  source,
  selected,
  busy,
  onSelect,
}: {
  source: ManagedUsageSource;
  selected: boolean;
  busy: boolean;
  onSelect: (id: string) => Promise<void>;
}) {
  const choose = useCallback(() => void onSelect(source.id), [onSelect, source.id]);
  return (
    <SettingsDetailRow
      label={source.label}
      hint={source.endpoint}
      summary={[selected ? "✓" : null, source.template, source.vm2apiMode]
        .filter(Boolean)
        .join(" · ")}
      disabled={busy || selected}
      onPress={choose}
      accessibilityLabel={`${source.label}, ${source.endpoint}`}
      testID={`usage-link-source-${source.id}`}
    />
  );
}
