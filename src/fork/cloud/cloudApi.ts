import { invoke } from "@tauri-apps/api/core";

export type CloudServerView = {
  serverId: number;
  name: string;
  ip: string;
  serverType: string;
  location: string;
  createdAt: number;
  priceHourly: number;
  currency: string;
  machineId?: string;
};

export type CloudUnknownServer = {
  serverId: number;
  name: string;
  ip: string;
  serverType: string;
  location: string;
};

export type CloudStatus = {
  hasHetznerToken: boolean;
  hasClaudeToken: boolean;
  servers: CloudServerView[];
  unknown: CloudUnknownServer[];
  apiError?: string;
};

export type CloudOffer = {
  name: string;
  cores: number;
  memoryGb: number;
  diskGb: number;
  architecture: string;
  priceHourly: number;
  priceMonthly: number;
  currency: string;
};

export const CLOUD_LOCATIONS = [
  { id: "fsn1", label: "Falkenstein" },
  { id: "nbg1", label: "Nuremberg" },
  { id: "hel1", label: "Helsinki" },
  { id: "ash", label: "Ashburn" },
  { id: "hil", label: "Hillsboro" },
  { id: "sin", label: "Singapore" },
] as const;

export function cloudStatus(): Promise<CloudStatus> {
  return invoke<CloudStatus>("cloud_status");
}

export function cloudSaveTokens(args: {
  hetznerToken?: string | null;
  claudeToken?: string | null;
}): Promise<void> {
  return invoke("cloud_save_tokens", args);
}

export function cloudOffers(location: string): Promise<CloudOffer[]> {
  return invoke<CloudOffer[]>("cloud_offers", { location });
}

export function cloudCreate(args: {
  serverType: string;
  location: string;
  name?: string;
  repo?: string;
}): Promise<string> {
  return invoke<string>("cloud_create", args);
}

export function cloudDelete(serverId: number): Promise<void> {
  return invoke("cloud_delete", { serverId });
}

/** Drops a server already deleted in the Hetzner console from the list. */
/** `force` skips the Hetzner check; only after the user confirms it is deleted. */
export function cloudForget(serverId: number, force = false): Promise<void> {
  return invoke("cloud_forget", force ? { serverId, force } : { serverId });
}

/** Start of the cloud_forget error when Hetzner couldn't answer. */
export const FORGET_UNCHECKED =
  "Couldn't confirm with Hetzner that the server is gone,";

export function formatCloudMoney(amount: number, currency: string): string {
  const symbol =
    currency === "EUR" ? "€" : currency === "USD" ? "$" : `${currency} `;
  if (amount < 1) return `${symbol}${amount.toFixed(3)}`;
  if (
    Number.isInteger(amount) ||
    Math.abs(amount - Math.round(amount)) < 1e-9
  ) {
    return `${symbol}${Math.round(amount)}`;
  }
  return `${symbol}${amount.toFixed(2)}`;
}

export function formatOfferPrice(offer: CloudOffer): string {
  return `${formatCloudMoney(offer.priceHourly, offer.currency)}/h · about ${formatCloudMoney(offer.priceMonthly, offer.currency)}/mo`;
}
