import { describe, expect, it } from "vitest";
import { accountRemovalBlockers, defaultReleaseChoice, releaseNeeded, releaseRequest, signInFeedback } from "../client/account-state";
import type { Account, AccountState, ReleaseItem, ReleasePlan } from "../shared/contracts";

const account: Account = { id: "account", provider: "claude", source: "managed", label: "Work", email: null, plan: null, authStatus: "ready", createdAt: "2026-11-06", login: null };
const state = { defaults: { claude: null, codex: null }, bindings: [] } as unknown as AccountState;

describe("account recovery guidance", () => {
  it("asks to restore credential access rather than finish an unstarted browser sign-in", () => {
    const feedback = signInFeedback({ ...account, source: "system", authStatus: "error" });
    expect(feedback.text).toContain("Keychain");
    expect(feedback.text).not.toContain("browser");
    expect(feedback.tone).toBe("warning");
  });
  it("uses the CLI's own login command for a genuinely signed-out system account", () => {
    expect(signInFeedback({ ...account, source: "system", authStatus: "needs_auth" }).text).toContain("claude auth login");
    expect(signInFeedback({ ...account, provider: "codex", source: "system", authStatus: "needs_auth" }).text).toContain("codex login");
    expect(signInFeedback({ ...account, provider: "codex", authStatus: "error" }).text).not.toContain("Claude");
  });
});

describe("removal confirmation", () => {
  it("allows an unused managed account to be removed", () => {
    expect(accountRemovalBlockers(account, state)).toEqual([]);
  });
  it("explains every prerequisite before enabling removal, including the default", () => {
    const busy = { ...state, defaults: { ...state.defaults, claude: account.id }, bindings: [{ currentAccountId: account.id, pendingAccountId: null }] } as AccountState;
    const blockers = accountRemovalBlockers({ ...account, login: { sessionId: "login", mode: "browser" } }, busy);
    expect(blockers).toHaveLength(3);
    expect(blockers.join(" ")).toContain("default");
    expect(blockers.join(" ")).toContain("Switch agents");
    expect(accountRemovalBlockers(account, { ...state, bindings: [{ currentAccountId: "other", pendingAccountId: account.id }] } as AccountState)).toHaveLength(1);
  });
  it("does not count archived agents against removal", () => {
    const archived = { ...state, bindings: [{ currentAccountId: account.id, pendingAccountId: null, archived: true }, { currentAccountId: "other", pendingAccountId: account.id, archived: true }] } as AccountState;
    expect(accountRemovalBlockers(account, archived)).toEqual([]);
    expect(accountRemovalBlockers(account, { ...archived, bindings: [...archived.bindings, { currentAccountId: account.id, pendingAccountId: null }] } as AccountState)).toHaveLength(1);
  });
  it("keeps the host CLI account outside plugin-owned deletion", () => {
    expect(accountRemovalBlockers({ ...account, source: "system" }, state).join(" ")).toContain("cannot be removed here");
  });
});

describe("release plan", () => {
  const item = (agentId: string, extra: Partial<ReleaseItem> = {}): ReleaseItem => ({ agentId, title: null, role: "current", state: "idle", actions: ["switch", "archive"], reason: null, blocksSignIn: true, ...extra });
  const plan = (...agents: ReleaseItem[]): ReleasePlan => ({ agents, targets: [{ accountId: "system-claude", label: "Current CLI · Claude" }, { accountId: "other", label: "Other" }] });
  it("leaves the agents to the daemon's plan, which also sees the account an agent is being launched on", () => {
    const used = { ...state, bindings: [{ currentAccountId: account.id, pendingAccountId: null }] } as AccountState;
    expect(accountRemovalBlockers(account, used, plan(item("a1")))).toEqual([]);
    expect(accountRemovalBlockers(account, { ...used, defaults: { claude: account.id, codex: null } }, plan())).toHaveLength(1);
  });
  it("needs every live agent for removal but only the blocking ones for sign-in", () => {
    const released = plan(item("a1"), item("a2", { role: "pending", actions: ["clearPending"], blocksSignIn: false }), item("a3", { state: "archived", actions: [] }));
    expect(releaseNeeded(released, "remove").map(i => i.agentId)).toEqual(["a1", "a2"]);
    expect(releaseNeeded(released, "signIn").map(i => i.agentId)).toEqual(["a1"]);
  });
  it("prefers a move to the default, then the Current CLI", () => {
    const moving = plan(item("a1"));
    expect(defaultReleaseChoice(moving.agents[0]!, moving, { ...state, defaults: { claude: "other", codex: null } }, account)).toBe("switch:other");
    expect(defaultReleaseChoice(moving.agents[0]!, moving, state, account)).toBe("switch:system-claude");
    const archiveOnly = { ...plan(item("a1", { actions: ["archive"] })), targets: [] };
    expect(defaultReleaseChoice(archiveOnly.agents[0]!, archiveOnly, state, account)).toBe("archive");
  });
  it("builds no request while an agent has nothing to choose", () => {
    const stuck = plan(item("a1"), item("a2", { state: "busy", actions: [] }));
    expect(releaseRequest(stuck, "remove", () => "switch:other")).toBeNull();
    expect(releaseRequest(plan(item("a1")), "remove", () => "switch:gone")).toBeNull();
    expect(releaseRequest(plan(item("a1"), item("a2")), "remove", i => i.agentId === "a1" ? "switch:other" : "archive"))
      .toEqual([{ agentId: "a1", action: "switch", toAccountId: "other" }, { agentId: "a2", action: "archive" }]);
  });
});
