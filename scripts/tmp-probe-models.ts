/* Temporary diagnostic: what the Antigravity catalog endpoint returns for our account. */
import { loadAccountStore } from "../src/auth/accounts.js";
import { fetchAvailableModelsCatalog } from "../src/client/client.js";

type ModelInfo = Record<string, unknown>;

function main(): void {
  const store = loadAccountStore();
  const activeId = store.activeAccountId;
  const accounts = Object.values(store.accounts);
  const active = accounts.find((account) => account.accountId === activeId) ?? accounts[0];
  if (!active?.access) throw new Error("no access token in the account store");
  const token = active.access;
  const projectId = active.projectId ?? "";
  console.log(`active=${activeId ?? "none"} accounts=${accounts.length}`);
  fetchAvailableModelsCatalog(token, projectId)
    .then(({ endpoint, status, data }) => {
      const models = ((data as { models?: Record<string, ModelInfo> }).models ?? {}) as Record<string, ModelInfo>;
      const keys = Object.keys(models);
      console.log(`endpoint=${endpoint} status=${status} models=${keys.length}`);
      console.log(`all keys: ${JSON.stringify(keys)}`);
      const interesting = keys.filter((key) => /hydrogen|neon|oxygen|opus-5|sonnet-5|claude-5/i.test(key));
      for (const key of interesting) {
        const info = models[key] ?? {};
        console.log(
          `  ${key} isInternal=${String(info.isInternal)} apiProvider=${String(info.apiProvider)} disabled=${String(info.disabled)} display=${String(info.displayName ?? info.label ?? "")} model=${String(info.model)}`,
        );
      }
      const top = data as Record<string, unknown>;
      console.log(`defaultAgentModelId=${String(top.defaultAgentModelId)} defaultAgentModel=${String(top.defaultAgentModel)}`);
    })
    .catch((error: unknown) => {
      console.log(`failed: ${error instanceof Error ? error.message : String(error)}`);
    });
}

main();
