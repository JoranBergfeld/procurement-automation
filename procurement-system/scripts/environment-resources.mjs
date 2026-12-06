import { readFileSync } from "node:fs";

const inventory = JSON.parse(readFileSync(new URL("../infrastructure/resource-adoptions.json", import.meta.url), "utf8"));
const environments = ["test", "qualification", "prod-sim"];

export function environmentAdoption(environment, subscription) {
  if (!environments.includes(environment)) throw new Error("Not a synthetic promotion environment");
  const entries = Object.entries(inventory.environments).filter(([scope, adoption]) =>
    adoption.environmentName === environment && (!subscription || scope.startsWith(`${subscription.toLowerCase()}/`)));
  if (entries.length > 1) throw new Error("Ambiguous environment adoption");
  return entries[0]?.[1];
}

// The single subscription holding the adopted environments; owner scripts default to it so it is never a literal.
export function adoptedSubscription() {
  const subscriptions = new Set(Object.keys(inventory.environments).map((scope) => scope.split("/")[0]));
  if (subscriptions.size !== 1) throw new Error("Supply the Azure subscription explicitly; adoption spans several subscriptions");
  return [...subscriptions][0];
}

export function environmentResourceGroup(environment, subscription, configured) {
  const adopted = environmentAdoption(environment, subscription);
  const group = configured || adopted?.resourceGroup;
  if (!group || !/^[A-Za-z0-9_.()-]{1,89}[A-Za-z0-9_()-]$/.test(group)) {
    throw new Error("Configure an explicit synthetic resource group for the fresh environment");
  }
  if (group !== adopted?.resourceGroup && !new RegExp(`^rg-procurement-${environment}-[a-z0-9]{4}$`).test(group)) {
    throw new Error("A fresh resource group must be rg-procurement-<environment>-<suffix4>");
  }
  return group;
}
