import type { Account, AccountState, ReleaseItem, ReleasePlan, ReleasePurpose, ReleaseRequestItem } from "../shared/contracts";
import type { Tone } from "./format";

/** A negative CLI probe is not evidence that a browser sign-in is still open. */
export function signInFeedback(account: Account): { text: string; tone: Tone } {
  if (account.authStatus === "ready") return { text: "Sign-in confirmed.", tone: "success" };
  if (account.authStatus === "error") return { text: account.provider === "claude"
    ? "Cannot check sign-in. Check credential access and, on macOS, unlock Keychain and allow Claude Code access. Then try again."
    : "Cannot check sign-in. Check this host’s Codex credentials, then try again.", tone: "warning" };
  if (account.authStatus === "unknown") return { text: "Sign-in could not be confirmed. Check this host’s CLI configuration, then try again.", tone: "warning" };
  return { text: account.source === "system"
    ? `Sign in with ${account.provider === "claude" ? "claude auth login" : "codex login"} on this host, then check again.`
    : "Sign in to this account to use it in agents.", tone: "warning" };
}

/** Why the account cannot be removed yet. With the daemon's release plan the agents are listed there instead: only the
 * daemon sees the account an agent is being launched on, so the snapshot's bindings stand in only without one. */
export function accountRemovalBlockers(account: Account, state: AccountState, plan?: ReleasePlan): string[] {
  const blockers: string[] = [];
  if (account.source === "system") blockers.push("This is the host’s CLI sign-in. Manage it in the CLI; it cannot be removed here.");
  if (account.login) blockers.push("Finish or cancel sign-in first.");
  if (state.defaults[account.provider] === account.id) blockers.push("Clear this account’s default first.");
  // An archived agent's binding is released when the account is removed; the server refuses if its CLI still runs.
  if (!plan && state.bindings.some(binding => !binding.archived && (binding.currentAccountId === account.id || binding.pendingAccountId === account.id))) {
    blockers.push("Switch agents to another account and clear pending selections first.");
  }
  return blockers;
}

/** The plan's agents that keep the purpose from going ahead. Archived agents are released by the removal or sign-in
 * itself once their CLI has stopped; a mere selection does not keep a sign-in from starting. */
export function releaseNeeded(plan: ReleasePlan, purpose: ReleasePurpose): ReleaseItem[] {
  return plan.agents.filter(item => item.state !== "archived" && (purpose === "remove" || item.blocksSignIn));
}

export const releaseStateLabel: Record<ReleaseItem["state"], string> = {
  idle: "Idle", busy: "Running", creating: "Starting", switching: "Switching", unknown: "Not reported", archived: "Archived",
};
const roleLabel: Record<ReleaseItem["role"], string | null> = { current: null, launching: "starting on this account", pending: "selected for its next turn" };
export const releaseRowText = (item: ReleaseItem) => [item.title || `Agent ${item.agentId}`, releaseStateLabel[item.state], roleLabel[item.role]].filter(Boolean).join(" · ");

/** One choice per action a row offers, a move per target account. Values: `switch:<accountId>`, `archive`, `clearPending`. */
export function releaseChoices(item: ReleaseItem, plan: ReleasePlan): { value: string; label: string }[] {
  return item.actions.flatMap(action => action === "switch" ? plan.targets.map(target => ({ value: `switch:${target.accountId}`, label: `Move to ${target.label}` }))
    : [{ value: action, label: action === "archive" ? "Archive" : "Clear selection" }]);
}

/** A row's preselected choice: a move to the provider's default, else to the Current CLI, else the first offered. */
export function defaultReleaseChoice(item: ReleaseItem, plan: ReleasePlan, state: AccountState, account: Account): string | null {
  const choices = releaseChoices(item, plan).map(choice => choice.value);
  const preferred = [state.defaults[account.provider], `system-${account.provider}`].map(id => `switch:${id}`);
  return preferred.find(value => choices.includes(value)) ?? choices[0] ?? null;
}

/** The release request for the purpose, or null when nothing needs releasing or a needed agent has no valid choice. */
export function releaseRequest(plan: ReleasePlan, purpose: ReleasePurpose, chosen: (item: ReleaseItem) => string | null): ReleaseRequestItem[] | null {
  const items = releaseNeeded(plan, purpose).map(item => ({ item, choice: chosen(item) }));
  if (!items.length || items.some(({ item, choice }) => !choice || !releaseChoices(item, plan).some(option => option.value === choice))) return null;
  return items.map(({ item, choice }): ReleaseRequestItem => choice!.startsWith("switch:")
    ? { agentId: item.agentId, action: "switch", toAccountId: choice!.slice("switch:".length) }
    : { agentId: item.agentId, action: choice as "archive" | "clearPending" });
}
