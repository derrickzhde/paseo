import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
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
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { ProviderConnection, ProviderConnectionAction } from "@getpaseo/protocol/messages";
import {
  buildCreateAction,
  buildUpdateAction,
  connectionErrorKey,
  defaultAuthFor,
  validateConnectionForm,
  type ConnectionAuth,
  type ConnectionDraft,
  type ConnectionField,
  type ConnectionFormErrors,
  type ConnectionProvider,
  type ConnectionStorage,
} from "./connection-form";
import { OVERLAY_SHEET_FRAME, type ProviderSheetFrame } from "./sheet-frame";

type ConnectionView = { kind: "list" } | { kind: "form"; editing: ProviderConnection | null };
type FailureKey = "settings.providerConnections.error" | "settings.providerConnections.testFailed";
type TextField = "label" | "id" | "baseUrl" | "models" | "apiKey";

const PROVIDER_LABEL: Record<ConnectionProvider, string> = { claude: "Claude", codex: "Codex" };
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
}: {
  serverId: string;
  visible: boolean;
  onClose: () => void;
  frame?: ProviderSheetFrame;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [connections, setConnections] = useState<ProviderConnection[]>([]);
  const [storage, setStorage] = useState<ConnectionStorage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<ConnectionView>({ kind: "list" });
  const [draft, setDraft] = useState<ConnectionDraft>(EMPTY_DRAFT);
  // Changes each time a form opens, so the whole form remounts with fresh input values.
  const [formKey, setFormKey] = useState(0);
  const [attempted, setAttempted] = useState(false);
  // Bumped when the sheet closes; answers from an earlier opening are dropped.
  const sessionRef = useRef(0);
  // Only the latest request may update the sheet.
  const requestRef = useRef(0);

  const run = useCallback(
    async (action: ProviderConnectionAction, failure: FailureKey) => {
      if (!client) return null;
      const session = sessionRef.current;
      const request = ++requestRef.current;
      const isCurrent = () => session === sessionRef.current && request === requestRef.current;
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const result = await client.manageProviderConnections(action);
        if (!isCurrent()) return null;
        setConnections(result.connections);
        setStorage(result.storage);
        return result;
      } catch (cause) {
        if (isCurrent()) setError(t(connectionErrorKey(cause) ?? failure));
        return null;
      } finally {
        if (isCurrent()) setBusy(false);
      }
    },
    [client, t],
  );

  useEffect(() => {
    if (visible && client) void run({ kind: "list" }, "settings.providerConnections.error");
  }, [visible, client, run]);

  const closeSheet = useCallback(() => {
    sessionRef.current += 1;
    requestRef.current += 1;
    setConnections([]);
    setStorage(null);
    setBusy(false);
    setError(null);
    setNotice(null);
    setDraft(EMPTY_DRAFT);
    setView({ kind: "list" });
    setAttempted(false);
    onClose();
  }, [onClose]);

  const openForm = useCallback((editing: ProviderConnection | null) => {
    setDraft(editing ? draftFrom(editing) : EMPTY_DRAFT);
    setFormKey((key) => key + 1);
    setAttempted(false);
    setError(null);
    setNotice(null);
    setView({ kind: "form", editing });
  }, []);
  const openCreate = useCallback(() => openForm(null), [openForm]);
  const openEdit = useCallback(
    (connection: ProviderConnection) => openForm(connection),
    [openForm],
  );
  const backToList = useCallback(() => {
    setAttempted(false);
    setError(null);
    setNotice(null);
    setDraft(EMPTY_DRAFT);
    setView({ kind: "list" });
  }, []);
  const changeText = useCallback(
    (field: TextField, text: string) => setDraft((current) => ({ ...current, [field]: text })),
    [],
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

  const editing = view.kind === "form" ? view.editing : null;
  const errors = useMemo(
    () =>
      validateConnectionForm(draft, {
        editing: editing !== null,
        existingIds: connections.map((connection) => connection.id),
        storage,
      }),
    [draft, editing, connections, storage],
  );

  const save = useCallback(async () => {
    setAttempted(true);
    if (Object.keys(errors).length > 0 || busy) return;
    const result = await run(
      editing ? buildUpdateAction(draft, editing) : buildCreateAction(draft),
      "settings.providerConnections.error",
    );
    if (!result) return;
    setDraft(EMPTY_DRAFT);
    setView({ kind: "list" });
    setAttempted(false);
    setNotice(t("settings.providerConnections.saved"));
  }, [busy, draft, editing, errors, run, t]);

  const test = useCallback(
    async (connection: ProviderConnection) => {
      const result = await run(
        { kind: "test", id: connection.id },
        "settings.providerConnections.testFailed",
      );
      if (result) {
        setNotice(
          t("settings.providerConnections.testOk", { models: result.modelIds?.length ?? 0 }),
        );
      }
    },
    [run, t],
  );

  const remove = useCallback(
    async (connection: ProviderConnection) => {
      const session = sessionRef.current;
      const confirmed = await confirmDialog({
        title: t("settings.providerConnections.removeTitle", { label: connection.label }),
        message: t("settings.providerConnections.removeMessage"),
        confirmLabel: t("settings.providerConnections.remove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed || session !== sessionRef.current) return;
      const result = await run(
        { kind: "remove", id: connection.id, revision: connection.revision },
        "settings.providerConnections.error",
      );
      if (!result) return;
      setDraft(EMPTY_DRAFT);
      setView({ kind: "list" });
      setNotice(t("settings.providerConnections.removed"));
    },
    [run, t],
  );

  const onSave = useCallback(() => void save(), [save]);
  const onTest = useCallback(() => {
    if (editing) void test(editing);
  }, [editing, test]);
  const onRemove = useCallback(() => {
    if (editing) void remove(editing);
  }, [editing, remove]);

  const onBack = view.kind === "form" ? backToList : closeSheet;
  const showBack = view.kind === "form" || frame.returns;
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.providerConnections.title"),
      back: showBack ? { onPress: onBack, accessibilityLabel: t("common.back") } : undefined,
    }),
    [onBack, showBack, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={closeSheet}
      showCloseButton={!frame.returns}
      desktopMaxWidth={frame.desktopMaxWidth}
      desktopHeight={frame.desktopHeight}
      snapPoints={frame.snapPoints}
      testID="provider-connections-sheet"
    >
      <View style={styles.content}>
        {error ? (
          <Alert variant="error" description={error} testID="provider-connections-error" />
        ) : null}
        {notice ? (
          <Alert variant="success" description={notice} testID="provider-connections-notice" />
        ) : null}
        {view.kind === "list" ? (
          <ConnectionList
            connections={connections}
            empty={storage !== null && connections.length === 0}
            loading={storage === null && busy}
            onOpen={openEdit}
            onAdd={openCreate}
          />
        ) : (
          <ConnectionForm
            key={formKey}
            draft={draft}
            editing={editing}
            storage={storage}
            errors={errors}
            attempted={attempted}
            busy={busy}
            canAct={client !== null && storage !== null}
            onChangeText={changeText}
            onSelectProvider={selectProvider}
            onSelectAuth={selectAuth}
            onTogglePrivateFile={togglePrivateFile}
            onSave={onSave}
            onTest={onTest}
            onRemove={onRemove}
          />
        )}
      </View>
    </AdaptiveModalSheet>
  );
}

function ConnectionList({
  connections,
  empty,
  loading,
  onOpen,
  onAdd,
}: {
  connections: ProviderConnection[];
  empty: boolean;
  loading: boolean;
  onOpen: (connection: ProviderConnection) => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsCard testID="provider-connections-list">
      {connections.map((connection) => (
        <ConnectionRow key={connection.id} connection={connection} onOpen={onOpen} />
      ))}
      {empty ? <SettingsRow label={t("settings.providerConnections.empty")} /> : null}
      {loading ? <SettingsRow label={t("settings.providerConnections.loading")} /> : null}
      {!loading && (empty || connections.length > 0) ? (
        <SettingsAddRow
          label={t("settings.providerConnections.add")}
          onPress={onAdd}
          testID="provider-connections-add"
        />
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
  onTest,
  onRemove,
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
  onTest: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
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
        <>
          <Field label={t("settings.providerConnections.provider")}>
            <SegmentedControl
              options={PROVIDER_OPTIONS}
              value={draft.provider}
              onValueChange={onSelectProvider}
              fill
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
          <Field
            label={t("settings.providerConnections.id")}
            hint={t("settings.providerConnections.idHint")}
            error={idError}
          >
            <DraftInput
              {...PLAIN_INPUT}
              field="id"
              label={t("settings.providerConnections.id")}
              value={draft.id}
              invalid={idError !== null}
              onChangeText={onChangeText}
            />
          </Field>
          <Field
            label={t("settings.providerConnections.url")}
            hint={t("settings.providerConnections.urlHint")}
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
        </>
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
      {editing ? (
        <>
          <Button
            variant="outline"
            disabled={busy || !canAct}
            onPress={onTest}
            testID="provider-connection-test"
          >
            {t("settings.providerConnections.test")}
          </Button>
          <Button
            variant="destructive"
            disabled={busy || !canAct}
            onPress={onRemove}
            testID="provider-connection-remove"
          >
            {t("settings.providerConnections.remove")}
          </Button>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4] },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  consent: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
