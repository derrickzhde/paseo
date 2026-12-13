import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { ApiSourcesPage } from "@/usage/api-sources";
import {
  AccountReport,
  ConnectionDetails,
  ConnectionWorkspaces,
  PROVIDER_LABEL,
} from "./connection-details";
import {
  AdaptiveModalSheet,
  SheetHeaderSubtitle,
  type SheetHeader,
  type SheetKeyboard,
} from "@/components/adaptive-modal-sheet";
import {
  SettingsAddRow,
  SettingsCard,
  SettingsDetailRow,
  SettingsRow,
} from "@/components/settings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput, type FormTextInputProps } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import { confirmDialog } from "@/utils/confirm-dialog";
import type {
  ManagedUsageSource,
  ProviderConnection,
  ProviderConnectionAction,
} from "@getpaseo/protocol/messages";
import {
  buildCreateAction,
  buildUpdateAction,
  connectionErrorKey,
  defaultAuthFor,
  suggestConnectionId,
  validateConnectionForm,
  type ConnectionAuth,
  type ConnectionDraft,
  type ConnectionField,
  type ConnectionFormErrors,
  type ConnectionProvider,
  type ConnectionStorage,
} from "./connection-form";
import { OVERLAY_SHEET_FRAME, type ProviderSheetFrame } from "./sheet-frame";

type ConnectionPage =
  | "list"
  | "details"
  | "form"
  | "workspaces"
  | "accounts"
  | "addAccount"
  | "report";
type FailureKey = "settings.providerConnections.error" | "settings.providerConnections.testFailed";
type TextField = "label" | "id" | "baseUrl" | "models" | "apiKey";

const PROVIDER_OPTIONS = (["claude", "codex"] as const).map((value) => ({
  value,
  label: PROVIDER_LABEL[value],
}));
const FIELD_ERROR_KEY = {
  label: "settings.providerConnections.errors.label",
  id: "settings.providerConnections.errors.id",
  baseUrl: "settings.providerConnections.errors.url",
  models: "settings.providerConnections.errors.models",
  apiKey: "settings.providerConnections.errors.apiKey",
  privateFile: "settings.providerConnections.errors.privateFile",
} as const satisfies Record<ConnectionField, string>;
const EMPTY_DRAFT: ConnectionDraft = {
  provider: "claude",
  auth: "api-key",
  id: "",
  label: "",
  baseUrl: "",
  models: "",
  apiKey: "",
  allowPrivateFile: false,
};
const PLAIN_INPUT: Partial<FormTextInputProps> = { autoCapitalize: "none", autoCorrect: false };
const URL_INPUT: Partial<FormTextInputProps> = { ...PLAIN_INPUT, keyboardType: "url" };
const KEY_INPUT: Partial<FormTextInputProps> = {
  ...PLAIN_INPUT,
  secureTextEntry: true,
  revealable: true,
};

function draftFrom(connection: ProviderConnection): ConnectionDraft {
  return {
    ...EMPTY_DRAFT,
    provider: connection.provider,
    auth: connection.auth,
    id: connection.id,
    label: connection.label,
    baseUrl: connection.baseUrl,
    models: connection.models.join(", "),
  };
}

/** Lists the host's API connections and adds, edits, tests or removes one at a time. */
export function ProviderConnectionsSheet({
  serverId,
  visible,
  onClose,
  frame = OVERLAY_SHEET_FRAME,
  initialConnectionId,
  onLaunch,
  initialPage = "list",
  onReturn,
}: {
  serverId: string;
  visible: boolean;
  onClose: () => void;
  frame?: ProviderSheetFrame;
  initialConnectionId?: string;
  onLaunch?: () => void;
  initialPage?: "accounts" | "details" | "list";
  onReturn?: () => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [connections, setConnections] = useState<ProviderConnection[]>([]);
  const [storage, setStorage] = useState<ConnectionStorage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<ConnectionDraft>(EMPTY_DRAFT);
  const [attempted, setAttempted] = useState(false);
  const accountFeature = useHostFeature(serverId, "managedUsageSources");
  const linkFeature = useHostFeature(serverId, "usageConnectionLinks");
  const supportsAccounts = accountFeature && linkFeature;
  const queryClient = useQueryClient();
  const accountsKey = useMemo(() => ["managed-usage-accounts", serverId] as const, [serverId]);
  const accounts = useFetchQuery({
    queryKey: accountsKey,
    staleTimeMs: 0,
    enabled: visible && !!client && supportsAccounts,
    queryFn: async () => {
      if (!client) throw new Error("Disconnected");
      return client.manageUsageSources({ kind: "list" });
    },
    dataShape: "value",
    gcTime: 0,
    retry: false,
  });
  const hosts = useHosts();
  const host = hosts.find((h) => h.serverId === serverId)?.label ?? serverId;
  const [selectedId, setSelectedId] = useState(initialConnectionId);
  const selected = connections.find((item) => item.id === selectedId) ?? null;
  const account = accounts.data?.sources.find(
    (source) => selected && source.connectionIds?.includes(selected.id),
  );
  const [page, setPage] = useState<ConnectionPage>(initialPage);
  const [report, setReport] = useState<ManagedUsageSource | null>(null);
  const [idEdited, setIdEdited] = useState(false);
  const sessionRef = useRef(0);
  const requestRef = useRef(0);

  const run = useCallback(
    async (action: ProviderConnectionAction, failure: FailureKey) => {
      if (!client) return null;
      const request = ++requestRef.current;
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const result = await client.manageProviderConnections(action);
        if (request !== requestRef.current) return null;
        setConnections(result.connections);
        setStorage(result.storage);
        return result;
      } catch (cause) {
        if (request === requestRef.current) setError(t(connectionErrorKey(cause) ?? failure));
        return null;
      } finally {
        if (request === requestRef.current) setBusy(false);
      }
    },
    [client, t],
  );

  useEffect(() => {
    if (visible && client) void run({ kind: "list" }, "settings.providerConnections.error");
    return () => {
      sessionRef.current += 1;
      requestRef.current += 1;
    };
  }, [visible, client, run]);

  const navigate = useCallback((next: ConnectionPage) => {
    sessionRef.current += 1;
    requestRef.current += 1;
    setBusy(false);
    setDraft(EMPTY_DRAFT);
    setAttempted(false);
    setError(null);
    setNotice(null);
    setPage(next);
    if (next === "list") setSelectedId(undefined);
  }, []);
  const closeSheet = useCallback(() => {
    navigate("list");
    onClose();
  }, [navigate, onClose]);
  const back = useCallback(() => {
    if (page === initialPage && (!initialConnectionId || initialConnectionId === selectedId)) {
      if (onReturn) onReturn();
      else closeSheet();
      return;
    }
    if (page === "addAccount" || (page === "report" && !selectedId)) {
      navigate("accounts");
      return;
    }
    if (page === "details" || !selectedId) {
      navigate("list");
      return;
    }
    navigate("details");
  }, [page, initialPage, initialConnectionId, selectedId, closeSheet, navigate, onReturn]);
  const openDetails = useCallback(
    (connection: ProviderConnection) => {
      setSelectedId(connection.id);
      navigate("details");
    },
    [navigate],
  );
  const openForm = useCallback(() => {
    navigate("form");
    setIdEdited(false);
    setDraft(selected ? draftFrom(selected) : EMPTY_DRAFT);
  }, [navigate, selected]);
  const openAccounts = useCallback(() => {
    if (accounts.error) void accounts.refetch();
    navigate("accounts");
  }, [accounts, navigate]);
  const addAccount = useCallback(() => navigate("addAccount"), [navigate]);
  const openWorkspaces = useCallback(() => navigate("workspaces"), [navigate]);
  const openReport = useCallback(
    (source: ManagedUsageSource) => {
      setReport(source);
      navigate("report");
    },
    [navigate],
  );
  const onAccountsChange = useCallback(
    (sources: ManagedUsageSource[], done: boolean) => {
      if (!accounts.data) return;
      queryClient.setQueryData(accountsKey, { ...accounts.data, sources });
      void queryClient.resetQueries({ queryKey: ["usage", serverId, "connection"] });
      if (!done) return;
      if (!selectedId) {
        navigate("accounts");
        return;
      }
      if (initialPage === "accounts") closeSheet();
      else navigate("details");
    },
    [
      accounts.data,
      accountsKey,
      closeSheet,
      initialPage,
      navigate,
      queryClient,
      selectedId,
      serverId,
    ],
  );

  const changeText = useCallback(
    (field: TextField, text: string) => {
      if (field === "id") setIdEdited(true);
      setDraft((current) => {
        const next = { ...current, [field]: text };
        if (field === "label" && !selected && !idEdited) next.id = suggestConnectionId(text);
        return next;
      });
    },
    [selected, idEdited],
  );
  const selectProvider = useCallback(
    (provider: ConnectionProvider) =>
      setDraft((current) => ({ ...current, provider, auth: defaultAuthFor(provider) })),
    [],
  );
  const selectAuth = useCallback(
    (auth: ConnectionAuth) => setDraft((current) => ({ ...current, auth })),
    [],
  );
  const togglePrivateFile = useCallback(
    () => setDraft((current) => ({ ...current, allowPrivateFile: !current.allowPrivateFile })),
    [],
  );
  const errors = validateConnectionForm(draft, {
    editing: !!selected,
    existingIds: connections.map((c) => c.id),
    storage,
  });

  const save = useCallback(async () => {
    setAttempted(true);
    if (Object.keys(errors).length > 0 || busy) return;
    const result = await run(
      selected ? buildUpdateAction(draft, selected) : buildCreateAction(draft),
      "settings.providerConnections.error",
    );
    if (!result) return;
    setSelectedId(draft.id);
    navigate("details");
    setNotice(t("settings.providerConnections.saved"));
  }, [busy, draft, selected, errors, run, t, navigate]);

  const onTest = useCallback(async () => {
    if (!selected) return;
    const result = await run(
      { kind: "test", id: selected.id },
      "settings.providerConnections.testFailed",
    );
    if (result)
      setNotice(t("settings.providerConnections.testOk", { models: result.modelIds?.length ?? 0 }));
  }, [selected, run, t]);

  const onRemove = useCallback(async () => {
    if (!selected) return;
    const session = sessionRef.current;
    const confirmed = await confirmDialog({
      title: t("settings.providerConnections.removeTitle", { label: selected.label }),
      message: t("settings.providerConnections.removeMessage"),
      confirmLabel: t("settings.providerConnections.remove"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (!confirmed || session !== sessionRef.current) return;
    const result = await run(
      { kind: "remove", id: selected.id, revision: selected.revision },
      "settings.providerConnections.error",
    );
    if (!result) return;
    if (initialConnectionId) {
      closeSheet();
      return;
    }
    navigate("list");
    setNotice(t("settings.providerConnections.removed"));
  }, [selected, initialConnectionId, closeSheet, run, navigate, t]);

  const title = connectionPageTitle(page, selected, report, t);
  const subtitle = selected && page !== "details" ? selected.label + " · " + host : host;
  const header = useMemo<SheetHeader>(
    () => ({
      title,
      subtitle: <SheetHeaderSubtitle text={subtitle} />,
      back: { onPress: back, accessibilityLabel: t("common.back") },
    }),
    [title, subtitle, back, t],
  );
  const retry = useCallback(() => {
    if (!storage) void run({ kind: "list" }, "settings.providerConnections.error");
    else void accounts.refetch();
  }, [accounts, storage, run]);

  const afterLaunch = onLaunch ?? closeSheet;
  const keyboard = useMemo<SheetKeyboard>(
    () => ({
      keys: ["Escape"],
      onKeyDown: (event) => {
        if (event.key !== "Escape") return false;
        back();
        return true;
      },
    }),
    [back],
  );

  function content() {
    if (error && !storage)
      return (
        <Button variant="outline" onPress={retry}>
          {t("common.actions.retry")}
        </Button>
      );
    if (!storage) return <Text style={styles.hint}>{t("common.loading")}</Text>;
    if (selectedId && !selected)
      return (
        <Alert variant="error" description={t("settings.providerConnections.errors.changed")} />
      );
    switch (page) {
      case "list":
        return (
          <>
            <ConnectionList connections={connections} onOpen={openDetails} onAdd={openForm} />
            {supportsAccounts ? (
              <SettingsCard>
                <SettingsDetailRow
                  label={t("providerUsage.apiSources")}
                  onPress={openAccounts}
                  testID="provider-usage-accounts"
                />
              </SettingsCard>
            ) : null}
          </>
        );
      case "details":
        return (
          selected && (
            <ConnectionDetails
              serverId={serverId}
              connection={selected}
              account={account}
              supportsAccounts={supportsAccounts}
              loading={accounts.isLoading}
              failed={!!accounts.error}
              busy={busy}
              onEdit={openForm}
              onChoose={openAccounts}
              onView={openReport}
              onTest={onTest}
              onRemove={onRemove}
              onClose={afterLaunch}
              onWorkspace={openWorkspaces}
            />
          )
        );
      case "workspaces":
        return (
          selected && (
            <ConnectionWorkspaces serverId={serverId} connection={selected} onClose={afterLaunch} />
          )
        );
      case "form":
        return (
          <ConnectionForm
            draft={draft}
            editing={selected}
            storage={storage}
            errors={errors}
            attempted={attempted}
            busy={busy}
            canAct={!!client}
            onChangeText={changeText}
            onSelectProvider={selectProvider}
            onSelectAuth={selectAuth}
            onTogglePrivateFile={togglePrivateFile}
            onSave={save}
            onBack={back}
          />
        );
      case "report":
        return report && <AccountReport serverId={serverId} source={report} />;
      case "addAccount":
      case "accounts":
        if (!supportsAccounts)
          return <Text style={styles.hint}>{t("providerUsage.updateHost")}</Text>;
        if (accounts.error)
          return (
            <>
              <Alert variant="error" description={t("providerUsage.apiSourcesError")} />
              <Button variant="outline" onPress={retry}>
                {t("common.actions.retry")}
              </Button>
            </>
          );
        if (!accounts.data) return <Text style={styles.hint}>{t("common.loading")}</Text>;
        return (
          <ApiSourcesPage
            key={page + ":" + selectedId}
            serverId={serverId}
            sources={accounts.data.sources}
            storage={accounts.data.storage}
            connections={connections}
            connection={selected}
            adding={page === "addAccount"}
            onAdd={addAccount}
            onBack={back}
            onChange={onAccountsChange}
            onView={openReport}
          />
        );
    }
  }
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={closeSheet}
      showCloseButton
      desktopMaxWidth={frame.desktopMaxWidth ?? 560}
      desktopHeight={frame.desktopHeight}
      snapPoints={frame.snapPoints}
      pageKey={page}
      keyboard={keyboard}
      testID="provider-connections-sheet"
    >
      <View style={styles.content}>
        {error ? (
          <Alert variant="error" description={error} testID="provider-connections-error" />
        ) : null}
        {notice ? (
          <Alert variant="success" description={notice} testID="provider-connections-notice" />
        ) : null}
        {content()}
      </View>
    </AdaptiveModalSheet>
  );
}

function connectionPageTitle(
  page: ConnectionPage,
  connection: ProviderConnection | null,
  report: ManagedUsageSource | null,
  t: TFunction,
) {
  switch (page) {
    case "form":
      return t(
        connection ? "settings.providerConnections.edit" : "settings.providerConnections.add",
      );
    case "accounts":
      return t(connection ? "providerUsage.accountTitle" : "providerUsage.apiSources");
    case "addAccount":
      return t("providerUsage.accountsAdd");
    case "report":
      return report?.label ?? t("providerUsage.accountsView");
    case "workspaces":
      return t("shell.commandCenter.newAgent");
    default:
      return connection?.label ?? t("settings.providerConnections.title");
  }
}

function ConnectionList({
  connections,
  onOpen,
  onAdd,
}: {
  connections: ProviderConnection[];
  onOpen: (connection: ProviderConnection) => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsCard testID="provider-connections-list">
      {connections.map((connection) => (
        <ConnectionRow key={connection.id} connection={connection} onOpen={onOpen} />
      ))}
      <SettingsAddRow
        label={t("settings.providerConnections.add")}
        onPress={onAdd}
        testID="provider-connections-add"
      />
      {connections.length === 0 ? (
        <SettingsRow label={t("settings.providerConnections.empty")} />
      ) : null}
    </SettingsCard>
  );
}

function ConnectionRow({
  connection,
  onOpen,
}: {
  connection: ProviderConnection;
  onOpen: (connection: ProviderConnection) => void;
}) {
  const open = useCallback(() => onOpen(connection), [connection, onOpen]);
  return (
    <SettingsDetailRow
      label={connection.label}
      hint={`${PROVIDER_LABEL[connection.provider]} · ${connection.id} · ${connection.baseUrl}`}
      onPress={open}
      testID={`provider-connection-${connection.id}`}
    />
  );
}

/** A text input that reports its field name, so the parent can pass one stable handler. */
function DraftInput({
  field,
  label,
  value,
  invalid,
  onChangeText,
  ...inputProps
}: Omit<Partial<FormTextInputProps>, "onChangeText" | "value"> & {
  field: TextField;
  label: string;
  value: string;
  invalid: boolean;
  onChangeText: (field: TextField, text: string) => void;
}) {
  const handleChange = useCallback(
    (text: string) => onChangeText(field, text),
    [field, onChangeText],
  );
  return (
    <FormTextInput
      {...inputProps}
      initialValue={value}
      onChangeText={handleChange}
      testID={`provider-connection-field-${field}`}
      accessibilityLabel={label}
      invalid={invalid}
    />
  );
}

function ConnectionForm({
  draft,
  editing,
  storage,
  errors,
  attempted,
  busy,
  canAct,
  onChangeText,
  onSelectProvider,
  onSelectAuth,
  onTogglePrivateFile,
  onSave,
  onBack,
}: {
  draft: ConnectionDraft;
  editing: ProviderConnection | null;
  storage: ConnectionStorage | null;
  errors: ConnectionFormErrors;
  attempted: boolean;
  busy: boolean;
  canAct: boolean;
  onChangeText: (field: TextField, text: string) => void;
  onSelectProvider: (provider: ConnectionProvider) => void;
  onSelectAuth: (auth: ConnectionAuth) => void;
  onTogglePrivateFile: () => void;
  onSave: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [replacing, setReplacing] = useState(false);
  const replaceKey = useCallback(() => setReplacing(true), []);
  const authOptions = useMemo(
    () => [
      { value: "api-key" as const, label: t("settings.providerConnections.authApiKey") },
      { value: "bearer" as const, label: t("settings.providerConnections.authBearer") },
    ],
    [t],
  );
  const fieldError = (field: ConnectionField) =>
    attempted && errors[field] ? t(FIELD_ERROR_KEY[field]) : null;
  const idError = fieldError("id");
  const urlError = fieldError("baseUrl");
  const labelError = fieldError("label");
  const modelsError = fieldError("models");
  const keyError = fieldError("apiKey");
  const privateFileError = fieldError("privateFile");
  const showPrivateFile =
    storage === "private-file" && (!editing || draft.apiKey.trim().length > 0);

  return (
    <View style={styles.content} testID="provider-connections-form">
      {editing ? (
        <>
          <Field label={t("settings.providerConnections.provider")}>
            <FormTextInput
              initialValue={PROVIDER_LABEL[draft.provider]}
              editable={false}
              accessibilityLabel={t("settings.providerConnections.provider")}
            />
          </Field>
          <Field
            label={t("settings.providerConnections.url")}
            hint={t("settings.providerConnections.fixedHint")}
          >
            <FormTextInput
              initialValue={draft.baseUrl}
              editable={false}
              accessibilityLabel={t("settings.providerConnections.url")}
            />
          </Field>
        </>
      ) : (
        <Field label={t("settings.providerConnections.provider")}>
          <SegmentedControl
            options={PROVIDER_OPTIONS}
            value={draft.provider}
            onValueChange={onSelectProvider}
            fill
          />
        </Field>
      )}
      <Field label={t("settings.providerConnections.label")} error={labelError}>
        <DraftInput
          field="label"
          label={t("settings.providerConnections.label")}
          value={draft.label}
          invalid={labelError !== null}
          onChangeText={onChangeText}
        />
      </Field>
      {!editing ? (
        <>
          <Field
            label={t("settings.providerConnections.url")}
            hint={t(
              draft.provider === "codex"
                ? "settings.providerConnections.codexUrl"
                : "settings.providerConnections.claudeUrl",
            )}
            error={urlError}
          >
            <DraftInput
              {...URL_INPUT}
              field="baseUrl"
              label={t("settings.providerConnections.url")}
              value={draft.baseUrl}
              invalid={urlError !== null}
              onChangeText={onChangeText}
            />
          </Field>
          {draft.provider === "claude" ? (
            <Field label={t("settings.providerConnections.auth")}>
              <SegmentedControl
                options={authOptions}
                value={draft.auth}
                onValueChange={onSelectAuth}
                fill
              />
            </Field>
          ) : null}
        </>
      ) : null}
      <Field
        label={t("settings.providerConnections.models")}
        hint={t(
          draft.provider === "codex"
            ? "settings.providerConnections.modelsRequiredHint"
            : "settings.providerConnections.modelsHint",
        )}
        error={modelsError}
      >
        <DraftInput
          {...PLAIN_INPUT}
          field="models"
          label={t("settings.providerConnections.models")}
          value={draft.models}
          invalid={modelsError !== null}
          onChangeText={onChangeText}
        />
      </Field>
      {editing && !replacing ? (
        <Button variant="outline" onPress={replaceKey} testID="provider-connection-replace">
          {t("settings.providerConnections.replace")}
        </Button>
      ) : (
        <>
          {" "}
          <Field
            label={t("settings.providerConnections.apiKey")}
            hint={t(
              editing
                ? "settings.providerConnections.keepKeyHint"
                : "settings.providerConnections.apiKeyHint",
            )}
            error={keyError}
          >
            <DraftInput
              {...KEY_INPUT}
              field="apiKey"
              label={t("settings.providerConnections.apiKey")}
              value={draft.apiKey}
              invalid={keyError !== null}
              onChangeText={onChangeText}
            />
          </Field>
          <Text style={styles.hint}>{t("settings.providerConnections.spend")}</Text>
        </>
      )}
      {!editing ? (
        <Field
          label={t("settings.providerConnections.id")}
          hint={t("settings.providerConnections.idHint")}
          error={idError}
        >
          <DraftInput
            key={draft.label}
            {...PLAIN_INPUT}
            field="id"
            label={t("settings.providerConnections.id")}
            value={draft.id}
            invalid={idError !== null}
            onChangeText={onChangeText}
          />
        </Field>
      ) : null}
      {showPrivateFile ? (
        <>
          <Alert
            variant="warning"
            description={t("settings.providerConnections.privateFileNotice")}
          />
          <CheckboxRow
            checked={draft.allowPrivateFile}
            style={styles.checkRow}
            onToggle={onTogglePrivateFile}
            accessibilityLabel={t("settings.providerConnections.allowPrivateFile")}
            testID="provider-connection-allow-private-file"
          >
            <Text style={styles.consent}>{t("settings.providerConnections.allowPrivateFile")}</Text>
          </CheckboxRow>
          {privateFileError ? <Alert variant="error" description={privateFileError} /> : null}
        </>
      ) : null}
      <Button
        variant="default"
        loading={busy}
        disabled={!canAct}
        onPress={onSave}
        testID="provider-connection-save"
      >
        {t("settings.providerConnections.save")}
      </Button>
      <Button variant="ghost" disabled={busy} onPress={onBack}>
        {t("common.actions.cancel")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  content: { gap: theme.spacing[4] },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  consent: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
