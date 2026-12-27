import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  isUsagePlan,
  usagePlans,
  usagePlanIds,
  usageCloudAction,
} from "@getpaseo/protocol/usage-plans";
import { Alert } from "@/components/ui/alert";
import { menuRowContentInset } from "@/components/ui/menu";
import { useIsCompactFormFactor } from "@/constants/layout";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput, type FormTextInputProps } from "@/components/ui/form-field";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { MenuSettingsRows, SettingsRow } from "@/components/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { ManagedUsageSource, Vm2apiUsageMode } from "@getpaseo/protocol/messages";
import {
  EMPTY_API_SOURCE_DRAFT,
  apiSourceEndpoint,
  apiSourceErrorCode,
  updateApiSourceDraft,
  validateApiSourceDraft,
  type ApiSourceDraft,
  type ApiSourceErrorCode,
  type ApiSourceField,
  type ApiSourceStorage,
} from "./api-source-form";
import { usageReportsQueryKey } from "./reports";

interface SourceList {
  sources: ManagedUsageSource[];
  storage: ApiSourceStorage;
}

interface SourceFeedback {
  variant: "success" | "error";
  message: string;
}

type Template = ApiSourceDraft["template"];
const TEMPLATE_OPTIONS: SelectFieldOption<Template>[] = [
  { id: "sub2api", value: "sub2api", label: "Sub2API" },
  { id: "codex", value: "codex", label: "Codex" },
  { id: "openrouter", value: "openrouter", label: "OpenRouter" },
  { id: "vm2api", value: "vm2api", label: "vm2api", testID: "usage-api-source-vm2api" },
  ...usagePlanIds.map((id) => ({
    id,
    value: id,
    label: usagePlans[id].label,
    testID: "usage-api-source-" + id,
  })),
  {
    id: "baidu",
    value: "baidu",
    label: "Baidu · 百度千帆 Token Plan",
    testID: "usage-api-source-baidu",
  },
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
  accessKeyId: "providerUsage.apiSourcesErrorId",
  label: "providerUsage.apiSourcesErrorLabel",
  baseUrl: "providerUsage.apiSourcesErrorBaseUrl",
  apiKey: "providerUsage.apiSourcesErrorKey",
  authorization: "providerUsage.apiSourcesErrorAuthorization",
  privateFile: "providerUsage.apiSourcesErrorPlaintext",
} as const satisfies Record<ApiSourceField, string>;

/**
 * Managed API usage sources for one host. Secrets live only in this page's draft state: a save,
 * a cancel, or a host change drops them, and the host change remounts the page.
 */
export function ApiSourcesPage({ serverId, addOnly }: { serverId: string; addOnly?: boolean }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const compact = useIsCompactFormFactor();
  const queryClient = useQueryClient();
  const [sources, setSources] = useState<ManagedUsageSource[]>([]);
  const [storage, setStorage] = useState<ApiSourceStorage | null>(null);
  const [draft, setDraft] = useState<ApiSourceDraft>(EMPTY_API_SOURCE_DRAFT);
  // Changes when the form clears, so the inputs remount with empty values.
  const [formKey, setFormKey] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<SourceFeedback | null>(null);
  // Only the latest request may update the page. Unmount bumps it, dropping pending answers.
  const requestRef = useRef(0);
  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  const endpoint = apiSourceEndpoint(draft);
  const errors = useMemo(() => validateApiSourceDraft(draft, storage), [draft, storage]);

  const applyList = useCallback(
    (result: SourceList) => {
      // The shortcut needs the host's storage policy, but never its saved account rows.
      if (!addOnly) setSources(result.sources);
      setStorage(result.storage);
    },
    [addOnly],
  );

  const run = useCallback(
    async <T,>(
      operation: () => Promise<T>,
      apply: (result: T) => void,
      failure: (cause: unknown) => string,
    ) => {
      const request = ++requestRef.current;
      const isCurrent = () => request === requestRef.current;
      setBusy(true);
      setFeedback(null);
      try {
        const result = await operation();
        if (isCurrent()) apply(result);
      } catch (cause) {
        if (isCurrent()) setFeedback({ variant: "error", message: failure(cause) });
      } finally {
        if (isCurrent()) setBusy(false);
      }
    },
    [],
  );

  const failGeneric = useCallback(() => t(ERROR_KEY.generic), [t]);

  const load = useCallback(async () => {
    if (!client) return;
    await run(() => client.manageUsageSources({ kind: "list" }), applyList, failGeneric);
  }, [applyList, client, failGeneric, run]);
  useEffect(() => {
    void load();
  }, [load]);

  const change = useCallback((patch: Partial<ApiSourceDraft>) => {
    setFeedback(null);
    setDraft((current) => updateApiSourceDraft(current, patch));
  }, []);
  const changeLabel = useCallback((label: string) => change({ label }), [change]);
  const toggleAuthorized = useCallback(
    () => setDraft((current) => ({ ...current, authorized: !current.authorized })),
    [],
  );
  const togglePrivateFile = useCallback(
    () => setDraft((current) => ({ ...current, allowPrivateFile: !current.allowPrivateFile })),
    [],
  );

  const clear = useCallback(() => {
    setDraft(EMPTY_API_SOURCE_DRAFT);
    setFormKey((key) => key + 1);
    setAttempted(false);
    setFeedback(null);
  }, []);

  const save = useCallback(async () => {
    setAttempted(true);
    const template = draft.template;
    if (!client || !endpoint || template === "baidu" || busy || Object.keys(errors).length > 0)
      return;
    await run(
      () =>
        client.manageUsageSources({
          kind: "add",
          template,
          accessKeyId: draft.accessKeyId?.trim(),
          vm2apiMode: draft.vm2apiMode,
          label: draft.label.trim() || undefined,
          baseUrl: draft.baseUrl.trim(),
          authorizedUrl: endpoint,
          apiKey: draft.apiKey.trim(),
          allowPrivateFile: draft.allowPrivateFile,
        }),
      (result) => {
        applyList(result);
        clear();
        if (addOnly)
          setFeedback({ variant: "success", message: t("providerUsage.apiSourceAdded") });
        void queryClient.invalidateQueries({ queryKey: usageReportsQueryKey(serverId) });
      },
      (cause) => t(ERROR_KEY[apiSourceErrorCode(cause)]),
    );
  }, [
    addOnly,
    applyList,
    busy,
    client,
    clear,
    draft,
    endpoint,
    errors,
    queryClient,
    run,
    serverId,
    t,
  ]);

  const remove = useCallback(
    async (source: ManagedUsageSource) => {
      if (!client) return;
      const request = requestRef.current;
      const confirmed = await confirmDialog({
        title: t("providerUsage.apiSourcesRemoveTitle", { label: source.label }),
        message: t("providerUsage.apiSourcesRemoveMessage"),
        confirmLabel: t("providerUsage.apiSourcesRemove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed || request !== requestRef.current) return;
      await run(
        () => client.manageUsageSources({ kind: "remove", id: source.id }),
        (result) => {
          applyList(result);
          void queryClient.invalidateQueries({ queryKey: usageReportsQueryKey(serverId) });
        },
        failGeneric,
      );
    },
    [applyList, client, failGeneric, queryClient, run, serverId, t],
  );

  const fieldError = useCallback(
    (field: ApiSourceField) => (attempted && errors[field] ? t(FIELD_ERROR_KEY[field]) : null),
    [attempted, errors, t],
  );
  const labelError = fieldError("label");
  const privateFileError = fieldError("privateFile");
  const formWidth = compact ? undefined : styles.desktopForm;
  const canSave =
    client !== null &&
    storage !== null &&
    !busy &&
    !!endpoint &&
    !errors.authorization &&
    !errors.privateFile;

  return (
    <MenuSettingsRows>
      {feedback ? (
        <View style={formWidth}>
          <Alert
            variant={feedback.variant}
            description={feedback.message}
            testID={`usage-api-source-${feedback.variant}`}
          />
        </View>
      ) : null}
      {sources.map((source) => (
        <ApiSourceRow key={source.id} source={source} disabled={busy} onRemove={remove} />
      ))}
      {!addOnly && storage !== null && sources.length === 0 ? (
        <SettingsRow label={t("providerUsage.apiSourcesEmpty")} />
      ) : null}
      {storage === null && busy ? (
        <SettingsRow label={t("providerUsage.apiSourcesLoading")} />
      ) : null}
      <View key={formKey} style={[styles.form, formWidth]} testID="usage-api-source-form">
        <SourceTemplateFields
          serverId={serverId}
          disabled={busy}
          template={draft.template}
          mode={draft.vm2apiMode}
          change={change}
        />
        {draft.template === "baidu" ? (
          <Button variant="outline" testID="usage-baidu-console" onPress={openBaiduPlan}>
            {t("providerUsage.apiSourcesConsole")}
          </Button>
        ) : (
          <>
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
            <UsageCredentials
              draft={draft}
              endpoint={endpoint}
              busy={busy}
              change={change}
              fieldError={fieldError}
              toggleAuthorized={toggleAuthorized}
            />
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
                {t("common.actions.save")}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onPress={clear}
                testID="usage-api-source-cancel"
              >
                {t("common.actions.cancel")}
              </Button>
            </View>
          </>
        )}
      </View>
    </MenuSettingsRows>
  );
}

function UsageCredentials({
  draft,
  endpoint,
  busy,
  change,
  fieldError,
  toggleAuthorized,
}: {
  draft: ApiSourceDraft;
  endpoint: string | null;
  busy: boolean;
  change: (patch: Partial<ApiSourceDraft>) => void;
  fieldError: (field: ApiSourceField) => string | null;
  toggleAuthorized: () => void;
}) {
  const { t } = useTranslation();
  const cloudAction = usageCloudAction(draft.template);
  const consent = cloudAction
    ? t("providerUsage.apiSourcesSign", { endpoint, action: cloudAction })
    : t("providerUsage.apiSourcesAuthorize", { endpoint });
  const keyLabel = cloudAction ? "AccessKey Secret" : t("providerUsage.apiSourcesKey");
  const changeBaseUrl = useCallback((baseUrl: string) => change({ baseUrl }), [change]);
  const changeId = useCallback((accessKeyId: string) => change({ accessKeyId }), [change]);
  const changeKey = useCallback((apiKey: string) => change({ apiKey }), [change]);
  const baseUrlError =
    draft.baseUrl && !endpoint ? t(FIELD_ERROR_KEY.baseUrl) : fieldError("baseUrl");
  const keyError = fieldError("apiKey");
  const authorizationError = fieldError("authorization");
  return (
    <>
      {!isUsagePlan(draft.template) ? (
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
      ) : null}
      {cloudAction ? (
        <Field label="AccessKey ID" error={fieldError("accessKeyId")}>
          <FormTextInput
            {...KEY_INPUT}
            key={draft.template}
            editable={!busy}
            initialValue={draft.accessKeyId ?? ""}
            onChangeText={changeId}
            accessibilityLabel="AccessKey ID"
            invalid={!!fieldError("accessKeyId")}
            testID="usage-api-source-id"
          />
        </Field>
      ) : null}
      <Field label={keyLabel} error={keyError}>
        <FormTextInput
          key={isUsagePlan(draft.template) ? draft.template : "gateway"}
          {...KEY_INPUT}
          editable={!busy}
          initialValue={draft.apiKey}
          onChangeText={changeKey}
          accessibilityLabel={keyLabel}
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
            accessibilityLabel={consent}
            style={styles.checkRow}
            testID="usage-api-source-authorize"
          >
            <Text style={styles.consent}>{consent}</Text>
          </CheckboxRow>
          {authorizationError ? <Alert variant="error" description={authorizationError} /> : null}
        </>
      ) : null}
    </>
  );
}

function templateHint(template: Template) {
  if (template === "baidu") return "providerUsage.apiSourcesBaidu";
  if (!isUsagePlan(template)) return TEMPLATE_HINT[template];
  if (usageCloudAction(template)) return "providerUsage.apiSourcesCloud";
  if (template === "deepseek") return "providerUsage.apiSourcesBalance";
  return "providerUsage.apiSourcesPlan";
}

function openBaiduPlan() {
  void openExternalUrl("https://console.bce.baidu.com/qianfan/resource/token-plan");
}
function SourceTemplateFields({
  disabled,
  serverId,
  template,
  mode,
  change,
}: {
  serverId: string;
  disabled: boolean;
  template: Template;
  mode?: Vm2apiUsageMode;
  change: (patch: Partial<ApiSourceDraft>) => void;
}) {
  const { t } = useTranslation();
  const supportsVm2api = useHostFeature(serverId, "vm2apiUsage");
  const supportsPlans = useHostFeature(serverId, "planUsageSources");
  const templates = useMemo(
    () =>
      TEMPLATE_OPTIONS.filter(({ value }) =>
        value === "vm2api" ? supportsVm2api : !isUsagePlan(value) || supportsPlans,
      ),
    [supportsPlans, supportsVm2api],
  );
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
    (nextTemplate: Template) => change({ template: nextTemplate }),
    [change],
  );
  const changeMode = useCallback((vm2apiMode: Vm2apiUsageMode) => change({ vm2apiMode }), [change]);
  return (
    <>
      <SelectField<Template>
        label={t("providerUsage.apiSourcesTemplate")}
        options={templates}
        selectedDisplay={templates.find((option) => option.value === template) ?? null}
        value={template}
        searchable
        searchPlaceholder={t("common.placeholders.search")}
        emptyText={t("common.empty.noResults")}
        placeholder={t("providerUsage.apiSourcesTemplate")}
        onChange={changeTemplate}
        disabled={disabled}
        hint={t(templateHint(template))}
        triggerTestID="usage-api-source-template"
      />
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

function ApiSourceRow({
  source,
  disabled,
  onRemove,
}: {
  source: ManagedUsageSource;
  disabled: boolean;
  onRemove: (source: ManagedUsageSource) => Promise<void>;
}) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => void onRemove(source), [onRemove, source]);
  const mode =
    source.vm2apiMode === "upstream"
      ? t("providerUsage.apiSourcesUpstream")
      : t("providerUsage.apiSourcesQuota");
  const name = isUsagePlan(source.template) ? usagePlans[source.template].label : source.template;
  const template = source.template === "vm2api" ? `vm2api · ${mode}` : name;
  return (
    <SettingsRow
      label={source.label}
      hint={`${template} · ${source.endpoint}`}
      testID={`usage-api-source-${source.id}`}
    >
      <Button variant="destructive" disabled={disabled} onPress={handleRemove}>
        {t("providerUsage.apiSourcesRemove")}
      </Button>
    </SettingsRow>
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
  consent: {
    flex: 1,
    minWidth: 0,
    overflowWrap: "anywhere",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  actions: { flexDirection: "row", gap: theme.spacing[2] },
}));
