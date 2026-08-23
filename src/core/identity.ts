/** Supplies a short-lived verified identity token for the current device key. */
export interface IdentityTokenProvider {
  getToken(deviceThumbprint: string, context?: { forceRefresh: boolean }): Promise<string | null>;
}

/** `host` uses the ClarioDesk host-token profile; `oidc` uses configured OIDC. */
export type IdentityMode = 'host' | 'oidc';
