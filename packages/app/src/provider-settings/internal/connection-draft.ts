import { generateDraftId } from "@/stores/draft-keys";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";

export function openConnectionDraft(
  serverId: string,
  workspaceId: string,
  cwd: string,
  provider: string,
  model: string | null,
) {
  navigateToWorkspace({
    serverId,
    workspaceId,
    target: {
      kind: "draft",
      draftId: generateDraftId(),
      setup: { provider, cwd, model, modeId: null, thinkingOptionId: null, providerOptions: {} },
    },
  });
}
