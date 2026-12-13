import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Link from "lucide-react-native/icons/link";
import Plus from "lucide-react-native/icons/plus";
import Unlink from "lucide-react-native/icons/unlink";
import { Alert } from "@/components/ui/alert";
import { menuRowContentInset } from "@/components/ui/menu";
import { useIsCompactFormFactor } from "@/constants/layout";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput, type FormTextInputProps } from "@/components/ui/form-field";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { MenuSettingsRows, SettingsDetailRow, SettingsRow } from "@/components/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type {
  ManagedUsageSource,
  ProviderConnection,
  UsageSourceTemplate,
  Vm2apiUsageMode,
} from "@getpaseo/protocol/messages";
import {
  apiSourceEndpoint,
  apiSourceErrorCode,
  connectionNames,
  initialApiSourceDraft,
  linkedConnections,
  updateApiSourceDraft,
  validateApiSourceDraft,
  type ApiSourceDraft,
  type ApiSourceErrorCode,
  type ApiSourceField,
  type ApiSourceStorage,
} from "./api-source-form";
import { useUsageSetting } from "./setting";

export interface ApiSourcesPageProps {
  serverId: string;
  sources: ManagedUsageSource[];
  storage: ApiSourceStorage;
  connections: ProviderConnection[];
  connection: ProviderConnection | null;
  adding: boolean;
  onAdd: () => void;
  onBack: () => void;
  /** `done` is true when the flow is finished: the parent pops one logical flow. */
  onChange: (sources: ManagedUsageSource[], done: boolean) => void;
  onView: (source: ManagedUsageSource) => void;
}

const TEMPLATE_OPTIONS: SegmentedControlOption<UsageSourceTemplate>[] = [
  { value: "sub2api", label: "Sub2API" },
  { value: "codex", label: "Codex" },
  { value: "openrouter", label: "OpenRouter" },
];
const VM2API_TEMPLATES: SegmentedControlOption<UsageSourceTemplate>[] = [
  ...TEMPLATE_OPTIONS,
  { value: "vm2api", label: "vm2api", testID: "usage-api-source-vm2api" },
];
const PLAIN_INPUT: Partial<FormTextInputProps> = { autoCapitalize: "none", autoCorrect: false };
const URL_INPUT: Partial<FormTextInputProps> = { ...PLAIN_INPUT, keyboardType: "url" };
const KEY_INPUT: Partial<FormTextInputProps> = {
  ...PLAIN_INPUT,
  secureTextEntry: true,
  autoComplete: "off",
  textContentType: "none",
  revealable: true,
};
const TEMPLATE_HINT = {
  sub2api: "providerUsage.apiSourcesSub2apiHint",
  codex: "providerUsage.apiSourcesCodexHint",
  openrouter: "providerUsage.apiSourcesOpenrouterHint",
  vm2api: "providerUsage.apiSourcesVm2apiHint",
} as const;
const ERROR_KEY = {
  unreachable: "providerUsage.apiSourcesUnreachable",
  invalid: "providerUsage.apiSourcesInvalid",
  unsupported: "providerUsage.apiSourcesUnsupported",
  disabled: "providerUsage.apiSourcesDisabled",
  credentials: "providerUsage.apiSourcesCredentials",
  storage: "providerUsage.apiSourcesStorage",
  generic: "providerUsage.apiSourcesError",
} as const satisfies Record<ApiSourceErrorCode, string>;
const FIELD_ERROR_KEY = {
  label: "providerUsage.apiSourcesErrorLabel",
  baseUrl: "providerUsage.apiSourcesErrorBaseUrl",
  apiKey: "providerUsage.apiSourcesErrorKey",
  authorization: "providerUsage.apiSourcesErrorAuthorization",
  privateFile: "providerUsage.apiSourcesErrorPlaintext",
} as const satisfies Record<ApiSourceField, string>;

/**
 * The account page inside the connection sheet. Adding shows
 * the add form, a connection shows its account chooser, and otherwise the saved account library.
 * The parent remounts it per host, connection and mode, so results from an earlier one are dropped.
 */
export function ApiSourcesPage(props: ApiSourcesPageProps) {
  if (props.adding) return <AccountAddForm {...props} />;
  if (props.connection) return <ConnectionAccounts {...props} connection={props.connection} />;
  return <AccountLibrary {...props} />;
}

/** One request at a time. Unmount drops the answer, and a newer request drops the older one. */
function useSourceRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef(0);
  useEffect(
    () => () => {
      tokenRef.current += 1;
    },
    [],
  );
  const current = useCallback(() => tokenRef.current, []);
  const run = useCallback(
    async <T,>(
      operation: () => Promise<T>,
      apply: (result: T) => void,
      failure: (cause: unknown) => string,
    ) => {
      const token = ++tokenRef.current;
      setBusy(true);
      setError(null);
      try {
        const result = await operation();
        if (token === tokenRef.current) apply(result);
      } catch (cause) {
        if (token === tokenRef.current) setError(failure(cause));
      } finally {
        if (token === tokenRef.current) setBusy(false);
      }
    },
    [],
  );
  return { busy, error, run, current };
}

function AccountLibrary({
  serverId,
  sources,
  connections,
  onAdd,
  onChange,
  onView,
}: Pick<
  ApiSourcesPageProps,
  "serverId" | "sources" | "connections" | "onAdd" | "onChange" | "onView"
>) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const { busy, error, run, current } = useSourceRequest();

  const remove = useCallback(
    async (source: ManagedUsageSource) => {
      if (!client) return;
      const request = current();
      const names = connectionNames(linkedConnections(source, connections));
      const confirmed = await confirmDialog({
        title: t("providerUsage.apiSourcesRemoveTitle", { label: source.label }),
        message:
          names.length > 0
            ? t("providerUsage.accountsRemoveLinked", { names: names.join(", ") })
            : t("providerUsage.apiSourcesRemoveMessage"),
        confirmLabel: t("providerUsage.apiSourcesRemove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed || request !== current()) return;
      await run(
        () => client.manageUsageSources({ kind: "remove", id: source.id }),
        (result) => onChange(result.sources, false),
        (cause) => t(ERROR_KEY[apiSourceErrorCode(cause)]),
      );
    },
    [client, connections, current, onChange, run, t],
  );

  return (
    <MenuSettingsRows>
      {error ? <Alert variant="error" description={error} testID="usage-api-source-error" /> : null}
      {sources.length === 0 ? <SettingsRow label={t("providerUsage.apiSourcesEmpty")} /> : null}
      {sources.map((source) => (
        <AccountRow
          key={source.id}
          source={source}
          linkedNames={connectionNames(linkedConnections(source, connections))}
          disabled={busy}
          onView={onView}
          onRemove={remove}
        />
      ))}
      <Button
        variant="default"
        leftIcon={Plus}
        disabled={busy}
        onPress={onAdd}
        testID="usage-account-add"
      >
        {t("providerUsage.accountsAdd")}
      </Button>
    </MenuSettingsRows>
  );
}

function sourceTemplateLabel(
  source: ManagedUsageSource,
  t: ReturnType<typeof useTranslation>["t"],
) {
  if (source.template !== "vm2api")
    return (
      TEMPLATE_OPTIONS.find((item) => item.value === source.template)?.label ?? source.template
    );
  return (
    "vm2api · " +
    t(
      source.vm2apiMode === "upstream"
        ? "providerUsage.apiSourcesUpstream"
        : "providerUsage.apiSourcesQuota",
    )
  );
}

function AccountRow({
  source,
  linkedNames,
  disabled,
  onView,
  onRemove,
}: {
  source: ManagedUsageSource;
  linkedNames: string[];
  disabled: boolean;
  onView: (source: ManagedUsageSource) => void;
  onRemove: (source: ManagedUsageSource) => Promise<void>;
}) {
  const { t } = useTranslation();
  const view = useCallback(() => onView(source), [onView, source]);
  const handleRemove = useCallback(() => void onRemove(source), [onRemove, source]);
  const template = sourceTemplateLabel(source, t);
  const removeButton = useMemo(
    () => (
      <Button
        variant="outline"
        disabled={disabled}
        onPress={handleRemove}
        testID={`usage-account-remove-${source.id}`}
      >
        {t("providerUsage.apiSourcesRemove")}
      </Button>
    ),
    [disabled, handleRemove, source.id, t],
  );
  return (
    <SettingsDetailRow
      label={source.label}
      hint={`${template} · ${source.endpoint}`}
      summary={
        linkedNames.length > 0
          ? t("providerUsage.accountsUsedBy", { names: linkedNames.join(", ") })
          : t("providerUsage.accountsUnlinked")
      }
      onPress={view}
      accessibilityLabel={`${source.label}, ${t("providerUsage.accountsView")}`}
      control={removeButton}
      testID={`usage-account-${source.id}`}
    />
  );
}

function SourceChoice({
  source,
  checked,
  disabled,
  onSelect,
}: {
  source: ManagedUsageSource;
  checked: boolean;
  disabled: boolean;
  onSelect: (sourceId: string) => void;
}) {
  const { t } = useTranslation();
  const choose = useCallback(() => onSelect(source.id), [onSelect, source.id]);
  return (
    <CheckboxRow
      checked={checked}
      disabled={disabled}
      onToggle={choose}
      accessibilityLabel={`${source.label}, ${source.endpoint}`}
      style={styles.checkRow}
      testID={`usage-account-${source.id}`}
    >
      <View style={styles.choice}>
        <Text style={styles.consent}>{source.label}</Text>
        <Text style={styles.muted}>{sourceTemplateLabel(source, t)}</Text>
        <Text style={styles.muted}>{source.endpoint}</Text>
      </View>
    </CheckboxRow>
  );
}

function ConnectionAccounts({
  serverId,
  sources,
  connection,
  onAdd,
  onBack,
  onChange,
}: ApiSourcesPageProps & { connection: ProviderConnection }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const { busy, error, run } = useSourceRequest();
  const linked = sources.find((source) => source.connectionIds?.includes(connection.id)) ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(linked?.id ?? null);
  const canLink = selectedId !== null && selectedId !== (linked?.id ?? null);

  const link = useCallback(() => {
    if (!client || !selectedId || !canLink) return;
    void run(
      () =>
        client.manageUsageSources({
          kind: "link",
          connectionId: connection.id,
          sourceId: selectedId,
        }),
      (result) => onChange(result.sources, true),
      () => t("providerUsage.accountsLinkFailed"),
    );
  }, [canLink, client, connection.id, onChange, run, selectedId, t]);

  const unlink = useCallback(() => {
    if (!client) return;
    void run(
      () =>
        client.manageUsageSources({ kind: "link", connectionId: connection.id, sourceId: null }),
      (result) => {
        setSelectedId(null);
        onChange(result.sources, false);
      },
      () => t("providerUsage.accountsLinkFailed"),
    );
  }, [client, connection.id, onChange, run, t]);

  return (
    <MenuSettingsRows>
      {error ? <Alert variant="error" description={error} testID="usage-api-source-error" /> : null}
      <SettingsRow label={t("providerUsage.linkChoose", { connection: connection.label })} />
      <SettingsRow
        label={linked?.label ?? t("providerUsage.accountsUnlinked")}
        hint={linked?.endpoint}
      />
      {sources.length === 0 ? <SettingsRow label={t("providerUsage.apiSourcesEmpty")} /> : null}
      {sources.map((source) => (
        <SourceChoice
          key={source.id}
          source={source}
          checked={selectedId === source.id}
          disabled={busy}
          onSelect={setSelectedId}
        />
      ))}
      {sources.length > 0 ? (
        <Button
          variant="default"
          leftIcon={Link}
          loading={busy}
          disabled={busy || !canLink}
          onPress={link}
          testID="usage-account-link"
        >
          {t("providerUsage.accountsLink")}
        </Button>
      ) : null}
      {linked ? (
        <Button
          variant="outline"
          leftIcon={Unlink}
          disabled={busy}
          onPress={unlink}
          testID="usage-account-unlink"
        >
          {t("providerUsage.accountsUnlink")}
        </Button>
      ) : null}
      <Button variant="ghost" disabled={busy} onPress={onBack} testID="usage-account-skip">
        {t("providerUsage.accountsSkip")}
      </Button>
      <Button
        variant={sources.length === 0 ? "default" : "outline"}
        leftIcon={Plus}
        disabled={busy}
        onPress={onAdd}
        testID="usage-account-add"
      >
        {t("providerUsage.accountsAdd")}
      </Button>
    </MenuSettingsRows>
  );
}

function AccountAddForm({ serverId, storage, connection, onBack, onChange }: ApiSourcesPageProps) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const compact = useIsCompactFormFactor();
  const supportsVm2api = useHostFeature(serverId, "vm2apiUsage");
  const usage = useUsageSetting(serverId);
  const { busy, error, run } = useSourceRequest();
  const [draft, setDraft] = useState<ApiSourceDraft>(() =>
    initialApiSourceDraft(connection?.baseUrl ?? null, Boolean(supportsVm2api)),
  );
  // Changes when the form clears, so the inputs remount with empty values.
  const [formKey, setFormKey] = useState(0);
  const [attempted, setAttempted] = useState(false);
  // Set when the account was saved but linking to the connection failed. Only this ID is retried.
  const [pendingSourceId, setPendingSourceId] = useState<string | null>(null);

  const endpoint = apiSourceEndpoint(draft);
  const errors = useMemo(() => validateApiSourceDraft(draft, storage), [draft, storage]);

  const change = useCallback((patch: Partial<ApiSourceDraft>) => {
    setDraft((currentDraft) => updateApiSourceDraft(currentDraft, patch));
  }, []);
  const changeLabel = useCallback((label: string) => change({ label }), [change]);
  const changeBaseUrl = useCallback((baseUrl: string) => change({ baseUrl }), [change]);
  const changeKey = useCallback((apiKey: string) => change({ apiKey }), [change]);
  const toggleAuthorized = useCallback(
    () => setDraft((currentDraft) => ({ ...currentDraft, authorized: !currentDraft.authorized })),
    [],
  );
  const togglePrivateFile = useCallback(
    () =>
      setDraft((currentDraft) => ({
        ...currentDraft,
        allowPrivateFile: !currentDraft.allowPrivateFile,
      })),
    [],
  );

  const link = useCallback(
    (sourceId: string) => {
      if (!client || !connection) return;
      void run(
        () => client.manageUsageSources({ kind: "link", connectionId: connection.id, sourceId }),
        (result) => onChange(result.sources, true),
        () => {
          // The saved account stays; the key is dropped so it is never sent again.
          setPendingSourceId(sourceId);
          setDraft((currentDraft) => ({ ...currentDraft, apiKey: "" }));
          setFormKey((key) => key + 1);
          return t("providerUsage.accountsLinkFailed");
        },
      );
    },
    [client, connection, onChange, run, t],
  );

  const save = useCallback(() => {
    setAttempted(true);
    if (
      !client ||
      !endpoint ||
      busy ||
      !usage.enabled ||
      pendingSourceId !== null ||
      Object.keys(errors).length > 0
    )
      return;
    void run(
      () =>
        client.manageUsageSources({
          kind: "add",
          template: draft.template,
          vm2apiMode: draft.vm2apiMode,
          label: draft.label.trim() || undefined,
          baseUrl: draft.baseUrl.trim(),
          authorizedUrl: endpoint,
          apiKey: draft.apiKey.trim(),
          allowPrivateFile: draft.allowPrivateFile,
        }),
      (added) => {
        const sourceId = added.addedSourceId;
        // No guess about which account was saved: the chooser shows the list as it is now.
        if (!connection) {
          onChange(added.sources, true);
          return;
        }
        onChange(added.sources, false);
        if (!sourceId) {
          onBack();
          return;
        }
        link(sourceId);
      },
      (cause) => t(ERROR_KEY[apiSourceErrorCode(cause)]),
    );
  }, [
    busy,
    client,
    connection,
    draft,
    endpoint,
    errors,
    link,
    onBack,
    onChange,
    pendingSourceId,
    run,
    t,
    usage.enabled,
  ]);

  const retry = useCallback(() => {
    if (pendingSourceId !== null) link(pendingSourceId);
  }, [link, pendingSourceId]);

  const fieldError = (field: ApiSourceField) =>
    attempted && errors[field] ? t(FIELD_ERROR_KEY[field]) : null;
  const labelError = fieldError("label");
  const baseUrlError =
    draft.baseUrl && !endpoint ? t(FIELD_ERROR_KEY.baseUrl) : fieldError("baseUrl");
  const keyError = fieldError("apiKey");
  const authorizationError = fieldError("authorization");
  const privateFileError = fieldError("privateFile");
  const canSave =
    client !== null &&
    !busy &&
    usage.enabled &&
    !!endpoint &&
    !errors.authorization &&
    !errors.privateFile;

  return (
    <MenuSettingsRows>
      {error ? <Alert variant="error" description={error} testID="usage-api-source-error" /> : null}
      {!usage.enabled ? <Alert variant="warning" description={t(ERROR_KEY.disabled)} /> : null}
      {pendingSourceId !== null ? (
        <View style={styles.form}>
          <Button
            variant="default"
            loading={busy}
            disabled={busy}
            onPress={retry}
            testID="usage-account-retry-link"
          >
            {t("providerUsage.accountsRetryLink")}
          </Button>
          <Button variant="ghost" disabled={busy} onPress={onBack} testID="usage-account-skip">
            {t("providerUsage.accountsSkip")}
          </Button>
        </View>
      ) : (
        <View
          key={formKey}
          style={[styles.form, !compact && styles.desktopForm]}
          testID="usage-api-source-form"
        >
          <SourceTemplateFields
            serverId={serverId}
            template={draft.template}
            mode={draft.vm2apiMode}
            change={change}
          />
          <Field label={t("providerUsage.apiSourcesLabel")} error={labelError}>
            <FormTextInput
              editable={!busy}
              initialValue={draft.label}
              onChangeText={changeLabel}
              accessibilityLabel={t("providerUsage.apiSourcesLabel")}
              invalid={labelError !== null}
              testID="usage-api-source-label"
            />
          </Field>
          <Field
            label={t("providerUsage.apiSourcesBaseUrl")}
            hint={endpoint ? t("providerUsage.apiSourcesEndpoint", { endpoint }) : undefined}
            error={baseUrlError}
          >
            <FormTextInput
              {...URL_INPUT}
              editable={!busy}
              initialValue={draft.baseUrl}
              onChangeText={changeBaseUrl}
              accessibilityLabel={t("providerUsage.apiSourcesBaseUrl")}
              invalid={baseUrlError !== null}
              testID="usage-api-source-base-url"
            />
          </Field>
          <Field label={t("providerUsage.apiSourcesKey")} error={keyError}>
            <FormTextInput
              {...KEY_INPUT}
              editable={!busy}
              initialValue={draft.apiKey}
              onChangeText={changeKey}
              accessibilityLabel={t("providerUsage.apiSourcesKey")}
              invalid={keyError !== null}
              testID="usage-api-source-key"
            />
          </Field>
          {endpoint ? (
            <>
              <CheckboxRow
                checked={draft.authorized}
                disabled={busy}
                onToggle={toggleAuthorized}
                accessibilityLabel={t("providerUsage.apiSourcesAuthorize", { endpoint })}
                style={styles.checkRow}
                testID="usage-api-source-authorize"
              >
                <Text style={styles.consent}>
                  {t("providerUsage.apiSourcesAuthorize", { endpoint })}
                </Text>
              </CheckboxRow>
              {authorizationError ? (
                <Alert variant="error" description={authorizationError} />
              ) : null}
            </>
          ) : null}
          {storage === "private-file" ? (
            <>
              <Alert
                variant="warning"
                description={t("providerUsage.apiSourcesPrivateFileNotice")}
              />
              <CheckboxRow
                checked={draft.allowPrivateFile}
                disabled={busy}
                onToggle={togglePrivateFile}
                accessibilityLabel={t("providerUsage.apiSourcesPlaintext")}
                style={styles.checkRow}
                testID="usage-api-source-private-file"
              >
                <Text style={styles.consent}>{t("providerUsage.apiSourcesPlaintext")}</Text>
              </CheckboxRow>
              {privateFileError ? <Alert variant="error" description={privateFileError} /> : null}
            </>
          ) : null}
          <View style={styles.actions}>
            <Button
              variant="default"
              loading={busy}
              disabled={!canSave}
              onPress={save}
              testID="usage-api-source-save"
            >
              {connection ? t("providerUsage.accountsSaveLink") : t("common.actions.save")}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onPress={onBack}
              testID="usage-api-source-cancel"
            >
              {t("common.actions.cancel")}
            </Button>
          </View>
        </View>
      )}
    </MenuSettingsRows>
  );
}

function SourceTemplateFields({
  serverId,
  template,
  mode,
  change,
}: {
  serverId: string;
  template: UsageSourceTemplate;
  mode?: Vm2apiUsageMode;
  change: (patch: Partial<ApiSourceDraft>) => void;
}) {
  const { t } = useTranslation();
  const supportsVm2api = useHostFeature(serverId, "vm2apiUsage");
  const modeOptions = useMemo<SegmentedControlOption<Vm2apiUsageMode>[]>(
    () => [
      {
        value: "quota",
        label: t("providerUsage.apiSourcesQuota"),
        testID: "usage-api-source-quota",
      },
      {
        value: "upstream",
        label: t("providerUsage.apiSourcesUpstream"),
        testID: "usage-api-source-upstream",
      },
    ],
    [t],
  );
  const changeTemplate = useCallback(
    (nextTemplate: UsageSourceTemplate) => change({ template: nextTemplate }),
    [change],
  );
  const changeMode = useCallback((vm2apiMode: Vm2apiUsageMode) => change({ vm2apiMode }), [change]);
  return (
    <>
      <Field label={t("providerUsage.apiSourcesTemplate")} hint={t(TEMPLATE_HINT[template])}>
        <SegmentedControl
          options={supportsVm2api ? VM2API_TEMPLATES : TEMPLATE_OPTIONS}
          size="sm"
          touchLine
          value={template}
          onValueChange={changeTemplate}
          fill
          testID="usage-api-source-template"
        />
      </Field>
      {template === "vm2api" ? (
        <Field
          label={t("providerUsage.apiSourcesMode")}
          hint={
            mode === "upstream"
              ? t("providerUsage.apiSourcesUpstreamHint")
              : t("providerUsage.apiSourcesQuotaHint")
          }
        >
          <SegmentedControl
            options={modeOptions}
            value={mode ?? "quota"}
            onValueChange={changeMode}
            touchLine
            fill
            testID="usage-api-source-mode"
          />
        </Field>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: {
    gap: theme.spacing[3],
    paddingHorizontal: menuRowContentInset(theme),
    paddingVertical: theme.spacing[3],
  },
  desktopForm: { width: 380, maxWidth: "100%" },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  choice: { flex: 1, gap: theme.spacing[1] },
  consent: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
